// The prerequisite review: one pass over the whole course map that adds the prerequisite links the material by
// material build could not add.
//
// While a material is mapped, its new concepts can only name prerequisites that are already in the map, and the
// concepts already there can never gain one. So when the basics arrive after the topics that build on them (an
// introduction uploaded late, lectures read out of order), the later topics stay without prerequisites: they look
// ready to learn from the start, and the basics look like nothing needs them. After the map grows, the model sees
// the whole map at once and names the direct prerequisites each concept is missing. Links are only added, never
// removed, and never to a concept of a built-in course (its map is curated). The map remembers which concepts the
// last review saw (prereqsFor), so the review runs once per change, and once for every map built before it existed.
import { LANGUAGES } from './courseMap'
import type { Course, CourseExtension } from './types'
import { hashString } from './util'

/** at most this many new prerequisites per concept and per review */
const PER_CONCEPT = 4
const MAX_LINKS = 400

export const PREREQ_SYSTEM = String.raw`You check the prerequisite links of a university course's concept map inside a learning app. The app teaches a concept only once its prerequisites are learned, and uses the links to decide what to teach first, so a missing link makes it teach an advanced topic before the basics it rests on.

The map was built material by material, not always in teaching order: a concept could only name prerequisites that were already in the map, so concepts mapped before the basics often have none or too few. You get every concept: id, chapter, title, one-sentence summary, and its current prerequisites after "←".

For each concept, list the direct prerequisites from the map that it is missing: concepts a learner must understand first to follow it. Typical misses: a topic of a later chapter that rests on the definitions, models or methods of earlier chapters (the basic objects of the course, what a quantity means, a model it extends); and the course's introductory concepts that later topics assume.

- Only ids from the map. Never invent ids, never repeat a prerequisite the concept already has.
- Direct prerequisites only: if A needs B and B needs C, A gets B, not C.
- Usually from an earlier or the same chapter; a later chapter only when the concept truly rests on it.
- Never create a cycle; never make a concept its own prerequisite.
- At most ${PER_CONCEPT} per concept. Leave out concepts whose links are complete; an empty list is a fine answer.

Output exactly one JSON object matching the schema.`

export const prereqSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['links'],
  properties: {
    links: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['conceptId', 'requires'],
        properties: { conceptId: { type: 'string' }, requires: { type: 'array', items: { type: 'string' } } }
      }
    }
  }
}

/** What a review saw: the concepts of the map, so a review runs again only once the map changed. */
export function prereqStamp(course: Pick<Course, 'concepts'>): string {
  const ids = course.concepts.map((c) => c.id).sort()
  return `${ids.length}:${hashString(ids.join('|')).toString(36)}`
}

/** The map needs a review: it has concepts the app added (built-in maps are curated), and changed since the last one. */
export function needsPrereqReview(course: Pick<Course, 'concepts'>, ext: CourseExtension): boolean {
  return ext.concepts.length >= 2 && ext.prereqsFor !== prereqStamp(course)
}

export function buildPrereqPrompt(course: Course): string {
  const out: string[] = []
  out.push(`# Course\n${course.title}${course.courseNumber ? ` (${course.courseNumber})` : ''}. Materials language: ${LANGUAGES[course.language ?? ''] ?? course.language ?? 'unknown'}.`)
  out.push('', '# Chapters', ...course.chapters.map((c) => `- ${c.number}: ${c.title}`))
  const ordered = [...course.concepts].sort((a, b) => (a.chapter || 99) - (b.chapter || 99))
  out.push('', `# Concepts (${ordered.length}), by chapter`)
  for (const c of ordered) out.push(`- ${c.id} [ch ${c.chapter}] ${c.title}: ${c.summary.slice(0, 200)}${c.requires.length ? ` ← ${c.requires.join(', ')}` : ' ← (none)'}`)
  return out.join('\n')
}

/** The concepts `from` needs, directly or not (following requires), in the given map. */
function reaches(requires: Map<string, string[]>, from: string, to: string): boolean {
  const seen = new Set<string>()
  const stack = [from]
  while (stack.length) {
    const x = stack.pop() as string
    if (x === to) return true
    if (seen.has(x)) continue
    seen.add(x)
    for (const r of requires.get(x) ?? []) stack.push(r)
  }
  return false
}

/**
 * Add the review's links to the extension's concepts: known ids only, no duplicates, no cycles, none on a concept
 * of the built-in course. Stamps the extension with what the review saw (`stamp`, the map it was given). Returns how many links were added.
 */
export function applyPrereqReview(ext: CourseExtension, course: Course, raw: unknown, stamp = prereqStamp(course)): { ext: CourseExtension; added: number } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as { links?: unknown }
  const known = new Set(course.concepts.map((c) => c.id))
  const own = new Set(ext.concepts.map((c) => c.id))
  const requires = new Map(course.concepts.map((c) => [c.id, [...c.requires]]))
  const extra = new Map<string, string[]>()
  let added = 0
  for (const l of Array.isArray(o.links) ? o.links : []) {
    if (added >= MAX_LINKS) break
    const r = (l ?? {}) as { conceptId?: unknown; requires?: unknown }
    const id = typeof r.conceptId === 'string' ? r.conceptId.trim() : ''
    if (!own.has(id)) continue
    let n = extra.get(id)?.length ?? 0
    for (const x of Array.isArray(r.requires) ? r.requires : []) {
      const p = typeof x === 'string' ? x.trim() : ''
      if (n >= PER_CONCEPT || added >= MAX_LINKS) break
      const cur = requires.get(id) ?? []
      if (!known.has(p) || p === id || cur.includes(p) || reaches(requires, p, id)) continue
      requires.set(id, [...cur, p])
      extra.set(id, [...(extra.get(id) ?? []), p])
      n++
      added++
    }
  }
  const concepts = added ? ext.concepts.map((c) => (extra.has(c.id) ? { ...c, requires: [...c.requires, ...extra.get(c.id)!] } : c)) : ext.concepts
  return { ext: { ...ext, concepts, prereqsFor: stamp }, added }
}

/** Offline and test runs: no new links. */
export function fakePrereqReview(): unknown {
  return { links: [] }
}
