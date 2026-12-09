// K.asm and K.cache in a real browser (Playwright), the way the widget frame runs them: the kit, then
// asm.js, then the tutor's code. Skipped where Playwright and its Chromium are not installed.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
type Page = {
  setContent(h: string): Promise<void>
  addScriptTag(o: { content: string }): Promise<unknown>
  waitForTimeout(ms: number): Promise<void>
  evaluate<T>(expr: string): Promise<T>
  click(sel: string): Promise<void>
  keyboard: { press(k: string): Promise<void> }
  close(): Promise<void>
}
type Browser = { newPage(): Promise<Page>; close(): Promise<void> }
let chromium: { launch(): Promise<Browser> } | null = null
try {
  chromium = require('playwright').chromium
} catch {
  chromium = null
}

const kit = readFileSync(resolve('src/renderer/src/widgets/kit.js'), 'utf8') + '\n' + readFileSync(resolve('src/renderer/src/widgets/asm.js'), 'utf8')

describe.skipIf(!chromium)('machine-level widgets', () => {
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

  async function open(code: string): Promise<Page | null> {
    if (!browser) return null
    const page = await browser.newPage()
    await page.setContent('<div id="k-root"></div>')
    await page.addScriptTag({ content: "window.__errs = []; window.parent.postMessage = function (m) { if (m && m.type === 'widget-error') window.__errs.push(m.message) }" })
    await page.addScriptTag({ content: kit })
    await page.addScriptTag({ content: 'try {\n' + code + '\n} catch (err) { window.K && K._report(err) }' })
    await page.waitForTimeout(60)
    return page
  }
  const text = (p: Page): Promise<string> => p.evaluate<string>("document.getElementById('k-root').innerText")
  const errors = (p: Page): Promise<string[]> => p.evaluate<string[]>('window.__errs')

  const FRAME = `K.asm({
    code: \`
    scale:
        pushq %rbp
        movq %rsp, %rbp
        subq $16, %rsp
        movq %rsi, -8(%rbp)
        call square
        addq -8(%rbp), %rax
        leave
        ret
    square:
        movq %rdi, %rax
        imulq %rdi, %rax
        ret\`,
    regs: { rdi: 3, rsi: 5 }
  })`

  it('steps, explains, steps back and runs to the end', async () => {
    const p = await open(FRAME)
    if (!p) return
    expect(await errors(p)).toEqual([])
    let t = await text(p)
    expect(t).toContain('%rdi')
    expect(t).toContain('Step ▶')
    await p.click('button:has-text("Step ▶")')
    await p.waitForTimeout(30)
    t = await text(p)
    expect(t).toContain('pushq %rbp')
    expect(t).toContain('%rsp ←')
    await p.keyboard.press('ArrowRight')
    await p.keyboard.press('ArrowRight')
    await p.keyboard.press('ArrowRight')
    await p.keyboard.press('ArrowRight') // the call
    await p.waitForTimeout(30)
    expect(await text(p)).toContain('pushed the return address')
    await p.click('button:has-text("Back")')
    await p.waitForTimeout(30)
    expect(await text(p)).toContain('step 4')
    await p.click('button:has-text("Run")')
    await p.waitForTimeout(30)
    t = await text(p)
    expect(t).toContain('Returned to the caller. %rax = 14')
    await p.close()
  })

  it('hides changed values until Reveal in predict mode', async () => {
    const p = await open(`K.asm({ code: "movq $7, %rax\\naddq $1, %rax", predict: true })`)
    if (!p) return
    await p.click('button:has-text("Step ▶")')
    await p.waitForTimeout(30)
    let t = await text(p)
    expect(t).toContain('Reveal')
    expect(t).toContain('?')
    expect(t).not.toContain('0x7')
    await p.click('button:has-text("Reveal")')
    await p.waitForTimeout(30)
    t = await text(p)
    expect(t).toContain('0x7')
    await p.close()
  })

  it('shows a fault in the card instead of failing the widget', async () => {
    const p = await open(`K.asm({ code: "movq $0, %rdi\\nmovl (%rdi), %eax" })`)
    if (!p) return
    await p.click('button:has-text("Run")')
    await p.waitForTimeout(30)
    expect(await text(p)).toContain('Segmentation fault')
    expect(await errors(p)).toEqual([])
    await p.close()
  })

  it('reports code it cannot assemble to the tutor, with the line', async () => {
    const p = await open(`K.asm({ code: "movq $1, %rax\\nmovl %rax, %ebx" })`)
    if (!p) return
    const e = await errors(p)
    expect(e.length).toBe(1)
    expect(e[0]).toMatch(/in asm: line 2: operand size mismatch/)
    await p.close()
  })

  it('lets the learner edit the code and rerun it', async () => {
    const p = await open(`K.asm({ code: "movq $2, %rax\\nret" })`)
    if (!p) return
    await p.click('button:has-text("Edit code")')
    await p.evaluate("document.querySelector('textarea').value = 'movq $40, %rax\\naddq $2, %rax\\nret'")
    await p.click('button:has-text("Apply and reset")')
    await p.click('button:has-text("Run")')
    await p.waitForTimeout(30)
    expect(await text(p)).toContain('%rax = 42')
    await p.close()
  })

  it('runs the code’s accesses through a cache', async () => {
    const p = await open(`K.asm({
      code: "movl $0, %eax\\nmovl $0, %ecx\\n.L1:\\naddl a(,%rcx,4), %eax\\naddq $1, %rcx\\ncmpq $8, %rcx\\njl .L1\\nret",
      memory: [{ label: "a", type: "int", values: [1, 2, 3, 4, 5, 6, 7, 8], addr: 0 }],
      cache: { sets: 2, ways: 1, block: 16 }
    })`)
    if (!p) return
    expect(await errors(p)).toEqual([])
    await p.click('button:has-text("Run")')
    await p.waitForTimeout(30)
    const t = await text(p)
    expect(t).toContain('%rax = 36')
    expect(t).toContain('hits 6 · misses 2')
    await p.close()
  })

  it('K.cache steps through a loop and counts misses', async () => {
    const p = await open(`K.cache({
      sets: 4, ways: 1, block: 16,
      arrays: { a: { dims: [4, 8], type: "int" } },
      loop(touch) { for (let j = 0; j < 8; j++) for (let i = 0; i < 4; i++) touch("a", i, j) }
    })`)
    if (!p) return
    expect(await errors(p)).toEqual([])
    await p.click('button:has-text("To the end")')
    await p.waitForTimeout(30)
    expect(await text(p)).toContain('hits 0 · misses 32')
    await p.click('button:has-text("Back")')
    await p.waitForTimeout(30)
    expect(await text(p)).toContain('access 31 of 32')
    await p.close()
  })

  it('K.cache reports a bad touch to the tutor', async () => {
    const p = await open(`K.cache({ arrays: { a: { dims: [4] } }, loop(touch) { touch("b", 0) } })`)
    if (!p) return
    expect((await errors(p))[0]).toMatch(/no array "b"/)
    await p.close()
  })
})
