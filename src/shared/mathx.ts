// A locked-down math.js instance: model-written expressions (plots, numeric answers) are evaluated
// with no access to import/createUnit/evaluate/parse from inside an expression.
import { all, create, type EvalFunction } from 'mathjs'

const math = create(all, {})
const compileExpr = math.compile.bind(math)
const parseExpr = math.parse.bind(math)
math.import(
  {
    import: () => {
      throw new Error('disabled')
    },
    createUnit: () => {
      throw new Error('disabled')
    },
    evaluate: () => {
      throw new Error('disabled')
    },
    parse: () => {
      throw new Error('disabled')
    },
    simplify: () => {
      throw new Error('disabled')
    },
    derivative: () => {
      throw new Error('disabled')
    },
    resolve: () => {
      throw new Error('disabled')
    }
  },
  { override: true }
)

const cache = new Map<string, EvalFunction | null>()

/** Normalize common notations: "**" → "^", unicode minus/pi/times, "ln" → "log". */
export function normalizeExpr(src: string): string {
  return src
    .replace(/\*\*/g, '^')
    .replace(/[−–]/g, '-')
    .replace(/[×·]/g, '*')
    .replace(/π/g, 'pi')
    .replace(/√\s*\(/g, 'sqrt(')
    .replace(/\bln\(/g, 'log(')
    .replace(/\bnp\./g, '')
    .trim()
}

export function compile(src: string): EvalFunction | null {
  const key = normalizeExpr(src)
  if (cache.has(key)) return cache.get(key) ?? null
  let fn: EvalFunction | null = null
  try {
    fn = compileExpr(key)
  } catch {
    fn = null
  }
  if (cache.size > 500) cache.clear()
  cache.set(key, fn)
  return fn
}

/** Evaluate a real-valued function of x; returns NaN where undefined or complex. */
export function makeFn(src: string, variable = 'x'): ((x: number) => number) | null {
  const c = compile(src)
  if (!c) return null
  const scope: Record<string, number> = {}
  return (x: number) => {
    scope[variable] = x
    try {
      const v = c.evaluate(scope) as unknown
      if (typeof v === 'number') return v
      if (v && typeof v === 'object' && 're' in (v as object)) {
        const z = v as { re: number; im: number }
        return Math.abs(z.im) < 1e-12 ? z.re : NaN
      }
      return Number(v)
    } catch {
      return NaN
    }
  }
}

/** Evaluate a constant expression like "1/3", "2^-3", "pi/4". */
export function evalNumber(src: string): number | null {
  if (src === null || src === undefined) return null
  const s = String(src).trim()
  if (!s) return null
  const direct = Number(s.replace(/,/g, '.'))
  if (!Number.isNaN(direct) && /^[-+]?[\d.,]+(e[-+]?\d+)?$/i.test(s)) return direct
  const c = compile(s.replace(/(\d),(\d)/g, '$1.$2'))
  if (!c) return null
  try {
    const v = c.evaluate({}) as unknown
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (v && typeof v === 'object' && 're' in (v as object)) {
      const z = v as { re: number; im: number }
      if (Math.abs(z.im) < 1e-12) return z.re
    }
    return null
  } catch {
    return null
  }
}

type MathNode = import('mathjs').MathNode
const CONSTANTS = new Set(['pi', 'e', 'i', 'E', 'PI', 'Infinity', 'NaN', 'true', 'false', 'phi', 'tau'])

/** Parse a learner-typed expression (same notations as compile), or null. */
function parseLoose(src: string): MathNode | null {
  const s = normalizeExpr(String(src ?? ''))
  if (!s || s.length > 200) return null
  try {
    return parseExpr(s) as MathNode
  } catch {
    return null
  }
}

/** The free variables of an expression (symbols that are not functions or constants). */
function freeSymbols(node: MathNode): string[] {
  const out = new Set<string>()
  node.traverse((n, path, parent) => {
    if ((n as { isSymbolNode?: boolean }).isSymbolNode && !(parent && (parent as { isFunctionNode?: boolean }).isFunctionNode && path === 'fn')) {
      const name = (n as unknown as { name: string }).name
      if (!CONSTANTS.has(name)) out.add(name)
    }
  })
  return [...out].sort()
}

/**
 * Whether two expressions with variables are the same function (e.g. "-x3-2*x2+u" and "u - 2 x2 - x3"):
 * both must use the same variables and agree at a handful of fixed sample points. Constant
 * expressions are left to evalNumber; plain words never match each other here.
 */
export function sameExpression(a: string, b: string): boolean {
  const na = parseLoose(a)
  const nb = parseLoose(b)
  if (!na || !nb) return false
  const va = freeSymbols(na)
  const vb = freeSymbols(nb)
  if (!va.length || va.join(',') !== vb.join(',')) return false
  // a lone word ("linear", "stable") is not an expression to compare
  if ((na as { isSymbolNode?: boolean }).isSymbolNode || (nb as { isSymbolNode?: boolean }).isSymbolNode) return false
  let fa: EvalFunction, fb: EvalFunction
  try {
    fa = na.compile()
    fb = nb.compile()
  } catch {
    return false
  }
  const seeds = [0.37, 1.21, 2.03, 0.83, 1.67, 2.71, 0.53]
  let compared = 0
  for (let k = 0; k < seeds.length; k++) {
    const scope: Record<string, number> = {}
    va.forEach((v, j) => (scope[v] = seeds[(k + 2 * j) % seeds.length] + 0.11 * j))
    let x: unknown, y: unknown
    try {
      x = fa.evaluate({ ...scope })
      y = fb.evaluate({ ...scope })
    } catch {
      return false
    }
    if (typeof x !== 'number' || typeof y !== 'number') return false
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (Math.abs(x - y) > 1e-9 + 1e-7 * Math.max(Math.abs(x), Math.abs(y))) return false
    compared++
  }
  return compared >= 3
}

const GREEK = /^(alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega)$/

/**
 * LaTeX for what a learner typed into a blank, for a live preview: "-x3-2*x2+u" gives
 * "-x_{3}-2x_{2}+u". Text that already is LaTeX (a backslash) is passed through. Returns null
 * when there is nothing worth previewing (empty, a plain number or word, or not an expression).
 */
export function exprToTex(src: string): string | null {
  const s = String(src ?? '').trim()
  if (!s) return null
  if (/\\[a-zA-Z]/.test(s) || /[_^]\{/.test(s)) return s.replace(/^\$+|\$+$/g, '')
  if (/^[-+]?[\d.,]+(e[-+]?\d+)?$/i.test(s) || /^[A-Za-z]+$/.test(s)) return null
  const node = parseLoose(s)
  if (!node) return null
  const sym = (name: string): string => {
    const m = /^([A-Za-z]+)_(\w+)$/.exec(name) ?? /^([A-Za-z]+?)(\d+)$/.exec(name)
    const base = m ? m[1] : name
    const b = GREEK.test(base) ? `\\${base}` : base.length > 1 ? `\\mathrm{${base}}` : base
    return m ? ` ${b}_{${m[2]}}` : ` ${b}`
  }
  try {
    return node.toTex({
      parenthesis: 'auto',
      implicit: 'hide',
      handler: (n: MathNode) => ((n as { isSymbolNode?: boolean }).isSymbolNode ? sym((n as unknown as { name: string }).name) : undefined)
    })
  } catch {
    return null
  }
}
