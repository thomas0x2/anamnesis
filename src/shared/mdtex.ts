// Normalizing model-written Markdown and LaTeX before rendering. Pure string functions, unit tested.
// Common model habits fixed here: \( \) and \[ \] delimiters, $$ inside running text, and
// double-escaped commands ("\\frac" written for "\frac").

const COMMANDS =
  'frac|dfrac|tfrac|sum|prod|int|oint|sqrt|alpha|beta|gamma|delta|epsilon|varepsilon|lambda|mu|nu|sigma|omega|pi|theta|vartheta|phi|varphi|psi|chi|rho|tau|kappa|xi|eta|zeta|ell|cdot|cdots|ldots|dots|vdots|ddots|le|ge|leq|geq|neq|approx|equiv|sim|infty|mathbb|mathcal|mathrm|mathbf|mathit|boldsymbol|text|textbf|operatorname|left|right|big|Big|bigg|partial|nabla|hat|bar|tilde|vec|widehat|overline|underline|overbrace|underbrace|max|min|log|ln|exp|sin|cos|tan|arccos|arcsin|in|notin|subset|subseteq|cup|cap|to|mapsto|rightarrow|Rightarrow|leftarrow|iff|implies|quad|qquad|times|binom|displaystyle|lim|sup|inf|det|top|Delta|Omega|Lambda|Phi|Sigma|Gamma|Theta|Pi|Psi|Xi|forall|exists|pm|mp|circ|ast|star|langle|rangle|lfloor|rfloor|lceil|rceil|mid|lVert|rVert|Vert|colon|bmod|pmod|mathscr|mathfrak|prime|emptyset|varnothing|odot|otimes|oplus|dagger|perp|parallel|angle|boxed|underset|overset|stackrel|limits|rank|dim|ker|Re|Im|arg|deg|gcd|hbar'
const DOUBLE_ESCAPED = new RegExp(`(?<!\\\\)(?:\\\\\\\\\\\\\\\\|\\\\\\\\)(${COMMANDS})(?![a-zA-Z])`, 'g')

/** Fix double-escaped commands (\\frac, or \\\\frac after two rounds of JSON) without touching genuine line breaks (\\) in matrices. */
export function fixTex(s: string): string {
  return s.replace(DOUBLE_ESCAPED, '\\$1')
}

/** Clearly TeX: a command, ^, _ or braces. Used to tell math from prices. */
const texish = (x: string): boolean => /\\[a-zA-Z]|[\^_{}]/.test(x)
/** "5 and " between two escaped dollars is two prices, not math. */
const priceLike = (x: string): boolean => !texish(x) && /^\s*\d[\d.,']*\s/.test(x)

// The inside of an inline math span: anything but $, across single line breaks but not blank lines.
const IN = String.raw`((?:[^$\n]|\n(?![ \t]*\n))+?)`
// One to four backslashes: models escape the dollar for Markdown, and some escape that backslash again (JSON).
const ESC = String.raw`\\{1,4}`
const BOTH = new RegExp(String.raw`${ESC}\$${IN}${ESC}\$`, 'g')
const LEFT = new RegExp(String.raw`(^|[^\\])${ESC}\$${IN}(?<!\\)\$`, 'g')
const RIGHT = new RegExp(String.raw`(^|[^\\$])\$${IN}${ESC}\$`, 'g')
const BRACKET = new RegExp(String.raw`${ESC}\[([\s\S]+?)${ESC}\]`, 'g')
const PAREN = new RegExp(String.raw`${ESC}\(([\s\S]+?)${ESC}\)`, 'g')

/** Repair math delimiters in prose (never inside code). */
function fixDelimiters(prose: string): string {
  let s = prose
  // Dollar signs that look right but are not "$" to the parser: HTML entities, full-width and small dollar signs.
  s = s.replace(/&#0*36;|&#x0*24;|&dollar;/gi, '$').replace(/[＄﹩]/g, '$')
  // Escaped delimiters (\$x\$, \\$x\\$) would render literally. A span closed by another escaped $ is math,
  // unless it reads like two prices; a lone \$5 stays.
  s = s.replace(BOTH, (m, x: string) => (priceLike(x) ? m : `$${x}$`))
  // Half-escaped spans (\$x^2$ or $x^2\$) render as literal text too: repaired only when the inside is clearly TeX.
  s = s.replace(LEFT, (m, pre: string, x: string) => (texish(x) ? `${pre}$${x}$` : m))
  s = s.replace(RIGHT, (m, pre: string, x: string) => (texish(x) ? `${pre}$${x}$` : m))
  // \[ \] and \( \) (also with doubled backslashes) are not math to the Markdown parser.
  s = s.replace(BRACKET, (_m, x: string) => `\n$$\n${x.trim()}\n$$\n`)
  s = s.replace(PAREN, (_m, x: string) => `$${x.trim()}$`)
  return s
}

/** Apply fn to the prose only: fenced code blocks and inline code spans are left exactly as written. */
function outsideCode(src: string, fn: (prose: string) => string): string {
  const parts = src.split(/(^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$|`+[^`\n]*?`+)/m)
  // split keeps the code segments at the odd indexes
  return parts.map((p, i) => (i % 2 ? p : fn(p))).join('')
}

export function normalizeMd(src: string): string {
  let s = outsideCode(fixTex(String(src ?? '')), fixDelimiters)
  // $$...$$ inside a running line (not a list item or table row) becomes its own display block
  s = s
    .split('\n')
    .map((line) => {
      if (!line.includes('$$') || /^\s*([-*+]|\d+\.)\s/.test(line) || line.trim().startsWith('|')) return line
      const t = line.trim()
      if (t === '$$') return line
      if (/^\$\$[\s\S]*\$\$$/.test(t) && t.length > 4) return `\n$$\n${t.slice(2, -2).trim()}\n$$\n`
      return line.replace(/\s*\$\$([^$]+?)\$\$\s*/g, (_m, x: string) => `\n\n$$\n${x.trim()}\n$$\n\n`)
    })
    .join('\n')
  return s
}

/** A whole line that is one inline code span ("`incl %eax`", also with blanks inside). */
const WRAPPED = /^(\s*)`([^`]*)`\s*$/
/** A line that is only a blank ("[[2]]"). */
const BLANK_LINE = /^\s*\[\[[^\]]+\]\]\s*$/

/** Whether one line of a template reads as code rather than prose. */
function codeLine(line: string): boolean {
  if (WRAPPED.test(line)) return true
  return (
    /^\s*\.?[A-Za-z_][\w.$]*:\s*(#.*|\/\/.*)?$/.test(line) || // assembly label (.Lbody:, loop:)
    /%[a-z]{2,4}\b|%r\d+[bwd]?\b/.test(line) || // AT&T register
    /[;{}]\s*(\/\/.*)?$/.test(line) || // C, Java, JS statement or block
    /^(?: {2,}|\t)\S/.test(line) || // indented body
    /^\s*(#include|#define|\/\/|def |class |import |from \S+ import|return\b|for\b|while\b|if\b.*:$)/.test(line) ||
    /(==|!=|->|<<|>>|\+\+|\+=|-=|::)/.test(line)
  )
}

/**
 * Whether a fill template is code (shown verbatim in mono) rather than Markdown with math. A
 * template with $…$ math is Markdown even when it has line breaks and "=" (e.g. one rate per line,
 * "$\dot x_1$ = [[1]]"); a lone "$" as in AT&T assembly ("movq $1, %rax") is not math. A fenced
 * ``` block is always code (see fillSegments).
 */
export function isCodeTemplate(template: string): boolean {
  if (/^[ \t]*(```|~~~)/m.test(template)) return true
  if (/\$\$|\$\S(?:[^$\n]*\S)?\$/.test(template)) return false
  if (!/\n/.test(template)) return false
  if (/(=|\(|def |import |np\.|return|for )/.test(template) && !/[.!?]\s*$/.test(template.split('\n')[0])) return true
  // lines that are only a blank say nothing either way; most of the rest must look like code
  const lines = template.split('\n').filter((l) => l.trim() && !BLANK_LINE.test(l))
  const code = lines.filter(codeLine).length
  return code >= 2 && code * 2 >= lines.length
}

export interface FillSegment {
  kind: 'code' | 'text'
  text: string
  /** The fence's language tag (```asm), if any. */
  lang?: string
}

/** Drop blank edge lines, unwrap lines written as one inline code span each, and remove the common indent. */
function cleanCode(src: string): string {
  let lines = src.replace(/\r/g, '').split('\n')
  while (lines.length && !lines[0].trim()) lines.shift()
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  const nonEmpty = lines.filter((l) => l.trim())
  if (nonEmpty.some((l) => WRAPPED.test(l))) lines = lines.map((l) => l.replace(WRAPPED, '$1$2'))
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length))
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join('\n')
}

const FENCE = /^[ \t]*(```+|~~~+)[ \t]*([\w+#.-]*)[^\n]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm

/**
 * Split a fill template into prose (Markdown with math) and code listings. Fenced blocks are code;
 * an unclosed fence runs to the end; a template without fences is one code listing if it reads as
 * code (isCodeTemplate), else one prose segment. Blanks [[id]] stay in place in either kind.
 */
export function fillSegments(template: string): FillSegment[] {
  const t = String(template ?? '').replace(/\r/g, '')
  const out: FillSegment[] = []
  const pushText = (x: string): void => {
    if (x.trim()) out.push({ kind: 'text', text: x.replace(/^\n+|\n+$/g, '') })
  }
  let last = 0
  for (const m of t.matchAll(FENCE)) {
    pushText(t.slice(last, m.index))
    out.push({ kind: 'code', text: cleanCode(m[3]), lang: m[2] || undefined })
    last = m.index! + m[0].length
  }
  let rest = t.slice(last)
  const open = /^[ \t]*(```+|~~~+)[ \t]*([\w+#.-]*)[^\n]*(\n|$)/m.exec(rest)
  if (open) {
    pushText(rest.slice(0, open.index))
    const body = cleanCode(rest.slice(open.index + open[0].length))
    if (body.trim()) out.push({ kind: 'code', text: body, lang: open[2] || undefined })
    rest = ''
  }
  if (out.length) {
    pushText(rest)
    return out
  }
  if (isCodeTemplate(t)) return [{ kind: 'code', text: cleanCode(t) }]
  return [{ kind: 'text', text: t }]
}
