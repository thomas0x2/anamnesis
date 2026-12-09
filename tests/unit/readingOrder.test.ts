import { describe, expect, it } from 'vitest'
import { newMaterial, nextQueued, readingOrder, sequenceNumber, sortForReading } from '../../src/shared/courseMap'
import { applyPrereqReview, buildPrereqPrompt, needsPrereqReview, prereqStamp } from '../../src/shared/prereqReview'
import type { Course, CourseConcept, CourseExtension } from '../../src/shared/types'

const NOW = '2026-12-09T10:00:00.000Z'

describe('sequenceNumber', () => {
  it('reads the lecture, week or sheet number and ignores years', () => {
    expect(sequenceNumber('2026_Lecture_5.pdf')).toBe(5)
    expect(sequenceNumber('2026_IToN_lecture_3_passive_membrane_AP.pdf')).toBe(3)
    expect(sequenceNumber('IToN Lecture 2 - FS2026.pdf')).toBe(2)
    expect(sequenceNumber('IToN Lecture 4 2026.pdf')).toBe(4)
    expect(sequenceNumber('lecture10.pdf')).toBe(10)
    expect(sequenceNumber('04-Pointers.pdf')).toBe(4)
    expect(sequenceNumber('session3.pdf')).toBe(3)
    expect(sequenceNumber('Teil2.pdf')).toBe(2)
    expect(sequenceNumber('7_population_representations_part_3.ipynb')).toBe(7)
    expect(sequenceNumber('Serie 10.pdf')).toBe(10)
  })

  it('puts an introduction without a number first, and knows nothing of other names', () => {
    expect(sequenceNumber('Slide_IntroNI.pdf')).toBe(0)
    expect(sequenceNumber('Einführung.pdf')).toBe(0)
    expect(sequenceNumber('Script.pdf')).toBeNull()
  })
})

describe('reading order', () => {
  // the INI folder that was mapped in file-name order: lecture 7 before lecture 2 and the introduction
  const names = [
    '2026_IToN_lecture_3_passive_membrane_AP.pdf',
    '2026_Lecture_5.pdf',
    '2026_Lecture_7.pdf',
    'IToN Lecture 2 - FS2026.pdf',
    'IToN Lecture 4 2026.pdf',
    'lecture10.pdf',
    'Slide_IntroNI.pdf'
  ]

  it('maps lectures in the order the course teaches them', () => {
    const files = [...names.map((n) => ({ name: n, rel: n })), { name: '1_intro.ipynb', rel: 'Serie/1_intro.ipynb' }]
    expect(sortForReading(files).map((f) => f.name)).toEqual([
      'Slide_IntroNI.pdf',
      'IToN Lecture 2 - FS2026.pdf',
      '2026_IToN_lecture_3_passive_membrane_AP.pdf',
      'IToN Lecture 4 2026.pdf',
      '2026_Lecture_5.pdf',
      '2026_Lecture_7.pdf',
      'lecture10.pdf',
      // problem sets after the slides they practise
      '1_intro.ipynb'
    ])
  })

  it('maps the queued material that comes first in the course next', () => {
    const items = names.map((n, i) => ({ ...newMaterial({ path: `/c/${n}`, name: n, size: 1 }, `m${i}`, NOW), status: i < 2 ? ('mapped' as const) : ('queued' as const) }))
    expect(nextQueued(items)?.fileName).toBe('Slide_IntroNI.pdf')
    expect(nextQueued(items.map((m) => ({ ...m, status: 'mapped' as const })))).toBeNull()
    // files without a number come after the numbered ones of their kind
    expect(readingOrder({ kind: 'slides', fileName: 'Extra.pdf' }, { kind: 'slides', fileName: 'Lecture 12.pdf' })).toBeGreaterThan(0)
  })
})

const concept = (id: string, chapter: number, requires: string[] = []): CourseConcept => ({
  id,
  chapter,
  title: id,
  de: id,
  summary: `${id} summary`,
  why: '',
  requires,
  pages: [],
  refs: [],
  demos: [],
  tier: 'core'
})

function setup(): { ext: CourseExtension; course: Course } {
  const concepts = [
    concept('neuron', 1),
    concept('firing-rate', 1, ['neuron']),
    // mapped before the basics existed: no prerequisites
    concept('state-space', 7),
    concept('pca', 7, ['state-space'])
  ]
  const ext: CourseExtension = { version: 1, chapters: [], concepts, patches: {} }
  const course = { title: 'INI', chapters: [{ number: 1, title: 'Intro', de: 'Intro', pages: [] }], concepts } as unknown as Course
  return { ext, course }
}

describe('prerequisite review', () => {
  it('adds the missing links to concepts mapped before their basics', () => {
    const { ext, course } = setup()
    expect(needsPrereqReview(course, ext)).toBe(true)
    expect(buildPrereqPrompt(course)).toContain('- state-space [ch 7] state-space: state-space summary ← (none)')
    const out = applyPrereqReview(ext, course, { links: [{ conceptId: 'state-space', requires: ['firing-rate'] }] })
    expect(out.added).toBe(1)
    expect(out.ext.concepts.find((c) => c.id === 'state-space')?.requires).toEqual(['firing-rate'])
    // reviewed: not again until the map changes
    expect(needsPrereqReview(course, out.ext)).toBe(false)
    const grown = { ...course, concepts: [...course.concepts, concept('rnn', 8)] }
    expect(needsPrereqReview(grown, out.ext)).toBe(true)
  })

  it('ignores unknown ids, duplicates, self links and links that would close a cycle', () => {
    const { ext, course } = setup()
    const out = applyPrereqReview(ext, course, {
      links: [
        { conceptId: 'state-space', requires: ['made-up', 'state-space', 'pca', 'firing-rate', 'firing-rate'] },
        { conceptId: 'firing-rate', requires: ['neuron'] },
        { conceptId: 'neuron', requires: ['pca'] },
        { conceptId: 'not-in-map', requires: ['neuron'] },
        'junk'
      ]
    })
    // state-space ← firing-rate ← neuron, so neuron ← pca would close a cycle
    expect(out.added).toBe(1)
    expect(Object.fromEntries(out.ext.concepts.map((c) => [c.id, c.requires]))).toEqual({
      neuron: [],
      'firing-rate': ['neuron'],
      'state-space': ['firing-rate'],
      pca: ['state-space']
    })
  })

  it('never touches the concepts of a built-in course, and has nothing to do without added concepts', () => {
    const { ext, course } = setup()
    const own = { ...ext, concepts: ext.concepts.filter((c) => c.id !== 'state-space') }
    const out = applyPrereqReview(own, course, { links: [{ conceptId: 'state-space', requires: ['firing-rate'] }] })
    expect(out.added).toBe(0)
    expect(needsPrereqReview(course, { ...ext, concepts: [] })).toBe(false)
    expect(prereqStamp(course)).toBe(prereqStamp({ concepts: [...course.concepts].reverse() }))
  })
})
