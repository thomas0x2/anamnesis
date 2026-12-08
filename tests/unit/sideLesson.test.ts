// Side lessons: a question mid-session pauses the open card, the tutor's answer cards show at once (never queued
// behind the paused card), and Resume brings the paused card back. Also: review items are credited to the item a
// card was for, so a retry never ticks off a different topic, and a concept missed twice goes back to teaching.
import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent, AgentToolResult } from '@shared/agentTypes'
import { cardGist, itemIndexOf, itemsReached, stepsByItem } from '@shared/detour'
import { applyEvidence, needsReteach, newConceptState, type EvidenceInput } from '@shared/mastery'
import { rankConcepts } from '@shared/ordering'
import type { CardResponse, CourseConcept, LearnerModel, PracticeTarget, StepRecord } from '@shared/types'
import { ChatController, newChatRecord } from '../../src/renderer/src/engine/chat'
import { NOW } from './helpers'

vi.mock('@shared/agentTools', async (orig) => ({ ...(await orig<object>()), buildAgentSystemPrompt: () => 'system', agentTools: () => [] }))
vi.mock('@shared/exam', async (orig) => ({ ...(await orig<object>()), prepSummary: () => null }))

function setup(mode: 'review' | 'open' = 'review') {
  const sent: string[] = []
  const results: { callId: string; text: string }[] = []
  let emit: (e: AgentEvent) => void = () => {}
  const learner = { concepts: {} as LearnerModel['concepts'], profile: [] }
  const app = {
    course: { concepts: [{ id: 'rich', title: 'Richardson' }, { id: 'cheb', title: 'Chebyshev' }] },
    graph: { get: () => null, title: (id: string) => id },
    state: { get: () => ({ learner }) },
    cheatsheet: { get: () => ({ rules: { allowed: 'no' }, items: [] }) },
    study: { settings: { enabled: false }, agentNote: () => null, tutorActivity: () => {} },
    exam: { get: () => null },
    materials: { get: () => [] },
    recordCard: () => {},
    touchChatIndex: async () => {},
    backend: {
      writeJson: async () => {},
      agentStart: async (_req: unknown, onEvent: (e: AgentEvent) => void) => {
        emit = onEvent
        return { ok: true }
      },
      agentSend: async (_id: string, text: string) => {
        sent.push(text)
        return true
      },
      agentToolResult: async (_id: string, callId: string, r: AgentToolResult) => {
        results.push({ callId, text: r.text })
      },
      agentStop: async () => {}
    }
  }
  const chat = newChatRecord(mode, null, ['rich', 'cheb'], 'Test')
  const cc = new ChatController(app as never, chat, null)
  const ev = (e: Record<string, unknown>) => emit({ chatId: chat.id, ...e } as AgentEvent)
  const tick = () => new Promise((r) => setTimeout(r, 0))
  const ask = (callId: string, prompt: string, extra: Record<string, unknown> = {}) =>
    ev({ type: 'tool_call', callId, name: 'ask', args: { kind: 'review', interaction: { type: 'numeric', prompt, answer: '1' }, ...extra } })
  const explain = (callId: string, md: string) => ev({ type: 'tool_call', callId, name: 'explain', args: { title: md, blocks: [{ type: 'text', md }] } })
  const done = (step: number, score = 1): void =>
    (cc as unknown as { cardDone: (s: number, r: CardResponse) => void }).cardDone(step, {
      answer: '1',
      answerText: '1',
      score,
      verdict: score >= 0.8 ? 'correct' : 'incorrect',
      attempts: 1,
      hintsUsed: 0,
      revealed: false,
      confidence: 3,
      latencyMs: 1000,
      feedback: null,
      missing: null,
      at: new Date().toISOString()
    })
  // the card session records the response before the tutor hears of it (as on screen)
  const answer = (step: number, score = 1): void => {
    const cards = cc.cards as unknown as { updateStep: (i: number, fn: (r: StepRecord) => StepRecord) => void }
    cards.updateStep(step, (r) => ({ ...r, responses: { 0: { score } as CardResponse } }))
    done(step, score)
  }
  return { cc, sent, results, ev, tick, ask, explain, answer, learner }
}

describe('a question opens a side lesson', () => {
  it('pauses the open card, and the tutor’s cards show at once instead of queueing behind it', async () => {
    const t = setup()
    await t.cc.begin('start')
    t.ask('c1', 'Richardson: what do you divide by?')
    await t.tick()
    await t.cc.send('Can you derive Richardson from Taylor?')
    expect(t.cc.detour).toMatchObject({ step: 0, card: 0 })
    expect(t.results.at(-1)!.text).toMatch(/paused the card "Richardson: what do you divide by\?".*side lesson/s)
    // the paused card is not "the card above": the cursor is past it, so the thinking indicator can show
    expect(t.cc.cards.view.get().cursor).toEqual({ step: 0, card: 1 })
    t.explain('c2', 'Step 1: write the Taylor rows.')
    await t.tick()
    expect(t.cc.cards.view.get().cursor).toEqual({ step: 1, card: 0 })
    expect(t.cc.cards.s.steps[1].side).toBe(true)
    // a follow-up while a side card is open keeps the same paused card and shows the next side card at once
    await t.cc.send('And the whole derivation in one go?')
    expect(t.results.at(-1)).toMatchObject({ callId: 'c2' })
    expect(t.results.at(-1)!.text).toMatch(/In the side lesson, the learner wrote/)
    t.explain('c3', 'The whole derivation.')
    await t.tick()
    expect(t.cc.cards.view.get().cursor).toEqual({ step: 2, card: 0 })
    expect(t.cc.detour).toMatchObject({ step: 0 })
  })

  it('also pauses a card whose tool call is gone (the case in the screenshot): no card queues behind it', async () => {
    const t = setup()
    await t.cc.begin('start')
    t.ask('c1', 'Richardson retry')
    await t.tick()
    // the tutor process ended (app restarted, or the provider closed the turn): the card stays answerable
    t.ev({ type: 'exit' })
    await t.cc.send('I am confused, derive it again?')
    expect(t.cc.detour).toMatchObject({ step: 0 })
    expect(t.sent.at(-1)).toMatch(/paused the card "Richardson retry".*side lesson/s)
    t.explain('c2', 'Here is the derivation.')
    await t.tick()
    expect(t.cc.cards.view.get().cursor).toEqual({ step: 1, card: 0 })
  })

  it('Resume shows the paused card again at the end, and its answer reaches the tutor', async () => {
    const t = setup()
    await t.cc.begin('start')
    t.ask('c1', 'Divide by what?')
    await t.tick()
    await t.cc.send('Why?')
    t.explain('c2', 'Because the h^2 terms cancel.')
    await t.tick()
    // the learner is satisfied while the side card still waits for Continue
    await t.cc.resume()
    expect(t.cc.detour).toBeNull()
    expect(t.results.at(-1)).toMatchObject({ callId: 'c2' })
    expect(t.results.at(-1)!.text).toMatch(/closed the side lesson and went back to the paused card "Divide by what\?"/)
    const s = t.cc.cards.s
    expect(s.steps).toHaveLength(3)
    expect(s.steps[2]).toMatchObject({ resumeOf: 0 })
    expect(s.steps[2].side).toBeUndefined()
    expect(s.steps[0].resumedTo).toBe(2)
    expect(t.cc.cards.view.get().cursor).toEqual({ step: 2, card: 0 })
    t.ev({ type: 'turn_end', ok: true, costUsd: 0 })
    await t.tick()
    t.answer(2)
    await t.tick()
    expect(t.sent.at(-1)).toMatch(/After the side lesson the learner went back to the paused card "Divide by what\?" and answered it/)
  })

  it('in open chat with nothing open, a message is plain conversation', async () => {
    const t = setup('open')
    await t.cc.begin('start')
    t.ev({ type: 'turn_end', ok: true, costUsd: 0 })
    await t.cc.send('What is a spline?')
    expect(t.cc.detour).toBeNull()
    expect(t.sent.at(-1)).toBe('The learner wrote: "What is a spline?"')
  })
})

describe('review items', () => {
  const q = (conceptId: string): PracticeTarget => ({ conceptId, level: 1, cue: 'familiar', compose: [], mode: 'recall' })
  const step = (target: PracticeTarget | null, item?: number, extra: Partial<StepRecord> = {}): StepRecord =>
    ({ id: Math.random().toString(), phase: 'review', nodeId: null, target, step: { cards: [] }, responses: {}, ...(item !== undefined ? { item } : {}), ...extra }) as unknown as StepRecord

  it('a retry on an item is credited to that item, not to the next one in the list', () => {
    const queue = [q('canc'), q('fp'), q('taylor'), q('rich'), q('cheb'), q('trig')]
    const steps = [step(queue[0], 0), step(queue[1], 1), step(queue[2], 2), step(queue[3], 3), step(null), step(queue[3], 3)]
    const by = stepsByItem(steps, queue)
    expect(by.get(3)!.index).toBe(5)
    expect(by.has(4)).toBe(false)
    expect(itemsReached(steps, queue)).toBe(4)
  })

  it('older sessions without item numbers are matched by concept', () => {
    const queue = [q('rich'), q('cheb')]
    expect(itemIndexOf(step(q('cheb')), queue)).toBe(1)
    const steps = [step(queue[0]), step(queue[0]), step(queue[1])]
    expect(stepsByItem(steps, queue).get(0)!.index).toBe(1)
    expect(itemsReached(steps, queue)).toBe(2)
  })

  it('names the paused card briefly', () => {
    expect(cardGist({ kind: 'review', title: null, blocks: [], interaction: { type: 'numeric', prompt: 'What   is\n2+2?' } } as never)).toBe('What is 2+2?')
  })
})

describe('a concept missed twice goes back to teaching', () => {
  const ev = (kind: EvidenceInput['kind'], score: number): EvidenceInput => ({
    sessionId: 's',
    kind,
    conceptId: 'rich',
    score,
    hints: 0,
    attempts: 1,
    revealed: false,
    confidence: 3,
    level: 1,
    cue: null,
    summary: 'x',
    primary: true
  })
  const run = (...xs: EvidenceInput[]) => xs.reduce((cs, x) => applyEvidence(cs, x, NOW).state, newConceptState('rich'))

  it('one miss is not enough; two in a row are; a passed check clears it', () => {
    expect(needsReteach(run(ev('check', 1), ev('review', 0)))).toBe(false)
    expect(needsReteach(run(ev('check', 1), ev('review', 0), ev('review', 0.2)))).toBe(true)
    expect(needsReteach(run(ev('check', 1), ev('review', 0), ev('review', 0), ev('check', 1)))).toBe(false)
    // pretests do not count
    expect(needsReteach(run(ev('probe', 0), ev('predict', 0)))).toBe(false)
  })

  it('the plan offers the slipped concept as the next thing to learn, ahead of new topics', () => {
    const c = (id: string, requires: string[] = []): CourseConcept =>
      ({ id, chapter: 1, title: id, de: '', summary: '', why: '', requires, pages: [], refs: [], demos: [], tier: 'core' }) as CourseConcept
    const proficient = { ...run(ev('check', 1), ev('review', 1), ev('review', 1)), status: 'proficient' as const }
    const slipped = { ...run(ev('check', 1), ev('review', 0), ev('review', 0)), status: 'proficient' as const }
    const l: LearnerModel = { profile: [], concepts: { a: { ...proficient, conceptId: 'a' }, rich: slipped } }
    const order = rankConcepts([c('a'), c('new'), c('rich')], l).map((r) => r.concept.id)
    expect(order[0]).toBe('rich')
    expect(order).not.toContain('a')
  })
})
