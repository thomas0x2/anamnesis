// The control-systems part of the widget kit (kit-control.js): its numbers against textbook results, the
// drawing helpers in a real browser (Playwright, skipped where it is not installed), and when the tutor gets its doc.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CONTROL_KIT_DOC, isControlCourse } from '../../src/shared/controlKitDoc'
import { coreRules } from '../../src/shared/prompts'
import type { Course } from '../../src/shared/types'

const kitJs = readFileSync(resolve('src/renderer/src/widgets/kit.js'), 'utf8')
const controlJs = readFileSync(resolve('src/renderer/src/widgets/kit-control.js'), 'utf8')

type C = [number, number]
type Sys = {
  str(): string
  poles(): C[]
  zeros(): C[]
  dcGain(): number
  isStable(): boolean
  times(o: Sys | number): Sys
  plus(o: Sys | number): Sys
  feedback(h?: Sys | number, sign?: number): Sys
  sensitivity(): Sys
  margins(): { gm: number | null; gmDb: number | null; wpc: number | null; pm: number | null; wc: number | null }
  at(w: number): { mag: number; db: number; deg: number }
  step(tEnd?: number, n?: number): { t: number[]; y: number[] }
  response(u: (t: number) => number, tEnd?: number, n?: number): { t: number[]; y: number[] }
  stepInfo(o?: { d?: number }): { final: number; Mp: number; Tp: number; T90: number; Td: number }
}
type KControl = {
  tf(n: number[], d?: number[], o?: { delay?: number }): Sys & { s?: Sys }
  zpk(z: (number | C)[], p: (number | C)[], k?: number, o?: { delay?: number }): Sys
  ss(A: number[][], B: number[][], C: number[][], D?: number): Sys
  pid(kp: number, ki?: number, kd?: number, tau?: number): Sys
  pade(T: number, order?: number): Sys
  roots(p: number[]): C[]
  rlocusData(L: Sys, o?: object): { branches: C[][]; zeros: C[] }
}

// the math needs no DOM: run the extension against a stub kit
const ctx: { window: { K: Record<string, unknown> } } = { window: { K: { fmt: (v: number) => String(+v.toPrecision(4)) } } }
runInNewContext(controlJs, ctx)
const K = ctx.window.K as unknown as KControl

const close = (a: number, b: number, tol = 1e-6): void => expect(Math.abs(a - b)).toBeLessThan(tol * (1 + Math.abs(b)))
const sortRe = (r: C[]): C[] => [...r].sort((a, b) => a[0] - b[0] || a[1] - b[1])

describe('control systems: numbers', () => {
  it('finds roots, conjugate pairs exact', () => {
    const r = sortRe(K.roots([1, 6, 11, 6]))
    r.forEach((x, i) => close(x[0], [-3, -2, -1][i]))
    const q = K.roots([1, 2, 5])
    expect(q.map((x) => x[1]).sort()).toEqual([-2, 2])
    q.forEach((x) => close(x[0], -1))
    expect(K.roots([1, 0, 0]).every((x) => x[0] === 0 && x[1] === 0)).toBe(true)
  })

  it('builds systems from coefficients, zeros/poles/gain and state space', () => {
    expect(K.tf([2], [1, 3, 2]).str()).toBe('2 / (s² + 3s + 2)')
    expect(K.zpk([-1], [0, [-1, 2]], 5).str()).toBe('(5s + 5) / (s³ + 2s² + 5s)')
    expect(K.ss([[0, 1], [-2, -3]], [[0], [1]], [[1, 0]], 0).str()).toBe('1 / (s² + 3s + 2)')
    expect(K.pid(2, 1, 0.5, 0.01).str()).toBe('(52s² + 201s + 100) / (s² + 100s)')
    expect(K.pade(1, 2).str()).toBe('(s² − 6s + 12) / (s² + 6s + 12)')
  })

  it('closes the loop, with S + T = 1', () => {
    const L = K.zpk([], [-1, -2, -3], 10)
    const T = L.feedback()
    expect(T.str()).toBe('10 / (s³ + 6s² + 11s + 16)')
    close(T.dcGain(), 10 / 16)
    expect(T.isStable()).toBe(true)
    const S = L.sensitivity()
    for (const w of [0.1, 1, 10]) {
      const a = T.at(w)
      const b = S.at(w)
      const re = a.mag * Math.cos((a.deg * Math.PI) / 180) + b.mag * Math.cos((b.deg * Math.PI) / 180)
      const im = a.mag * Math.sin((a.deg * Math.PI) / 180) + b.mag * Math.sin((b.deg * Math.PI) / 180)
      close(re, 1)
      close(im, 0, 1e-9)
    }
    // an unstable open loop made stable by feedback
    expect(K.zpk([], [1], 2).feedback().isStable()).toBe(true)
    expect(K.zpk([], [1], 0.5).feedback().isStable()).toBe(false)
  })

  it('computes gain and phase margins', () => {
    // 10/((s+1)(s+2)(s+3)): phase −180° at ω = √11 where |L| = 1/6
    const m = K.zpk([], [-1, -2, -3], 10).margins()
    close(m.wpc!, Math.sqrt(11))
    close(m.gm!, 6)
    close(m.wc!, 1)
    close(m.pm!, 90)
    // with a delay: 2/(s+1)·e^(−0.5s), ωc = √3, φm = 180° − 60° − 0.5·√3 rad
    const d = K.tf([2], [1, 1], { delay: 0.5 }).margins()
    close(d.wc!, Math.sqrt(3))
    close(d.pm!, 120 - (0.5 * Math.sqrt(3) * 180) / Math.PI)
    // a first-order loop never reaches −180°
    expect(K.tf([1], [1, 1]).margins().gm).toBeNull()
  })

  it('keeps the phase continuous (sum of factor angles)', () => {
    const G = K.zpk([], [0, -1, -10, [-5, 20]], 1000)
    const ws = [0.01, 0.1, 1, 10, 20, 30, 100, 1000]
    const ph = ws.map((w) => G.at(w).deg)
    for (let i = 1; i < ph.length; i++) expect(ph[i]).toBeLessThan(ph[i - 1] + 1e-9)
    close(ph[0], -90, 0.02)
    close(ph[ph.length - 1], -450, 0.02)
    // a right-half-plane pole pair: 0° → +180°, no jump at ω = Im p
    const U = K.zpk([], [[1.5, 5]], 1)
    const up = [0.01, 1, 4.9, 4.99, 5.01, 5.1, 10, 1000].map((w) => U.at(w).deg)
    for (let i = 1; i < up.length; i++) expect(up[i]).toBeGreaterThan(up[i - 1] - 1e-9)
    close(up[0], 0, 0.1)
    close(up[up.length - 1], 180, 0.02)
  })

  it('simulates steps exactly and reads off the specifications', () => {
    // ζ = 0.2, ωn = 2: Mp = exp(−ζπ/√(1−ζ²)), Tp = π/(ωn√(1−ζ²))
    const i = K.tf([4], [1, 0.8, 4]).stepInfo()
    close(i.Mp, 100 * Math.exp((-0.2 * Math.PI) / Math.sqrt(0.96)), 2e-3)
    close(i.Tp, Math.PI / (2 * Math.sqrt(0.96)), 5e-3)
    close(i.final, 1)
    // first order: y = 1 − e^(−t), T90 = ln 10
    const f = K.tf([1], [1, 1]).stepInfo()
    close(f.T90, Math.log(10), 5e-3)
    expect(f.Mp).toBe(0)
    const r = K.tf([1], [1, 1]).step(5, 501)
    close(r.y[100], 1 - Math.exp(-1), 1e-9)
    // ramp through 1/(s+1): t − 1 + e^(−t)
    const ramp = K.tf([1], [1, 1]).response((t) => t, 10, 1001)
    close(ramp.y[1000], 9 + Math.exp(-10), 1e-9)
  })

  it('delays the open-loop step and simulates a loop with a delay', () => {
    const G = K.tf([1], [1, 1], { delay: 0.5 })
    const r = G.step(5, 501)
    expect(r.y[49]).toBe(0)
    close(r.y[60], 1 - Math.exp(-0.1), 1e-9)
    // 2e^(−0.5s)/(s+1) in unity feedback settles at 2/3
    const T = G.times(2).feedback()
    const y = T.step(30, 3001).y
    close(y[y.length - 1], 2 / 3, 1e-4)
    // the same loop with too much gain oscillates
    expect(G.times(5).feedback().isStable()).toBe(false)
  })

  it('traces the root locus from the poles to the zeros and out along the asymptotes', () => {
    const d = K.rlocusData(K.zpk([-3], [0, -1, [-2, 2]], 1))
    expect(d.branches).toHaveLength(4)
    const ends = d.branches.map((b) => b[b.length - 1])
    expect(ends.some((e) => Math.hypot(e[0] + 3, e[1]) < 0.05)).toBe(true)
    expect(ends.filter((e) => Math.hypot(e[0], e[1]) > 20)).toHaveLength(3)
    // branches are continuous: no jump larger than a few percent of the view
    for (const b of d.branches) for (let i = 1; i < b.length; i++) if (Math.hypot(b[i][0], b[i][1]) < 15) expect(Math.hypot(b[i][0] - b[i - 1][0], b[i][1] - b[i - 1][1])).toBeLessThan(1.5)
  })
})

describe('control systems: tutor doc', () => {
  const base = { id: 'x', version: 1, short: '', term: 'HS26', lecturer: '', courseNumber: '', script: { title: '', fileName: '', language: 'en', printedPageOffset: 0, note: '' }, exam: { format: 'Written exam.', codeLanguage: '' }, chapters: [] }
  const course = (title: string, concepts: string[] = []): Course =>
    ({ ...base, title, concepts: concepts.map((t, i) => ({ id: `c${i}`, title: t, de: '', summary: '', why: '', chapter: 1, requires: [], pages: [], refs: [] })) }) as unknown as Course

  it('goes to control courses only', () => {
    expect(isControlCourse(course('Control Systems I'))).toBe(true)
    expect(isControlCourse(course('Regelungstechnik I'))).toBe(true)
    expect(isControlCourse(course('Dynamics', ['Transfer functions', 'Bode plot', 'Nyquist criterion']))).toBe(true)
    expect(isControlCourse(course('Systems Programming and Computer Architecture', ['Pointers', 'Caches']))).toBe(false)
    expect(isControlCourse(course('Analysis II', ['Laplace operator']))).toBe(false)
    expect(coreRules(course('Control Systems I'))).toContain('# Control systems in the widget kit')
    expect(coreRules(course('Analysis II'))).not.toContain('# Control systems in the widget kit')
    // right after the general kit doc, before the built-in demos
    const r = coreRules(course('Control Systems I'))
    expect(r.indexOf('# Widget kit')).toBeLessThan(r.indexOf('# Control systems'))
    expect(r.indexOf('# Control systems')).toBeLessThan(r.indexOf('# Built-in demos'))
  })
})

const require = createRequire(import.meta.url)
type Page = { setContent(h: string): Promise<void>; addScriptTag(o: { content: string }): Promise<unknown>; waitForTimeout(ms: number): Promise<void>; evaluate<T>(expr: string): Promise<T>; close(): Promise<void> }
type Browser = { newPage(): Promise<Page>; close(): Promise<void> }
let chromium: { launch(): Promise<Browser> } | null = null
try {
  chromium = require('playwright').chromium
} catch {
  chromium = null
}

describe.skipIf(!chromium)('control systems: drawing', () => {
  let browser: Browser | null = null
  beforeAll(async () => {
    try {
      browser = await chromium!.launch()
    } catch {
      browser = null
    }
  })
  afterAll(async () => {
    await browser?.close()
  })

  async function run(code: string, after?: string, probe?: string): Promise<{ text: string; errors: string[]; failed: boolean; probe?: unknown }> {
    if (!browser) return { text: '', errors: [], failed: false }
    const page = await browser.newPage()
    await page.setContent('<div id="k-root"></div>')
    await page.addScriptTag({ content: "window.__errs = []; window.parent.postMessage = function (m) { if (m && m.type === 'widget-error') window.__errs.push(m.message) }" })
    await page.addScriptTag({ content: kitJs + '\n;\n' + controlJs })
    await page.addScriptTag({ content: 'try {\n' + code + '\n} catch (err) { window.K && K._report(err) }' })
    await page.waitForTimeout(200)
    if (after) {
      await page.evaluate(after)
      await page.waitForTimeout(200)
    }
    const res = await page.evaluate<{ text: string; errors: string[]; failed: boolean; probe?: unknown }>(
      "({ text: document.getElementById('k-root').innerText, errors: window.__errs, failed: !!document.querySelector('.k-error'), probe: " + (probe ?? 'null') + ' })'
    )
    await page.close()
    return res
  }

  it('runs the control example in the tutor prompt', async () => {
    const example = CONTROL_KIT_DOC.slice(CONTROL_KIT_DOC.indexOf('Control example:\n') + 'Control example:\n'.length)
    expect(example.startsWith('K.demo(')).toBe(true)
    const r = await run(example)
    expect(r.errors).toEqual([])
    expect(r.failed).toBe(false)
    expect(r.text).toContain('closed loop stable')
    expect(r.text).toContain('phase margin')
    expect(r.text).toContain('Root locus')
  })

  // drags the pole handle (the first × handle) to a point given as a fraction of the plot
  const dragPole =
    "(() => { const h = document.querySelector('.k-handle'); const s = h.ownerSVGElement; const r = s.getBoundingClientRect(); const ev = (t, x, y) => new PointerEvent(t, { clientX: r.left + x * r.width, clientY: r.top + y * r.height, pointerId: 1, bubbles: true }); h.dispatchEvent(ev('pointerdown', 0.5, 0.5)); s.dispatchEvent(ev('pointermove', 0.9, 0.15)); s.dispatchEvent(ev('pointerup', 0.9, 0.15)) })()"

  it('lets the learner drag a pole pair; the readout follows', async () => {
    const code = `K.demo({
      views: [K.plot({ xMin: -4, xMax: 2, yMin: -4, yMax: 4, height: 300 })],
      draw(p, g, out) {
        const q = K.pole(g, "p", { x: -1, y: 1 })
        const G = K.zpk([], [q], 1)
        K.pzmap(g, G)
        out("pole", K.fmt(q[0]) + " ± " + K.fmt(q[1]) + "i")
        out("stable", G.isStable() ? "yes" : "no")
      }
    })`
    const before = await run(code)
    expect(before.errors).toEqual([])
    expect(before.text).toContain('pole −1 ± 1i')
    const after = await run(code, dragPole)
    expect(after.errors).toEqual([])
    expect(after.text).not.toContain('pole −1 ± 1i')
    expect(after.text).toContain('stable no')
  })

  it('draws Bode with margins and asymptotes, Nyquist, step specs and the loop diagram', async () => {
    const r = await run(
      `K.demo({
      params: { T: K.slider({ label: "delay", min: 0, max: 1, step: 0.1, value: 0.2 }) },
      views: { mag: K.plot({ title: "mag" }), ph: K.plot({ title: "phase" }), ny: K.plot({ title: "nyquist" }), y: K.plot({ title: "step" }), loop: K.plot({ title: "loop" }) },
      layout: "grid",
      draw(p, g, out) {
        const L = K.zpk([], [-1, -2, -3], 24, { delay: p.T })
        const m = K.bode([g.mag, g.ph], L, { margins: true, asymptotes: true })
        const n = K.nyquist(g.ny, L, { circle: true })
        const i = K.step(g.y, L.feedback(), { specs: true })
        K.blocks(g.loop, { d: true, n: true, H: "H(s)", highlight: ["e"], show: { e: 0.1 } })
        out("pm", K.fmt(m.pm, 1)); out("Z", n.Z); out("Mp", K.fmt(i.Mp, 1))
      }
    })`,
      undefined,
      "Array.from(document.querySelectorAll('.k-plot svg')).map(s => s.querySelectorAll('path, line, rect, ellipse').length)"
    )
    expect(r.errors).toEqual([])
    expect(r.failed).toBe(false)
    expect(r.text).toContain('Z 0')
    expect(r.text).toContain('e = 0.1')
    for (const n of r.probe as number[]) expect(n).toBeGreaterThan(5)
  })

  it('refits the ranges it chose when the system changes, but keeps the ranges the tutor gave', async () => {
    const code = (range: string): string => `K.demo({
      params: { a: K.slider({ label: "a", min: 0.1, max: 1, step: 0.1, value: 1 }) },
      views: [K.plot({ ${range} })],
      draw(p, g) { K.step(g, K.tf([p.a], [1, p.a])) }
    })`
    const slow = "(() => { const i = document.querySelector('input[type=range]'); i.value = 0.1; i.dispatchEvent(new Event('input')) })()"
    const lastTick = "(() => { const t = Array.from(document.querySelectorAll('.k-tick')).map(e => Number(e.textContent.replace('−', '-'))); return Math.max(...t) })()"
    const before = await run(code(''), undefined, lastTick)
    const after = await run(code(''), slow, lastTick)
    expect(before.probe as number).toBeLessThanOrEqual(10)
    expect(after.probe as number).toBeGreaterThanOrEqual(50)
    const fixed = await run(code('xMin: 0, xMax: 8'), slow, lastTick)
    expect(fixed.probe as number).toBeLessThanOrEqual(8)
  })

  it('reports a clear error for an improper system instead of drawing nonsense', async () => {
    const r = await run(`K.demo({ draw(p, g) { K.step(g, K.pid(1, 0, 1)) } })`)
    expect(r.errors.join(' ')).toContain('improper')
  })
})
