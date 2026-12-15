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
