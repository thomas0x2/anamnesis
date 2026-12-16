// The app-wide assistant behind the chat box at the bottom of every screen: the tutor as an agent with app tools
// (look-ups, add a concept, map a file, switch course, open a screen, start a tutor session) instead of the card
// tools. One conversation for the whole app, kept until the learner starts a new one; it resumes after a restart.
import { ASSIST_SCREENS, ASSIST_TOOLS, assistContextLine, buildAssistSystemPrompt, listConcepts, matchFile, resolveConcept } from '@shared/assistantTools'
import { getConcept } from '@shared/mastery'
import { firstCourse, studyPlan, type PlanStep, type StudyPlan } from '@shared/scheduler'
import { normalizeBreakSettings } from '@shared/studyTime'
import type { AgentEvent, AgentToolResult } from '@shared/agentTypes'
import { dueConcepts } from '@shared/selection'
import type { FolderFile, Material } from '@shared/types'
import { nowIso, truncate, uid } from '@shared/util'
import type { AppController, Route } from './app'
import { lookupCourse, lookupLearner, lookupScript } from './lookups'
import { createStore, type Store } from './store'

export type AssistItem =
  | { id: string; kind: 'user'; text: string; at: string }
  | { id: string; kind: 'assistant'; text: string; at: string }
  | { id: string; kind: 'tool'; name: string; toolUseId: string | null; callId: string | null; args: Record<string, unknown> | null; status: 'running' | 'done' | 'error'; result: string | null; at: string }
  | { id: string; kind: 'note'; text: string; at: string; detail?: string }

export type AssistToolItem = Extract<AssistItem, { kind: 'tool' }>

export interface AssistRecord {
  version: 1
  id: string
  cliSessionId: string
  cliStarted: boolean
  items: AssistItem[]
  updatedAt: string
}

export interface AssistView {
  rec: AssistRecord
  agent: 'off' | 'starting' | 'thinking' | 'writing' | 'idle'
  error: string | null
  /** the conversation panel above the box is open */
  open: boolean
}

const FILE = 'assistant'

function fresh(): AssistRecord {
  return { version: 1, id: uid('as_'), cliSessionId: crypto.randomUUID(), cliStarted: false, items: [], updatedAt: nowIso() }
}

export class AssistantController {
  readonly view: Store<AssistView>
  private running = false
  private run = ''
  private loaded: Promise<void>
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private lastContext = ''

  constructor(private app: AppController) {
    this.view = createStore<AssistView>({ rec: fresh(), agent: 'off', error: null, open: false })
    this.loaded = this.load()
  }

  private async load(): Promise<void> {
    const rec = await this.app.backend.readJson<AssistRecord>(FILE).catch(() => null)
    if (rec?.version === 1 && Array.isArray(rec.items)) {
      // tool calls that were running when the app closed are over
      const items = rec.items.map((it) => (it.kind === 'tool' && it.status === 'running' ? { ...it, status: 'error' as const, result: 'interrupted' } : it))
      this.view.set((v) => ({ ...v, rec: { ...rec, items } }))
    }
  }

  get rec(): AssistRecord {
    return this.view.get().rec
  }

  private get chatId(): string {
    return `assist_${this.rec.id}`
  }

  setOpen(open: boolean): void {
    this.view.set((v) => ({ ...v, open }))
  }

  // ------------------------------------------------------------ persistence
  private patch(fn: (r: AssistRecord) => AssistRecord): void {
    this.view.set((v) => ({ ...v, rec: { ...fn(v.rec), updatedAt: nowIso() } }))
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.save(), 400)
  }

  async save(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    const rec = this.rec
    // keep the file small: the agent has the whole conversation in its own session anyway
    await this.app.backend.writeJson(FILE, { ...rec, items: rec.items.slice(-200) })
  }

  private add(item: AssistItem): void {
    this.patch((r) => ({ ...r, items: [...r.items, item] }))
  }

  private updateItem(id: string, fn: (it: AssistItem) => AssistItem): void {
    this.patch((r) => ({ ...r, items: r.items.map((it) => (it.id === id ? fn(it) : it)) }))
  }

  // ------------------------------------------------------------ agent
  get busy(): boolean {
    const a = this.view.get().agent
    return a === 'starting' || a === 'thinking' || a === 'writing'
  }

  private async ensureAgent(): Promise<boolean> {
    if (this.running) return true
    this.view.set((v) => ({ ...v, agent: 'starting', error: null }))
    const rec = this.rec
    const r = await this.app.backend.agentStart(
      {
        chatId: this.chatId,
        system: buildAssistSystemPrompt(this.app.courses.get()),
        tools: ASSIST_TOOLS,
        resume: rec.cliStarted ? rec.cliSessionId : null,
        sessionId: rec.cliSessionId
      },
      (e) => this.onEvent(e)
    )
    if (!r.ok) {
      this.view.set((v) => ({ ...v, agent: 'off', error: r.error ?? 'The tutor could not start.' }))
      return false
    }
    this.running = true
    this.run = uid('r')
    if (!rec.cliStarted) this.patch((x) => ({ ...x, cliStarted: true }))
    return true
  }

  /** The learner writes in the box. */
  async send(text: string): Promise<void> {
    const t = text.trim()
    if (!t) return
    await this.loaded
    this.setOpen(true)
    this.add({ id: uid('u_'), kind: 'user', text: t, at: nowIso() })
    const ctx = assistContextLine(this.app.course, this.app.ui.get().route.name)
    const msg = ctx !== this.lastContext ? `${ctx}\n${t}` : t
    this.lastContext = ctx
    if (!(await this.ensureAgent())) return
    this.view.set((v) => ({ ...v, agent: 'thinking' }))
    let ok = await this.app.backend.agentSend(this.chatId, msg)
    if (!ok) {
      this.running = false
      ok = (await this.ensureAgent()) && (await this.app.backend.agentSend(this.chatId, msg))
    }
    if (!ok) this.view.set((v) => ({ ...v, agent: 'off', error: 'The message did not reach the tutor. Try again.' }))
  }

  /** Throw the conversation away and start a new one. */
  async reset(): Promise<void> {
    await this.loaded
    await this.stop()
    this.lastContext = ''
    this.view.set((v) => ({ ...v, rec: fresh(), error: null }))
    await this.save()
  }

  async stop(): Promise<void> {
    if (this.running) await this.app.backend.agentStop(this.chatId).catch(() => {})
    this.running = false
    this.view.set((v) => ({ ...v, agent: 'off' }))
  }

  private onEvent(e: AgentEvent): void {
    if (e.chatId !== this.chatId) return
    switch (e.type) {
      case 'status':
        if (e.status === 'thinking' || e.status === 'writing') this.view.set((v) => ({ ...v, agent: e.status as 'thinking' | 'writing' }))
        else if (e.status === 'idle') this.view.set((v) => ({ ...v, agent: 'idle' }))
        return
      case 'text': {
        const id = `a_${this.run}_${e.blockId}`
        if (!this.rec.items.some((it) => it.id === id)) this.add({ id, kind: 'assistant', text: e.delta, at: nowIso() })
        else this.updateItem(id, (it) => (it.kind === 'assistant' ? { ...it, text: it.text + e.delta } : it))
        return
      }
      case 'tool_input':
        if (!this.rec.items.some((it) => it.kind === 'tool' && it.toolUseId === e.toolUseId))
          this.add({ id: uid('tl_'), kind: 'tool', name: e.name, toolUseId: e.toolUseId, callId: null, args: null, status: 'running', result: null, at: nowIso() })
        return
      case 'tool_call':
        void this.runTool(e.callId, e.name, e.args)
        return
      case 'tool_cancel':
        return
      case 'turn_end':
        if (!e.ok) this.add({ id: uid('n_'), kind: 'note', text: e.error || 'The tutor stopped with an error.', at: nowIso(), ...(e.errorDetail ? { detail: e.errorDetail } : {}) })
        this.view.set((v) => ({ ...v, agent: 'idle' }))
        return
      case 'exit':
        this.running = false
        this.view.set((v) => ({ ...v, agent: 'off', error: e.error ?? v.error }))
        return
    }
  }

  private async runTool(callId: string, name: string, args: Record<string, unknown>): Promise<void> {
    let item = [...this.rec.items].reverse().find((it): it is AssistToolItem => it.kind === 'tool' && it.name === name && !it.callId)
    if (item) this.updateItem(item.id, (it) => ({ ...(it as AssistToolItem), callId, args }))
    else this.add({ id: uid('tl_'), kind: 'tool', name, toolUseId: null, callId, args, status: 'running', result: null, at: nowIso() })
    item = this.rec.items.find((it): it is AssistToolItem => it.kind === 'tool' && it.callId === callId)!
    let result: AgentToolResult
    try {
      result = await this.execute(name, args)
    } catch (e) {
      result = { text: `Tool error: ${String((e as Error)?.message ?? e)}`, isError: true }
    }
    this.updateItem(item.id, (it) => ({ ...(it as AssistToolItem), status: result.isError ? 'error' : 'done', result: truncate(result.text, 600) }))
    await this.app.backend.agentToolResult(this.chatId, callId, result)
  }

  // ------------------------------------------------------------ tools
  async execute(name: string, args: Record<string, unknown>): Promise<AgentToolResult> {
    const app = this.app
    switch (name) {
      case 'list_concepts': {
        const learner = app.state.get().learner
        const due = new Set(dueConcepts(learner, new Date()))
        return { text: listConcepts(app.course, learner, due, args) }
      }
      case 'course':
        return lookupCourse(app, args)
      case 'learner':
        return lookupLearner(app, args)
      case 'read_script':
        return lookupScript(app, args)
      case 'add_concept': {
        const r = await app.addConcept({
          title: String(args.title ?? ''),
          summary: typeof args.summary === 'string' ? args.summary : '',
          why: typeof args.why === 'string' ? args.why : '',
          de: typeof args.de === 'string' ? args.de : '',
          chapter: args.chapter === null || args.chapter === undefined ? null : Number(args.chapter),
          requires: Array.isArray(args.requires) ? args.requires.map(String) : [],
          tier: args.tier === 'support' || args.tier === 'extra' ? args.tier : 'core'
        })
        if ('error' in r) return { text: r.error, isError: true }
        const c = r.concept
        const dropped = Array.isArray(args.requires) ? args.requires.map(String).filter((x) => !c.requires.includes(x)) : []
        return {
          text: `Added ${c.id} "${c.title}" to chapter ${c.chapter} of ${app.course.short}${c.requires.length ? `, building on ${c.requires.join(', ')}` : ''}.${dropped.length ? ` Unknown prerequisite ids left out: ${dropped.join(', ')}.` : ''}`
        }
      }
      case 'list_materials': {
        await app.scanFolder(true).catch(() => 0)
        const ms = app.materials.get()
        const pending = app.pending.get()
        const out = [`Materials of ${app.course.short} (${ms.length}):`]
        for (const m of ms) out.push(`- ${m.id}: ${m.fileName || m.title} (${m.kind}) · ${materialStatus(m)}`)
        if (!ms.length) out.push('- none yet')
        out.push('', pending.length ? `New files in the course folder, not added yet (${pending.length}):` : app.folder.folder ? 'No new files in the course folder.' : 'The course has no folder set (Materials screen).')
        for (const f of pending.slice(0, 40)) out.push(`- ${f.rel || f.name}`)
        return { text: out.join('\n') }
      }
      case 'map_file':
        return this.mapFile(String(args.file ?? ''), args.again === true)
      case 'list_courses': {
        const open = app.courseId
        return { text: app.courses.get().map((c) => `- ${c.id}: ${c.short} (${c.title})${c.id === open ? ' · open' : ''}`).join('\n') || 'No courses.' }
      }
      case 'switch_course': {
        const id = String(args.courseId ?? '')
        const c = app.courses.get().find((x) => x.id === id || x.short.toLowerCase() === id.toLowerCase())
        if (!c) return { text: `No course "${id}". Use list_courses.`, isError: true }
        if (c.id !== app.courseId) await app.switchCourse(c.id)
        return { text: `${c.short} is open now.` }
      }
      case 'open_screen': {
        const screen = String(args.screen ?? '')
        if (!(screen in ASSIST_SCREENS)) return { text: `Unknown screen "${screen}".`, isError: true }
        const conceptId = typeof args.conceptId === 'string' && app.graph.get(args.conceptId) ? args.conceptId : undefined
        app.go((screen === 'map' || screen === 'mind') && conceptId ? ({ name: screen, conceptId } as Route) : ({ name: screen } as Route))
        return { text: `${ASSIST_SCREENS[screen]} is on screen${conceptId ? `, showing ${app.graph.title(conceptId)}` : ''}.` }
      }
      case 'start_session':
        return this.startSession(args)
      case 'study_plan':
        return { text: describePlan(await this.plan(), app.courseId) }
      case 'list_chats': {
        const q = typeof args.query === 'string' ? args.query.toLowerCase().trim() : ''
        const short = new Map(app.courses.get().map((c) => [c.id, c.short]))
        const list = app.recentChats.get().filter((c) => !q || c.title.toLowerCase().includes(q))
        if (!list.length) return { text: q ? `No chat matches "${q}".` : 'No tutor sessions yet.' }
        return { text: list.slice(0, 30).map((c) => `- ${c.id} · ${short.get(c.courseId) ?? c.courseId} · ${c.mode === 'open' ? 'chat' : c.mode} · "${c.title}" · ${c.updatedAt.slice(0, 16).replace('T', ' ')}`).join('\n') }
      }
      default:
        return { text: `Unknown tool ${name}`, isError: true }
    }
  }

  private async mapFile(file: string, again: boolean): Promise<AgentToolResult> {
    const app = this.app
    if (!file.trim()) return { text: 'Name the file (material id or file name).', isError: true }
    const findMaterial = (): Material[] => matchFile(app.materials.get(), file, (m) => [m.id, m.fileName, m.title, m.path])
    const findPending = (): FolderFile[] => matchFile(app.pending.get(), file, (f) => [f.path, f.rel, f.name])
    let ms = findMaterial()
    let ps = ms.length ? [] : findPending()
    if (!ms.length && !ps.length) {
      await app.scanFolder(true).catch(() => 0)
      ms = findMaterial()
      ps = ms.length ? [] : findPending()
    }
    if (ms.length + ps.length > 1)
      return { text: `Several files match "${file}": ${[...ms.map((m) => `${m.id} (${m.fileName})`), ...ps.map((f) => f.rel || f.name)].slice(0, 12).join(', ')}. Ask which one.` }
    if (ps.length) {
      const n = await app.addFiles(ps)
      return n ? { text: `Added ${ps[0].name} to ${app.course.short}; it is read and mapped in the background (Materials shows progress).` } : { text: `${ps[0].name} could not be added (only PDFs and notebooks).`, isError: true }
    }
    const m = ms[0]
    if (!m) return { text: `No material or new file in the course folder matches "${file}". Use list_materials; files outside the course folder can be added on the Materials screen.`, isError: true }
    if (m.status === 'queued' || m.status === 'indexing' || m.status === 'mapping') return { text: `${m.fileName || m.title} is already being mapped (${materialStatus(m)}).` }
    if (m.status === 'error' || m.status === 'skipped') {
      await app.retryMaterial(m.id)
      return { text: `Mapping ${m.fileName || m.title} again from where it stopped.` }
    }
    if (!again) return { text: `${m.fileName || m.title} is already mapped (${materialStatus(m)}). Call map_file with again: true to map it from scratch (what it added is taken out first).` }
    await app.remapMaterial(m.id)
    return { text: `Mapping ${m.fileName || m.title} again from scratch.` }
  }

  /** Today's plan, computed like the Plan screen does. */
  private async plan(): Promise<StudyPlan> {
    const app = this.app
    const [snaps, log] = await Promise.all([app.planSnapshots(), app.readStudyLog()])
    const block = app.study.log.get().block
    const merged = block && log && typeof log === 'object' ? { ...log, block } : log
    const st = app.settings.get()
    return studyPlan(snaps, new Date(), merged, { blockMin: normalizeBreakSettings(st.breaks).blockMin, skipOptional: st.learning.skipOptional !== false })
  }

  private async startSession(args: Record<string, unknown>): Promise<AgentToolResult> {
    const app = this.app
    const mode = String(args.mode ?? '')
    const want = typeof args.courseId === 'string' && args.courseId.trim() ? args.courseId.trim() : null
    if (want) {
      const c = app.courses.get().find((x) => x.id === want || x.short.toLowerCase() === want.toLowerCase())
      if (!c) return { text: `No course "${want}". Use list_courses.`, isError: true }
      if (c.id !== app.courseId) await app.switchCourse(c.id)
    }
    const sessionId = (): string | null => app.session.get()?.view.get().session.id ?? null
    const before = sessionId()
    const started = (): boolean => {
      const now = sessionId()
      return !!now && now !== before
    }
    const where = (): string => app.course.short

    switch (mode) {
      case 'next': {
        const plan = await this.plan()
        const pick = (want ? plan.courses.find((c) => c.id === app.courseId) : null) ?? firstCourse(plan) ?? plan.courses.find((c) => c.steps.some((s) => s.kind !== 'date')) ?? null
        const step: PlanStep | undefined = pick?.steps.find((s) => s.kind !== 'date')
        if (!pick || !step) {
          // no plan step (no exam dates yet): fall back to what the course page offers first
          const due = dueConcepts(app.state.get().learner, new Date()).filter((id) => app.graph.get(id))
          if (due.length) return this.startSession({ mode: 'review' })
          return { text: `The plan has no next step${pick ? ` for ${pick.short}` : ''} (exam dates set on Exam prep make one). Ask what they want to learn, or start learn on a concept.` }
        }
        if (pick.id !== app.courseId) await app.switchCourse(pick.id)
        if (step.kind === 'review') return this.startSession({ mode: 'review' })
        if (step.kind === 'learn' && step.conceptId) return this.startSession({ mode: 'learn', concept: step.conceptId })
        if (step.kind === 'solve' && step.materialId) {
          app.go({ name: 'exam', materialId: step.materialId })
          return { text: `The plan's next step in ${pick.short} is to solve a problem set: ${step.title}. It is open in Exam prep (no tutor session for that; they solve it there).` }
        }
        return { text: `The plan's next step: ${step.title}. ${step.why}` }
      }
      case 'learn': {
        const name = String(args.concept ?? args.conceptId ?? '')
        const id = resolveConcept(app.course, name)
        if (!id) return { text: `No single concept "${name}" in ${where()}. Find it with list_concepts and pass its id.`, isError: true }
        await app.startLearn(id)
        return { text: started() ? `Started a learning session on ${app.graph.title(id)} in ${where()}; the session screen is open.` : 'The session did not start.' }
      }
      case 'practice': {
        const names = Array.isArray(args.concepts) ? args.concepts.map(String) : Array.isArray(args.conceptIds) ? args.conceptIds.map(String) : []
        const ids = names.map((n) => resolveConcept(app.course, n)).filter((x): x is string => !!x)
        const unknown = names.filter((n) => !resolveConcept(app.course, n))
        const ch = args.chapter === null || args.chapter === undefined ? NaN : Number(args.chapter)
        if (Number.isFinite(ch)) {
          const learner = app.state.get().learner
          ids.push(...app.course.concepts.filter((c) => c.chapter === ch && getConcept(learner, c.id).evidence.length > 0).map((c) => c.id))
          if (!ids.length) return { text: `Nothing started in chapter ${ch} of ${where()} yet: learn a concept there first.` }
        }
        const scope = [...new Set(ids)]
        await app.startPractice(scope)
        if (!started()) return { text: 'Nothing to practise yet: the learner has to learn a concept first.' }
        return { text: `Started a practice session${scope.length ? ` on ${scope.map((id) => app.graph.title(id)).join(', ')}` : ''} in ${where()}.${unknown.length ? ` Not found, left out: ${unknown.join(', ')}.` : ''}` }
      }
      case 'review':
        await app.startReview()
        return started() ? { text: `Started the spaced review in ${where()}.` } : { text: `Nothing is due for review in ${where()} right now.` }
      case 'chat': {
        const message = typeof args.message === 'string' && args.message.trim() ? args.message.trim() : null
        if (!message) return { text: 'chat needs the message to start with.', isError: true }
        await app.startChat('open', null, [], message)
        return { text: `Started a tutor session in ${where()} with that message; the session screen is open.` }
      }
      case 'resume': {
        const sc = app.session.get()
        if (sc && sc.view.get().session.phase !== 'done') {
          app.go({ name: 'session' })
          return { text: 'Back in the session in progress.' }
        }
        const last = app.chats.get()[0]
        if (!last) return { text: `No earlier session in ${where()} to go back to.` }
        await app.openChat(last.id)
        return { text: `Reopened "${last.title}".` }
      }
      case 'reopen': {
        const id = String(args.chatId ?? '')
        const c = app.recentChats.get().find((x) => x.id === id)
        if (!c) return { text: `No chat "${id}". Use list_chats.`, isError: true }
        await app.openRecentChat(c.courseId, c.id)
        return { text: `Reopened "${c.title}".` }
      }
      default:
        return { text: `Unknown mode "${mode}".`, isError: true }
    }
  }
}

function materialStatus(m: Material): string {
  switch (m.status) {
    case 'mapped':
      return `mapped${m.added.length ? `, added ${m.added.length} concepts` : ''}`
    case 'mapping':
      return `mapping (${m.chunksDone}/${m.chunksTotal || '?'} parts)`
    case 'indexing':
      return 'reading'
    case 'error':
      return `failed: ${m.error ?? 'unknown error'}`
    default:
      return m.status
  }
}

/** study_plan: today across the courses, the first course first. */
export function describePlan(plan: StudyPlan, openId: string): string {
  const first = firstCourse(plan)
  const out = [`Today: ${Math.round(plan.todayLeft)} of ${Math.round(plan.perDay)} min left across courses (studied ${Math.round(plan.studiedToday)} min).${first ? ` Work on ${first.short} now.` : ''}`]
  for (const c of plan.courses) {
    out.push(
      '',
      `${c.short}${c.id === openId ? ' (open)' : ''}: ${c.examDate ? `exam ${c.examDate.slice(0, 10)} (${c.daysLeft} days)` : 'no exam date'} · ${Math.round(c.todayLeft)} min left today · concepts ${c.concepts.covered}/${c.concepts.total} covered · sets ${c.sets.done}/${c.sets.total} done (${c.sets.ready} ready) · ${c.due} due for review`
    )
    for (const st of c.steps.slice(0, 4)) out.push(`  - ${st.kind}: ${st.title}${st.minutes ? ` (~${Math.round(st.minutes)} min)` : ''}. ${st.why}`)
  }
  return out.join('\n')
}
