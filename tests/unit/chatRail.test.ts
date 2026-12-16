import { describe, expect, it } from 'vitest'
import { abbr } from '../../src/renderer/src/lib/courseName'

describe('folded sidebar course names', () => {
  it('keeps short names and shortens long ones to five letters', () => {
    expect(abbr('NumCS')).toBe('NumCS')
    expect(abbr('SPCA')).toBe('SPCA')
    expect(abbr('Analysis II')).toBe('AnaII')
    expect(abbr('Neuroinformatics')).toBe('Neuro')
    expect(abbr('  ')).toBe('?')
  })
})
