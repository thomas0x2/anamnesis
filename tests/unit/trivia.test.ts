import { describe, expect, it } from 'vitest'
import { buildTriviaPrompt, conceptsToCover, emptyTrivia, fakeTrivia, mergeTrivia, normalizeTrivia, normalizeTriviaFile, pruneTrivia, rankTrivia, type TriviaFile, type TriviaItem } from '../../src/shared/trivia'
import { course } from './helpers'

const [c0, c1, c2, c3] = course.concepts

function item(id: string, conceptIds: string[]): TriviaItem {
  return { id, conceptIds, kind: 'history', title: `Story ${id}`, text: 'A true and interesting sentence about it.' }
}

describe('course trivia', () => {
  it('asks about met and upcoming concepts first, then the rest in chapter order, never twice', () => {
    const first = conceptsToCover(course, emptyTrivia(), [c3.id, 'not-a-concept', c3.id], 3)
    expect(first[0]).toBe(c3.id)
    expect(first).toHaveLength(3)
    expect(new Set(first).size).toBe(3)
    const file = mergeTrivia(emptyTrivia(), [], first)
    const next = conceptsToCover(course, file, [c3.id], 100)
    expect(next.some((id) => first.includes(id))).toBe(false)
    expect(next.length).toBe(course.concepts.length - 3)
  })

  it('sends only the map (titles and summaries), never more than the concepts asked about', () => {
    const p = buildTriviaPrompt(course, [c0.id, c1.id])
    expect(p).toContain(c0.title)
    expect(p).toContain(c1.id)
    expect(p).not.toContain(c2.id)
  })

  it('keeps only facts about concepts asked about, with sane lengths and no repeated titles', () => {
    const raw = {
      items: [
        { conceptIds: [c0.id, 'made-up'], kind: 'people', title: 'Named after a mathematician.', text: 'The method carries the name of the person who first published it in a letter.' },
        { conceptIds: ['made-up'], kind: 'history', title: 'Invented', text: 'This one is about a concept that does not exist in the map.' },
        { conceptIds: [c1.id], kind: 'odd', title: 'named after a mathematician', text: 'A repeated title is dropped even when its text differs.' },
        { conceptIds: [c1.id], kind: 'application', title: 'Short', text: 'Too short' },
        { conceptIds: [c1.id], kind: 'weird', title: 'Used in phones', text: 'x '.repeat(400) }
      ]
    }
    const out = normalizeTrivia(raw, [c0.id, c1.id])
    expect(out.map((x) => x.title)).toEqual(['Named after a mathematician', 'Used in phones'])
    expect(out[0].conceptIds).toEqual([c0.id])
    expect(out[1].kind).toBe('surprise')
    expect(out[1].text.length).toBeLessThanOrEqual(360)
  })

  it('prefers the session, then met, then upcoming concepts, and rotates through what was shown least recently', () => {
    const file: TriviaFile = { version: 1, covered: [], items: [item('a', [c0.id]), item('b', [c1.id]), item('c', [c2.id]), item('d', [c3.id])] }
    const ctx = { focus: [c2.id], met: [c0.id], next: [c1.id] }
    expect(rankTrivia(file, ctx, new Map(), 1).map((x) => x.id)).toEqual(['c', 'a', 'b'])
    expect(rankTrivia(file, { focus: [], met: [], next: [] }, new Map(), 1)).toHaveLength(4)
    const file2: TriviaFile = { ...file, items: [item('a', [c0.id]), item('e', [c0.id])] }
    const shown = new Map([['a', 5]])
    expect(rankTrivia(file2, ctx, shown, 3)[0].id).toBe('e')
  })

  it('forgets facts whose concepts left the map and reads damaged files safely', () => {
    const file: TriviaFile = { version: 1, covered: [c0.id, 'gone'], items: [item('a', [c0.id]), item('g', ['gone'])] }
    const p = pruneTrivia(file, course)
    expect(p.items.map((x) => x.id)).toEqual(['a'])
    expect(p.covered).toEqual([c0.id])
    expect(pruneTrivia(p, course)).toBe(p)
    expect(normalizeTriviaFile(null)).toEqual(emptyTrivia())
    expect(normalizeTriviaFile({ items: [{ id: 1 }, item('a', [c0.id])], covered: [3, 'x'] })).toEqual({ version: 1, items: [item('a', [c0.id])], covered: ['x'] })
  })

  it('has offline placeholders that pass its own checks', () => {
    const ids = [c0.id, c1.id]
    expect(normalizeTrivia(fakeTrivia(course, ids), ids)).toHaveLength(2)
  })
})
