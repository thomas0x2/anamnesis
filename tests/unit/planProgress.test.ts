// The dependency tree in agent sessions follows the learner's checks, so a skipped update_plan never leaves a step
// showing "now" or the goal unlearned (the case in the screenshot: session complete, 100% correct, tree stale).
import { describe, expect, it } from 'vitest'
import { settlePlan } from '../../src/shared/planProgress'
import type { Card, CardKind, CardResponse, PlanState, StepRecord } from '../../src/shared/types'

const plan = (): PlanState => ({
  plan: {
    goal: 'Compile and trace',
    approach: '',
    nodes: [
      { id: 'n1', title: 'Trace the body', detail: '', kind: 'known', requires: [], conceptId: null },
      { id: 'n2', title: 'Express repetition', detail: '', kind: 'new', requires: ['n1'], conceptId: null },
      { id: 'n3', title: 'Separate the compare', detail: '', kind: 'new', requires: ['n1'], conceptId: null },
      { id: 'g', title: 'Compile and trace', detail: '', kind: 'goal', requires: ['n2', 'n3'], conceptId: null }
    ]
  } as unknown as PlanState['plan'],
  nodeState: { n1: 'known', n2: 'done', n3: 'active', g: 'pending' },
  attempts: {},
  confirmed: true
})

const card = (kind: CardKind, nodeId: string | null = null): Card => ({
  kind,
  title: null,
  nodeId,
  blocks: [],
  interaction: kind === 'explain' ? null : ({ type: 'mcq', prompt: 'q', conceptIds: [] } as unknown as Card['interaction']),
  speech: null
})
const resp = (score: number, extra: Partial<CardResponse> = {}): CardResponse =>
  ({ answer: 'a', answerText: 'a', score, verdict: score >= 0.8 ? 'correct' : 'incorrect', attempts: 1, hintsUsed: 0, revealed: false, confidence: 3, latencyMs: 1, feedback: null, missing: null, at: '', ...extra }) as CardResponse
const step = (c: Card, r?: CardResponse, extra: Partial<StepRecord> = {}): StepRecord =>
  ({ id: Math.random().toString(), phase: 'teach', nodeId: null, target: null, step: { cards: [c] }, responses: r ? { 0: r } : {}, createdAt: '', completedAt: null, durationMs: null, model: null, ...extra }) as unknown as StepRecord

describe('settlePlan', () => {
  it('marks a node learned when its check passes, and the goal once the explain-back passes', () => {
    const steps = [step(card('predict', 'n3'), resp(0)), step(card('explain', 'n3')), step(card('check', 'n3'), resp(1))]
    const live = settlePlan(plan(), steps)
    expect(live).toMatchObject({ n3: 'done', g: 'pending' })
    const all = [...steps, step(card('reflect'), resp(0.9))]
    expect(settlePlan(plan(), all)).toMatchObject({ n1: 'known', n2: 'done', n3: 'done', g: 'done' })
  })

  it('credits a check without a nodeId to the node the cards before it were for', () => {
    const steps = [step(card('explain', 'n3')), step(card('check'), resp(1)), step(card('check', 'g'), resp(1))]
    expect(settlePlan(plan(), steps)).toMatchObject({ n3: 'done', g: 'done' })
  })

  it('falls back to the current node when no card named one', () => {
    expect(settlePlan(plan(), [step(card('check'), resp(1))], { currentNodeId: 'n3' })).toMatchObject({ n3: 'done' })
  })

  it('the goal waits for the steps before it', () => {
    const p = plan()
    p.nodeState.n2 = 'pending'
    expect(settlePlan(p, [step(card('check', 'n3'), resp(1)), step(card('reflect'), resp(1))])).toMatchObject({ n2: 'pending', g: 'pending' })
  })

  it('a failed or revealed check does not count; at the end nothing stays "now"', () => {
    const steps = [step(card('check', 'n3'), resp(1, { revealed: true }))]
    expect(settlePlan(plan(), steps)).toBeNull()
    expect(settlePlan(plan(), steps, { final: true })).toMatchObject({ n3: 'shaky' })
    expect(settlePlan(plan(), [step(card('explain', 'n3'))], { final: true })).toMatchObject({ n3: 'pending' })
  })

  it('a later pass after a miss counts, and the last check decides', () => {
    expect(settlePlan(plan(), [step(card('check', 'n3'), resp(0)), step(card('check', 'n3'), resp(1))])).toMatchObject({ n3: 'done' })
  })

  it('never undoes what the tutor marked learned, and a side lesson check needs its node named', () => {
    const steps = [step(card('explain', 'n3')), step(card('check'), resp(1), { side: true }), step(card('check', 'n2'), resp(0))]
    expect(settlePlan(plan(), steps)).toBeNull()
  })
})
