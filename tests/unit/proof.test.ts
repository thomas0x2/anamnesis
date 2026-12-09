import { describe, expect, it } from 'vitest'
import { fakeResponse } from '../../src/shared/fakeTutor'
import { DEMO_PROOF } from '../../src/shared/fakeAgent'
import { normalizeInteraction, normalizeProof, type NormalizeContext } from '../../src/shared/normalize'
import {
  buildProofGradePrompt,
  describeProofAnswer,
  emptyProofAnswer,
  markProof,
  proofComplete,
  proofNudges,
  reasonBank,
  scoreProof,
  startOrder,
  type ProofAnswer
} from '../../src/shared/proof'
import { CORE_RULES } from '../../src/shared/prompts'
import { interactionSchema, proofGradeSchema } from '../../src/shared/schema'
import type { LlmRequest } from '../../src/shared/types'

const ctx: NormalizeContext = { conceptIds: new Set(['lagrange']), defaultConceptId: 'lagrange' }
const it0 = normalizeInteraction(DEMO_PROOF, ctx)!
const p = it0.proof!

const right: ProofAnswer = {
  kind: 'proof',
  order: p.steps.map((s) => s.id),
  fills: { s3: { d: '\\min(\\delta_1,\\delta_2)' } },
  whys: { s2: p.steps[1].why!, s4: 'triangle inequality' },
  writes: { s5: 'both terms are below eps/2 by step 2, so the sum is below eps' }
}

describe('normalizing proof cards', () => {
  it('keeps a well-formed proof', () => {
    expect(it0.type).toBe('proof')
    expect(p.steps.map((s) => s.task)).toEqual(['shown', 'why', 'fill', 'why', 'write'])
    expect(p.reasons).toHaveLength(3)
    expect(it0.allowVoice).toBe(true)
  })

  it('accepts the proof fields on the interaction itself and string steps', () => {
    const it = normalizeInteraction({ type: 'proof', prompt: '', hints: [], solution: '', claim: 'A', steps: ['a', { md: 'b', why: 'c', task: 'why' }] }, ctx)!
    expect(it.type).toBe('proof')
    expect(it.prompt).toBe('Work through the proof.')
    expect(it.proof!.steps.map((s) => [s.id, s.task])).toEqual([['1', 'shown'], ['2', 'why']])
  })

  it('downgrades broken steps and falls back to free when nothing is left to do', () => {
    const q = normalizeProof({
      claim: 'C',
      arrange: false,
      steps: [
        { id: 'a', md: 'x = [[1]]', task: 'fill', blanks: [{ id: '2', accepted: ['y'] }] },
        { id: 'b', md: 'because', task: 'why' },
        { id: 'a', md: 'dup id', task: 'write' }
      ]
    })!
    expect(q.steps.map((s) => s.task)).toEqual(['shown', 'shown', 'write'])
    expect(q.steps[0].md).toBe('x = …')
    expect(new Set(q.steps.map((s) => s.id)).size).toBe(3)
    expect(normalizeProof({ claim: 'C', steps: [{ md: 'a' }, { md: 'b' }] })).toBeNull()
    expect(normalizeInteraction({ type: 'proof', prompt: 'Prove it', hints: [], solution: 'S', proof: { claim: 'C', steps: [] } }, ctx)!.type).toBe('free')
  })

  it('shows written steps in an arranged proof', () => {
    const q = normalizeProof({ claim: 'C', arrange: true, steps: [{ md: 'a', task: 'write' }, { md: 'b' }, { md: 'c' }] })!
    expect(q.steps.every((s) => s.task === 'shown')).toBe(true)
  })
})

describe('grading proof cards', () => {
  it('marks a right answer correct once the written step passes', () => {
    const m = markProof(p, right, { s5: { score: 0.9, feedback: 'Right.' } })
    expect(m.steps.s3.fill).toEqual({ d: true })
    expect(m.steps.s2.why && m.steps.s4.why).toBe(true)
    expect(scoreProof(p, m)).toEqual({ score: 1, verdict: 'correct' })
    expect(proofNudges(p, m)).toEqual([])
  })

  it('gives partial credit and nudges without the answer', () => {
    const a: ProofAnswer = { ...right, fills: { s3: { d: 'delta1 + delta2' } }, whys: { ...right.whys, s4: 'the mean value theorem' } }
    const m = markProof(p, a, { s5: { score: 0.7, feedback: 'Which estimate?' } })
    const g = scoreProof(p, m)
    expect(g.verdict).toBe('partial')
    expect(g.score).toBeCloseTo((1 + 0 + 0 + 0.7) / 4, 1)
    expect(scoreProof(p, markProof(p, a, {})).verdict).toBe('incorrect')
    const n = proofNudges(p, m).join(' ')
    expect(n).toContain('step 3')
    expect(n).toContain('step 4')
    expect(n).not.toContain('min')
    expect(n).not.toContain('triangle')
    const d = describeProofAnswer(p, a, m)
    expect(d).toContain('[d]=delta1 + delta2 ✗')
    expect(d).toContain('key: triangle inequality')
    expect(d).toContain('step 5 written')
  })

  it('grades the order of an arranged proof and points at the first slip', () => {
    const q = normalizeProof({ claim: 'C', arrange: true, steps: [{ id: 'a', md: 'a' }, { id: 'b', md: 'b' }, { id: 'c', md: 'c' }, { id: 'd', md: 'd' }] })!
    const start = startOrder(q)
    expect(start).not.toEqual(['a', 'b', 'c', 'd'])
    expect([...start].sort()).toEqual(['a', 'b', 'c', 'd'])
    const m = markProof(q, { kind: 'proof', order: ['a', 'b', 'd', 'c'], fills: {}, whys: {}, writes: {} })
    expect(m.order).toMatchObject({ exact: false, firstWrong: 2 })
    expect(scoreProof(q, m).verdict).toBe('partial')
    expect(proofNudges(q, m)[0]).toContain('position 2')
    const ok = markProof(q, { kind: 'proof', order: ['a', 'b', 'c', 'd'], fills: {}, whys: {}, writes: {} })
    expect(scoreProof(q, ok).verdict).toBe('correct')
  })

  it('needs every part answered before it can be checked', () => {
    const e = emptyProofAnswer(p)
    expect(proofComplete(p, e)).toBe(false)
    expect(proofComplete(p, right)).toBe(true)
    expect(proofComplete(p, { ...right, writes: { s5: '  ' } })).toBe(false)
  })

  it('offers every justification once in the bank, in a stable order', () => {
    const bank = reasonBank(p)
    expect(bank).toContain('triangle inequality')
    expect(bank).toContain('the mean value theorem')
    expect(new Set(bank).size).toBe(bank.length)
    expect(reasonBank(p)).toEqual(bank)
  })

  it('asks the model to grade only the written steps, with the reference', () => {
    const prompt = buildProofGradePrompt(it0, right, ['s5'], 2, { s5: { score: 0.5, feedback: 'Which estimate?' } })
    expect(prompt).toContain('TO GRADE')
    expect(prompt.match(/TO GRADE/g)).toHaveLength(2) // the instruction and the one step
    expect(prompt).toContain('Let $\\delta =$ \\min(\\delta_1, \\delta_2).')
    expect(prompt).toContain('Which estimate?')
    expect(prompt).toContain('attempt 2')
  })

  it('has a demo grader for written steps', () => {
    const r = fakeResponse({ id: 'x', kind: 'grade', system: '', prompt: '', schema: proofGradeSchema, meta: { proofSteps: [{ id: 's5', text: right.writes.s5 }] } } as LlmRequest) as {
      steps: { id: string; score: number }[]
    }
    expect(r.steps[0]).toMatchObject({ id: 's5', score: 0.9 })
  })
})

describe('proof cards in the tutor contract', () => {
  it('is in the interaction schema and documented in the prompt', () => {
    const props = (interactionSchema as { properties: Record<string, unknown> }).properties
    expect(JSON.stringify(props.type)).toContain('proof')
    expect(props.proof).toBeTruthy()
    expect(CORE_RULES).toContain('# Proof cards')
    expect(CORE_RULES).toContain('- proof:')
  })
})
