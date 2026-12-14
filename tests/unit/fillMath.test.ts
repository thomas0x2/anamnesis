import { describe, expect, it } from 'vitest'
import { blankMatches } from '../../src/shared/grading'
import { exprToTex, sameExpression } from '../../src/shared/mathx'
import { fillSegments, isCodeTemplate } from '../../src/shared/mdtex'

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

describe('code fill templates', () => {
  const listing = '    movl $0, %eax\n    [[1]]\n.Lbody:\n    incl %eax\n    incl %edi\n.Ltest:\n    [[2]]\n    [[3]]\n    ret'
  const want = 'movl $0, %eax\n[[1]]\n.Lbody:\nincl %eax\nincl %edi\n.Ltest:\n[[2]]\n[[3]]\nret'.replace(/^(movl|\[\[|incl|ret)/gm, '    $1')

  it('keeps a fenced listing as one code segment, prose around it as text', () => {
    const segs = fillSegments('Complete the jump-to-middle translation.\n\n```asm\n' + listing + '\n```\nUse AT&T syntax.')
    expect(segs.map((s) => s.kind)).toEqual(['text', 'code', 'text'])
    expect(segs[1]).toEqual({ kind: 'code', text: want, lang: 'asm' })
    expect(segs[0].text).toBe('Complete the jump-to-middle translation.')
  })
  it('accepts ~~~ fences and an unclosed fence', () => {
    expect(fillSegments('~~~c\nint x = [[1]];\n~~~')).toEqual([{ kind: 'code', text: 'int x = [[1]];', lang: 'c' }])
    expect(fillSegments('Fill in:\n```\nfor (i = 0; [[1]]; i++)\n  s += i;')[1]).toEqual({ kind: 'code', text: 'for (i = 0; [[1]]; i++)\n  s += i;', lang: undefined })
  })
  it('reads an unfenced assembly listing as one code listing (labels, registers, indentation)', () => {
    expect(isCodeTemplate(listing)).toBe(true)
    expect(fillSegments(listing)).toEqual([{ kind: 'code', text: want }])
  })
  it('joins lines written as one inline code span each into one listing', () => {
    const t = '`movl $0, %eax`\n[[1]]\n.Lbody:\n`incl %eax`\n`incl %edi`\n.Ltest:\n[[2]]\n[[3]]\n`ret`'
    expect(fillSegments(t)).toEqual([{ kind: 'code', text: 'movl $0, %eax\n[[1]]\n.Lbody:\nincl %eax\nincl %edi\n.Ltest:\n[[2]]\n[[3]]\nret' }])
  })
  it('reads C and Python listings as code', () => {
    expect(isCodeTemplate('int sum(int *a, int n) {\n  int s = 0;\n  [[1]]\n}')).toBe(true)
    expect(isCodeTemplate('while x > 0:\n    x = [[1]]')).toBe(true)
  })
  it('leaves prose and math templates as Markdown', () => {
    expect(fillSegments('The rate is [[1]].')).toEqual([{ kind: 'text', text: 'The rate is [[1]].' }])
    expect(fillSegments('$\\dot x_1$ = [[1]]\n\n$\\dot x_2$ = [[2]]')[0].kind).toBe('text')
    expect(isCodeTemplate('The first pole is at [[1]].\nThe second one is at [[2]].')).toBe(false)
    expect(isCodeTemplate('Answer:\nThe loop runs [[1]] times.')).toBe(false)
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
