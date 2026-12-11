// Course trivia for the "tutor is thinking" card: short, true stories around a course's concepts (the history
// behind a result, the people a theorem is named after, surprising places the ideas are used).
//
// The facts are written by the course-map model from the map alone (concept titles and the map's own one-line
// summaries; never text from the lecture materials), a batch of concepts at a time, and kept in
// courses/<id>/trivia. Concepts the learner has met or is about to meet are covered first; the rest follow while
// the course is open. The card then prefers facts about the concepts of the running session, then about concepts
// the learner has met, then about those up next.
import { LANGUAGES } from './courseMap'
import type { Course } from './types'
import { shuffle } from './util'

export const TRIVIA_KINDS = ['history', 'people', 'application', 'surprise'] as const
export type TriviaKind = (typeof TRIVIA_KINDS)[number]

export interface TriviaItem {
  id: string
  /** the concepts of the course map the fact is about */
  conceptIds: string[]
  kind: TriviaKind
  /** a short hook, shown in bold */
  title: string
  /** one or two sentences; may hold inline math in $…$ */
  text: string
}

export interface TriviaFile {
  version: 1
  items: TriviaItem[]
  /** concepts already sent to the model (a concept without a good story gets none, and is not asked about again) */
  covered: string[]
}

/** concepts per model call */
export const TRIVIA_BATCH = 24
const MAX_ITEMS = 600
const TITLE_MAX = 80
const TEXT_MAX = 360

export function emptyTrivia(): TriviaFile {
  return { version: 1, items: [], covered: [] }
}

export const TRIVIA_SYSTEM = String.raw`You write short trivia for the waiting screen of a university learning app. While the tutor prepares the next step, the learner sees one fact about the course they study. Good trivia makes the subject feel alive: the history of a result, the people behind a theorem or method and what they were like, why something carries its name, surprising places the idea is used today (engineering, science, technology, everyday life), a famous failure or anecdote, a counterintuitive consequence.

You get the course and a list of its concepts (id, chapter, title, a one-line summary). Write up to one fact per concept, only where you know a genuinely interesting and accurate one; skip the others. Several concepts may share one fact.

- True and well established only. No invented quotes, dates, numbers or anecdotes; leave out details you are unsure of. Prefer a vaguer true sentence over a precise doubtful one.
- Do not teach the concept or quiz the learner: the fact is a short break from studying, not a lesson. No exam tips, no study advice.
- title: a short hook of 2 to 7 words, without a final period (e.g. "A theorem from a prize essay", "Why your phone needs the FFT").
- text: one or two sentences, at most about 45 words, in English, plain and friendly. Inline math only when it truly helps, in $…$.
- No "Did you know", no exclamation marks, no emojis.
- kind: history (how and when it came about), people (the person or people behind it), application (where it is used), surprise (a counterintuitive fact or anecdote).
- conceptIds: one to three ids from the list, the concepts the fact is about. Never invent ids.
- Vary the kinds; do not tell the same story twice.

Output exactly one JSON object matching the schema.`

export const triviaSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['conceptIds', 'kind', 'title', 'text'],
        properties: {
          conceptIds: { type: 'array', items: { type: 'string' } },
          kind: { type: 'string', enum: [...TRIVIA_KINDS] },
          title: { type: 'string' },
          text: { type: 'string' }
        }
      }
    }
  }
}

/** A trivia file as read from disk (anything unexpected is dropped). */
export function normalizeTriviaFile(raw: unknown): TriviaFile {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<TriviaFile>
  const items = (Array.isArray(o.items) ? o.items : []).filter(
    (x): x is TriviaItem => !!x && typeof x.id === 'string' && typeof x.title === 'string' && typeof x.text === 'string' && Array.isArray(x.conceptIds)
  )
  const covered = (Array.isArray(o.covered) ? o.covered : []).filter((x): x is string => typeof x === 'string')
  return { version: 1, items: items.map((x) => ({ ...x, kind: TRIVIA_KINDS.includes(x.kind) ? x.kind : 'surprise' })), covered }
}

/**
 * The concepts to ask about next: not covered yet, those in `first` (met, up next, in the session) before the rest,
 * which follow in chapter order. At most `max`.
 */
export function conceptsToCover(course: Pick<Course, 'concepts'>, file: TriviaFile, first: string[] = [], max = TRIVIA_BATCH): string[] {
  const done = new Set(file.covered)
  const known = new Set(course.concepts.map((c) => c.id))
  const out: string[] = []
  const add = (id: string): void => {
    if (out.length < max && known.has(id) && !done.has(id) && !out.includes(id)) out.push(id)
  }
  for (const id of first) add(id)
  const rest = course.concepts.map((c, i) => ({ c, i })).sort((a, b) => (a.c.chapter || 99) - (b.c.chapter || 99) || a.i - b.i)
  for (const { c } of rest) add(c.id)
  return out
}

export function buildTriviaPrompt(course: Course, ids: string[]): string {
  const byId = new Map(course.concepts.map((c) => [c.id, c]))
  const out: string[] = []
  out.push(`# Course\n${course.title}${course.courseNumber ? ` (${course.courseNumber})` : ''}${course.institution ? `, ${course.institution}` : ''}. Materials language: ${LANGUAGES[course.language ?? ''] ?? course.language ?? 'unknown'}.`)
  if (course.chapters.length) out.push('', '# Chapters', ...course.chapters.map((c) => `- ${c.number}: ${c.title}`))
  out.push('', `# Concepts (${ids.length})`)
  for (const id of ids) {
    const c = byId.get(id)
    if (!c) continue
    const de = c.de && c.de !== c.title ? ` (${c.de})` : ''
    out.push(`- ${c.id} [ch ${c.chapter}] ${c.title}${de}: ${c.summary.slice(0, 200)}`)
  }
  return out.join('\n')
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length <= n ? t : `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…`
}

/** The model's answer as trivia items: known concept ids only (of those asked about), sane lengths, no repeats. */
export function normalizeTrivia(raw: unknown, asked: string[], have: TriviaItem[] = [], now = Date.now()): TriviaItem[] {
  const o = (raw && typeof raw === 'object' ? raw : {}) as { items?: unknown }
  const ok = new Set(asked)
  const seen = new Set(have.map((x) => x.title.toLowerCase()))
  const out: TriviaItem[] = []
  for (const r of Array.isArray(o.items) ? o.items : []) {
    const x = (r ?? {}) as Record<string, unknown>
    const ids = (Array.isArray(x.conceptIds) ? x.conceptIds : []).filter((id): id is string => typeof id === 'string' && ok.has(id.trim())).map((id) => id.trim())
    const title = typeof x.title === 'string' ? clip(x.title, TITLE_MAX).replace(/[.!]+$/, '') : ''
    const text = typeof x.text === 'string' ? clip(x.text, TEXT_MAX) : ''
    if (!ids.length || !title || text.length < 20 || seen.has(title.toLowerCase())) continue
    seen.add(title.toLowerCase())
    const kind = TRIVIA_KINDS.includes(x.kind as TriviaKind) ? (x.kind as TriviaKind) : 'surprise'
    out.push({ id: `tv_${now.toString(36)}_${out.length}`, conceptIds: [...new Set(ids)].slice(0, 3), kind, title, text })
  }
  return out
}

/** Add a batch: its items, and the concepts it asked about as covered. */
export function mergeTrivia(file: TriviaFile, items: TriviaItem[], asked: string[]): TriviaFile {
  return { version: 1, items: [...file.items, ...items].slice(-MAX_ITEMS), covered: [...new Set([...file.covered, ...asked])] }
}

/** Forget items whose concepts all left the map (a material was removed); their concepts may be asked about again. */
export function pruneTrivia(file: TriviaFile, course: Pick<Course, 'concepts'>): TriviaFile {
  const known = new Set(course.concepts.map((c) => c.id))
  const items = file.items.filter((x) => x.conceptIds.some((id) => known.has(id)))
  const covered = file.covered.filter((id) => known.has(id))
  if (items.length === file.items.length && covered.length === file.covered.length) return file
  return { version: 1, items, covered }
}

export interface TriviaContext {
  /** the concepts of the running session (its goal, scope, plan) */
  focus: string[]
  /** concepts the learner has met */
  met: string[]
  /** concepts the learner is about to meet */
  next: string[]
}

/**
 * The facts to show, best first: about the session's concepts, then concepts the learner met, then those up next.
 * Facts about other concepts only when none of these has any. Within a group, the ones shown least recently come
 * first (`shownAt`: id → time last shown), the rest in random order.
 */
export function rankTrivia(file: TriviaFile, ctx: TriviaContext, shownAt: Map<string, number> = new Map(), seed?: number): TriviaItem[] {
  const groups = [new Set(ctx.focus), new Set(ctx.met), new Set(ctx.next)]
  const buckets: TriviaItem[][] = [[], [], []]
  const other: TriviaItem[] = []
  for (const x of file.items) {
    const g = groups.findIndex((s) => x.conceptIds.some((id) => s.has(id)))
    if (g >= 0) buckets[g].push(x)
    else other.push(x)
  }
  const order = (xs: TriviaItem[]): TriviaItem[] => shuffle(xs, seed).sort((a, b) => (shownAt.get(a.id) ?? 0) - (shownAt.get(b.id) ?? 0))
  const ranked = buckets.flatMap(order)
  return ranked.length ? ranked : order(other)
}

/** Offline and test runs: one made-up fact per concept asked about, so the card has something to show. */
export function fakeTrivia(course: Pick<Course, 'concepts'>, ids: string[]): unknown {
  const byId = new Map(course.concepts.map((c) => [c.id, c]))
  return {
    items: ids.slice(0, 6).map((id, i) => ({
      conceptIds: [id],
      kind: TRIVIA_KINDS[i % TRIVIA_KINDS.length],
      title: `A story behind ${byId.get(id)?.title ?? id}`,
      text: `This is a placeholder fact about ${byId.get(id)?.title ?? id}; with a model connected, real trivia appears here.`
    }))
  }
}
