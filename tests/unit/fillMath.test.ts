import { describe, expect, it } from 'vitest'
import { blankMatches } from '../../src/shared/grading'
import { exprToTex, sameExpression } from '../../src/shared/mathx'
import { isCodeTemplate } from '../../src/shared/mdtex'

describe('fill templates', () => {
  it('treats a template with $...$ math as Markdown, even with line breaks and "="', () => {
    expect(isCodeTemplate('$\\dot x_1$ = [[1]]\n\n$\\dot x_2$ = [[2]]\n\nType `x1`, `x2`.')).toBe(false)
    expect(isCodeTemplate('$$y = [[1]]$$')).toBe(false)
  })
  it('keeps code templates as code, also AT&T assembly with a lone $', () => {
    expect(isCodeTemplate('def f(x):\n    return [[1]]')).toBe(true)
    expect(isCodeTemplate('movq $1, %rax\nmovq (%rdi), [[1]]  # $8 later')).toBe(true)
    expect(isCodeTemplate('The rate is [[1]].')).toBe(false)
  })
})

describe('blank math preview', () => {
  it('renders typed expressions with subscripts', () => {
    expect(exprToTex('-x3-2*x2+u')).toBe('- x_{3}-2\\cdot x_{2}+ u')
    expect(exprToTex('x_1^2/(2*alpha)')).toContain('\\alpha')
    expect(exprToTex('\\frac{1}{2}')).toBe('\\frac{1}{2}')
  })
  it('skips plain numbers, words and junk', () => {
    expect(exprToTex('3')).toBeNull()
    expect(exprToTex('linear')).toBeNull()
    expect(exprToTex('')).toBeNull()
    expect(exprToTex('2*(')).toBeNull()
  })
})

describe('equivalent expressions in blanks', () => {
  it('accepts any equivalent form of an expression in variables', () => {
    expect(sameExpression('-x3-2*x2+u', 'u - 2 x2 - x3')).toBe(true)
    expect(blankMatches(['-x3-2*x2+u'], 'u-x3-2x2')).toBe(true)
    expect(blankMatches(['x1*x2'], 'x2 * x1')).toBe(true)
  })
  it('rejects different expressions and different variables', () => {
    expect(blankMatches(['-x3-2*x2+u'], '-x3-2*x2-u')).toBe(false)
    expect(blankMatches(['x2'], 'x3')).toBe(false)
    expect(blankMatches(['x1+x2'], 'x1+x2+x3-x3+y-y')).toBe(false)
    expect(sameExpression('stable', 'unstable')).toBe(false)
  })
})
