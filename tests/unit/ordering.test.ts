import { describe, expect, it } from 'vitest'
import { newMaterial } from '../../src/shared/courseMap'
import { emptyPrep } from '../../src/shared/exam'
import { CourseGraph } from '../../src/shared/graph'
import { conceptOrder, MAX_REVIEWS, solveNext, targetWork, MIN_REVIEWS, optionalConcepts, rankConcepts, REVIEW_SHARE, reviewCap } from '../../src/shared/ordering'
import { LEARN_MIN, planCourse, REVIEW_MIN } from '../../src/shared/scheduler'
import { courseProgress } from '../../src/shared/progress'
import type { ConceptStatus, Course, CourseConcept, LearnerModel, Material } from '../../src/shared/types'
import { dayKey } from '../../src/shared/util'
import { NOW, at } from './helpers'

const concept = (id: string, requires: string[] = [], over: Partial<CourseConcept> = {}): CourseConcept => ({
  id,
  chapter: 1,
  title: id.toUpperCase(),
  de: '',
  summary: '',
  why: '',
  requires,
  pages: [],
  refs: [],
  demos: [],
  tier: 'core',
  ...over
})
const ex = (...materials: string[]): Partial<CourseConcept> => ({ exercises: materials.map((material, i) => ({ material, pages: [], label: String(i + 1) })) })
const set = (id: string, title: string, kind: Material['kind'] = 'exercises'): Material => ({ ...newMaterial({ path: `/c/${id}.pdf`, name: `${id}.pdf`, size: 1 }, id, '2026-11-01T00:00:00Z'), kind, title })

function learner(statuses: Record<string, ConceptStatus>, due: string[] = []): LearnerModel {
  const concepts: LearnerModel['concepts'] = {}
  for (const [id, status] of Object.entries(statuses))
    concepts[id] = {
      conceptId: id,
      status,
      fsrs: due.includes(id) ? { due: at(-1).toISOString(), lastReview: at(-5).toISOString(), stability: 2, difficulty: 5, reps: 1, lapses: 0, state: 'review' } : null,
      evidence: [],
      misconceptions: []
    } as unknown as LearnerModel['concepts'][string]
  return { profile: [], concepts }
}

describe('conceptOrder without exam work', () => {
  it('follows the course: refreshers last, core first, then chapter and map order', () => {
    const cs = [concept('r', [], { chapter: 0 }), concept('x', [], { chapter: 1, tier: 'extra' }), concept('b', [], { chapter: 2 }), concept('a', [], { chapter: 1 })]
    expect(conceptOrder(cs, learner({}))).toEqual(['a', 'b', 'x', 'r'])
  })

  it('offers a concept once its prerequisites are developing, and ignores prerequisites the map does not know', () => {
    const cs = [concept('a'), concept('b', ['a']), concept('c', ['gone'])]
    expect(conceptOrder(cs, learner({}))).toEqual(['a', 'c'])
    expect(conceptOrder(cs, learner({ a: 'developing' }))).toEqual(['b', 'c'])
  })
})

describe('conceptOrder with problem sets and mock exams', () => {
  // a and p are both ready. Only p leads to examined topics: q (Serie 1, the mock) and r (Serie 2, the mock)
  const cs = [concept('a'), concept('p', [], { chapter: 2 }), concept('q', ['p'], ex('s1', 'm1')), concept('r', ['p'], ex('s2', 'm1'))]
  const materials = [set('s1', 'Serie 1'), set('s2', 'Serie 2'), set('m1', 'Mock 2025', 'exam')]

  it('puts the concept the sets and mocks need first, ahead of the course order', () => {
    const ranked = rankConcepts(cs, learner({}), { materials, prep: emptyPrep() })
    expect(ranked.map((r) => r.concept.id)).toEqual(['p', 'a'])
    expect(ranked[0].value).toBe(4)
    expect(ranked[0].direct).toBe(false)
    expect(ranked[1].value).toBe(0)
  })

  it('prefers the concept that brings a set closest to solvable at equal value', () => {
    const two = [concept('a', [], ex('s1')), concept('b', [], ex('s2')), concept('c', [], ex('s2'))]
    const ranked = rankConcepts(two, learner({ c: 'introduced' }), { materials, prep: emptyPrep() })
    // a and b each lead to one topic and finish their set: course order; c (started, covered) leads to none
    expect(ranked.map((r) => r.concept.id)).toEqual(['a', 'b', 'c'])
    const three = [concept('a', [], ex('s1')), concept('a2', [], ex('s1')), concept('b', [], ex('s2'))]
    expect(conceptOrder(three, learner({}), { materials, prep: emptyPrep() })[0]).toBe('b')
  })

  it('gives the same order on the map, the Course tab and the study plan', () => {
    const course = { id: 'c', title: 'C', short: 'C', concepts: cs, chapters: [], exam: { format: '' } } as unknown as Course
    const g = new CourseGraph(course)
    const l = learner({})
    const prep = { ...emptyPrep(), examDate: dayKey(at(40)) }
    const plan = planCourse({ course, learner: l, materials, prep }, NOW, null)
    expect(g.frontier(l, { materials, prep })[0]).toBe('p')
    expect(plan.steps.find((s) => s.kind === 'learn')?.conceptId).toBe('p')
  })
})

describe('one set at a time', () => {
  // f is a foundation every set needs. Serie 1 practises a1..a3, Serie 2 practises b, Serie 3 practises c1, c2.
  // The old order (most sets served first) would spread over all three; now the order finishes one set first.
  const cs = [
    concept('f', [], ex('s1', 's2', 's3')),
    concept('a1', ['f'], ex('s1')),
    concept('a2', ['f'], ex('s1')),
    concept('a3', ['f'], ex('s1')),
    concept('b', ['f'], ex('s2')),
    concept('c1', ['f'], ex('s3')),
    concept('c2', ['f'], ex('s3')),
    concept('z')
  ]
  const materials = [set('s1', 'Serie 1'), set('s2', 'Serie 2'), set('s3', 'Serie 3')]
  const ctx = { materials, prep: emptyPrep() }

  it('teaches the shared foundation first, because every set needs it', () => {
    expect(conceptOrder(cs, learner({}), ctx)[0]).toBe('f')
  })

  it('targets the set with the fewest concepts left, and teaches only what it needs next', () => {
    const l = learner({ f: 'developing' })
    expect(targetWork(cs, l, ctx)?.work.material.id).toBe('s2')
    const ranked = rankConcepts(cs, l, ctx)
    expect(ranked[0].concept.id).toBe('b')
    expect(ranked[0]).toMatchObject({ target: true, direct: true })
    expect(ranked[0].towards?.material.id).toBe('s2')
  })

  it('prefers an earlier set when it needs about as much', () => {
    // Serie 2 needs 2 concepts (f, b): far fewer than Serie 1 (4), so it wins although it comes later
    expect(targetWork(cs, learner({}), ctx)?.work.material.id).toBe('s2')
    const close = [concept('p1', [], ex('s1')), concept('p2', [], ex('s1')), concept('p3', [], ex('s1')), concept('p4', [], ex('s1')), concept('p5', [], ex('s1')), concept('q1', [], ex('s2')), concept('q2', [], ex('s2')), concept('q3', [], ex('s2')), concept('q4', [], ex('s2'))]
    // Serie 1 needs 5, Serie 2 needs 4: 5 <= 4 + floor(4 * 0.25), so the earlier Serie 1
    expect(targetWork(close, learner({}), ctx)?.work.material.id).toBe('s1')
    expect(conceptOrder(close, learner({}), ctx).slice(0, 5)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'])
  })

  it('stays on the target until it is solvable, then moves to the next set', () => {
    // Serie 2 is solvable; Serie 1 needs a2, a3 (2) and Serie 3 needs c1, c2 (2): a tie, the earlier Serie 1
    const l = learner({ f: 'developing', b: 'introduced', a1: 'introduced' })
    expect(solveNext(cs, l, ctx)?.material.id).toBe('s2')
    expect(targetWork(cs, l, ctx)?.work.material.id).toBe('s1')
    expect(conceptOrder(cs, l, ctx).slice(0, 2)).toEqual(['a2', 'a3'])
    const solved = learner({ f: 'developing', b: 'introduced', a1: 'introduced', a2: 'introduced', a3: 'introduced' })
    expect(solveNext(cs, solved, ctx)?.material.id).toBe('s1')
    expect(targetWork(cs, solved, ctx)?.work.material.id).toBe('s3')
  })

  it('puts concepts no set uses last', () => {
    const order = conceptOrder(cs, learner({ f: 'developing' }), { ...ctx, skipOptional: false })
    expect(order[order.length - 1]).toBe('z')
  })

  it('has no target without linked sets, and no set to solve', () => {
    expect(targetWork(cs, learner({}), { materials: [], prep: emptyPrep() })).toBeNull()
    expect(solveNext(cs, learner({}), null)).toBeNull()
  })
})

describe('reviews', () => {
  it('caps a backlog to a share of the day while new material is left', () => {
    expect(reviewCap(40, { dailyMinutes: 120, minutesPerReview: REVIEW_MIN, newLeft: true })).toBe(Math.floor((REVIEW_SHARE * 120) / REVIEW_MIN) > MAX_REVIEWS ? MAX_REVIEWS : Math.floor((REVIEW_SHARE * 120) / REVIEW_MIN))
    expect(reviewCap(40, { dailyMinutes: 12, minutesPerReview: REVIEW_MIN, newLeft: true })).toBe(MIN_REVIEWS)
    expect(reviewCap(2, { dailyMinutes: 12, minutesPerReview: REVIEW_MIN, newLeft: true })).toBe(2)
    expect(reviewCap(40, { dailyMinutes: 12, minutesPerReview: REVIEW_MIN, newLeft: false })).toBe(MAX_REVIEWS)
    expect(reviewCap(40, { dailyMinutes: null, minutesPerReview: REVIEW_MIN, newLeft: true })).toBe(MAX_REVIEWS)
    expect(reviewCap(0, { dailyMinutes: 60, minutesPerReview: REVIEW_MIN, newLeft: true })).toBe(0)
  })

  it('keeps a review backlog from taking the plan over, and still suggests something new', () => {
    const cs = Array.from({ length: 12 }, (_, i) => concept(`k${i}`)).concat([concept('n')])
    const ids = cs.slice(0, 12).map((c) => c.id)
    const l = learner(Object.fromEntries(ids.map((id) => [id, 'proficient' as ConceptStatus])), ids)
    const course = { id: 'c', title: 'C', short: 'C', concepts: cs }
    // little daily time is needed for one new concept, so reviews get only a few slots
    const plan = planCourse({ course, learner: l, materials: [], prep: { ...emptyPrep(), examDate: dayKey(at(10)), problemSets: 0, mockExams: 0 } }, NOW, null)
    const review = plan.steps.find((s) => s.kind === 'review')!
    expect(plan.due).toBe(12)
    expect(review.title).toBe(`Review ${MIN_REVIEWS} concepts`)
    expect(review.why).toContain(`other ${12 - MIN_REVIEWS} due`)
    expect(plan.steps.find((s) => s.kind === 'learn')?.conceptId).toBe('n')
  })
})

describe('optional concepts', () => {
  // q and r are practised by sets/mocks and build on p; a and z (which builds on a) are needed by none
  const cs = [concept('a'), concept('p', [], { chapter: 2 }), concept('q', ['p'], ex('s1', 'm1')), concept('r', ['p'], ex('s2')), concept('z', ['a'])]
  const materials = [set('s1', 'Serie 1'), set('s2', 'Serie 2'), set('m1', 'Mock 2025', 'exam')]
  const course = { id: 'c', title: 'C', short: 'C', concepts: cs } as unknown as Course

  it('are the concepts no set or mock practises or builds on', () => {
    expect([...optionalConcepts(cs, { materials, prep: emptyPrep() })].sort()).toEqual(['a', 'z'])
  })

  it('counts a done set too: a topic stays needed after its set is done', () => {
    const prep = { ...emptyPrep(), records: { s2: { status: 'done' } } } as never
    expect(optionalConcepts(cs, { materials, prep }).has('r')).toBe(false)
  })

  it('are none while no set or mock is linked to concepts', () => {
    expect(optionalConcepts([concept('a'), concept('b')], { materials, prep: emptyPrep() }).size).toBe(0)
    expect(optionalConcepts(cs, { materials: [], prep: emptyPrep() }).size).toBe(0)
  })

  it('are not suggested when skipped, and are when not', () => {
    expect(conceptOrder(cs, learner({}), { materials, prep: emptyPrep(), skipOptional: true })).toEqual(['p'])
    expect(conceptOrder(cs, learner({}), { materials, prep: emptyPrep(), skipOptional: false })).toEqual(['p', 'a'])
  })

  it('leave the plan and the progress meter when skipped (the default)', () => {
    const snap = { course, learner: learner({}), materials, prep: emptyPrep() }
    const on = planCourse(snap, NOW, null)
    const off = planCourse(snap, NOW, null, { skipOptional: false })
    expect(on.concepts).toMatchObject({ total: 3, skipped: 2 })
    expect(off.concepts).toMatchObject({ total: 5, skipped: 0 })
    expect(off.left.learn - on.left.learn).toBe(2 * LEARN_MIN.unseen)
    expect(courseProgress(snap).concepts.total).toBe(3)
    expect(courseProgress(snap, { skipOptional: false }).concepts.total).toBe(5)
  })
})
