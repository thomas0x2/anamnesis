import { describe, expect, it } from 'vitest'
import { isDemoChatId } from '../../src/renderer/src/engine/demoChats'

describe('demo sessions from the presenter branch', () => {
  it('are told apart from the learner’s own chats', () => {
    expect(isDemoChatId('c_demo_spca_mj4x1')).toBe(true)
    expect(isDemoChatId('s_demo_analysis')).toBe(true)
    expect(isDemoChatId('c_m4k2demo')).toBe(false)
    expect(isDemoChatId(null)).toBe(false)
  })
})
