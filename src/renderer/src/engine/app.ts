// Application controller: owns the active course (its graph, materials and learner model), settings,
// rewards, routing and the active session. Each course keeps its own learner model; the learner's
// profile (how they like to learn) is shared by all courses.
import numcsJson from '@courses/numcs/course.json'
import { buildCourse, emptyExtension, metaToCourse, newMaterial, reclassifyMaterials, removeMaterial, requeueAll, slug, sortForReading } from '@shared/courseMap'
import { planCourse, REVIEW_MIN, type CourseSnapshot } from '@shared/scheduler'
import { MAX_REVIEWS, optionalConcepts, reviewCap, solveNext, type OpenWork } from '@shared/ordering'
import { emptyCheatsheet, normalizeCheatItem, normalizeCheatsheet, normalizeRules, type CheatItem, type CheatRules, type Cheatsheet } from '@shared/cheatsheet'
import { notebookForCheck, notebookText, parseNotebook } from '@shared/notebook'
import { glCode, GL_NOTE, normalizeExercises, normalizeResolved, parseGitLabUrl, planGitLab } from '@shared/gitlab'
import { guessConcepts, normalizeCourses, normalizeSync, planSync, seriesCode, SYNC_NOTE, type CeCourse, type CeFile } from '@shared/codeExpert'
import { applyWork, buildWorkPrompt, editReported, emptyPrep, fakeWorkOutput, newOnlineTask, normalizeOnline, normalizePrep, normalizeWork, onlineMaterial, onlineTask, practisedConcepts, reportedSubmission, solutionFor, WORK_SYSTEM, workFilePath, workSchema, type ReportInput } from '@shared/exam'
import { CourseGraph } from '@shared/graph'
import { applyEvidence, getConcept, recordMisconception, updateLevel, type EvidenceInput } from '@shared/mastery'
import { milestoneReward, rewardsForResponse } from '@shared/rewards'
import type {
  AppState,
  Backend,
  Card,
  CardResponse,
  ConceptState,
  Course,
  CourseExtension,
  CourseConcept,
  ConceptTier,
  CourseMeta,
  DeepPartial,
  CodeExpertLink,
  ExamPrep,
  FolderFile,
  Material,
  MaterialsFile,
  OnlineTask,
  ProfileNote,
  EvidenceKind,
  ModelUpdate,
  PracticeTarget,
  RewardEvent,
  Session,
  SessionSummary,
  Settings,
  Submission,
  WorkHelp,
  LearnerModel,
  WorkRecord
} from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/types'
import { practiceQueue, reviewQueue } from '@shared/selection'
import { nowIso, truncate, uid } from '@shared/util'
import type { AgentMode } from '@shared/agentTools'
import { AssistantController } from './assistant'
import { ChatController, chatSession, newChatRecord, type ChatIndexEntry, type ChatRecord, type RecentChat } from './chat'
import { MaterialLibrary } from './script'
import { BackgroundWork } from './background'
import { learnerTopics } from '@shared/taskMap'
import { mapTasks, notebookTasks, runQueue, withNotebooks, type CourseHost, type MaterialJob } from '@shared/courseWork'
import { SessionController } from './session'
import { buildTriviaPrompt, conceptsToCover, emptyTrivia, fakeTrivia, mergeTrivia, normalizeTrivia, normalizeTriviaFile, pruneTrivia, TRIVIA_SYSTEM, triviaSchema, type TriviaFile } from '@shared/trivia'
import { generateWithRetry } from '@shared/retry'
import { createStore, type Store } from './store'
import { StudyClock } from './studyClock'

export type Route =
  /** Today: the overview across every course, whichever course is open */
  | { name: 'home' }
  /** the open course's own dashboard */
  | { name: 'course' }
  | { name: 'map'; conceptId?: string }
  | { name: 'session' }
  | { name: 'chat' }
  | { name: 'mind'; conceptId?: string }
  | { name: 'stats' }
  | { name: 'script'; page?: number }
  | { name: 'materials' }
  | { name: 'exam'; materialId?: string }
  | { name: 'plan' }
  | { name: 'settings' }

/** Where to land after switching course: the same screen of the new course (Today stays Today); a session or a
 * concept, page or problem set of the old course does not carry over. */
export function routeAfterSwitch(r: Route): Route {
  switch (r.name) {
    case 'session':
      return { name: 'course' }
    case 'map':
    case 'mind':
    case 'exam':
    case 'script':
      return { name: r.name }
    default:
      return r
  }
}

export interface Toast {
  id: string
  kind: 'reward' | 'milestone' | 'info' | 'error'
  text: string
  points?: number
}

export interface UiState {
  /** changes when the course on screen changes (views remount) */
  courseKey: string
  route: Route
  toasts: Toast[]
  onboarding: boolean
  scriptPeek: { page: number; label: string | null } | null
}

/** Starting notes the learner can pick during setup (first person: they are shown as-is and read by the tutor). */
export const SEED_PROFILE = [
  'Refresh the prerequisites briefly when a topic relies on them.',
  'I want the motivation (why are we doing this?) before the formulas.',
  'I like a picture or a plot before the algebra.',
  'Show me a worked example before I try a problem myself.',
  'I prefer to understand the concepts before practising exercises.',
  'Keep explanations short and ask me often.'
]

function freshState(): AppState {
  const t = nowIso()
  return {
    version: 1,
    createdAt: t,
    updatedAt: t,
    learner: { profile: [], concepts: {} },
    rewards: { total: 0, events: [] },
    calibration: [],
    sessions: [],
    activeSessionId: null
  }
}

const EVIDENCE_KIND: Partial<Record<Card['kind'], EvidenceKind>> = {
  probe: 'probe',
  predict: 'predict',
  check: 'check',
  practice: 'practice',
  review: 'review',
  reflect: 'reflect'
}

/** Courses that ship with the app. */
export const BUILTIN_COURSES: Course[] = [{ ...(numcsJson as Course), builtin: true }]

export interface CourseEntry {
  id: string
  title: string
  short: string
  term: string
  builtin: boolean
}

export interface SyncSummary {
  ok: boolean
  signedIn: boolean
  added: number
  updated: number
  logged: number
  error: string | null
}

export interface WorkInput {
  materialId: string
  files: { name: string; bytes: Uint8Array }[]
  text: string | null
  help: WorkHelp
  examConditions: boolean
  minutes: number | null
}

export type { MaterialJob } from '@shared/courseWork'

const stateName = (courseId: string): string => (courseId === 'numcs' ? 'state' : `courses/${courseId}/state`)
const RECENT_LIMIT = 40
const sortRecent = (xs: RecentChat[]): RecentChat[] => [...xs].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)).slice(0, RECENT_LIMIT)
const chatsName = (courseId: string): string => (courseId === 'numcs' ? 'chats-index' : `courses/${courseId}/chats-index`)
/**
 * Sessions made by the demo mode of the presenter branch ("demo") share the data folder but are not the learner's
 * own: they never show in chat lists and are never resumed (their files stay on disk and are harmless).
 */
export const isDemoChatId = (id: unknown): boolean => typeof id === 'string' && /^[cs]_demo_/.test(id)
/** A course's chat list as saved, without broken entries and demo sessions. */
const ownChats = (l: unknown): ChatIndexEntry[] => (Array.isArray(l) ? (l as ChatIndexEntry[]).filter((e) => e && typeof e.id === 'string' && !isDemoChatId(e.id)) : [])

export class AppController {
  readonly state: Store<AppState> = createStore(freshState())
  readonly settings: Store<Settings> = createStore(DEFAULT_SETTINGS)
  readonly ui: Store<UiState> = createStore<UiState>({ courseKey: 'numcs', route: { name: 'home' }, toasts: [], onboarding: false, scriptPeek: null })
  readonly session: Store<SessionController | null> = createStore<SessionController | null>(null)
  readonly chat: Store<ChatController | null> = createStore<ChatController | null>(null)
  readonly chats: Store<ChatIndexEntry[]> = createStore<ChatIndexEntry[]>([])
  /** the most recent tutor chats of every course, newest first (the left sidebar) */
  readonly recentChats: Store<RecentChat[]> = createStore<RecentChat[]>([])
  /** every course the learner can switch to */
  readonly courses: Store<CourseEntry[]> = createStore<CourseEntry[]>([])
  /** the active course as the app uses it (base course plus what its materials added) */
  readonly courseView: Store<{ course: Course; graph: CourseGraph }>
  readonly materials: Store<Material[]> = createStore<Material[]>([])
  /** PDFs in the course folder that are not materials yet (and not ignored) */
  readonly pending: Store<FolderFile[]> = createStore<FolderFile[]>([])
  readonly job: Store<MaterialJob | null> = createStore<MaterialJob | null>(null)
  /** the exam date, goals, and the problem sets and mock exams done (with the learner's checked solutions) */
  readonly exam: Store<ExamPrep> = createStore<ExamPrep>(emptyPrep())
  /** whether the exam allows a cheat sheet, and what the learner put on it (the tutor suggests entries) */
  readonly cheatsheet: Store<Cheatsheet> = createStore<Cheatsheet>(emptyCheatsheet())
  /** trivia about the course's concepts, shown while the tutor thinks (written by the course-map model, see trivia.ts) */
  readonly trivia: Store<TriviaFile> = createStore<TriviaFile>(emptyTrivia())
  /** study time per session, day and course, and breaks (one log for all courses) */
  readonly study: StudyClock = new StudyClock(this)
  /** submissions being graded right now (any course): submission id → model request id */
  private grading = new Map<string, string>()
  script: MaterialLibrary
  private base: Course
  private ext: CourseExtension = emptyExtension()
  private metas: CourseMeta[] = []
  private ignored: string[] = []
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private queueRunning = false
  private queueCancel: string | null = null
  /** the mapping call in flight, so it can be cancelled */
  private mapRequest: string | null = null
  private lastScan = 0
  private builtinFolder: { folder: string | null; autoAdd: boolean } = { folder: null, autoAdd: true }
  /** bumps when the watched folder or its settings change */
  readonly folderVersion: Store<number> = createStore(0)
  private savedProfile = ''
  /** the open course as the build code sees it */
  private host: CourseHost
  /** bumps when the open course is being left, so its builds stop at once (not only when the next course is open) */
  private hostGen = 0
  private tasksMapping = false
  private tasksAgain = false
  private taskMapFailedAt = 0
  private triviaRunning = false
  private triviaFailedAt = 0
  /** builds and folder checks of the courses that are not open */
  readonly background: BackgroundWork
  /** tutor sessions of courses the learner switched away from, kept running so they pick up where they were */
  private parkedChats = new Map<string, ChatController>()

  constructor(readonly backend: Backend) {
    this.base = BUILTIN_COURSES[0]
    this.courseView = createStore({ course: this.base, graph: new CourseGraph(this.base) })
    this.script = new MaterialLibrary(backend, this.base.id, true)
    this.host = this.makeHost(this.base.id)
    this.background = new BackgroundWork(this)
  }

  private assistantCtl: AssistantController | null = null
  /** the chat box at the bottom of every screen (made on first use) */
  get assistant(): AssistantController {
    this.assistantCtl ??= new AssistantController(this)
    return this.assistantCtl
  }

  get course(): Course {
    return this.courseView.get().course
  }

  get graph(): CourseGraph {
    return this.courseView.get().graph
  }

  get courseId(): string {
    return this.base.id
  }

  get meta(): CourseMeta | null {
    return this.metas.find((m) => m.id === this.base.id) ?? null
  }

  /** The folder the active course watches for new PDFs (built-in courses keep it in their own small file). */
  get folder(): { folder: string | null; autoAdd: boolean } {
    const m = this.meta
    return m ? { folder: m.folder, autoAdd: m.autoAdd } : this.builtinFolder
  }

  async setFolder(patch: { folder?: string | null; autoAdd?: boolean }): Promise<void> {
    if (this.meta) return this.updateCourse(patch)
    this.builtinFolder = { ...this.builtinFolder, ...patch }
    await this.backend.writeJson(`courses/${this.courseId}/folder`, this.builtinFolder)
    this.folderVersion.set((v) => v + 1)
    if (patch.folder !== undefined) void this.scanFolder(true)
  }

  async init(): Promise<void> {
    this.settings.set(await this.backend.getSettings())
    await this.study.init().catch(() => {})
    this.study.start()
    this.metas = ((await this.backend.readJson<CourseMeta[]>('courses-index')) ?? []).filter((m) => m && typeof m.id === 'string')
    this.refreshCourseList()
    if (!this.settings.get().onboarded) this.ui.set((u) => ({ ...u, onboarding: true }))
    let id = this.settings.get().activeCourse || 'numcs'
    if (!this.courses.get().some((c) => c.id === id)) id = 'numcs'
    await this.openCourse(id)
    this.background.start()
    void this.loadRecentChats()
  }

  /** Read every course's chat list and merge them, newest first. */
  async loadRecentChats(): Promise<void> {
    const ids = this.courseIds()
    const lists = await Promise.all(ids.map((id) => this.backend.readJson<ChatIndexEntry[]>(chatsName(id)).catch(() => null)))
    const all = lists.flatMap((l, i) => ownChats(l).map((e) => ({ ...e, courseId: ids[i] })))
    this.recentChats.set(sortRecent(all))
  }

  /** Open a chat from the sidebar: switch to its course first when it belongs to another one. */
  async openRecentChat(courseId: string, id: string): Promise<void> {
    if (!this.courses.get().some((c) => c.id === courseId)) return
    if (courseId !== this.courseId) await this.switchCourse(courseId)
    await this.openChat(id)
  }

  private refreshCourseList(): void {
    this.courses.set([
      ...BUILTIN_COURSES.map((c) => ({ id: c.id, title: c.title, short: c.short, term: c.term, builtin: true })),
      ...this.metas.map((m) => ({ id: m.id, title: m.title, short: m.short || m.title, term: m.term, builtin: false }))
    ])
  }

  courseIds(): string[] {
    return this.courses.get().map((c) => c.id)
  }

  /** What the background needs to build a course that is not open: its base course and watched folder. */
  async courseSource(id: string): Promise<{ base: Course; builtin: boolean; short: string; folder: { folder: string | null; autoAdd: boolean } } | null> {
    const builtin = BUILTIN_COURSES.find((c) => c.id === id)
    if (builtin) {
      const folder = (await this.backend.readJson<{ folder: string | null; autoAdd: boolean }>(`courses/${id}/folder`).catch(() => null)) || { folder: null, autoAdd: true }
      return { base: builtin, builtin: true, short: builtin.short || builtin.title, folder }
    }
    const meta = this.metas.find((m) => m.id === id)
    if (!meta) return null
    return { base: metaToCourse(meta), builtin: false, short: meta.short || meta.title, folder: { folder: meta.folder, autoAdd: meta.autoAdd } }
  }

  /** Load a course: its map, materials, learner model and chats, then resume its open session. */
  private async openCourse(id: string): Promise<void> {
    const builtin = BUILTIN_COURSES.find((c) => c.id === id)
    const meta = this.metas.find((m) => m.id === id)
    this.base = builtin ?? (meta ? metaToCourse(meta) : BUILTIN_COURSES[0])
    id = this.base.id
    this.ext = (await this.backend.readJson<CourseExtension>(`courses/${id}/map`)) ?? emptyExtension()
    this.builtinFolder = (builtin && (await this.backend.readJson<{ folder: string | null; autoAdd: boolean }>(`courses/${id}/folder`))) || { folder: null, autoAdd: true }
    this.lastScan = 0
    const saved = await this.backend.readJson<AppState>(stateName(id))
    const profile = await this.loadProfile(saved)
    const st = saved && saved.version === 1 ? { ...freshState(), ...saved } : freshState()
    this.state.set({ ...st, learner: { ...st.learner, profile } })
    this.savedProfile = JSON.stringify(profile)
    // the course on screen changes only once its learner model is in place
    this.rebuildCourse()
    this.chats.set(ownChats(await this.backend.readJson<ChatIndexEntry[]>(chatsName(id))))
    // exam preparation; a check that stopped with the app can be started again
    const prep = normalizePrep(await this.backend.readJson<ExamPrep>(`courses/${id}/exam`))
    const stale = prep.submissions.some((x) => x.status === 'grading' && !this.grading.has(x.id))
    this.exam.set(stale ? { ...prep, submissions: prep.submissions.map((x) => (x.status === 'grading' && !this.grading.has(x.id) ? { ...x, status: 'error' as const, error: 'The check was interrupted (the app was closed). Check it again.' } : x)) } : prep)
    if (stale) await this.saveExam()
    this.cheatsheet.set(normalizeCheatsheet(await this.backend.readJson<Cheatsheet>(`courses/${id}/cheatsheet`)))
    this.trivia.set(normalizeTriviaFile(await this.backend.readJson<TriviaFile>(`courses/${id}/trivia`).catch(() => null)))
    this.triviaFailedAt = 0
    // materials
    const file = await this.backend.readJson<MaterialsFile>(`courses/${id}/materials`)
    let items = file?.items ?? []
    this.ignored = file?.ignored ?? []
    if (builtin) {
      items = this.builtinScript(items)
      // the script was read before courses had materials: reuse that index instead of reading the PDF again
      const sc = items.find((m) => m.id === 'script')
      if (sc && !sc.numPages && sc.path) {
        const cached = await this.backend.readJson<{ numPages?: number }>('script-index')
        if (cached?.numPages) items = items.map((m) => (m.id === 'script' ? { ...m, numPages: cached.numPages ?? 0, status: 'skipped' as const } : m))
      }
    }
    // builds that stopped with the app, or after a lost connection, pick up where they left off
    items = items.map((m) => (m.status === 'indexing' || m.status === 'mapping' || (m.status === 'error' && m.retryable) ? { ...m, status: 'queued' as const, error: null, retryable: false } : m))
    // kinds guessed with older rules are guessed again (exercise-session slides were taken for problem sets)
    const re = reclassifyMaterials(items, this.folder.folder)
    if (re.changed || re.items.some((m, i) => m !== items[i])) {
      items = re.items
      if (re.remap.length) {
        let ext = this.ext
        for (const mid of re.remap) ext = removeMaterial(ext, mid, this.hasEvidence)
        this.ext = ext
        await this.backend.writeJson(`courses/${id}/map`, this.ext)
        this.rebuildCourse()
        items = items.map((m) => (re.remap.includes(m.id) ? { ...m, status: 'queued' as const, chunksDone: 0, chunksTotal: 0, error: null, retryable: false, added: [], linked: [] } : m))
      }
      if (re.changed) this.toast({ kind: 'info', text: `${re.changed} material${re.changed === 1 ? '' : 's'} now sorted differently (e.g. exercise-session slides are slides, not problem sets)${re.remap.length ? '; mapping them again' : ''}.` }, 7000)
    }
    this.materials.set(items)
    this.pending.set([])
    this.job.set(null)
    this.script = new MaterialLibrary(this.backend, id, !!builtin)
    this.host = this.makeHost(id)
    await this.script.load(items)
    if (builtin || re.changed || re.items.some((m, i) => m !== (file?.items ?? [])[i])) await this.saveMaterials()
    this.ui.set((u) => ({ ...u, courseKey: id, scriptPeek: null }))
    void this.processQueue()
    void this.scanFolder(true)
    await this.resumeActive()
  }

  /** The built-in course's script is the PDF chosen in Settings (or during the welcome tour). */
  private builtinScript(items: Material[]): Material[] {
    const path = this.settings.get().script.path
    const have = items.find((m) => m.id === 'script')
    const rest = items.filter((m) => m.id !== 'script')
    if (!path && !have) return rest
    const name = path ? path.split(/[\\/]/).pop() ?? this.base.script.fileName : have?.fileName ?? this.base.script.fileName
    const base: Material = have ?? {
      ...newMaterial({ path, name, size: 0 }, 'script', nowIso()),
      kind: 'script',
      title: this.base.script.title,
      offset: 0,
      printedOffset: this.base.script.printedPageOffset,
      status: 'skipped'
    }
    const changed = !!have && have.path !== path
    const script: Material = { ...base, path, fileName: name, offset: 0, ...(changed ? { numPages: 0, status: 'queued' as const } : {}) }
    if (!have && path) script.status = 'queued'
    return [script, ...rest]
  }

  private async loadProfile(saved: AppState | null): Promise<ProfileNote[]> {
    const global = await this.backend.readJson<ProfileNote[]>('profile')
    if (global) return global
    // first start with shared profiles: the built-in course's notes become everyone's
    const legacy = saved?.learner?.profile ?? (await this.backend.readJson<AppState>('state'))?.learner?.profile ?? []
    await this.backend.writeJson('profile', legacy)
    return legacy
  }

  private async resumeActive(): Promise<void> {
    if (isDemoChatId(this.state.get().activeSessionId)) this.updateState((st) => ({ ...st, activeSessionId: null }))
    const active = this.state.get().activeSessionId
    // the tutor session left running when the learner switched away comes back as it was (agent, open cards, side lesson)
    const parked = this.parkedChats.get(this.courseId)
    if (parked) {
      this.parkedChats.delete(this.courseId)
      if (!this.goneFromMap(parked.cards.s) && (!active || active === parked.cards.s.id)) {
        this.chat.set(parked)
        this.session.set(parked.cards)
        parked.unpark()
        return
      }
      parked.unpark()
      await parked.stop()
    }
    if (!active) return
    const s = await this.backend.readJson<Session>(`sessions/${active}`)
    const rec = s?.agentChatId ? await this.backend.readJson<ChatRecord>(`chats/${s.agentChatId}`) : null
    if (!s || s.phase === 'done') {
      // nothing to resume
    } else if (this.goneFromMap(s)) {
      // its concept left the map (material removed or map rebuilt)
      this.updateState((st) => ({ ...st, activeSessionId: null }))
    } else if (rec && rec.version === 1) {
      const cc = new ChatController(this, rec, s)
      this.chat.set(cc)
      this.session.set(cc.cards)
    } else if (this.agentMode) {
      // a guided session from before the agent tutor: start fresh (its evidence is kept)
      this.updateState((st) => ({ ...st, activeSessionId: null }))
    } else this.session.set(new SessionController(this, s))
  }

  private rebuildCourse(): void {
    const course = buildCourse(this.base, this.ext)
    this.courseView.set({ course, graph: new CourseGraph(course) })
    this.dropOrphanSession()
  }

  /** A lesson on a concept the map no longer has (its material was removed, or the map rebuilt) cannot go on. */
  private goneFromMap(s: Pick<Session, 'type' | 'goalConceptId'>): boolean {
    return s.type === 'learn' && !!s.goalConceptId && !this.graph.get(s.goalConceptId)
  }

  private dropOrphanSession(): void {
    const s = this.session.get()?.view.get().session
    if (!s || !this.goneFromMap(s)) return
    void this.leaveCurrent()
    this.session.set(null)
    this.updateState((st) => ({ ...st, activeSessionId: st.activeSessionId === s.id ? null : st.activeSessionId }))
  }

  // ------------------------------------------------------------ courses
  async switchCourse(id: string): Promise<void> {
    if (id === this.courseId) return
    const cc = this.chat.get()
    if (cc) {
      // the tutor session stays alive while the learner is in the other course
      void this.parkedChats.get(this.courseId)?.stop()
      this.parkedChats.set(this.courseId, cc)
      this.chat.set(null)
      await cc.park()
    } else await this.leaveCurrent()
    this.session.set(null)
    await this.flush()
    // the course being left stops building now: its material stays half done and picks up in the background
    this.hostGen++
    if (this.mapRequest) void this.backend.cancel(this.mapRequest)
    await this.saveSettings({ activeCourse: id })
    // the background lets the course go first, so only one side writes its files
    await this.background.release(id)
    await this.openCourse(id)
    this.go(routeAfterSwitch(this.ui.get().route))
    // the course just left goes on building in the background
    this.background.kick()
  }

  async createCourse(input: Partial<CourseMeta> & { title: string }): Promise<string> {
    let id = slug(input.short || input.title).slice(0, 24) || 'course'
    const taken = new Set(this.courses.get().map((c) => c.id))
    if (taken.has(id)) {
      let k = 2
      while (taken.has(`${id}-${k}`)) k++
      id = `${id}-${k}`
    }
    const meta: CourseMeta = {
      id,
      title: input.title.trim(),
      short: (input.short ?? '').trim() || input.title.trim(),
      term: (input.term ?? '').trim(),
      lecturer: (input.lecturer ?? '').trim(),
      courseNumber: (input.courseNumber ?? '').trim(),
      institution: (input.institution ?? '').trim(),
      language: input.language || 'en',
      examFormat: (input.examFormat ?? '').trim(),
      codeLanguage: (input.codeLanguage ?? '').trim(),
      folder: input.folder || null,
      autoAdd: input.autoAdd ?? true,
      createdAt: nowIso()
    }
    this.metas = [...this.metas, meta]
    await this.backend.writeJson('courses-index', this.metas)
    this.refreshCourseList()
    await this.switchCourse(id)
    // a new course has nothing in it yet: its dashboard says what to add
    this.go({ name: 'course' })
    return id
  }

  async updateCourse(patch: Partial<CourseMeta>): Promise<void> {
    const meta = this.meta
    if (!meta) return
    const next = { ...meta, ...patch, id: meta.id }
    this.metas = this.metas.map((m) => (m.id === meta.id ? next : m))
    await this.backend.writeJson('courses-index', this.metas)
    this.refreshCourseList()
    this.base = metaToCourse(next)
    this.rebuildCourse()
    this.folderVersion.set((v) => v + 1)
    if (patch.folder !== undefined) void this.scanFolder(true)
  }

  /** Take a learner-made course off the list (its files stay in the data folder). */
  async removeCourse(id: string): Promise<void> {
    if (BUILTIN_COURSES.some((c) => c.id === id)) return
    if (id === this.courseId) await this.switchCourse('numcs')
    const parked = this.parkedChats.get(id)
    this.parkedChats.delete(id)
    if (parked) {
      parked.unpark()
      await parked.stop()
    }
    this.metas = this.metas.filter((m) => m.id !== id)
    await this.backend.writeJson('courses-index', this.metas)
    this.refreshCourseList()
    this.recentChats.set((xs) => xs.filter((x) => x.courseId !== id))
  }

  // ------------------------------------------------------------ materials
  private async saveMaterials(): Promise<void> {
    await this.backend.writeJson(`courses/${this.courseId}/materials`, { version: 1, items: this.materials.get(), ignored: this.ignored } satisfies MaterialsFile)
  }

  private patchMaterial(id: string, patch: Partial<Material>): void {
    this.materials.set((xs) => xs.map((m) => (m.id === id ? { ...m, ...patch } : m)))
  }

  /** Add PDFs to the course; they are read and mapped one after another. */
  async addFiles(files: FolderFile[]): Promise<number> {
    const have = new Set(this.materials.get().map((m) => m.path))
    const fresh = files.filter((f) => /\.(pdf|ipynb)$/i.test(f.name) && !have.has(f.path))
    if (!fresh.length) return 0
    const now = nowIso()
    const added = sortForReading(fresh).map((f) => newMaterial({ path: f.path, name: f.name, rel: f.rel, size: f.size, mtimeMs: f.mtimeMs }, uid('m_'), now))
    this.materials.set((xs) => [...xs, ...added])
    this.pending.set((p) => p.filter((f) => !fresh.some((x) => x.path === f.path)))
    await this.saveMaterials()
    void this.processQueue()
    return added.length
  }

  async ignoreFiles(paths: string[]): Promise<void> {
    this.ignored = [...new Set([...this.ignored, ...paths])]
    this.pending.set((p) => p.filter((f) => !paths.includes(f.path)))
    await this.saveMaterials()
  }

  async pickMaterials(): Promise<number> {
    const files = await this.backend.pickMaterials()
    return this.addFiles(files)
  }

  /** Look for new PDFs in the course folder (on open, on window focus, or when asked). */
  async scanFolder(force = false): Promise<number> {
    const { folder, autoAdd } = this.folder
    if (!folder) return 0
    if (!force && Date.now() - this.lastScan < 60_000) return 0
    this.lastScan = Date.now()
    const all = await this.backend.scanFolder(folder).catch(() => null)
    if (!all) return 0
    await this.syncNotebooks(all.filter((f) => /\.ipynb$/i.test(f.name)))
    // notebooks are problem sets (above) and materials too: what they teach extends the map like a PDF's text
    const have = new Set(this.materials.get().map((m) => m.path))
    const fresh = all.filter((f) => !have.has(f.path) && !this.ignored.includes(f.path))
    if (autoAdd && fresh.length) {
      const n = await this.addFiles(fresh)
      if (n) this.toast({ kind: 'info', text: `Added ${n} new file${n === 1 ? '' : 's'} from the course folder.` })
      return n
    }
    this.pending.set(fresh)
    return fresh.length
  }

  updateMaterial(id: string, patch: Partial<Pick<Material, 'title' | 'kind' | 'printedOffset'>>): void {
    this.patchMaterial(id, patch.kind ? { ...patch, kindBy: 'learner' } : patch)
    void this.saveMaterials()
    void this.script.load(this.materials.get())
  }

  private hasEvidence = (conceptId: string): boolean => (this.state.get().learner.concepts[conceptId]?.evidence.length ?? 0) > 0

  async deleteMaterial(id: string): Promise<void> {
    const m = this.materials.get().find((x) => x.id === id)
    if (!m) return
    if (this.job.get()?.materialId === id) {
      this.queueCancel = id
      if (this.mapRequest) void this.backend.cancel(this.mapRequest)
    }
    this.ext = removeMaterial(this.ext, id, this.hasEvidence)
    await this.backend.writeJson(`courses/${this.courseId}/map`, this.ext)
    this.rebuildCourse()
    this.materials.set((xs) => xs.filter((x) => x.id !== id))
    if (m.path) this.ignored = [...new Set([...this.ignored, m.path])]
    this.script.forget(id)
    await this.saveMaterials()
  }

  /** Map a material again from scratch (what it added before is taken out first). */
  async remapMaterial(id: string): Promise<void> {
    if (this.job.get()?.materialId === id) return
    this.ext = removeMaterial(this.ext, id, this.hasEvidence)
    await this.backend.writeJson(`courses/${this.courseId}/map`, this.ext)
    this.rebuildCourse()
    this.patchMaterial(id, { status: 'queued', chunksDone: 0, chunksTotal: 0, error: null, retryable: false, added: [], linked: [] })
    await this.saveMaterials()
    void this.processQueue()
  }

  /**
   * Throw the course map away and build it again from every material (for when a wrong file got mapped). Concepts
   * get new ids, so what the tutor recorded on the old ones no longer shows; problem sets and mock exams stay.
   * Not while a file is being read: stop it first.
   */
  async rebuildMap(): Promise<void> {
    if (this.job.get() || this.queueRunning) return
    this.ext = emptyExtension()
    await this.backend.writeJson(`courses/${this.courseId}/map`, this.ext)
    this.rebuildCourse()
    this.materials.set((xs) => requeueAll(xs, BUILTIN_COURSES.some((c) => c.id === this.courseId)))
    await this.saveMaterials()
    void this.processQueue()
  }

  /**
   * Add a concept to the open course's map by hand (the learner asked for it, e.g. through the assistant). It is kept
   * like a concept from a material, but belongs to none, so removing or remapping a material never takes it away.
   * Returns the new concept, or an error.
   */
  async addConcept(input: { title: string; summary?: string; why?: string; de?: string; chapter?: number | null; requires?: string[]; tier?: ConceptTier }): Promise<{ concept: CourseConcept } | { error: string }> {
    const title = input.title.trim().slice(0, 140)
    if (!title) return { error: 'The concept needs a title.' }
    const course = this.course
    if (course.concepts.some((c) => c.title.toLowerCase() === title.toLowerCase())) return { error: `The course already has a concept "${title}".` }
    let id = slug(title)
    if (course.concepts.some((c) => c.id === id)) {
      let k = 2
      while (course.concepts.some((c) => c.id === `${id}-${k}`)) k++
      id = `${id}-${k}`
    }
    const chapters = course.chapters.map((c) => c.number)
    const wanted = input.chapter === null || input.chapter === undefined ? NaN : Math.round(input.chapter)
    // no chapter given: the chapter of what it builds on, else the last one
    const near = course.concepts.find((c) => c.id === input.requires?.[0])?.chapter
    let chapter = chapters.includes(wanted) ? wanted : near ?? chapters[chapters.length - 1] ?? 1
    const ext = { ...this.ext, chapters: [...this.ext.chapters] }
    if (!chapters.length) {
      // a course without any chapter yet (no materials): one chapter for what the learner adds
      chapter = 1
      ext.chapters.push({ number: 1, title: 'Added by you', de: 'Added by you', pages: [] })
    }
    const known = new Set(course.concepts.map((c) => c.id))
    const concept: CourseConcept = {
      id,
      chapter,
      title,
      de: (input.de ?? '').trim().slice(0, 140) || title,
      summary: (input.summary ?? '').trim().slice(0, 400),
      why: (input.why ?? '').trim().slice(0, 300),
      requires: [...new Set((input.requires ?? []).filter((r) => known.has(r)))],
      pages: [],
      refs: [],
      demos: [],
      tier: input.tier === 'support' || input.tier === 'extra' ? input.tier : 'core',
      addedAt: nowIso()
    }
    this.ext = { ...ext, concepts: [...ext.concepts, concept] }
    await this.backend.writeJson(`courses/${this.courseId}/map`, this.ext)
    this.rebuildCourse()
    return { concept }
  }

  /** Try a failed or stopped build again, from the last part that made it into the map. */
  async retryMaterial(id: string): Promise<void> {
    if (this.job.get()?.materialId === id) return
    this.patchMaterial(id, { status: 'queued', error: null, retryable: false })
    await this.saveMaterials()
    void this.processQueue()
  }

  /** Back online: builds that failed because the connection dropped go on by themselves. */
  resumeAfterReconnect(): void {
    const ids = this.materials.get().filter((m) => m.status === 'error' && m.retryable).map((m) => m.id)
    if (!ids.length) return
    for (const id of ids) this.patchMaterial(id, { status: 'queued', error: null, retryable: false })
    void this.saveMaterials()
    void this.processQueue()
  }

  cancelMaterial(id: string): void {
    if (this.job.get()?.materialId === id) {
      this.queueCancel = id
      if (this.mapRequest) void this.backend.cancel(this.mapRequest)
    } else this.patchMaterial(id, { status: 'skipped' })
    void this.saveMaterials()
  }

  /** Read and map queued materials, one at a time; then map the topics of online problem sets against the grown map. */
  private async processQueue(): Promise<void> {
    if (this.queueRunning) return
    this.queueRunning = true
    const host = this.host
    try {
      await runQueue(this.backend, host)
    } finally {
      this.queueRunning = false
      if (host.alive()) {
        this.job.set(null)
        void this.mapActiveTasks()
        void this.writeTrivia()
      } else if (this.host !== host) {
        // the course was switched while it built: the course now open builds its own queue. Only once its host is in
        // place, or this would run the dead host again and again without a pause and freeze the app; until then
        // openCourse starts the queue itself.
        void this.processQueue()
      }
    }
  }

  /**
   * Have the AI pick the topics of the open course's online problem sets that need it (new, changed, or mapped
   * before the map grew). Waits for the material queue: a map that is still growing is mapped against once done.
   */
  private async mapActiveTasks(force = false): Promise<void> {
    if (this.queueRunning) return
    if (this.tasksMapping) {
      // a task added or changed meanwhile is mapped right after
      this.tasksAgain = true
      return
    }
    if (!force && Date.now() - this.taskMapFailedAt < 10 * 60_000) return
    const host = this.host
    this.tasksMapping = true
    try {
      const n = await mapTasks(this.backend, host)
      if (n === null) this.taskMapFailedAt = Date.now()
      else if (n > 0 && host.alive()) this.toast({ kind: 'info', text: `Linked ${n} online problem set${n === 1 ? '' : 's'} to the topics ${n === 1 ? 'it practises' : 'they practise'}.` }, 6000)
    } finally {
      this.tasksMapping = false
      if (this.tasksAgain && host.alive()) {
        this.tasksAgain = false
        void this.mapActiveTasks()
      }
    }
  }

  /**
   * Have the course-map model write trivia for the open course's concepts that have none yet (see trivia.ts): the
   * concepts the learner met, the running session's and those up next first, then the rest in chapter order, one
   * batch per call. Runs once the material queue is done, so it sees the grown map; stops when the course is left.
   */
  async writeTrivia(): Promise<void> {
    if (this.triviaRunning || this.queueRunning) return
    if (Date.now() - this.triviaFailedAt < 30 * 60_000) return
    const host = this.host
    this.triviaRunning = true
    try {
      const pruned = pruneTrivia(this.trivia.get(), this.course)
      if (pruned !== this.trivia.get()) {
        this.trivia.set(pruned)
        await this.backend.writeJson(`courses/${host.courseId}/trivia`, pruned)
      }
      for (let batch = 0; batch < 20 && host.alive(); batch++) {
        const course = this.course
        const learner = this.state.get().learner
        const met = Object.values(learner.concepts).filter((c) => c.firstSeen).map((c) => c.conceptId)
        const s = this.session.get()?.view.get().session
        const focus = s ? [s.goalConceptId, ...s.scope, ...(s.plan?.plan.nodes.map((n) => n.conceptId) ?? [])].filter((x): x is string => !!x) : []
        const ids = conceptsToCover(course, this.trivia.get(), [...focus, ...met, ...this.nextConcepts(learner).slice(0, 12)])
        if (!ids.length) return
        const r = await generateWithRetry(
          this.backend,
          () => ({ id: uid('trv_'), kind: 'map', system: TRIVIA_SYSTEM, prompt: buildTriviaPrompt(course, ids), schema: triviaSchema, effort: 'low', timeoutSec: 300, meta: { fake: fakeTrivia(course, ids) } }),
          { alive: () => host.alive(), maxAttempts: 2 }
        )
        if (!host.alive()) return
        if (!r.ok) {
          this.triviaFailedAt = Date.now()
          return
        }
        const next = mergeTrivia(this.trivia.get(), normalizeTrivia(r.data, ids, this.trivia.get().items), ids)
        this.trivia.set(next)
        await this.backend.writeJson(`courses/${host.courseId}/trivia`, next)
      }
    } catch {
      this.triviaFailedAt = Date.now()
    } finally {
      this.triviaRunning = false
    }
  }

  /** The open course as the build code sees it (see courseWork.ts). */
  private makeHost(courseId: string): CourseHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const app = this
    const gen = this.hostGen
    return {
      courseId,
      builtin: BUILTIN_COURSES.some((c) => c.id === courseId),
      get script() {
        return app.script
      },
      alive: () => gen === app.hostGen && courseId === app.courseId,
      cancelled: (id) => app.queueCancel === id,
      onStart: () => {
        app.queueCancel = null
      },
      base: () => app.base,
      ext: () => app.ext,
      course: () => app.course,
      setExt: async (ext) => {
        app.ext = ext
        await app.backend.writeJson(`courses/${courseId}/map`, ext)
        app.rebuildCourse()
      },
      materials: () => app.materials.get(),
      patchMaterial: (id, patch) => app.patchMaterial(id, patch),
      saveMaterials: () => app.saveMaterials(),
      prep: () => app.exam.get(),
      updatePrep: (fn) => app.updatePrep(courseId, fn),
      setJob: (job) => app.job.set(job),
      setRequest: (id) => {
        app.mapRequest = id
      },
      toast: (text) => app.toast({ kind: 'info', text }, 6000)
    }
  }

  // ------------------------------------------------------------ exam preparation
  private async saveExam(): Promise<void> {
    await this.backend.writeJson(`courses/${this.courseId}/exam`, this.exam.get())
  }

  /** Change the exam preparation of a course; another course's file is read and written directly. */
  private ceSyncing = false
  private glSyncing = false

  async updatePrep(courseId: string, fn: (p: ExamPrep) => ExamPrep): Promise<void> {
    if (courseId === this.courseId) {
      this.exam.set(fn(this.exam.get()))
      await this.saveExam()
      return
    }
    const cur = normalizePrep(await this.backend.readJson<ExamPrep>(`courses/${courseId}/exam`))
    await this.backend.writeJson(`courses/${courseId}/exam`, fn(cur))
  }

  async setExamGoals(patch: Partial<Pick<ExamPrep, 'examDate' | 'problemSets' | 'mockExams'>>): Promise<void> {
    await this.updatePrep(this.courseId, (p) => ({ ...p, ...patch }))
  }

  // ------------------------------------------------------------ study plan across courses
  /** How many due reviews one review session takes: the same cap as the study plan's review step (ordering.ts). */
  reviewLimit(now: Date = new Date()): number {
    const plan = planCourse({ course: this.course, learner: this.state.get().learner, materials: this.materials.get(), prep: this.exam.get() }, now, null, { skipOptional: this.skipOptional })
    return plan.due ? reviewCap(plan.due, { dailyMinutes: plan.perDay, minutesPerReview: REVIEW_MIN, newLeft: plan.left.learn > 0 }) : MAX_REVIEWS
  }

  /** Concepts ready to learn in the active course, best first: the same order as the study plan (ordering.ts). */
  nextConcepts(learner: LearnerModel = this.state.get().learner): string[] {
    return this.graph.frontier(learner, { materials: this.materials.get(), prep: this.exam.get(), skipOptional: this.skipOptional })
  }

  /** The problem set (then mock exam) to solve before learning on: every topic it practises is covered (ordering.ts). */
  setToSolve(learner: LearnerModel = this.state.get().learner): OpenWork | null {
    return solveNext(this.course.concepts, learner, { materials: this.materials.get(), prep: this.exam.get() })
  }

  /** The setting "Skip optional concepts" (on by default): concepts no problem set or mock exam needs are left out. */
  get skipOptional(): boolean {
    return this.settings.get().learning.skipOptional !== false
  }

  /** The active course's optional concepts (no problem set or mock exam needs them), whether skipped or not. */
  optionalConcepts(): Set<string> {
    return optionalConcepts(this.course.concepts, { materials: this.materials.get(), prep: this.exam.get() })
  }

  /** Every course as the study plan needs it: the active one as it is on screen, the others from their files. */
  async planSnapshots(): Promise<CourseSnapshot[]> {
    const out: CourseSnapshot[] = []
    for (const entry of this.courses.get()) {
      if (entry.id === this.courseId) {
        out.push({ course: this.course, learner: this.state.get().learner, materials: this.materials.get(), prep: this.exam.get() })
        continue
      }
      try {
        const builtin = BUILTIN_COURSES.find((c) => c.id === entry.id)
        const meta = this.metas.find((m) => m.id === entry.id)
        if (!builtin && !meta) continue
        const ext = (await this.backend.readJson<CourseExtension>(`courses/${entry.id}/map`)) ?? emptyExtension()
        const course = buildCourse(builtin ?? metaToCourse(meta as CourseMeta), ext)
        const saved = await this.backend.readJson<AppState>(stateName(entry.id))
        const learner = saved && saved.version === 1 && saved.learner ? saved.learner : freshState().learner
        const materials = (await this.backend.readJson<MaterialsFile>(`courses/${entry.id}/materials`))?.items ?? []
        const prep = normalizePrep(await this.backend.readJson<ExamPrep>(`courses/${entry.id}/exam`))
        out.push({ course, learner, materials, prep })
      } catch {
        // a damaged course file leaves that course out of the plan, never the plan itself
      }
    }
    return out
  }

  /** The study time log (all courses), for the plan's pace; null before there is one. */
  async readStudyLog(): Promise<unknown> {
    return (await this.backend.readJson<unknown>('study-time').catch(() => null)) ?? null
  }

  /** Open a course (if it is not the one on screen) and go somewhere in it. */
  async openIn(courseId: string, route: Route): Promise<void> {
    if (courseId !== this.courseId) await this.switchCourse(courseId)
    this.go(route)
  }

  // ------------------------------------------------------------ cheat sheet
  async setCheatsheet(sheet: Cheatsheet): Promise<void> {
    this.cheatsheet.set(sheet)
    await this.backend.writeJson(`courses/${this.courseId}/cheatsheet`, sheet)
  }

  async setCheatRules(patch: Partial<CheatRules>): Promise<void> {
    const cur = this.cheatsheet.get()
    await this.setCheatsheet({ ...cur, rules: normalizeRules({ ...cur.rules, ...patch }) })
  }

  /** Change one entry: decide on a suggestion (add it, drop it), edit its text or kind. */
  async updateCheatItem(id: string, patch: Partial<Pick<CheatItem, 'status' | 'text' | 'kind' | 'why'>>): Promise<void> {
    const cur = this.cheatsheet.get()
    const items = cur.items.map((x) => (x.id === id ? (normalizeCheatItem({ ...x, ...patch }) ?? x) : x))
    await this.setCheatsheet({ ...cur, items })
  }

  /** An entry the learner writes themselves goes straight onto the sheet. */
  async addCheatItem(input: { kind: CheatItem['kind']; text: string }): Promise<void> {
    const item = normalizeCheatItem({ ...input, status: 'accepted', source: 'learner', at: nowIso() })
    if (!item) return
    const cur = this.cheatsheet.get()
    await this.setCheatsheet({ ...cur, items: [...cur.items, item] })
  }

  async removeCheatItem(id: string): Promise<void> {
    const cur = this.cheatsheet.get()
    await this.setCheatsheet({ ...cur, items: cur.items.filter((x) => x.id !== id) })
  }

  /** Move an entry on the sheet one place up or down among the entries of its kind. */
  async moveCheatItem(id: string, dir: -1 | 1): Promise<void> {
    const cur = this.cheatsheet.get()
    const it = cur.items.find((x) => x.id === id)
    if (!it) return
    const peers = cur.items.map((x, i) => ({ x, i })).filter(({ x }) => x.kind === it.kind && x.status === 'accepted')
    const k = peers.findIndex(({ x }) => x.id === id)
    const other = peers[k + dir]
    if (!other) return
    const items = [...cur.items]
    ;[items[peers[k].i], items[other.i]] = [items[other.i], items[peers[k].i]]
    await this.setCheatsheet({ ...cur, items })
  }

  /** A problem set or mock exam: a material, or a task added as living online (Code Expert, GitLab…). */
  workMaterial(id: string): Material | null {
    const m = this.materials.get().find((x) => x.id === id)
    if (m) return m
    const t = onlineTask(this.exam.get(), id)
    return t ? onlineMaterial(t) : null
  }

  /** Add a problem set or mock exam that has no PDF (a coding task on Code Expert or GitLab, a Moodle quiz…). */
  async addOnlineTask(input: Parameters<typeof newOnlineTask>[0]): Promise<string | null> {
    const t0 = newOnlineTask(input, new Date())
    if (!t0) return null
    // topics picked here are the learner's; without any, the AI picks them from the statement
    const t = t0.conceptIds.length ? { ...t0, topics: learnerTopics(t0, this.course.concepts.length, new Date()) } : t0
    await this.updatePrep(this.courseId, (p) => ({ ...p, online: [...p.online, t] }))
    void this.mapActiveTasks(true)
    return t.id
  }

  async updateOnlineTask(id: string, patch: Partial<Omit<OnlineTask, 'id' | 'addedAt'>>): Promise<void> {
    const size = this.course.concepts.length
    await this.updatePrep(this.courseId, (p) => ({
      ...p,
      online: p.online.map((t) => {
        if (t.id !== id) return t
        const next = normalizeOnline({ ...t, ...patch, id: t.id, addedAt: t.addedAt }) ?? t
        // topics changed in Edit are the learner's from now on (the AI leaves them alone); clearing them hands them back
        if (patch.conceptIds && patch.conceptIds.join() !== t.conceptIds.join()) return next.conceptIds.length ? { ...next, topics: learnerTopics(next, size, new Date()) } : { ...next, topics: undefined }
        return next
      })
    }))
    void this.mapActiveTasks(true)
  }

  /**
   * Jupyter notebooks in the course folder are problem sets (or mock exams): each new one becomes a task with its
   * Markdown and code as the statement; worked solutions are left out. A notebook changed since it was found has
   * been worked on: it is marked started.
   */
  private async syncNotebooks(files: FolderFile[]): Promise<void> {
    const courseId = this.courseId
    const concepts = this.course.concepts.filter((c) => !!this.graph.get(c.id))
    const { added, changed } = await notebookTasks(this.backend, files, this.exam.get(), this.ignored, concepts)
    if (courseId !== this.courseId || (!added.length && !changed.size)) return
    await this.updatePrep(courseId, (p) =>
      withNotebooks({ ...p, online: p.online.map((t) => (t.notebook && changed.has(t.id) ? { ...t, notebook: { ...t.notebook, mtimeMs: changed.get(t.id) ?? t.notebook.mtimeMs } } : t)) }, added)
    )
    const records = this.exam.get().records
    for (const t of this.exam.get().online) if (t.notebook && t.notebook.mtimeMs > t.notebook.foundMtimeMs && (!records[t.id] || records[t.id].status === 'todo')) await this.setWorkStatus(t.id, 'started')
    if (added.length) {
      this.toast({ kind: 'info', text: `Found ${added.length} Jupyter notebook${added.length === 1 ? '' : 's'} in the course folder: added to Exam prep.` }, 6000)
      void this.mapActiveTasks(true)
    }
  }

  /** Remove an online task with its records (the mind model keeps what it learned from them). */
  async deleteOnlineTask(id: string): Promise<void> {
    const nb = onlineTask(this.exam.get(), id)?.notebook
    if (nb) {
      // a removed notebook does not come back with the next scan of the folder
      this.ignored = [...new Set([...this.ignored, nb.path])]
      await this.saveMaterials()
    }
    for (const s of this.exam.get().submissions) if (s.materialId === id) await this.deleteSubmission(s.id)
    await this.updatePrep(this.courseId, (p) => {
      const records = { ...p.records }
      delete records[id]
      return { ...p, online: p.online.filter((t) => t.id !== id), records, submissions: p.submissions.filter((s) => s.materialId !== id) }
    })
  }

  /** Log a result without files (e.g. tests passed on Code Expert, points on Moodle): marks it done and updates the concepts it practises, with less weight than a checked solution. */
  async reportWork(input: ReportInput, quiet = false): Promise<boolean> {
    const m = this.workMaterial(input.materialId)
    if (!m) return false
    const prep = this.exam.get()
    const concepts = practisedConcepts(m, this.course.concepts, prep).filter((id) => !!this.graph.get(id))
    const sub = reportedSubmission({ ...input, examConditions: m.kind === 'exam' && input.examConditions }, concepts, new Date())
    if (!sub) return false
    const courseId = this.courseId
    await this.applyWorkToLearner(courseId, sub, m, [], (id) => this.graph.title(id))
    await this.updatePrep(courseId, (p) => ({ ...p, submissions: [...p.submissions, { ...sub, applied: true }] }))
    if (!quiet) this.toast({ kind: 'info', text: concepts.length ? `${m.title}: logged. The mind model was updated.` : `${m.title}: logged.` }, 5000)
    return true
  }

  /** Correct a logged result afterwards. The record changes; the mind model keeps the evidence of the first entry (it cannot be taken back). */
  async editReport(submissionId: string, input: Omit<ReportInput, 'materialId'>): Promise<boolean> {
    const sub = this.exam.get().submissions.find((x) => x.id === submissionId)
    const next = sub ? editReported(sub, input, new Date()) : null
    if (!next) return false
    await this.updatePrep(this.courseId, (p) => ({ ...p, submissions: p.submissions.map((x) => (x.id === submissionId ? next : x)) }))
    return true
  }

  // ------------------------------------------------------------ Code Expert
  /** The learner's Code Expert courses (signs in through the platform window when needed). */
  async codeExpertCourses(): Promise<{ courses: CeCourse[]; error: string | null; signedIn: boolean }> {
    const r = await this.backend.codeExpert({ op: 'courses' })
    if (!r.ok) return { courses: [], error: r.error, signedIn: r.signedIn }
    return { courses: normalizeCourses(r.data), error: null, signedIn: true }
  }

  /** Link this course to a Code Expert course (null unlinks; its synced tasks stay) and sync it. */
  async linkCodeExpert(c: CeCourse | null): Promise<SyncSummary | null> {
    const link: CodeExpertLink | null = c ? { courseId: c.id, semester: c.semester, name: c.name, slug: c.slug, syncedAt: null } : null
    await this.updatePrep(this.courseId, (p) => ({ ...p, codeExpert: link }))
    return link ? this.syncCodeExpert() : null
  }

  /**
   * Bring in every series of the linked Code Expert course: one problem set each, with its statement and the
   * learner's points there. Fully submitted series are logged (a later sync corrects the logged result).
   */
  async syncCodeExpert(): Promise<SyncSummary | null> {
    const courseId = this.courseId
    const link = this.exam.get().codeExpert
    if (!link || this.ceSyncing) return null
    this.ceSyncing = true
    try {
      const r = await this.backend.codeExpert({ op: 'sync', courseId: link.courseId, semester: link.semester })
      if (courseId !== this.courseId) return null
      if (!r.ok) {
        this.toast({ kind: 'error', text: r.signedIn ? `Code Expert sync failed: ${r.error.slice(0, 160)}` : 'Sign in to Code Expert in the window that opened, then sync again.' }, 8000)
        return { ok: false, signedIn: r.signedIn, added: 0, updated: 0, logged: 0, error: r.error }
      }
      const series = normalizeSync(r.data)
      const plan = planSync(this.exam.get(), series, link, new Date())
      const concepts = this.course.concepts.filter((c) => !!this.graph.get(c.id))
      const online = plan.online.map((t) => (plan.added.includes(t.id) && t.statement ? { ...t, conceptIds: guessConcepts(`${t.title}\n${t.statement}`, concepts) } : t))
      await this.updatePrep(courseId, (p) => ({ ...p, online, codeExpert: { ...link, syncedAt: nowIso() } }))
      const logged = await this.logSynced(plan.results, SYNC_NOTE, plan.done, plan.started)
      const parts = [plan.added.length ? `${plan.added.length} new` : '', plan.updated ? `${plan.updated} updated` : '', logged ? `${logged} result${logged === 1 ? '' : 's'} logged` : ''].filter(Boolean)
      this.toast({ kind: 'info', text: `Code Expert: ${series.length} series${parts.length ? `, ${parts.join(', ')}` : ', nothing new'}.` }, 6000)
      if (plan.added.length || plan.updated) void this.mapActiveTasks(true)
      return { ok: true, signedIn: true, added: plan.added.length, updated: plan.updated, logged, error: null }
    } finally {
      this.ceSyncing = false
    }
  }

  /** Log (or correct) results that came from a platform sync; mark the rest done or started. */
  private async logSynced(results: { taskId: string; points: number; max: number; note: string }[], prefix: string, done: string[], started: string[]): Promise<number> {
    let logged = 0
    for (const res of results) {
      const prev = this.exam.get().submissions.find((x) => x.materialId === res.taskId && x.source === 'reported' && (x.reported?.note ?? '').startsWith(prefix))
      const input = { points: res.points, max: res.max, note: res.note, help: 'alone' as const, minutes: null, examConditions: false }
      if (!prev) {
        if (await this.reportWork({ ...input, materialId: res.taskId }, true)) logged++
      } else if (prev.reported?.points !== res.points || prev.reported?.max !== res.max || prev.reported?.note !== res.note) {
        if (await this.editReport(prev.id, { ...input, help: prev.help })) logged++
      }
    }
    const records = this.exam.get().records
    for (const id of done) if (records[id]?.status !== 'done') await this.setWorkStatus(id, 'done')
    for (const id of started) if (!records[id] || records[id].status === 'todo') await this.setWorkStatus(id, 'started')
    return logged
  }

  // ------------------------------------------------------------ GitLab
  /** Link this course to a GitLab group (a repository per exercise) or repository (a folder per exercise) from a pasted link, and sync it. */
  /**
   * Link a GitLab group or repository and sync it; null unlinks. With removeSets, the problem sets it brought in go
   * too (for a course whose tasks turned out to live elsewhere, e.g. in handouts), except those the learner worked on
   * in the app (checked or logged by hand).
   */
  async linkGitLab(url: string | null, removeSets = false): Promise<SyncSummary | null> {
    if (url === null) {
      await this.updatePrep(this.courseId, (p) => ({ ...p, gitlab: null }))
      if (removeSets) {
        const prep = this.exam.get()
        const own = (id: string): boolean => prep.submissions.some((x) => x.materialId === id && !(x.source === 'reported' && x.reported?.note?.startsWith(GL_NOTE)))
        const drop = prep.online.filter((t) => t.gitlab && !own(t.id)).map((t) => t.id)
        for (const id of drop) await this.deleteOnlineTask(id)
        const kept = prep.online.filter((t) => t.gitlab).length - drop.length
        this.toast({ kind: 'info', text: `Removed ${drop.length} GitLab problem set${drop.length === 1 ? '' : 's'}${kept ? `; kept ${kept} you worked on in the app` : ''}.` })
      }
      return null
    }
    const at = parseGitLabUrl(url)
    if (!at) {
      this.toast({ kind: 'error', text: 'That is not a link to a GitLab group or repository.' })
      return null
    }
    const r = await this.backend.gitlab({ op: 'resolve', origin: at.origin, path: at.path })
    if (!r.ok) {
      if (r.signedIn) this.toast({ kind: 'error', text: `GitLab: ${r.error.slice(0, 160)}` }, 7000)
      return { ok: false, signedIn: r.signedIn, added: 0, updated: 0, logged: 0, error: r.error }
    }
    const link = normalizeResolved(r.data, at.origin)
    if (!link) return null
    await this.updatePrep(this.courseId, (p) => ({ ...p, gitlab: link }))
    return this.syncGitLab()
  }

  /** Bring in every exercise of the linked GitLab group or repository: its README, whether the learner committed, the latest CI tests. */
  async syncGitLab(): Promise<SyncSummary | null> {
    const courseId = this.courseId
    const link = this.exam.get().gitlab
    if (!link || this.glSyncing) return null
    this.glSyncing = true
    try {
      const r = await this.backend.gitlab({ op: 'sync', origin: link.origin, kind: link.kind, id: link.id })
      if (courseId !== this.courseId) return null
      if (!r.ok) {
        this.toast({ kind: 'error', text: r.signedIn ? `GitLab sync failed: ${r.error.slice(0, 160)}` : 'Sign in to GitLab in the window that opened, then sync again.' }, 8000)
        return { ok: false, signedIn: r.signedIn, added: 0, updated: 0, logged: 0, error: r.error }
      }
      const exercises = normalizeExercises(r.data)
      const plan = planGitLab(this.exam.get(), exercises, new Date())
      const concepts = this.course.concepts.filter((c) => !!this.graph.get(c.id))
      const online = plan.online.map((t) => (plan.added.includes(t.id) && t.statement ? { ...t, conceptIds: guessConcepts(`${t.title}\n${t.statement}`, concepts) } : t))
      await this.updatePrep(courseId, (p) => ({ ...p, online, gitlab: { ...link, syncedAt: nowIso() } }))
      const logged = await this.logSynced(plan.results, GL_NOTE, [], plan.started)
      const parts = [plan.added.length ? `${plan.added.length} new` : '', plan.updated ? `${plan.updated} updated` : '', logged ? `${logged} result${logged === 1 ? '' : 's'} logged` : ''].filter(Boolean)
      this.toast({ kind: 'info', text: `GitLab: ${exercises.length} exercise${exercises.length === 1 ? '' : 's'}${parts.length ? `, ${parts.join(', ')}` : ', nothing new'}.` }, 6000)
      if (plan.added.length || plan.updated) void this.mapActiveTasks(true)
      return { ok: true, signedIn: true, added: plan.added.length, updated: plan.updated, logged, error: null }
    } finally {
      this.glSyncing = false
    }
  }

  /** Fetch the code of a synced exercise (synced series on Code Expert, repository or folder on GitLab) and have it checked. */
  async checkSyncedCode(taskId: string): Promise<string | null> {
    const t = onlineTask(this.exam.get(), taskId)
    if (t?.codeExpert) return this.checkSeriesCode(taskId)
    if (t?.notebook) {
      const cells = parseNotebook((await this.backend.readNotebook(t.notebook.path).catch(() => null)) ?? '')
      if (!cells) {
        this.toast({ kind: 'error', text: `Could not read ${t.notebook.path}. Is the notebook still there?` })
        return null
      }
      const name = t.notebook.path.split(/[\\/]/).pop() ?? 'notebook.ipynb'
      return this.submitWork({ materialId: t.id, files: [], text: notebookForCheck(name, cells), help: 'alone', examConditions: t.kind === 'exam', minutes: null })
    }
    const link = this.exam.get().gitlab
    if (!t?.gitlab || !link) return null
    const r = await this.backend.gitlab({ op: 'code', origin: link.origin, projectId: t.gitlab.projectId, path: t.gitlab.path, ref: t.gitlab.ref })
    if (!r.ok) {
      this.toast({ kind: 'error', text: r.signedIn ? `Could not read the code: ${r.error.slice(0, 160)}` : 'Sign in to GitLab in the window that opened, then try again.' }, 8000)
      return null
    }
    const files = (Array.isArray(r.data) ? r.data : [])
      .filter((f): f is { path: string; content: string } => !!f && typeof f.path === 'string' && typeof f.content === 'string')
      .map((f) => {
        // a notebook goes to the check as its cells and outputs, not as JSON
        const cells = /\.ipynb$/i.test(f.path) ? parseNotebook(f.content) : null
        return cells ? { path: f.path, content: notebookText(cells, { outputs: true }) } : f
      })
    if (!files.length) {
      this.toast({ kind: 'error', text: 'No code files found in that repository.' })
      return null
    }
    return this.submitWork({ materialId: t.id, files: [], text: glCode(t, files), help: 'alone', examConditions: false, minutes: null })
  }

  /** Fetch the code the learner submitted for a synced series and have it checked, all tasks at once. */
  async checkSeriesCode(taskId: string): Promise<string | null> {
    const t = onlineTask(this.exam.get(), taskId)
    const projectIds = [...new Set((t?.codeExpert?.tasks ?? []).map((x) => x.projectId).filter((x): x is string => !!x))]
    if (!t || !projectIds.length) {
      this.toast({ kind: 'error', text: 'Nothing submitted on Code Expert for this series yet.' })
      return null
    }
    const r = await this.backend.codeExpert({ op: 'code', projectIds })
    if (!r.ok) {
      this.toast({ kind: 'error', text: r.signedIn ? `Could not read the code: ${r.error.slice(0, 160)}` : 'Sign in to Code Expert in the window that opened, then try again.' }, 8000)
      return null
    }
    const text = seriesCode(t, (r.data ?? {}) as Record<string, CeFile[]>)
    return this.submitWork({ materialId: t.id, files: [], text, help: 'alone', examConditions: false, minutes: null })
  }

  /** Mark a problem set or mock exam as started or done by hand (without a checked solution). */
  async setWorkStatus(materialId: string, status: WorkRecord['status']): Promise<void> {
    await this.updatePrep(this.courseId, (p) => ({ ...p, records: { ...p.records, [materialId]: { status, doneAt: status === 'done' ? nowIso() : null } } }))
  }

  /** Save the learner's solution and have it checked; the result updates the learner model. */
  async submitWork(input: WorkInput): Promise<string | null> {
    const m = this.workMaterial(input.materialId)
    if (!m) return null
    const id = uid('w_')
    const files = input.files.length ? await this.backend.saveWork(this.courseId, id, input.files) : []
    const text = input.text?.trim() || null
    if (input.files.length && !files.length && !text) {
      this.toast({ kind: 'error', text: 'Those files could not be read. Use PDF, PNG, JPG, text or source code files.' })
      return null
    }
    const sub: Submission = {
      id,
      materialId: m.id,
      at: nowIso(),
      files,
      text,
      help: input.help,
      examConditions: m.kind === 'exam' && input.examConditions,
      minutes: input.minutes && input.minutes > 0 ? Math.round(input.minutes) : null,
      status: 'grading',
      error: null,
      score: null,
      summary: null,
      tasks: [],
      strengths: [],
      next: [],
      gradedAt: null,
      applied: false
    }
    await this.updatePrep(this.courseId, (p) => ({ ...p, submissions: [...p.submissions, sub] }))
    void this.gradeWork(sub)
    return id
  }

  /** Check a submission again (after an error, or when the learner disagrees with the grade). */
  async regradeWork(submissionId: string): Promise<void> {
    const sub = this.exam.get().submissions.find((x) => x.id === submissionId)
    if (!sub || this.grading.has(sub.id) || sub.source === 'reported') return
    const next: Submission = { ...sub, status: 'grading', error: null }
    await this.updatePrep(this.courseId, (p) => ({ ...p, submissions: p.submissions.map((x) => (x.id === sub.id ? next : x)) }))
    void this.gradeWork(next)
  }

  async deleteSubmission(submissionId: string): Promise<void> {
    const req = this.grading.get(submissionId)
    if (req) void this.backend.cancel(req)
    this.grading.delete(submissionId)
    await this.updatePrep(this.courseId, (p) => ({ ...p, submissions: p.submissions.filter((x) => x.id !== submissionId) }))
  }

  /** Grade one submission. It finishes even if the learner switches course meanwhile. */
  private async gradeWork(sub: Submission): Promise<void> {
    const courseId = this.courseId
    const course = this.course
    const graph = this.graph
    const materials = this.materials.get()
    const m = this.workMaterial(sub.materialId)
    if (!m) return
    const online = onlineTask(this.exam.get(), m.id)
    const pagesOf = (x: typeof m): { label: string; text: string }[] => (this.script.materialText(x.id)?.pages ?? []).map((text, i) => ({ label: `${x.title}, page ${i + 1}`, text }))
    const sol = solutionFor(m, materials)
    const linked = (c: (typeof course.concepts)[number]): boolean =>
      !!online?.conceptIds.includes(c.id) ||
      c.material === m.id || !!c.exercises?.some((e) => e.material === m.id) || !!c.sources?.some((e) => e.material === m.id) || (!!sol && !!c.exercises?.some((e) => e.material === sol.id))
    const concepts = [...course.concepts.filter(linked), ...course.concepts.filter((c) => !linked(c))].map((c) => ({ id: c.id, title: c.title }))
    const reqId = uid('work_')
    this.grading.set(sub.id, reqId)
    const r = await this.backend.generate({
      id: reqId,
      kind: 'work',
      system: WORK_SYSTEM,
      prompt: buildWorkPrompt({ course, material: m, problem: pagesOf(m), solution: sol ? pagesOf(sol) : [], concepts, fileCount: sub.files.length, text: sub.text, help: sub.help, examConditions: sub.examConditions, minutes: sub.minutes, platform: online?.platform || (online ? 'an online platform' : null), statement: online?.statement ?? null }),
      schema: workSchema,
      effort: 'high',
      timeoutSec: 900,
      files: sub.files.map((f) => workFilePath(courseId, sub.id, f.name)),
      meta: { fake: fakeWorkOutput(m, concepts.slice(0, 3), sub.text) }
    })
    if (this.grading.get(sub.id) !== reqId) return
    this.grading.delete(sub.id)
    if (!r.ok) {
      const error = r.errorKind === 'cancelled' ? 'Stopped.' : r.error ?? 'The check failed.'
      await this.updatePrep(courseId, (p) => ({ ...p, submissions: p.submissions.map((x) => (x.id === sub.id ? { ...x, status: 'error', error } : x)) }))
      if (courseId === this.courseId) this.toast({ kind: 'error', text: `Checking ${m.title} failed: ${error.slice(0, 160)}` }, 7000)
      return
    }
    const grade = normalizeWork(r.data, (id) => !!graph.get(id))
    // a second grade of the same work replaces the first in the list, but its evidence counts once
    const graded: Submission = { ...sub, status: 'graded', error: null, score: grade.score, summary: grade.summary, tasks: grade.tasks, strengths: grade.strengths, next: grade.next, gradedAt: nowIso(), applied: true }
    if (!sub.applied) await this.applyWorkToLearner(courseId, graded, m, grade.notes, (id) => graph.title(id))
    await this.updatePrep(courseId, (p) => ({ ...p, submissions: p.submissions.map((x) => (x.id === sub.id ? graded : x)) }))
    if (courseId === this.courseId && grade.score !== null) this.toast({ kind: 'info', text: `${m.title} checked: ${Math.round(grade.score * 100)}%. The mind model was updated.` }, 6000)
  }

  private async applyWorkToLearner(courseId: string, sub: Submission, m: Material, notes: { conceptId: string; note: string }[], title: (id: string) => string): Promise<void> {
    const now = new Date()
    const desired = this.settings.get().learning.desiredRetention
    if (courseId === this.courseId) {
      const out = applyWork(this.state.get().learner, sub, m, notes, title, now, desired)
      this.updateState((s) => ({ ...s, learner: { ...out.learner, profile: s.learner.profile } }))
      this.addRewards(out.rewards)
      await this.flush()
      return
    }
    const saved = await this.backend.readJson<AppState>(stateName(courseId))
    const st = saved && saved.version === 1 ? { ...freshState(), ...saved } : freshState()
    const out = applyWork(st.learner, sub, m, notes, title, now, desired)
    const pts = out.rewards.reduce((a, e) => a + e.points, 0)
    await this.backend.writeJson(stateName(courseId), {
      ...st,
      updatedAt: nowIso(),
      learner: out.learner,
      rewards: { total: st.rewards.total + pts, events: [...st.rewards.events, ...out.rewards].slice(-600) }
    })
  }

  // ------------------------------------------------------------ persistence
  updateState(fn: (s: AppState) => AppState): void {
    this.state.set((s) => ({ ...fn(s), updatedAt: nowIso() }))
    this.scheduleSave()
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.flush(), 400)
  }

  /** Save the tutor sessions kept running in courses that are not open (when the app quits). */
  async saveParked(): Promise<void> {
    await Promise.all([...this.parkedChats.values()].map((cc) => cc.save().catch(() => {})))
  }

  async flush(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    const st = this.state.get()
    await this.study.save()
    await this.backend.writeJson(stateName(this.courseId), st)
    const profile = JSON.stringify(st.learner.profile)
    if (profile !== this.savedProfile) {
      this.savedProfile = profile
      await this.backend.writeJson('profile', st.learner.profile)
    }
  }

  async saveSettings(patch: DeepPartial<Settings>): Promise<void> {
    this.settings.set(await this.backend.setSettings(patch))
  }

  /** Let the learner pick the built-in course's lecture notes (desktop app only), then read them. */
  async chooseScript(): Promise<boolean> {
    const path = await this.backend.chooseScript()
    if (!path) return false
    this.settings.set(await this.backend.getSettings())
    if (!BUILTIN_COURSES.some((c) => c.id === this.courseId)) return true
    this.materials.set((xs) => this.builtinScript(xs.map((m) => (m.id === 'script' ? { ...m, numPages: 0, status: 'queued' as const } : m))))
    this.script.forget('script')
    await this.saveMaterials()
    void this.processQueue()
    return true
  }

  /** Read the built-in script again (after the PDF changed). */
  async reindexScript(): Promise<void> {
    this.patchMaterial('script', { numPages: 0, status: 'queued' })
    this.script.forget('script')
    await this.saveMaterials()
    void this.processQueue()
  }

  // ------------------------------------------------------------ navigation & toasts
  go(route: Route): void {
    this.ui.set((u) => ({ ...u, route }))
  }

  toast(t: Omit<Toast, 'id'>, ms = 4200): void {
    const id = uid('t_')
    this.ui.set((u) => ({ ...u, toasts: [...u.toasts.slice(-2), { ...t, id }] }))
    setTimeout(() => this.ui.set((u) => ({ ...u, toasts: u.toasts.filter((x) => x.id !== id) })), ms)
  }

  peekScript(page: number, label: string | null = null): void {
    this.ui.set((u) => ({ ...u, scriptPeek: { page, label } }))
  }

  // ------------------------------------------------------------ learner model
  concept(id: string): ConceptState {
    return getConcept(this.state.get().learner, id)
  }

  addRewards(events: RewardEvent[]): void {
    if (!events.length) return
    this.updateState((s) => ({
      ...s,
      rewards: { total: s.rewards.total + events.reduce((a, e) => a + e.points, 0), events: [...s.rewards.events, ...events].slice(-600) }
    }))
    const sum = events.reduce((a, e) => a + e.points, 0)
    const sc = this.session.get()
    const cc = this.chat.get()
    if (cc && events.some((e) => e.sessionId === cc.cards.s.id)) cc.cards.addPoints(sum)
    else if (sc) sc.addPoints(sum)
    for (const e of events) this.toast({ kind: ['proficient', 'mastered', 'plan_done'].includes(e.kind) ? 'milestone' : 'reward', text: e.reason, points: e.points })
  }

  /** Record one finished card as evidence: mastery, memory, staircase, misconceptions, calibration, rewards. */
  recordCard(session: Session, card: Card, response: CardResponse, target: PracticeTarget | null, selectedMisconceptions: string[] = []): void {
    const it = card.interaction
    const kind = EVIDENCE_KIND[card.kind]
    const now = new Date()
    if (!it || it.type === 'continue' || !kind) return
    const known = it.conceptIds.filter((c) => this.graph.get(c))
    const primary = target?.conceptId ?? (session.goalConceptId && known.includes(session.goalConceptId) ? session.goalConceptId : known[0])
    const concepts = [...new Set([primary, ...known])].filter(Boolean) as string[]
    const graded = response.score !== null
    const rewards: RewardEvent[] = []
    const desired = this.settings.get().learning.desiredRetention
    const before = primary ? this.concept(primary) : null

    this.updateState((s) => {
      const conceptsMap = { ...s.learner.concepts }
      for (const cid of concepts) {
        let cs = conceptsMap[cid] ?? getConcept(s.learner, cid)
        if (graded || response.verdict === 'dontknow') {
          const input: EvidenceInput = {
            sessionId: session.id,
            kind,
            conceptId: cid,
            score: response.score ?? 0,
            hints: response.hintsUsed,
            attempts: response.attempts,
            revealed: response.revealed,
            confidence: response.confidence,
            level: it.level ?? target?.level ?? null,
            cue: it.cue ?? target?.cue ?? null,
            summary: truncate(it.prompt, 160),
            primary: cid === primary,
            weightScale: cid === primary ? 1 : 0.6
          }
          const out = applyEvidence(cs, input, now, desired)
          cs = out.state
          const title = this.graph.title(cid)
          for (const m of out.milestones) if (m === 'proficient' || m === 'mastered') rewards.push(milestoneReward(m, title, { conceptId: cid, sessionId: session.id, now }))
          if (cid === primary && (kind === 'practice' || kind === 'review') && graded) {
            const lvl = it.level ?? target?.level ?? cs.level
            const eff = out.evidence.score
            const st = updateLevel(cs, lvl, eff)
            cs = st.state
            if (st.change === 'up') rewards.push(milestoneReward('level_up', title, { conceptId: cid, sessionId: session.id, now }, cs.level))
          }
        }
        if (cid === primary) for (const m of selectedMisconceptions) cs = recordMisconception(cs, m, 'active', now)
        conceptsMap[cid] = cs
      }
      const calibration =
        graded && response.confidence && primary
          ? [...s.calibration, { at: now.toISOString(), confidence: response.confidence, correct: (response.score ?? 0) >= 0.8 ? 1 : 0, conceptId: primary }].slice(-1500)
          : s.calibration
      return { ...s, learner: { ...s.learner, concepts: conceptsMap }, calibration }
    })

    rewards.unshift(
      ...rewardsForResponse({
        cardKind: card.kind,
        response,
        conceptId: primary ?? null,
        conceptTitle: primary ? this.graph.title(primary) : 'this topic',
        level: it.level ?? target?.level ?? null,
        sessionId: session.id,
        now,
        before
      })
    )
    this.addRewards(rewards)
  }

  applyModelUpdate(update: ModelUpdate | null): void {
    if (!update) return
    const now = new Date()
    this.updateState((s) => {
      const concepts = { ...s.learner.concepts }
      for (const n of update.notes) {
        const cs = concepts[n.conceptId] ?? getConcept(s.learner, n.conceptId)
        concepts[n.conceptId] = { ...cs, tutorNote: n.note, tutorNoteAt: now.toISOString() }
      }
      for (const m of update.misconceptions) {
        const cs = concepts[m.conceptId] ?? getConcept(s.learner, m.conceptId)
        concepts[m.conceptId] = recordMisconception(cs, m.text, m.status, now)
      }
      let profile = s.learner.profile
      for (const p of update.profile) {
        const low = p.toLowerCase()
        if (!profile.some((x) => x.text.toLowerCase() === low)) profile = [...profile, { id: uid('pf_'), text: p, source: 'tutor' as const, at: now.toISOString() }].slice(-20)
      }
      return { ...s, learner: { ...s.learner, concepts, profile } }
    })
  }

  recordFreeMisconceptions(conceptId: string | null, texts: string[]): void {
    if (!conceptId || !texts.length) return
    const now = new Date()
    this.updateState((s) => {
      let cs = s.learner.concepts[conceptId] ?? getConcept(s.learner, conceptId)
      for (const t of texts) cs = recordMisconception(cs, t, 'active', now)
      return { ...s, learner: { ...s.learner, concepts: { ...s.learner.concepts, [conceptId]: cs } } }
    })
  }

  setUserNote(conceptId: string, note: string): void {
    this.updateState((s) => {
      const cs = s.learner.concepts[conceptId] ?? getConcept(s.learner, conceptId)
      return { ...s, learner: { ...s.learner, concepts: { ...s.learner.concepts, [conceptId]: { ...cs, userNote: note.trim() || null } } } }
    })
  }

  setMisconceptionStatus(conceptId: string, id: string, status: 'active' | 'resolved' | 'deleted'): void {
    this.updateState((s) => {
      const cs = s.learner.concepts[conceptId]
      if (!cs) return s
      const list =
        status === 'deleted'
          ? cs.misconceptions.filter((m) => m.id !== id)
          : cs.misconceptions.map((m) => (m.id === id ? { ...m, status, resolvedAt: status === 'resolved' ? nowIso() : null } : m))
      return { ...s, learner: { ...s.learner, concepts: { ...s.learner.concepts, [conceptId]: { ...cs, misconceptions: list } } } }
    })
  }

  setProfile(texts: { id?: string; text: string; source?: 'seed' | 'tutor' | 'user' }[]): void {
    this.updateState((s) => ({
      ...s,
      learner: {
        ...s.learner,
        profile: texts.filter((t) => t.text.trim()).map((t) => ({ id: t.id ?? uid('pf_'), text: t.text.trim(), source: t.source ?? 'user', at: nowIso() }))
      }
    }))
  }

  // ------------------------------------------------------------ sessions
  private newSession(type: Session['type'], goal: string | null, scope: string[], queue: PracticeTarget[], itemsGoal: number): Session {
    return {
      id: uid('s_'),
      type,
      goalConceptId: goal,
      scope,
      startedAt: nowIso(),
      endedAt: null,
      phase: type === 'learn' ? 'probe' : type,
      steps: [],
      plan: null,
      currentNodeId: null,
      queue,
      itemsGoal,
      chat: [],
      pointsEarned: 0,
      summary: null
    }
  }

  private async begin(s: Session): Promise<void> {
    await this.leaveCurrent()
    const sc = new SessionController(this, s)
    this.session.set(sc)
    this.updateState((st) => ({ ...st, activeSessionId: s.id }))
    this.go({ name: 'session' })
    await sc.save()
    void sc.start()
  }

  private get agentMode(): boolean {
    return this.settings.get().learning.tutorMode !== 'guided'
  }

  startLearn(conceptId: string): Promise<void> {
    if (this.agentMode) return this.startChat('learn', conceptId, [conceptId])
    return this.begin(this.newSession('learn', conceptId, [conceptId], [], 0))
  }

  startPractice(scope: string[]): Promise<void> {
    if (this.agentMode) return this.startChat('practice', null, scope)
    const n = this.settings.get().learning.practiceItems
    return this.begin(this.newSession('practice', null, scope, [], n))
  }

  startReview(): Promise<void> {
    if (this.agentMode) return this.startChat('review', null, [])
    return this.begin(this.newSession('review', null, [], [], 10))
  }

  // ------------------------------------------------------------ tutor chats (agent)
  private chatTitle(mode: AgentMode, goal: string | null, scope: string[]): string {
    if (mode === 'learn' && goal) return this.graph.title(goal)
    if (mode === 'practice') return scope.length === 1 ? `Practice: ${this.graph.title(scope[0])}` : 'Mixed practice'
    if (mode === 'review') return 'Spaced review'
    return 'Open chat'
  }

  /**
   * Start a new agent session. The cards it creates appear on the session screen (phases, plan
   * review, side panel); `opening` is the learner's first message (open chats), otherwise the app
   * briefs the agent.
   */
  async startChat(mode: AgentMode, goal: string | null, scope: string[], opening?: string): Promise<void> {
    const rec = newChatRecord(mode, goal, scope, opening ? opening.slice(0, 60) : this.chatTitle(mode, goal, scope))
    const session = chatSession(rec)
    if (mode === 'practice' || mode === 'review') {
      const now = new Date()
      const learner = this.state.get().learner
      const queue = mode === 'practice' ? practiceQueue(this.graph, learner, scope, this.settings.get().learning.practiceItems, now) : reviewQueue(this.graph, learner, now, this.reviewLimit(now))
      if (!queue.length) {
        this.toast({ kind: 'info', text: mode === 'review' ? 'Nothing is due for review right now.' : 'Nothing to practice yet: learn a concept first.' })
        return
      }
      session.queue = queue
      session.itemsGoal = queue.length
    }
    await this.leaveCurrent()
    const cc = new ChatController(this, rec, session)
    this.chat.set(cc)
    this.session.set(cc.cards)
    this.updateState((st) => ({ ...st, activeSessionId: session.id }))
    this.go({ name: 'session' })
    await cc.save()
    if (opening) await cc.send(opening)
    else
      await cc.begin(
        mode === 'learn'
          ? `Start the learning session for "${this.chatTitle(mode, goal, scope)}": probe first.`
          : mode === 'practice'
            ? `Start the practice session with item 1 of ${session.queue.length}.`
            : mode === 'review'
              ? `Start the spaced review with item 1 of ${session.queue.length}.`
              : 'Greet the learner in one sentence and ask what they want to work on.'
      )
  }

  /** Pause the session on screen and stop its agent, if any. */
  private async leaveCurrent(): Promise<void> {
    const cc = this.chat.get()
    const sc = this.session.get()
    if (cc) await cc.stop()
    else if (sc) await sc.pause()
    this.chat.set(null)
  }

  async openChat(id: string): Promise<void> {
    if (this.chat.get()?.chat.id === id) return this.go({ name: 'session' })
    const rec = await this.backend.readJson<ChatRecord>(`chats/${id}`)
    if (!rec || rec.version !== 1) {
      this.toast({ kind: 'error', text: 'That chat could not be opened.' })
      return
    }
    await this.leaveCurrent()
    const s = await this.backend.readJson<Session>(`sessions/${rec.sessionId}`)
    const cc = new ChatController(this, rec, s)
    this.chat.set(cc)
    this.session.set(cc.cards)
    if (cc.cards.s.phase !== 'done') this.updateState((st) => ({ ...st, activeSessionId: cc.cards.s.id }))
    this.go({ name: 'session' })
  }

  /** Stop the running agent (the chat stays and resumes on the next message). */
  async closeChatAgent(): Promise<void> {
    const cc = this.chat.get()
    if (cc) await cc.stop()
  }

  async touchChatIndex(c: ChatRecord): Promise<void> {
    // a late save from a chat of another course (after a course switch) must not land in this course's list
    if (this.chat.get()?.chat.id !== c.id && !this.chats.get().some((x) => x.id === c.id)) return
    const entry: ChatIndexEntry = { id: c.id, title: c.title, mode: c.mode, goalConceptId: c.goalConceptId, updatedAt: c.updatedAt }
    const list = [entry, ...this.chats.get().filter((x) => x.id !== c.id)].slice(0, 100)
    this.chats.set(list)
    this.recentChats.set((xs) => sortRecent([{ ...entry, courseId: this.courseId }, ...xs.filter((x) => x.id !== c.id)]))
    await this.backend.writeJson(chatsName(this.courseId), list)
  }

  async finishSession(s: Session, summary: SessionSummary): Promise<void> {
    this.updateState((st) => ({
      ...st,
      sessions: [...st.sessions.filter((x) => x.id !== summary.id), summary].slice(-300),
      activeSessionId: st.activeSessionId === s.id ? null : st.activeSessionId
    }))
    await this.flush()
  }

  closeSession(): void {
    void this.leaveCurrent()
    this.session.set(null)
    this.updateState((st) => ({ ...st, activeSessionId: null }))
    this.go({ name: 'course' })
  }

  async resetAll(): Promise<void> {
    await this.leaveCurrent()
    this.session.set(null)
    this.state.set({ ...freshState(), learner: { profile: this.state.get().learner.profile, concepts: {} } })
    await this.flush()
  }

  exportData(): string {
    return JSON.stringify({ exportedAt: nowIso(), state: this.state.get() }, null, 1)
  }

  importData(json: string): boolean {
    try {
      const d = JSON.parse(json) as { state?: AppState }
      if (!d.state || d.state.version !== 1) return false
      this.state.set(d.state)
      void this.flush()
      return true
    } catch {
      return false
    }
  }
}

let instance: AppController | null = null

export function createApp(backend: Backend): AppController {
  instance = new AppController(backend)
  return instance
}

export function useApp(): AppController {
  if (!instance) throw new Error('app not created')
  return instance
}
