import { describe, expect, it } from 'vitest'
import { newMaterial } from '../../src/shared/courseMap'
import { emptyPrep } from '../../src/shared/exam'
import { conceptOrder } from '../../src/shared/ordering'
import { whereNow } from '../../src/shared/whereNow'
import type { ConceptStatus, Course, CourseConcept, LearnerModel, Material } from '../../src/shared/types'

const concept = (id: string, requires: string[] = [], over: Partial<CourseConcept> = {}): CourseConcept => ({
  id,
  chapter: 1,
  title: id.toUpperCase(),
  de: '',
  summary: '',
  why: `why ${id}`,
  requires,
  pages: [],
  refs: [],
  demos: [],
  tier: 'core',
  ...over
})
const ex = (...materials: string[]): Partial<CourseConcept> => ({
  exercises: materials.map((material, i) => ({
    material,
    pages: [],
    label: String(i + 1)
  }))
})
const set = (id: string, title: string, kind: Material['kind'] = 'exercises'): Material => ({
  ...newMaterial({ path: `/c/${id}.pdf`, name: `${id}.pdf`, size: 1 }, id, '2026-11-01T00:00:00Z'),
  kind,
  title
})
function learner(statuses: Record<string, ConceptStatus>): LearnerModel {
  const concepts: LearnerModel['concepts'] = {}
  for (const [id, status] of Object.entries(statuses))
    concepts[id] = {
      conceptId: id,
      status,
      fsrs: null,
      evidence: [],
      misconceptions: []
    } as unknown as LearnerModel['concepts'][string]
  return { profile: [], concepts }
}

const concepts = [concept('a', [], ex('s1')), concept('b', ['a'], ex('s1')), concept('c', ['b'], { chapter: 2, ...ex('s2') }), concept('d', ['b'], { chapter: 2, ...ex('s2') })]
const course = {
  id: 't',
  title: 'Test',
  short: 'T',
  chapters: [
    { number: 1, title: 'Basics', de: '', pages: [] },
    { number: 2, title: 'More', de: '', pages: [] }
  ],
  concepts
} as unknown as Course
const materials = [set('s2', 'Serie 2'), set('s1', 'Serie 1')]

describe('whereNow', () => {
  it('names the next concept, its chapter, its neighbours in the map and the target set', () => {
    const l = learner({ a: 'developing' })
    const ctx = { materials, prep: emptyPrep() }
    const w = whereNow(course, l, ctx, conceptOrder(concepts, l, ctx))
    expect(w.focus?.id).toBe('b')
    expect(w.focus?.learning).toBe(false)
    expect(w.chapter).toMatchObject({
      number: 1,
      title: 'Basics',
      total: 2,
      started: 1,
      proficient: 0
    })
    expect(w.buildsOn.map((c) => c.id)).toEqual(['a'])
    expect(w.opens.map((c) => c.id)).toEqual(['c', 'd'])
    expect(w.sets.map((s) => [s.title, s.covered, s.topics, s.target])).toEqual([
      ['Serie 1', 1, 2, true],
      ['Serie 2', 0, 2, false]
    ])
    expect(w.target?.missing.map((c) => c.id)).toEqual(['b'])
    expect(w.solve).toBeNull()
  })

  it('prefers the open session goal, and offers a set once its topics are covered', () => {
    const l = learner({ a: 'developing', b: 'introduced' })
    const ctx = { materials, prep: emptyPrep() }
    const w = whereNow(course, l, ctx, conceptOrder(concepts, l, ctx), 'c')
    expect(w.focus).toMatchObject({ id: 'c', learning: true, chapter: 2 })
    expect(w.chapter?.number).toBe(2)
    expect(w.solve?.title).toBe('Serie 1')
    expect(w.sets[0].solvable).toBe(true)
    expect(w.target?.title).toBe('Serie 2')
  })

  it('works without problem sets', () => {
    const l = learner({})
    const ctx = { materials: [], prep: emptyPrep() }
    const w = whereNow(course, l, ctx, conceptOrder(concepts, l, ctx))
    expect(w.focus?.id).toBe('a')
    expect(w.sets).toEqual([])
    expect(w.target).toBeNull()
    expect(w.chapters.map((c) => c.number)).toEqual([1, 2])
  })
})
