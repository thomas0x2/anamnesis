// The widget kit runs tutor code that was written on the fly, so it has to take the shapes the tutor
// is likely to produce, not only the documented ones. Runs the kit in a real browser (Playwright);
// skipped where Playwright and its Chromium are not installed.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
type Page = { setContent(h: string): Promise<void>; addScriptTag(o: { content: string }): Promise<unknown>; waitForTimeout(ms: number): Promise<void>; evaluate<T>(expr: string): Promise<T>; close(): Promise<void> }
type Browser = { newPage(): Promise<Page>; close(): Promise<void> }
let chromium: { launch(): Promise<Browser> } | null = null
try {
  chromium = require('playwright').chromium
} catch {
  chromium = null
}

const kit = [readFileSync(resolve('src/renderer/src/widgets/kit.js'), 'utf8'), readFileSync(resolve('src/renderer/src/widgets/kit-control.js'), 'utf8')].join('\n;\n')

describe.skipIf(!chromium)('widget kit', () => {
  let browser: Browser | null = null
  beforeAll(async () => {
    try {
      browser = await chromium!.launch()
    } catch {
      browser = null // Playwright without its browser
    }
  })
  afterAll(async () => {
    await browser?.close()
  })

  /** Runs widget code the way widget.html does; returns the frame's text, the errors it posted and whether it showed the error box. */
  async function run(code: string, after?: string, probe?: string): Promise<{ text: string; errors: string[]; failed: boolean; probe?: unknown }> {
    if (!browser) return { text: '', errors: [], failed: false }
    const page = await browser.newPage()
    await page.setContent('<div id="k-root"></div>')
    await page.addScriptTag({ content: "window.__errs = []; window.parent.postMessage = function (m) { if (m && m.type === 'widget-error') window.__errs.push(m.message) }" })
    await page.addScriptTag({ content: kit })
    await page.addScriptTag({ content: 'try {\n' + code + '\n} catch (err) { window.K && K._report(err) }' })
    await page.waitForTimeout(150)
    if (after) {
      await page.evaluate(after)
      await page.waitForTimeout(150)
    }
    // a string, not a function: the test project has no DOM types
    const res = await page.evaluate<{ text: string; errors: string[]; failed: boolean; probe?: unknown }>(
      "({ text: document.getElementById('k-root').innerText, errors: window.__errs, failed: !!document.querySelector('.k-error'), probe: " + (probe ?? 'null') + ' })'
    )
    await page.close()
    return res
  }

  it('lets draw destructure a single view as an array (the argv memory widget)', async () => {
    const r = await run(`K.demo({
      params: { cmd: K.choice({ label: "Command", options: ["./prog", "./prog 42", "./prog alice bob"], value: "./prog alice bob" }) },
      views: [K.panel({ title: "argv" })],
      draw(p, [mem], out) {
        const args = p.cmd.split(" ")
        mem.cells(args.concat(["NULL"]), { labels: args.map((_, i) => "argv[" + i + "]").concat(["argv[argc]"]) })
        for (const a of args) mem.cells(a + "\\0", { title: a })
        out("argc", args.length)
      }
    })`)
    expect(r.errors).toEqual([])
    expect(r.failed).toBe(false)
    expect(r.text).toContain('argv[argc]')
    expect(r.text).toContain('alice')
  })

  it('also takes g[0] and for...of on a single view', async () => {
    const r = await run(`K.demo({ views: [K.plot({})], draw(p, g) { for (const v of g) v.fn(x => x * x); g[0].hline(0) } })`)
    expect(r.errors).toEqual([])
  })

  it('forwards view methods on the array of several views', async () => {
    const r = await run(`K.demo({ views: [K.plot({}), K.panel({ title: "mem" })], draw(p, g) { g.fn(x => x); g.cells([1, 2, 3]); g[1].text("ok") } })`)
    expect(r.errors).toEqual([])
    expect(r.text).toContain('ok')
  })

  it('normalizes data in the wrong shape instead of crashing', async () => {
    const r = await run(`K.demo({
      params: { m: K.choice({ label: "mode", options: { a: "Mode A", b: "Mode B" } }) },
      views: [K.plot({}), K.panel({})],
      draw(p, [g, mem], out) {
        g.path({ x: [0, 1, 2], y: [0, 1, 4] })
        g.points([{ x: 0, y: 1 }, { x: 1, y: 2 }])
        g.bars([[0, 1, 2], [3, 4, 5]])
        mem.cells({ rdi: 1, rsi: 2 }, { highlight: 0 })
        mem.cells(new Set([7, 8]))
        mem.bits(5, 8, { groups: new Set([4, 4]), labels: "nibbles" })
        mem.tags("one tag")
        out.table("h", { r1: [1, 2] })
        out("mode", p.m)
      }
    })`)
    expect(r.errors).toEqual([])
    expect(r.text).toContain('Mode A')
    expect(r.text).toContain('rdi')
  })

  // clicks the choice button with this label, as a learner switching the element type would
  const click = (label: string): string =>
    `Array.from(document.querySelectorAll('.k-seg button')).find(b => b.textContent === ${JSON.stringify(label)}).click()`

  it('adds the views draw destructures but the spec never made (the byte-addressed memory widget)', async () => {
    const r = await run(
      `K.demo({
      params: { type: K.choice({ label: "Element type", options: [{ value: 1, label: "char (1 B)" }, { value: 4, label: "int (4 B)" }, { value: 8, label: "double (8 B)" }] }) },
      views: [K.panel({ title: "Bytes" })],
      draw(p, [bytes, elems], out) {
        const n = 16
        bytes.cells(Array.from({ length: n }, (_, i) => "0x" + (0x1000 + i).toString(16)), { highlight: Array.from({ length: p.type }, (_, i) => i) })
        elems.cells(Array.from({ length: n / p.type }, (_, i) => "a[" + i + "]"), { title: "Elements" })
        out("next element at", "0x" + (0x1000 + p.type).toString(16))
      }
    })`,
      click('double (8 B)')
    )
    expect(r.errors).toEqual([])
    expect(r.failed).toBe(false)
    expect(r.text).toContain('a[1]')
    expect(r.text).toContain('0x1008')
  })

  it('gives draw the views by name: views as an object, { mem } destructuring, g.mem and g[1]', async () => {
    const byObject = await run(`K.demo({ views: { mem: K.panel({ title: "memory" }), plot: K.plot({}) }, draw(p, g) { g.mem.cells([1, 2]); g.plot.fn(x => x) } })`)
    expect(byObject.errors).toEqual([])
    const destructured = await run(`K.demo({ views: [K.panel({ title: "Memory" })], draw(p, { memory, regs }) { memory.cells([1, 2]); regs.cells(["rax"]) } })`)
    expect(destructured.errors).toEqual([])
    expect(destructured.text).toContain('rax')
    const dotted = await run(`K.demo({ view: K.panel({}), draw(p, g) { g.stack.cells([1]); g.heap.cells(["h"]) } })`)
    expect(dotted.errors).toEqual([])
    expect(dotted.text).toContain('h')
    const indexed = await run(`K.demo({ views: [K.plot({})], draw(p, g) { g[0].fn(x => x); g[1].cells(["second"]) } })`)
    expect(indexed.errors).toEqual([])
    expect(indexed.text).toContain('second')
    const panelKey = await run(`K.demo({ panel: { title: "regs" }, draw(p, g) { g.cells(["rip"]) } })`)
    expect(panelKey.errors).toEqual([])
  })

  it('leaves non-view properties alone', async () => {
    const r = await run(`K.demo({ views: [K.panel({ title: "t" })], draw(p, g, out) { out("title", g.o.title); g.cells([g.length]) } })`)
    expect(r.errors).toEqual([])
    expect(r.text).toContain('title')
  })

  it('still reports a real mistake, says where, and tells the learner plainly', async () => {
    const r = await run(`K.demo({ draw(p, g) { undefinedThing.x } })`)
    expect(r.failed).toBe(true)
    expect(r.errors[0]).toMatch(/^in draw: .*undefinedThing/)
    expect(r.text).toContain('This demo could not be drawn')
  })

  // what a 3-D view drew: how many faces, dots and line pieces
  const drawn3 =
    "(() => { const s = document.querySelector('.k-space svg'); return s ? { faces: s.querySelectorAll('polygon').length, dots: s.querySelectorAll('circle').length, lines: s.querySelectorAll('line').length, first: (s.querySelector('polygon, circle') || {}).outerHTML || '' } : null })()"
  // drags across a 3-D view, as a learner turning it would
  const turn =
    "(() => { const s = document.querySelector('.k-space svg'); const r = s.getBoundingClientRect(); const at = (t, x) => s.dispatchEvent(new PointerEvent(t, { clientX: r.left + x, clientY: r.top + 100, pointerId: 1, bubbles: true })); window.__d0 = window.__draws; window.__before = s.innerHTML.length + ':' + (s.querySelector('circle') || {}).outerHTML; at('pointerdown', 100); at('pointermove', 180); at('pointerup', 180) })()"

  it('draws a rotatable 3-D point grid, and turns it on drag without running draw again', async () => {
    const r = await run(
      `let draws = 0
      K.demo({
        params: { n: K.slider({ label: "Values per axis", min: 2, max: 6, step: 1, value: 4 }) },
        space: { xMin: 0, xMax: 1, yMin: 0, yMax: 1, zMin: 0, zMax: 1, xLabel: "x₁" },
        draw(p, g, out) {
          draws++
          const v = K.linspace(0, 1, p.n), pts = []
          for (const a of v) for (const b of v) for (const c of v) pts.push([a, b, c])
          g.points(pts, { color: "brand" })
          out("evaluations", pts.length)
          window.__draws = draws
        }
      })`,
      turn,
      "{ drawn: " + drawn3 + ", draws: window.__draws - window.__d0, changed: window.__before !== (document.querySelector('.k-space svg').innerHTML.length + ':' + (document.querySelector('.k-space svg circle') || {}).outerHTML) }"
    )
    expect(r.errors).toEqual([])
    expect(r.text).toContain('64')
    expect(r.text).toContain('x₁')
    const probe = r.probe as { drawn: { dots: number }; draws: number; changed: boolean }
    expect(probe.drawn.dots).toBe(64)
    expect(probe.changed).toBe(true)
    expect(probe.draws).toBe(0)
  })

  it('draws surfaces, parametric surfaces, planes, curves, vectors and text in 3-D', async () => {
    const r = await run(
      `K.demo({
        space: { equal: true },
        draw(p, g) {
          g.surface((x, y) => 1 / (x * y), { x: [-1, 1], y: [-1, 1], n: 10 })
          g.param((u, v) => [Math.cos(u) * Math.sin(v), Math.sin(u) * Math.sin(v), Math.cos(v)], 0, 2 * Math.PI, 0, Math.PI, { n: 8, colorBy: "z" })
          g.plane([0, 0, 1], 0.5, { color: "brand" })
          g.plane({ normal: [1, 1, 0], point: [0, 0, 0] })
          g.curve(t => [Math.cos(t), Math.sin(t), t / 6], 0, 6, { label: "helix" })
          g.vector([1, 0, 0], { from: [0, 0, 0] })
          g.arrow([0, 0, 0], [0, 1, 0])
          g.line(0, 0, 0, 0, 0, 1)
          g.points({ x: [0, 1], y: [0, 1], z: [0, 1] })
          g.text([0, 0, 1.2], "north")
          g.text(0, 0, -1.2, "south")
        }
      })`,
      undefined,
      drawn3
    )
    expect(r.errors).toEqual([])
    expect(r.failed).toBe(false)
    expect(r.text).toContain('north')
    expect(r.text).toContain('south')
    expect(r.text).toContain('helix')
    const d = r.probe as { faces: number; lines: number }
    expect(d.faces).toBeGreaterThan(100)
    expect(d.lines).toBeGreaterThan(100)
  })

  it('ends an arrow between two dots at their outlines, not their centres', async () => {
    // the tip (polygon's first point) must sit outside the target dot, the shaft start outside the source dot
    const probe =
      "(() => { const s = document.querySelector('.k-plot svg'); const c = [...s.querySelectorAll('circle')].map(e => [+e.getAttribute('cx'), +e.getAttribute('cy'), +e.getAttribute('r')]); const tip = s.querySelector('polygon').getAttribute('points').split(' ')[0].split(',').map(Number); const ln = [...s.querySelectorAll('line')].pop(); return { c, tip, start: [+ln.getAttribute('x1'), +ln.getAttribute('y1')] } })()"
    const r = await run(
      `K.demo({ plot: { xMin: 0, xMax: 6, yMin: 0, yMax: 6, axes: false }, draw(p, g) {
        g.points([[4, 3]], { color: "muted", r: 4 })
        g.points([[2, 5]], { color: "brand", r: 7 })
        g.arrow(4, 3, 2, 5, { color: "brand" })
      } })`,
      undefined,
      probe
    )
    expect(r.errors).toEqual([])
    const d = r.probe as { c: number[][]; tip: number[]; start: number[] }
    const dist = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1])
    const [from, to] = d.c
    expect(dist(d.tip, to)).toBeGreaterThanOrEqual(to[2])
    expect(dist(d.tip, to)).toBeLessThan(to[2] + 6)
    expect(dist(d.start, from)).toBeGreaterThanOrEqual(from[2])
  })

  it('ends an arrow at a handle outline and keeps it when trim is off', async () => {
    const probe = "(() => { const s = document.querySelector('.k-plot svg'); return [...s.querySelectorAll('polygon')].map(e => e.getAttribute('points').split(' ')[0].split(',').map(Number)) })()"
    const r = await run(
      `K.demo({ plot: { xMin: 0, xMax: 6, yMin: 0, yMax: 6, axes: false }, draw(p, g) {
        const h = g.handle("a", { x: 3, y: 3 })
        g.arrow(0, 0, h[0], h[1])
        g.arrow(6, 0, 3, 3, { trim: false })
      } })`,
      undefined,
      probe
    )
    expect(r.errors).toEqual([])
    const tips = r.probe as number[][]
    // the trimmed tip stops short of the trim: false one, which reaches the handle centre
    expect(Math.hypot(tips[0][0] - tips[1][0], tips[0][1] - tips[1][1])).toBeGreaterThan(6)
  })

  it('ends a 3-D arrow at the outline of the dot it points at', async () => {
    const probe =
      "(() => { const s = document.querySelector('.k-space svg'); const c = s.querySelector('circle'); const tip = s.querySelector('polygon').getAttribute('points').split(' ')[0].split(',').map(Number); return { c: [+c.getAttribute('cx'), +c.getAttribute('cy'), +c.getAttribute('r')], tip } })()"
    const r = await run(
      `K.demo({ space: { xMin: -1, xMax: 1, yMin: -1, yMax: 1, zMin: -1, zMax: 1 }, draw(p, g) {
        g.points([[1, 1, 1]], { r: 8 })
        g.arrow([0, 0, 0], [1, 1, 1])
      } })`,
      undefined,
      probe
    )
    expect(r.errors).toEqual([])
    const d = r.probe as { c: number[]; tip: number[] }
    expect(Math.hypot(d.tip[0] - d.c[0], d.tip[1] - d.c[1])).toBeGreaterThanOrEqual(d.c[2])
  })

  it('adds a 3-D view that draw destructures next to a plot', async () => {
    const r = await run(`K.demo({ views: [K.plot({})], draw(p, [plot, scene]) { plot.fn(x => x * x); scene.surface((x, y) => x * x - y * y) } })`, undefined, drawn3)
    expect(r.errors).toEqual([])
    expect((r.probe as { faces: number }).faces).toBeGreaterThan(100)
  })

  it('runs the 3-D example in the tutor prompt', async () => {
    const doc = readFileSync(resolve('src/shared/prompts.ts'), 'utf8')
    const example = doc.slice(doc.indexOf('3-D example:\nK.demo(') + '3-D example:\n'.length, doc.indexOf('\nHelpers: K.fmt'))
    expect(example.startsWith('K.demo(')).toBe(true)
    const r = await run(example, undefined, drawn3)
    expect(r.errors).toEqual([])
    expect((r.probe as { faces: number }).faces).toBeGreaterThan(100)
  })

  it('runs the example in the tutor prompt', async () => {
    const doc = readFileSync(resolve('src/shared/prompts.ts'), 'utf8')
    const example = doc.slice(doc.indexOf('Example:\nK.demo(') + 'Example:\n'.length, doc.indexOf('\nKeep a widget to one idea'))
    expect(example.startsWith('K.demo(')).toBe(true)
    const r = await run(example)
    expect(r.errors).toEqual([])
  })

  it('runs the neuron example in the tutor prompt', async () => {
    const doc = readFileSync(resolve('src/shared/prompts.ts'), 'utf8')
    const example = doc.slice(doc.indexOf('Neuron example:\nK.demo(') + 'Neuron example:\n'.length, doc.indexOf('\n\n# Built-in demos'))
    expect(example.startsWith('K.demo(')).toBe(true)
    const r = await run(example)
    expect(r.errors).toEqual([])
    expect(r.failed).toBe(false)
    expect(r.text).toMatch(/spikes\s*[1-9]/)
  })

  it('simulates neurons with sensible numbers (K.neuro)', async () => {
    const r = await run(
      'K.demo({ plot: {}, draw(p, g) { g.fn(x => x) } })',
      undefined,
      `(() => { const N = K.neuro, rest = N.hh({ I: 0, t1: 30 }), fire = N.hh({ I: 10, t1: 100 }), lif = N.lif({ I: 2, t1: 1000 }), f = N.fhn({ I: 0.5 }), noisy = N.lif({ I: N.sum(1.4, N.noise({ sigma: 0.5 })), t1: 300 });
        return { rest: rest.v[rest.v.length - 1], restSpikes: rest.spikes.length, rate: fire.rate, peak: Math.max(...fire.v), traceLen: fire.trace("n").length === fire.t.length,
          lif: lif.rate, lifRate: N.lifRate(2), below: N.lifRate(1), rc: N.lif({ I: 5, vTh: Infinity }).spikes.length,
          ek: N.nernst(5, 140), ghk: N.ghk(), fhn: f.spikes.length, fi: N.fI("hh", [5, 10]).map(x => x[1]), noisy: noisy.spikes.length,
          pulse: N.hh({ I: N.pulses({ amp: 20, start: 5, width: 1, every: 20, n: 2 }), t1: 50 }).spikes.length, ttx: N.hh({ I: 10, block: { Na: true } }).spikes.length } })()`
    )
    expect(r.errors).toEqual([])
    const n = r.probe as Record<string, number | boolean | number[]>
    if (!n) return // no browser
    expect(n.rest as number).toBeCloseTo(-65, 0)
    expect(n.restSpikes).toBe(0)
    expect(n.rate as number).toBeGreaterThan(50)
    expect(n.peak as number).toBeGreaterThan(30)
    expect(n.traceLen).toBe(true)
    expect(Math.abs((n.lif as number) - (n.lifRate as number))).toBeLessThan(2)
    expect(n.below).toBe(0)
    expect(n.rc).toBe(0)
    expect(n.ek as number).toBeCloseTo(-89.1, 0)
    expect(n.ghk as number).toBeLessThan(-60)
    expect(n.ghk as number).toBeGreaterThan(-80)
    expect(n.fhn as number).toBeGreaterThan(2)
    expect((n.fi as number[])[0]).toBe(0)
    expect((n.fi as number[])[1]).toBeGreaterThan(50)
    expect(n.noisy as number).toBeGreaterThan(0)
    expect(n.pulse).toBe(2)
    expect(n.ttx).toBe(0)
  })
  it('reports a natural width for small widgets and none for plots', async () => {
    const small = await run(`K.demo({
      params: { th: K.slider({ label: "Threshold θ", min: 0, max: 3, step: 1, value: 1 }) },
      views: [K.panel({ title: "Outputs by input pair" })],
      draw(p, v, out) {
        const s = [0, 1, 1, 2]
        v.cells(s, { title: "Scores", index: ["00", "01", "10", "11"] })
        v.cells(s.map(x => (x >= p.th ? 1 : 0)), { title: "Outputs", index: ["00", "01", "10", "11"] })
      }
    })`, undefined, '[K._fitWidth(), document.documentElement.clientWidth]')
    expect(small.errors).toEqual([])
    const [fit, page] = small.probe as number[]
    expect(fit).toBeGreaterThan(100)
    expect(fit).toBeLessThan(page / 2)
    const plot = await run(`K.demo({
      params: { a: K.slider({ label: "a", min: 0, max: 2, value: 1 }) },
      views: [K.plot({ x: [-1, 1], y: [-1, 1] })],
      draw(p, [g]) { g.fn(x => p.a * x) }
    })`, undefined, 'K._fitWidth()')
    expect(plot.errors).toEqual([])
    expect(plot.probe).toBe(0)
  })
  it('adds the empty corner when out.table headers are one short of the rows', async () => {
    const r = await run(
      `K.demo({ draw(p, g, out) { out.table(["Digital", "Biological"], [["Clock", "CPU", "none"], ["Decay", "param"]]) } })`,
      undefined,
      "Array.from(document.querySelectorAll('.k-table tr')).map(tr => Array.from(tr.children).map(c => c.textContent))"
    )
    expect(r.errors).toEqual([])
    expect(r.probe).toEqual([
      ['', 'Digital', 'Biological'],
      ['Clock', 'CPU', 'none'],
      ['Decay', 'param', '']
    ])
  })
})
