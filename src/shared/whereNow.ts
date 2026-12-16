// Where the learner is in a course, for the progress sidebar: the concept being learned (or next up),
// its chapter, its place in the concept map (what it builds on, what it opens), and the problem sets in
// course order with how many of their topics are covered. It reads the same order as the plan
// (ordering.ts), so the sidebar never names a different "next" than the Plan or Course pages.
import { isCovered, openWork, skippedConcepts, solveNext, targetWork, type ExamContext } from './ordering'
import { statusRank } from './mastery'
import { practisedConcepts, workItems, workState } from './exam'
import type { ConceptStatus, Course, CourseConcept, LearnerModel } from './types'

export interface ChapterSpot {
  number: number
  title: string
  /** concepts counted (optional ones skipped by the plan are left out) */
  total: number
  /** started (introduced or beyond) */
  started: number
  /** proficient or mastered */
  proficient: number
}

export interface SetSpot {
  id: string
  title: string
  kind: 'exercises' | 'exam'
  done: boolean
  /** topics it practises (that the map knows) */
  topics: number
  /** of those, the covered ones (started and not slipped) */
  covered: number
  /** every topic covered and not done yet: ready to solve */
  solvable: boolean
  /** the set the plan works towards now */
  target: boolean
}

export interface ConceptLink {
  id: string
  title: string
  status: ConceptStatus
}

export interface WhereNow {
  /** the concept in focus: the open session's goal, else the first the plan suggests; null when all is underway */
  focus: (ConceptLink & { why: string; chapter: number; learning: boolean }) | null
  /** the chapter of the focus concept (else the first chapter not fully started) */
  chapter: ChapterSpot | null
  chapters: ChapterSpot[]
  /** direct prerequisites of the focus concept */
  buildsOn: ConceptLink[]
  /** concepts that build directly on the focus concept */
  opens: ConceptLink[]
  /** the next few concepts after the focus, in plan order */
  upNext: ConceptLink[]
  /** problem sets, then mock exams, in course order */
  sets: SetSpot[]
  /** the set or mock the plan works towards, with what it still misses */
  target: { id: string; title: string; missing: ConceptLink[] } | null
  /** the first set whose topics are all covered (solve it before learning on) */
  solve: { id: string; title: string } | null
}

const link = (c: CourseConcept, learner: LearnerModel): ConceptLink => ({
  id: c.id,
  title: c.title,
  status: learner.concepts[c.id]?.status ?? 'unseen'
})

/**
 * The picture for one course. `order` is the plan's order of concepts ready to learn (app.nextConcepts);
 * `goal` is the concept of an open learn session, if any.
 */
export function whereNow(course: Course, learner: LearnerModel, ctx: ExamContext, order: string[], goal: string | null = null): WhereNow {
  const byId = new Map(course.concepts.map((c) => [c.id, c]))
  const skip = skippedConcepts(course.concepts, ctx)
  const rank = (id: string): number => statusRank(learner.concepts[id]?.status ?? 'unseen')

  const chapters: ChapterSpot[] = []
  const numbers = new Set(course.concepts.map((c) => c.chapter))
  const known = new Map(course.chapters.map((ch) => [ch.number, ch.title]))
  for (const n of [...new Set([...course.chapters.map((c) => c.number), ...numbers])].sort((a, b) => a - b)) {
    const cs = course.concepts.filter((c) => c.chapter === n && !skip.has(c.id))
    if (!cs.length) continue
    chapters.push({
      number: n,
      title: known.get(n) ?? (n === 0 ? 'Refreshers' : `Chapter ${n}`),
      total: cs.length,
      started: cs.filter((c) => rank(c.id) >= 1).length,
      proficient: cs.filter((c) => rank(c.id) >= 3).length
    })
  }

  const focusId = (goal && byId.has(goal) ? goal : null) ?? order.find((id) => byId.has(id)) ?? null
  const fc = focusId ? byId.get(focusId)! : null
  const focus = fc
    ? {
        ...link(fc, learner),
        why: fc.why,
        chapter: fc.chapter,
        learning: focusId === goal
      }
    : null
  const chapter = (fc ? chapters.find((c) => c.number === fc.chapter) : chapters.find((c) => c.number !== 0 && c.started < c.total)) ?? null

  const buildsOn = fc
    ? fc.requires
        .map((r) => byId.get(r))
        .filter((c): c is CourseConcept => !!c)
        .map((c) => link(c, learner))
    : []
  const opens = fc ? course.concepts.filter((c) => c.requires.includes(fc.id) && !skip.has(c.id)).map((c) => link(c, learner)) : []
  const upNext = order
    .filter((id) => id !== focusId && byId.has(id))
    .slice(0, 3)
    .map((id) => link(byId.get(id)!, learner))

  const work = openWork(course.concepts, learner, ctx)
  const target = targetWork(course.concepts, learner, ctx, work)
  const solve = solveNext(course.concepts, learner, ctx, work)
  const { sets, mocks } = workItems(ctx.materials, ctx.prep)
  const spots: SetSpot[] = [...sets, ...mocks].map((m) => {
    const ids = practisedConcepts(m, course.concepts, ctx.prep).filter((id) => byId.has(id))
    const covered = ids.filter((id) => isCovered(learner, id)).length
    const done = workState(ctx.prep, m.id).done
    return {
      id: m.id,
      title: m.title,
      kind: m.kind === 'exam' ? 'exam' : 'exercises',
      done,
      topics: ids.length,
      covered,
      solvable: !done && ids.length > 0 && covered === ids.length,
      target: target?.work.material.id === m.id
    }
  })

  return {
    focus,
    chapter,
    chapters,
    buildsOn,
    opens,
    upNext,
    sets: spots,
    target: target
      ? {
          id: target.work.material.id,
          title: target.work.material.title,
          missing: target.work.missing.map((id) => link(byId.get(id)!, learner))
        }
      : null,
    solve: solve ? { id: solve.material.id, title: solve.material.title } : null
  }
}
