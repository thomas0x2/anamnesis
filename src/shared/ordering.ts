// The one order in which new concepts are suggested: the Plan and Today pages, the Course tab, the map,
// the mind view, onboarding and "what next" after a session all read it from here.
//
// A concept is ready to learn once every prerequisite is at least developing (and it is not itself).
// The order works towards one problem set (or mock exam) at a time, so a set unlocks every few hours
// instead of progress spreading thin over all of them:
// 1. A slipped concept (missed twice, see needsReteach) is reteached first.
// 2. The target: of the sets and mocks not done yet that still miss topics, the one with the fewest
//    concepts left to learn (its missing topics and every prerequisite of them not yet developing).
//    When an earlier one is close to that (within TARGET_SLACK), the earlier one: Serie 3 before Serie 7.
//    Problem sets come before mock exams at a tie. The ready concepts the target still needs come first,
//    so prerequisites are taught first and only what that set needs.
// 3. Then the rest by exam value: how many topics of the sets and mocks not done yet a concept leads to
//    (itself, or a missing topic that builds on it), counted once per set or mock; a concept no set
//    needs counts zero, so it comes last.
// 4. Then the one that brings a set or mock closest to solvable, then the course's own order: refreshers
//    (chapter 0) last, core before support before extra, by chapter, by the order of the course map.
// Once the target's topics are all covered it is solvable: the plan then suggests solving it before
// learning on (see solveNext and planCourse), and the next set becomes the target.
// Without linked problem sets there is no target and every value is zero, so the order is simply the
// course's own order.
//
// Optional concepts: a concept that no problem set or mock exam practises (done or not), and that none of
// the practised ones builds on, is optional. With "Skip optional concepts" on (a setting, on by default)
// they are never suggested, and the plan and the progress meter leave them out of the work. A course with
// no set or mock linked to concepts yet has no optional concepts: there is nothing to triage by.
import { practisedConcepts, workItems, workState } from './exam'
import { needsReteach, statusRank } from './mastery'
import type { ConceptTier, CourseConcept, ExamPrep, LearnerModel, Material } from './types'

/** What the ranking needs to know about the exam: the course's materials and its exam prep. */
export interface ExamContext {
  materials: Material[]
  prep: ExamPrep
  /** leave optional concepts out of the suggestions (see optionalConcepts) */
  skipOptional?: boolean
}

/** A problem set or mock exam that is not done yet, with the topics it practises. */
export interface OpenWork {
  material: Material
  kind: 'exercises' | 'exam'
  /** the course concepts it practises, in course order (empty when the map does not say) */
  ids: string[]
  /** those the learner has not covered yet, in course order */
  missing: string[]
}

export interface RankedConcept {
  concept: CourseConcept
  /** set and mock topics it leads to (see above) */
  value: number
  /** the set or mock it brings closest to solvable, if any needs it */
  towards: OpenWork | null
  /** it is itself one of the topics `towards` is missing (otherwise one of them builds on it) */
  direct: boolean
  /** `towards` is the target set (see targetWork), the one the order works on now */
  target: boolean
}

const TIER: Record<ConceptTier, number> = { core: 0, support: 1, extra: 2 }
const rankOf = (learner: LearnerModel, id: string): number => statusRank(learner.concepts[id]?.status ?? 'unseen')
/**
 * A topic counts as covered once the learner has started it in the app (introduced or beyond), or marked it known,
 * unless it slipped so far that it needs another teaching round (see needsReteach).
 */
export const isCovered = (learner: LearnerModel, id: string): boolean => rankOf(learner, id) >= 1 && !needsReteach(learner.concepts[id])
/** Slipped concepts go back into the teaching rounds. */
const slipped = (learner: LearnerModel, id: string): boolean => needsReteach(learner.concepts[id])

/** Problem sets, then mock exams, not done yet, each with what it practises and what of that is not covered. */
export function openWork(concepts: CourseConcept[], learner: LearnerModel, ctx: ExamContext): OpenWork[] {
  const { sets, mocks } = workItems(ctx.materials, ctx.prep)
  const order = new Map(concepts.map((c, i) => [c.id, i]))
  const out: OpenWork[] = []
  for (const m of [...sets, ...mocks]) {
    if (workState(ctx.prep, m.id).done) continue
    const ids = practisedConcepts(m, concepts, ctx.prep)
      .filter((id) => order.has(id))
      .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    out.push({ material: m, kind: m.kind === 'exam' ? 'exam' : 'exercises', ids, missing: ids.filter((id) => !isCovered(learner, id)) })
  }
  return out
}

/**
 * The concepts no problem set or mock exam needs: not practised by any of them (done or not) and not a
 * prerequisite, directly or not, of one that is. Empty while no set or mock is linked to concepts.
 */
export function optionalConcepts(concepts: CourseConcept[], ctx: Pick<ExamContext, 'materials' | 'prep'>): Set<string> {
  const { sets, mocks } = workItems(ctx.materials, ctx.prep)
  const byId = new Map(concepts.map((c) => [c.id, c]))
  const needed = new Set<string>()
  const stack: string[] = []
  for (const m of [...sets, ...mocks]) for (const id of practisedConcepts(m, concepts, ctx.prep)) if (byId.has(id)) stack.push(id)
  if (!stack.length) return new Set()
  while (stack.length) {
    const x = stack.pop() as string
    if (needed.has(x)) continue
    needed.add(x)
    for (const r of byId.get(x)?.requires ?? []) if (byId.has(r)) stack.push(r)
  }
  return new Set(concepts.filter((c) => !needed.has(c.id)).map((c) => c.id))
}

/** The optional concepts to leave out: those of optionalConcepts when the context says to skip them, else none. */
export function skippedConcepts(concepts: CourseConcept[], ctx: ExamContext | null): Set<string> {
  return ctx?.skipOptional ? optionalConcepts(concepts, ctx) : new Set()
}

/**
 * Concepts ready to learn: not yet developing, every prerequisite (that the map knows) at least developing. Unordered.
 * A concept that needs another teaching round (missed tests, see needsReteach) is ready again whatever its status.
 */
export function readyConcepts(concepts: CourseConcept[], learner: LearnerModel): CourseConcept[] {
  const known = new Set(concepts.map((c) => c.id))
  return concepts.filter((c) => slipped(learner, c.id) || (rankOf(learner, c.id) < 2 && c.requires.every((r) => !known.has(r) || rankOf(learner, r) >= 2)))
}

/** An earlier set or mock still wins as the target when it needs at most this share more concepts (rounded down). */
export const TARGET_SLACK = 0.25

/** The concepts a missing topic still waits on: itself and every prerequisite (that the map knows) not yet developing. */
function waitsOn(byId: Map<string, CourseConcept>, learner: LearnerModel, id: string): Set<string> {
  const seen = new Set<string>()
  const stack = [id]
  while (stack.length) {
    const x = stack.pop() as string
    if (seen.has(x)) continue
    seen.add(x)
    for (const r of byId.get(x)?.requires ?? []) if (byId.has(r) && rankOf(learner, r) < 2) stack.push(r)
  }
  return seen
}

export interface Target {
  work: OpenWork
  /** every concept still to learn before it is solvable: its missing topics and their prerequisites not yet developing */
  needs: Set<string>
}

/**
 * The set or mock to work towards now (see above): of the open ones that still miss topics, the one with
 * the fewest concepts left to learn, or an earlier one within TARGET_SLACK of that. Null when none is
 * linked to concepts or every one is already solvable.
 */
export function targetWork(concepts: CourseConcept[], learner: LearnerModel, ctx: ExamContext | null, work?: OpenWork[]): Target | null {
  if (!ctx) return null
  const byId = new Map(concepts.map((c) => [c.id, c]))
  // openWork lists the problem sets in course order, then the mock exams
  const cands = (work ?? openWork(concepts, learner, ctx))
    .filter((w) => w.missing.length)
    .map((w) => {
      const needs = new Set<string>()
      for (const m of w.missing) for (const c of waitsOn(byId, learner, m)) needs.add(c)
      return { work: w, needs }
    })
  if (!cands.length) return null
  const least = Math.min(...cands.map((c) => c.needs.size))
  const limit = least + Math.floor(least * TARGET_SLACK)
  return cands.find((c) => c.needs.size <= limit) ?? null
}

/** The first set (then mock) not done yet whose topics are all covered: the one to solve before learning on. */
export function solveNext(concepts: CourseConcept[], learner: LearnerModel, ctx: ExamContext | null, work?: OpenWork[]): OpenWork | null {
  if (!ctx) return null
  return (work ?? openWork(concepts, learner, ctx)).find((w) => w.ids.length > 0 && w.missing.length === 0) ?? null
}

/** The concepts ready to learn, best first, with why each is where it is. */
export function rankConcepts(concepts: CourseConcept[], learner: LearnerModel, ctx: ExamContext | null = null): RankedConcept[] {
  const skip = skippedConcepts(concepts, ctx)
  const ready = readyConcepts(concepts, learner).filter((c) => !skip.has(c.id))
  const readyIds = new Set(ready.map((c) => c.id))
  const byId = new Map(concepts.map((c) => [c.id, c]))
  const order = new Map(concepts.map((c, i) => [c.id, i]))
  const value = new Map<string, number>()
  const best = new Map<string, { w: OpenWork; direct: boolean }>()

  const work = ctx ? openWork(concepts, learner, ctx) : []
  const paths = new Map<string, Set<string>>()
  for (const w of work) {
    for (const m of w.missing) {
      if (!paths.has(m)) paths.set(m, waitsOn(byId, learner, m))
      for (const c of paths.get(m)!) {
        if (!readyIds.has(c)) continue
        value.set(c, (value.get(c) ?? 0) + 1)
        const cur = best.get(c)
        const direct = w.missing.includes(c)
        // closest to solvable first; at a tie, the set it is itself a topic of, then the earlier set
        if (!cur || w.missing.length < cur.w.missing.length || (w.missing.length === cur.w.missing.length && direct && !cur.direct)) best.set(c, { w, direct })
      }
    }
  }
  // the target set: what it still needs goes first, and that is the set each of them leads towards
  const target = targetWork(concepts, learner, ctx, work)
  const inTarget = (id: string): boolean => !!target?.needs.has(id)
  if (target) for (const id of target.needs) if (readyIds.has(id)) best.set(id, { w: target.work, direct: target.work.missing.includes(id) })

  const missingOf = (id: string): number => best.get(id)?.w.missing.length ?? Infinity
  const chapter = (c: CourseConcept): number => c.chapter || 99
  return ready
    .sort(
      (a, b) =>
        // a slipped concept is reteached first: later topics and the open work build on it
        Number(slipped(learner, b.id)) - Number(slipped(learner, a.id)) ||
        // one set at a time: what the target still needs before anything else
        Number(inTarget(b.id)) - Number(inTarget(a.id)) ||
        (value.get(b.id) ?? 0) - (value.get(a.id) ?? 0) ||
        missingOf(a.id) - missingOf(b.id) ||
        Number(a.chapter === 0) - Number(b.chapter === 0) ||
        (TIER[a.tier] ?? 0) - (TIER[b.tier] ?? 0) ||
        chapter(a) - chapter(b) ||
        (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
    )
    .map((c) => ({ concept: c, value: value.get(c.id) ?? 0, towards: best.get(c.id)?.w ?? null, direct: best.get(c.id)?.direct ?? false, target: inTarget(c.id) }))
}

/** Just the ids, best first. */
export function conceptOrder(concepts: CourseConcept[], learner: LearnerModel, ctx: ExamContext | null = null): string[] {
  return rankConcepts(concepts, learner, ctx).map((r) => r.concept.id)
}

// ------------------------------------------------------------------ reviews

/** Reviews take at most this share of a day's study time in a course while new material is still to learn. */
export const REVIEW_SHARE = 0.25
/** A few reviews always fit, however short the day. */
export const MIN_REVIEWS = 3
/** And never more than this many in one go. */
export const MAX_REVIEWS = 10

/**
 * How many due reviews to take now. With nothing new left to learn, or no daily time known (no exam date),
 * that is everything due up to MAX_REVIEWS; otherwise reviews get REVIEW_SHARE of the day, so a backlog of
 * reviews cannot crowd out the material still to learn before the exam. The rest stay due for later.
 */
export function reviewCap(due: number, opts: { dailyMinutes: number | null; minutesPerReview: number; newLeft: boolean }): number {
  if (due <= 0) return 0
  if (!opts.newLeft || opts.dailyMinutes === null) return Math.min(due, MAX_REVIEWS)
  const fit = Math.floor((REVIEW_SHARE * opts.dailyMinutes) / opts.minutesPerReview)
  return Math.min(due, MAX_REVIEWS, Math.max(MIN_REVIEWS, fit))
}
