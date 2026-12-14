import { describe, expect, it } from 'vitest'
import { normalizeBlock } from '../../src/shared/normalize'
import { alignTable } from '../../src/shared/table'

describe('table alignment', () => {
  it('keeps an empty corner header the tutor wrote', () => {
    const b = normalizeBlock({ type: 'table', table: { headers: ['', 'Digital simulation', 'Biological neuron'], rows: [['Clock?', 'CPU', 'none']] } })
    expect(b?.table?.headers).toEqual(['', 'Digital simulation', 'Biological neuron'])
  })

  it('adds the missing corner when the header is one cell short', () => {
    const b = normalizeBlock({
      type: 'table',
      table: { headers: ['Digital simulation', 'Biological neuron'], rows: [['What happens?', 'a number updates', 'voltage decays'], ['What changes it?', 'a parameter', 'the decay rate']] }
    })
    expect(b?.table?.headers).toEqual(['', 'Digital simulation', 'Biological neuron'])
    expect(b?.table?.rows[1]).toEqual(['What changes it?', 'a parameter', 'the decay rate'])
  })

  it('fills short body rows at the end and leaves matching tables alone', () => {
    expect(alignTable(['A', 'B', 'C'], [['1', '2'], ['1', '2', '3']])).toEqual({ headers: ['A', 'B', 'C'], rows: [['1', '2', ''], ['1', '2', '3']] })
    expect(alignTable(['A', 'B'], [['1', '2']])).toEqual({ headers: ['A', 'B'], rows: [['1', '2']] })
  })

  it('drops trailing empty headers and an all-empty header row', () => {
    expect(alignTable(['A', 'B', ''], [['1', '2']]).headers).toEqual(['A', 'B'])
    expect(alignTable(['', ''], [['1', '2']]).headers).toEqual([])
    expect(normalizeBlock({ type: 'table', table: { headers: ['', ''], rows: [] } })).toBeNull()
  })
})
