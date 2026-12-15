import { describe, expect, it } from 'vitest'
import { DEMO_SESSIONS, demoBrief, expandDemoWidgets, isDemoId } from '../../src/renderer/src/engine/demoMode'
import type { Block } from '../../src/shared/types'

describe('demo mode', () => {
  it('swaps demo:<id> widget blocks for the ready-made widgets', () => {
    const blocks: Block[] = [
      { type: 'text', md: 'Look:' },
      { type: 'widget', widget: { code: 'demo:tangent-plane' } },
      { type: 'widget', widget: { code: ' demo:asm\n' } },
      { type: 'widget', widget: { code: 'K.demo({})' } },
      { type: 'widget', widget: { code: 'demo:nope' } }
    ]
    const out = expandDemoWidgets(blocks)
    expect(out[0]).toBe(blocks[0])
    expect(out[1].widget?.code).toContain('K.space')
    expect(out[1].widget?.title).toBe('Tangent plane and gradient')
    expect(out[2].widget?.code).toContain('K.asm(')
    expect(out[3]).toBe(blocks[3])
    expect(out[4]).toBe(blocks[4])
  })

  it('briefs the tutor on every widget of its session', () => {
    for (const d of DEMO_SESSIONS) {
      const b = demoBrief(d)
      for (const id of Object.keys(d.widgets)) expect(b).toContain(`demo:${id}`)
    }
    expect(demoBrief(DEMO_SESSIONS[1])).toContain('cmovg   %r8, %rax')
  })

  it('knows demo ids', () => {
    expect(isDemoId('c_demo_spca')).toBe(true)
    expect(isDemoId('s_demo_analysis')).toBe(true)
    expect(isDemoId('c_abc')).toBe(false)
  })
})

import { DEMO_SECONDS, goStep, heard, pace, startTour, STEPS, topicKey, topicsHeard, tour } from '../../src/renderer/src/engine/demoTour'

describe('demo tour', () => {
  it('budgets the steps to the talk length', () => {
    expect(STEPS.reduce((a, s) => a + s.sec, 0)).toBe(DEMO_SECONDS)
  })

  it('hears topics by word-start keys', () => {
    const tutor = STEPS.findIndex((s) => s.label === 'Tutor')
    const got = topicsHeard(tutor, 'So first it makes me predict, and when I answer wrong it finds the misconception.')
    expect(got).toContain(0)
    expect(got).toContain(1)
    expect(topicsHeard(tutor, 'unpredictable')).not.toContain(0)
  })

  it('ticks topics and tracks the pace', () => {
    const t0 = 1_000_000
    startTour(t0)
    heard(0, 'Here you see all courses and the daily target.')
    let t = tour.get()!
    expect(t.covered[topicKey(0, 0)]).toBe(true)
    expect(t.covered[topicKey(0, 1)]).toBe(true)
    expect(pace(t, t0 + 20_000).verdict).toBe('ok')
    expect(pace(t, t0 + 60_000).verdict).toBe('hurry')
    goStep(1, t0 + 60_000)
    t = tour.get()!
    expect(t.spent[0]).toBe(60)
    // arrived 35 s late at step 2: still behind at its start
    expect(Math.round(pace(t, t0 + 60_000).behind)).toBe(35)
    expect(pace(t, t0 + (DEMO_SECONDS + 1) * 1000).verdict).toBe('over')
  })
})
