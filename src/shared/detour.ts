// Side lessons in agent sessions: the learner pauses the card they are on to ask the tutor something, the tutor
// teaches it with its full toolset, and a Resume button shows the paused card again where the conversation is.
import type { Card, PracticeTarget, StepRecord } from './types'

/** A practice or review item step. A paused card that was shown again later counts once, as the later step. */
export function isItemStep(r: StepRecord): boolean {
  return !!r.target && r.resumedTo === undefined
}

/** What the paused card was, in a few words, for the tutor and the Resume bar. */
export function cardGist(card: Card | undefined, max = 120): string {
  if (!card) return ''
  const t = (card.interaction?.type !== 'continue' ? card.interaction?.prompt : null) || card.title || card.blocks.find((b) => b.type === 'text')?.md || ''
  const flat = String(t).replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** The Resume button's words: back to a question, an item or a lesson card. */
export function resumeLabel(card: Card | undefined, item: boolean): string {
  if (!card) return 'Resume'
  if (item) return 'Back to the item'
  if (!card.interaction || card.interaction.type === 'continue') return 'Back to the lesson'
  return 'Back to the question'
}

/**
 * Which session item (index into the queue) a step belongs to. A retry or a resumed card is another step for the
 * same item, so items are matched by what they are for, never by counting steps.
 */
export function itemIndexOf(r: StepRecord, queue: PracticeTarget[]): number {
  if (!r.target) return -1
  if (typeof r.item === 'number' && r.item >= 0 && r.item < queue.length) return r.item
  const t = r.target
  const same = queue.findIndex((q) => q.conceptId === t.conceptId && q.level === t.level && q.cue === t.cue)
  return same >= 0 ? same : queue.findIndex((q) => q.conceptId === t.conceptId)
}

/** The latest step for each session item (a retry replaces the earlier attempt). */
export function stepsByItem(steps: StepRecord[], queue: PracticeTarget[]): Map<number, { rec: StepRecord; index: number }> {
  const out = new Map<number, { rec: StepRecord; index: number }>()
  steps.forEach((rec, index) => {
    if (!isItemStep(rec)) return
    const i = itemIndexOf(rec, queue)
    if (i >= 0) out.set(i, { rec, index })
  })
  return out
}

/** How many different items the session has reached so far. */
export function itemsReached(steps: StepRecord[], queue: PracticeTarget[]): number {
  const seen = new Set<number>()
  let unmatched = 0
  for (const r of steps) {
    if (!isItemStep(r)) continue
    const i = itemIndexOf(r, queue)
    if (i >= 0) seen.add(i)
    else unmatched++
  }
  return seen.size + unmatched
}
