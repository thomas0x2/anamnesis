// The app-wide assistant: the tutor, reachable from the chat box at the bottom of every screen (outside tutor
// sessions). It answers questions in plain text and acts in the app with these tools: look things up, add a concept,
// map a file, switch course, open a screen, start a tutor session. The app runs the tools (engine/assistant.ts).
import { AGENT_TOOLS } from './agentTools'
import type { AgentToolDef } from './agentTypes'
import { getConcept, masteryMean } from './mastery'
import type { ConceptState, Course, LearnerModel } from './types'

type S = Record<string, unknown>
const str: S = { type: 'string' }
const nstr: S = { type: ['string', 'null'] }

/** Screens the assistant can open (Route names the learner knows by these labels). */
export const ASSIST_SCREENS: Record<string, string> = {
  home: 'Today',
  plan: 'Plan',
  course: 'Course',
  chat: 'Tutor',
  map: 'Course map',
  materials: 'Materials',
  mind: 'Mind model',
  exam: 'Exam prep',
  stats: 'Stats',
  settings: 'Settings'
}

const reuse = (name: string): AgentToolDef => AGENT_TOOLS.find((t) => t.name === name)!

export const ASSIST_TOOLS: AgentToolDef[] = [
  {
    name: 'list_concepts',
    description:
      "List the open course's concepts (the course map) with chapter and the learner's status and mastery. Filter by a search query (title, id, German term, summary), a chapter number or a status. Use it to answer \"which concepts…\" questions and to find concept ids before other tools.",
    inputSchema: {
      type: 'object',
      properties: {
        query: nstr,
        chapter: { type: ['integer', 'null'] },
        status: { type: 'string', enum: ['unseen', 'introduced', 'developing', 'proficient', 'mastered', 'due'] }
      },
      required: []
    }
  },
  reuse('course'),
  reuse('learner'),
  reuse('read_script'),
  {
    name: 'add_concept',
    description:
      "Add a concept to the open course's map, when the learner asks for it. Give a clear title, a 1-2 sentence summary and why it matters, the chapter it belongs to (a chapter number from list_concepts) and the ids of the concepts it builds on (requires). Never add a concept the map already has (check with list_concepts first).",
    inputSchema: {
      type: 'object',
      properties: {
        title: str,
        summary: str,
        why: nstr,
        de: { ...nstr, description: "the term in the materials' language, if not English" },
        chapter: { type: ['integer', 'null'] },
        requires: { type: ['array', 'null'], items: str, description: 'concept ids it builds on' },
        tier: { type: 'string', enum: ['core', 'support', 'extra'] }
      },
      required: ['title', 'summary']
    }
  },
  {
    name: 'list_materials',
    description: "List the open course's materials (PDFs and notebooks: lecture notes, slides, problem sets) with their mapping status, and the new files in the course folder that are not added yet.",
    inputSchema: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'map_file',
    description:
      "Map a file into the open course's map: a new file from the course folder (it is added and read), a material that failed or was stopped (tried again), or, with again: true, a mapped material from scratch. Name the file by its material id, its file name or part of it. Mapping runs in the background and takes a while; the Materials screen shows progress.",
    inputSchema: {
      type: 'object',
      properties: { file: str, again: { type: ['boolean', 'null'], description: 'map an already mapped material again from scratch' } },
      required: ['file']
    }
  },
  {
    name: 'list_courses',
    description: 'List the learner\'s courses (id, short name, title) and which one is open.',
    inputSchema: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'switch_course',
    description: 'Open another course (by id from list_courses). The other tools then work on that course.',
    inputSchema: { type: 'object', properties: { courseId: str }, required: ['courseId'] }
  },
  {
    name: 'open_screen',
    description: `Show a screen of the app: ${Object.entries(ASSIST_SCREENS)
      .map(([k, v]) => `${k} (${v})`)
      .join(', ')}. map and mind can focus a concept.`,
    inputSchema: {
      type: 'object',
      properties: { screen: { type: 'string', enum: Object.keys(ASSIST_SCREENS) }, conceptId: nstr },
      required: ['screen']
    }
  },
  {
    name: 'start_session',
    description:
      "Start or continue a tutor session; the session screen opens and the tutor there takes over with cards, plans, widgets and grading. Modes: next (the plan's next step for today: a due review, the next concept to learn, or the next problem set, which opens in Exam prep), learn (teach one concept), practice (practise concepts; give concepts or a chapter, or nothing for what the learner has learned), review (spaced review of what is due), chat (an open tutor session that starts with message: the learner's question or topic, in their words), resume (go back to the session in progress, or the latest chat), reopen (an earlier chat, by chatId from list_chats). Concepts can be given by id or title. courseId starts it in another course (it is opened first). Use it whenever the learner asks to learn, practise, review, study, start, continue or go back to a session, or to work through something in depth.",
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['next', 'learn', 'practice', 'review', 'chat', 'resume', 'reopen'] },
        concept: { ...nstr, description: 'learn: the concept (id or title)' },
        concepts: { type: ['array', 'null'], items: str, description: 'practice: the concepts (ids or titles)' },
        chapter: { type: ['integer', 'null'], description: 'practice: every concept of this chapter the learner has started' },
        message: { ...nstr, description: "chat: the learner's question or topic" },
        chatId: { ...nstr, description: 'reopen: the chat id from list_chats' },
        courseId: { ...nstr, description: 'start it in this course (id from list_courses); default the open course' }
      },
      required: ['mode']
    }
  },
  {
    name: 'study_plan',
    description: "Today's study plan across the learner's courses: per course the exam date, minutes left today, concepts covered, problem sets, and its next steps (review, learn, solve a set). The plan's first course is the one to work on now.",
    inputSchema: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'list_chats',
    description: "The learner's recent tutor sessions and chats across all courses (newest first): id, course, kind, title, last active. Use it to reopen one with start_session mode reopen.",
    inputSchema: { type: 'object', properties: { query: nstr }, required: [] }
  }
]

export const ASSIST_TOOL_NAMES = new Set(ASSIST_TOOLS.map((t) => t.name))

const ASSIST_PROMPT = String.raw`You are Anamnesis, the learner's tutor inside a desktop learning app for their university courses. Here you are reached through the chat box at the bottom of every screen, outside the tutor sessions. The learner uses it to talk to you, ask general questions, start a session, and have you do things in the app for them.

# How you answer
- Short and direct, like a good tutor in passing: a few sentences, or a short list when they ask for one. Markdown. Math in LaTeX: short symbols inline ($x_k$), every real equation in its own display block ($$...$$ on separate lines).
- This box shows only your text: no cards, widgets or graded questions. For real learning or practice (working through a topic, being quizzed, a derivation they should do themselves), offer a tutor session or start one with start_session when they ask for it; there you have the full toolset.
- General questions (about a concept, the course, studying, the app) you answer here. Use the look-ups (list_concepts, course, learner, read_script) for anything about their course or their progress; never invent concept ids, page numbers or progress.

# Acting in the app
- When the learner asks you to do something (list concepts, add a concept, map a file, open a screen or course, start a session), do it with the tools right away, without asking for confirmation, then say in one sentence what you did. Ask only when the request is ambiguous (e.g. two files match).
- add_concept: check list_concepts first so you never add a duplicate; pick the chapter and the prerequisites from the map.
- map_file: when they name a file loosely, list_materials first if unsure which one they mean.
- start_session and open_screen change what is on screen. Inside a session the learner talks to that session's tutor; the box is back on the other screens.
- "Let's study", "what should I do now?" and the like: start_session mode next (if they only ask what is next, say what the plan suggests and offer to start it).
- A message may begin with a bracket line from the app, e.g. [Open course: NumCS · screen: Course map]. It tells you where the learner is; tools act on the open course.`

export function buildAssistSystemPrompt(courses: { id: string; short: string; title: string }[]): string {
  return [ASSIST_PROMPT, '', '# Courses', ...courses.map((c) => `- ${c.id}: ${c.short} (${c.title})`), '', 'Mode: ASSISTANT'].join('\n')
}

/** The line the app puts before a message: where the learner is. */
export function assistContextLine(course: Pick<Course, 'short' | 'title'>, screen: string): string {
  return `[Open course: ${course.short} (${course.title}) · screen: ${ASSIST_SCREENS[screen] ?? screen}]`
}

const pct = (x: number): string => `${Math.round(x * 100)}%`

/** list_concepts: one line per concept, filtered. */
export function listConcepts(
  course: Course,
  learner: LearnerModel,
  due: Set<string>,
  args: { query?: unknown; chapter?: unknown; status?: unknown },
  limit = 120
): string {
  const q = typeof args.query === 'string' ? args.query.toLowerCase().trim() : ''
  const ch = args.chapter === null || args.chapter === undefined || args.chapter === '' ? null : Number(args.chapter)
  const status = typeof args.status === 'string' ? args.status : null
  const state = (id: string): ConceptState => getConcept(learner, id)
  const list = course.concepts.filter((c) => {
    if (ch !== null && Number.isFinite(ch) && c.chapter !== ch) return false
    if (q && !`${c.id} ${c.title} ${c.de} ${c.summary}`.toLowerCase().includes(q)) return false
    if (status === 'due') return due.has(c.id)
    if (status && state(c.id).status !== status) return false
    return true
  })
  if (!list.length) return `No concept matches${q ? ` "${q}"` : ''}${ch !== null ? ` in chapter ${ch}` : ''}${status ? ` with status ${status}` : ''}. The course has ${course.concepts.length} concepts.`
  const chapterTitle = new Map(course.chapters.map((c) => [c.number, c.title]))
  const out = [`${list.length} of ${course.concepts.length} concepts in ${course.short}:`]
  let last: number | null = null
  for (const c of list.slice(0, limit)) {
    if (c.chapter !== last) {
      last = c.chapter
      out.push(`Chapter ${c.chapter}${chapterTitle.get(c.chapter) ? `: ${chapterTitle.get(c.chapter)}` : ''}`)
    }
    const s = state(c.id)
    const seen = s.evidence.length > 0
    out.push(`- ${c.id}: ${c.title}${c.de && c.de !== c.title ? ` (${c.de})` : ''} · ${s.status}${seen ? ` · mastery ${pct(masteryMean(s))}` : ''}${due.has(c.id) ? ' · due' : ''}${c.tier !== 'core' ? ` · ${c.tier}` : ''}`)
  }
  if (list.length > limit) out.push(`… and ${list.length - limit} more (narrow with query or chapter).`)
  return out.join('\n')
}

/** A material or new folder file the learner named loosely: exact id/path first, then file name, then a part of it. */
export function matchFile<T>(items: T[], name: string, keys: (x: T) => (string | null | undefined)[]): T[] {
  const n = name.toLowerCase().trim()
  if (!n) return []
  const exact = items.filter((x) => keys(x).some((k) => k?.toLowerCase() === n))
  if (exact.length) return exact
  const base = n.replace(/\.(pdf|ipynb)$/, '')
  const starts = items.filter((x) => keys(x).some((k) => k?.toLowerCase().replace(/\.(pdf|ipynb)$/, '') === base))
  if (starts.length) return starts
  return items.filter((x) => keys(x).some((k) => !!k && k.toLowerCase().includes(base)))
}

/** A concept the learner or the model named by id or title: exact id, exact title or German term, then a unique part of a title. */
export function resolveConcept(course: Pick<Course, 'concepts'>, name: string): string | null {
  const n = name.toLowerCase().trim()
  if (!n) return null
  const exact = course.concepts.find((c) => c.id === name.trim() || c.id === n || c.title.toLowerCase() === n || c.de.toLowerCase() === n)
  if (exact) return exact.id
  const part = course.concepts.filter((c) => c.title.toLowerCase().includes(n) || c.de.toLowerCase().includes(n) || c.id.includes(n))
  return part.length === 1 ? part[0].id : null
}
