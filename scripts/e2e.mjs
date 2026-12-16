// End-to-end run of the whole demo flow with the scripted tutor, in a real browser or in Electron.
//
//   npm run e2e                 browser: starts the dev server (fake tutor, empty temp data) and Vite
//   npm run e2e -- --electron   the built desktop app (run `npm run build` first; on Linux CI wrap in xvfb-run)
//   E2E_HEADED=1                show the browser window
//   E2E_SHOTS=/some/dir         save a screenshot of every new card kind
//
// It walks onboarding, a full learn session (probe → plan → teach → wrap), a practice session,
// and opens every main screen. It fails on any page error or console error.
// Needs Playwright: `npm i -D playwright && npx playwright install chromium` if it is not installed globally.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
let playwright
try {
  playwright = require('playwright')
} catch {
  console.error('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium')
  process.exit(2)
}

const root = resolve(import.meta.dirname, '..')
const electronMode = process.argv.includes('--electron')
const shotsDir = process.env.E2E_SHOTS ? resolve(process.env.E2E_SHOTS) : null
const dataDir = mkdtempSync(join(tmpdir(), 'anamnesis-e2e-'))
if (shotsDir) mkdirSync(shotsDir, { recursive: true })

const children = []
const errors = []
let failed = false

function start(cmd, args, env = {}) {
  const p = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  p.stdout.on('data', (d) => (log += d))
  p.stderr.on('data', (d) => (log += d))
  p.log = () => log
  children.push(p)
  return p
}

async function waitFor(url, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url)
      if (r.ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`timed out waiting for ${url}`)
}

function cleanup() {
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
process.on('SIGINT', () => {
  cleanup()
  process.exit(130)
})

const step = (msg) => console.log(`· ${msg}`)

/** A small valid PDF with one line of text per page (fixtures for the materials flow; no course content). */
function makePdf(lines) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  const kids = []
  for (const line of lines) {
    const text = line.replace(/[()\\]/g, '')
    const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    const content = objs.length
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`)
    kids.push(`${objs.length} 0 R`)
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

/** A proof card: justify steps from the reason bank, fill the decisive choice, write a step; a wrong try gets nudges, not answers. */
async function proofFlow(page) {
  await nav(page, 'Tutor').click()
  const box = page.getByRole('textbox', { name: 'Message to the tutor' })
  await box.fill('Can we do a proof together?')
  await box.press('Enter')
  await page.locator('.session .card.current .proof').waitFor({ timeout: 15_000 })
  // tall enough that the card's screenshots are not cut by the sticky top bar and composer
  const viewport = page.viewportSize()
  if (shotsDir && viewport) await page.setViewportSize({ width: viewport.width, height: 1800 })
  // the card stays put once answered (it is no longer the current one then)
  const card = page.locator('.session .card').filter({ has: page.locator('.proof') }).last()
  await assertMathRendered(page, 'proof card')
  const row = (n) => card.locator('.proof-step').nth(n - 1)
  const pick = async (n, reason) => {
    await row(n).locator('.proof-reason-slot').click()
    await row(n).locator('.proof-bank-item', { hasText: reason }).first().click()
  }
  // first try: one wrong reason, a wrong blank, a short written step
  await pick(2, /^continuity of/)
  await pick(4, 'mean value theorem')
  await row(3).getByRole('textbox', { name: /blank d/ }).fill('delta1 + delta2')
  await row(5).locator('textarea').fill('so it is small')
  if (shotsDir) await card.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-proof-card.png`) })
  await card.locator('.conf-stop').nth(1).click()
  await card.locator('.actions .btn.primary').click()
  await card.locator('.feedback').getByText(/try again/).waitFor({ timeout: 15_000 })
  await row(4).locator('.proof-reason-slot.wrong').waitFor()
  await row(3).locator('.blank.wrong').waitFor()
  await row(4).locator('.proof-note').getByText('Which inequality').waitFor()
  if (await card.getByText('triangle inequality', { exact: true }).isVisible()) throw new Error('the proof card showed the right reason before the card was final')
  if (shotsDir) await card.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-proof-nudges.png`) })
  step('proof card: wrong parts are marked with nudges, not answers')
  // second try: all right
  await pick(4, 'triangle inequality')
  await row(3).getByRole('textbox', { name: /blank d/ }).fill('min(delta1, delta2)')
  await row(5).locator('textarea').fill('Both terms are below $\\varepsilon/2$ by step 2, so their sum is below $\\varepsilon$.')
  await card.getByRole('button', { name: 'Check again' }).click()
  await row(5).locator('.proof-ref').waitFor({ timeout: 15_000 })
  if (shotsDir) await card.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-proof-done.png`) })
  await card.getByText('Every step holds up.').waitFor()
  if (shotsDir && viewport) await page.setViewportSize(viewport)
  step('proof card: the second try passes and shows the reference step')
}

/** A code fill (code completion, as on exams): one listing with the blanks inline on their lines, graded in place. */
async function codeFillFlow(page) {
  await nav(page, 'Tutor').click()
  const box = page.getByRole('textbox', { name: 'Message to the tutor' })
  await box.fill('Quiz me on assembly loops')
  await box.press('Enter')
  const listing = page.locator('.session .card.current pre.fill-code')
  await listing.waitFor({ timeout: 15_000 })
  const viewport = page.viewportSize()
  if (shotsDir && viewport) await page.setViewportSize({ width: viewport.width, height: 1800 })
  const card = page.locator('.session .card').filter({ has: page.locator('pre.fill-code') }).last()
  if ((await card.locator('pre.fill-code').count()) !== 1) throw new Error('the code fill was not one listing')
  const text = await listing.evaluate((el) => el.textContent)
  if (!/movl \$0, %eax\n\s*\n\.Lbody:\n\s+incl %eax/.test(text ?? '')) throw new Error(`the code fill lost its lines: ${JSON.stringify(text)}`)
  if ((await listing.locator('input.blank').count()) !== 3) throw new Error('the code fill blanks are not inside the listing')
  await listing.getByRole('textbox', { name: 'blank 1' }).fill('jmp .Ltest')
  await listing.getByRole('textbox', { name: 'blank 2' }).fill('cmp $0,%edi')
  await listing.getByRole('textbox', { name: 'blank 3' }).fill('jge .Lbody')
  if (shotsDir) await card.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-code-fill.png`) })
  await card.locator('.conf-stop').nth(2).click()
  await card.locator('.actions .btn.primary').click()
  await card.locator('.feedback').waitFor({ timeout: 15_000 })
  if (shotsDir) await card.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-code-fill-retry.png`) })
  await listing.getByRole('textbox', { name: 'blank 3' }).fill('jl .Lbody')
  await card.getByRole('button', { name: 'Check again' }).click()
  await card.locator('pre.fill-code .blank.correct').nth(2).waitFor({ timeout: 15_000 })
  if (shotsDir) await card.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-code-fill-graded.png`) })
  if (shotsDir && viewport) await page.setViewportSize(viewport)
  step('code fill: one contiguous listing with the blanks on their lines, graded in place')
}

/** A run block: the learner runs the tutor's code on this computer, edits it and runs it again (last: another chat slows the course-switch checks). */
async function runBlockFlow(page) {
  await page.locator('.chat-rail').getByRole('button', { name: 'Settings' }).click()
  await page.getByText('Let the tutor run code', { exact: true }).waitFor()
  await page.locator('.code-env .lang', { hasText: 'Python' }).waitFor({ timeout: 30_000 })
  step('Settings list the languages this computer can run and how runs are isolated')
  await nav(page, 'Tutor').click()
  const box = page.getByRole('textbox', { name: 'Message to the tutor' })
  await box.fill('Show me some code I can run')
  await box.press('Enter')
  const rb = page.locator('.session .card.current .run-block').first()
  await rb.waitFor({ timeout: 15_000 })
  await rb.getByRole('button', { name: 'Run' }).click()
  await rb.locator('.run-output').getByText('equal to 1? False').waitFor({ timeout: 30_000 })
  await rb.locator('.run-status').getByText(/Exit 0/).waitFor()
  const editor = rb.getByRole('textbox', { name: 'code' })
  await editor.fill((await editor.inputValue()).replace('step = 0.1', 'step = 0.5').replace('range(10)', 'range(2)'))
  await rb.getByRole('button', { name: 'Run again' }).click()
  await rb.locator('.run-output').getByText('equal to 1? True').waitFor({ timeout: 30_000 })
  await rb.getByRole('button', { name: 'Reset' }).waitFor()
  if (shotsDir) await rb.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-run-block.png`) })
  await page.locator('.session .card.current').getByRole('button', { name: /Continue/ }).click()
  step('run block: the learner ran the tutor\'s code on this computer, edited it and ran it again')
}

/** A second course built from PDFs in a folder: create it, read and map the files, add one more later, switch back. */
async function coursesFlow(page) {
  const folder = join(dataDir, 'fixture-course')
  mkdirSync(join(folder, 'Exercises'), { recursive: true })
  writeFileSync(join(folder, '01-Basics.pdf'), makePdf(Array.from({ length: 12 }, (_, i) => `Basics slide ${i + 1}: state space models`)))
  writeFileSync(join(folder, 'Exercises', 'serie1.pdf'), makePdf(['Exercise 1: modelling', 'Exercise 2: linearisation']))
  const pointsBefore = (await page.locator('.points').textContent())?.trim()

  await page.locator('.chat-rail').getByRole('button', { name: /New course/ }).click()
  await page.getByPlaceholder('Systems Programming and Computer Architecture').fill('Fixture Systems')
  await page.getByPlaceholder('SPCA').fill('FS')
  await page.getByPlaceholder('/path/to/the/course/folder (optional)').fill(folder)
  await page.getByRole('button', { name: 'Create course' }).click()
  await page.locator('.rail-course-row.on', { hasText: 'FS' }).waitFor()
  step('new course created from the course menu')
  await page.locator('.course-notice').waitFor()
  await nav(page, 'Materials').click()
  await page.getByRole('heading', { name: 'Materials', level: 1 }).waitFor()
  await page.locator('.mat-row', { hasText: '01-Basics.pdf' }).locator('.mat-status', { hasText: 'mapped' }).waitFor({ timeout: 60_000 })
  await page.locator('.mat-row', { hasText: 'serie1.pdf' }).locator('.mat-status', { hasText: 'mapped' }).waitFor({ timeout: 60_000 })
  const kind = await page.locator('.mat-row', { hasText: 'serie1.pdf' }).locator('select').inputValue()
  if (kind !== 'exercises') throw new Error(`serie1.pdf was taken for ${kind}, not a problem set`)
  step('the folder was scanned, both PDFs read and mapped (the problem set recognised)')
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-materials.png`) })

  // next week: a new file appears in the folder
  writeFileSync(join(folder, '02-Feedback.pdf'), makePdf(Array.from({ length: 6 }, (_, i) => `Feedback slide ${i + 1}: closed loop`)))
  await page.getByRole('button', { name: /Check now/ }).click()
  await page.locator('.mat-row', { hasText: '02-Feedback.pdf' }).locator('.mat-status', { hasText: 'mapped' }).waitFor({ timeout: 60_000 })
  step('a PDF added to the folder later extends the map')

  // a build that fails can be retried, and goes on without starting over
  writeFileSync(join(folder, '03-Flaky.pdf'), makePdf(['Flaky slide 1: observers [fake: fail once]', 'Flaky slide 2: observers']))
  await page.getByRole('button', { name: /Check now/ }).click()
  const flaky = page.locator('.mat-row', { hasText: '03-Flaky.pdf' })
  await flaky.locator('.mat-status', { hasText: 'failed' }).waitFor({ timeout: 60_000 })
  await flaky.getByRole('button', { name: 'Retry' }).click()
  await flaky.locator('.mat-status', { hasText: 'mapped' }).waitFor({ timeout: 60_000 })
  step('a failed build shows Retry, and retrying finishes it')

  await nav(page, 'Course map').click()
  await page.getByRole('heading', { name: 'Course map', level: 1 }).waitFor()
  const sub = (await page.locator('.page-head .sub').first().textContent()) ?? ''
  const n = Number(/(\d+) concepts/.exec(sub)?.[1] ?? 0)
  if (n < 3) throw new Error(`expected concepts from the materials on the map, got "${sub}"`)
  step(`the course map has ${n} concepts from the materials`)
  await nav(page, 'Materials').click()
  await page.locator('.mat-row', { hasText: '01-Basics.pdf' }).getByRole('button', { name: /Open/ }).click()
  await page.getByRole('heading', { name: 'Reader', level: 1 }).waitFor()
  await page.locator('canvas.pdf-page').waitFor()
  step('the reader opens a material')
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-reader.png`) })

  await nav(page, 'Course').click()
  await page.getByRole('button', { name: 'Start with a probe' }).click()
  if (!((await runSession(page, 'new course learn')) > 0)) throw new Error('the learn session in the new course earned no points')

  // exam preparation: the date and goal, then the learner's own solution to the problem set, checked
  await nav(page, 'Exam prep').click()
  await page.getByRole('heading', { name: 'Exam prep', level: 1 }).waitFor()
  const inDays = new Date(Date.now() + 60 * 86_400_000)
  const ymd = `${inDays.getFullYear()}-${String(inDays.getMonth() + 1).padStart(2, '0')}-${String(inDays.getDate()).padStart(2, '0')}`
  await page.getByLabel('Exam date').fill(ymd)
  await page.getByLabel('Number of problem sets').fill('10')
  await page.getByLabel('Number of problem sets').press('Enter')
  await page.locator('.page-head .sub', { hasText: '60 days until the exam' }).waitFor()
  await page.locator('.exam-goal', { hasText: 'problem sets' }).getByText('of 10 done').waitFor()
  const row = page.locator('.work-row', { hasText: 'Serie 1' })
  const pts0 = Number(((await page.locator('.points').textContent()) ?? '').replace(/\D/g, ''))
  await row.getByRole('button', { name: 'Check my solution' }).click()
  await page.getByLabel('Solution files').setInputFiles({ name: 'my-solution.pdf', mimeType: 'application/pdf', buffer: Buffer.from(makePdf(['Task 1: x = 2', 'Task 2: wrong ??'])) })
  await page.getByText('my-solution.pdf').waitFor()
  await page.getByRole('button', { name: 'With the script or my notes' }).click()
  await page.locator('.modal').getByRole('button', { name: 'Check my solution' }).click()
  await row.locator('.work-status', { hasText: 'done' }).waitFor({ timeout: 60_000 })
  if ((await row.locator('.work-task').count()) < 2) throw new Error('the checked solution shows no graded tasks')
  await row.locator('.chip', { hasText: 'not attempted' }).waitFor()
  const pts1 = Number(((await page.locator('.points').textContent()) ?? '').replace(/\D/g, ''))
  if (!(pts1 > pts0)) throw new Error(`a checked solution earned no points (${pts0} -> ${pts1})`)
  await page.locator('.exam-goal', { hasText: 'problem sets' }).locator('.big', { hasText: '1' }).waitFor()
  step('exam date and goal set; a solution was uploaded, graded per task and counted toward the goal')
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-exam.png`) })
  const tagged = row.locator('.work-task .chip.outline').first()
  await tagged.click()
  await page.getByRole('heading', { name: 'Mind model', level: 1 }).waitFor()
  await page.getByText('Problem set').first().waitFor()
  step('the graded tasks updated the concepts in the mind model')

  // a problem set without a PDF (a coding task on Code Expert): add it, log a result, have the code checked
  await nav(page, 'Exam prep').click()
  await page.getByRole('button', { name: 'Online task' }).click()
  await page.getByLabel('Title').fill('Exercise 4: Lists')
  await page.getByLabel('Link', { exact: true }).fill('expert.ethz.ch/ex4')
  await page.getByLabel('Search concepts').fill('e')
  await page.locator('.concept-pick-item').first().click()
  await page.locator('.modal').getByRole('button', { name: 'Add' }).click()
  const online = page.locator('.work-row', { hasText: 'Exercise 4: Lists' })
  await online.locator('.work-platform', { hasText: 'Code Expert' }).waitFor()
  await online.getByRole('button', { name: 'Log result' }).click()
  await page.getByLabel('Points or tests passed').fill('6')
  await page.getByLabel('Maximum').fill('8')
  await page.locator('.modal').getByRole('button', { name: 'Log result' }).click()
  await online.locator('.work-status', { hasText: 'done' }).waitFor()
  await online.locator('.submission .big', { hasText: '6/8' }).waitFor()
  await page.locator('.exam-goal', { hasText: 'problem sets' }).locator('.big', { hasText: '2' }).waitFor()
  step('an online task was added, a result logged, and it counts toward the goal')
  await online.getByRole('button', { name: 'Check my work' }).click()
  await page.getByLabel('Solution files').setInputFiles({ name: 'list.c', mimeType: 'text/x-c', buffer: Buffer.from('int main(void) { return 0; }\n') })
  await page.getByText('list.c').waitFor()
  await page.locator('.modal').getByRole('button', { name: 'Check my work' }).click()
  await online.locator('.work-task').first().waitFor({ timeout: 60_000 })
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-exam-online.png`) })
  step('code for the online task was uploaded and checked per task')

  // correct a logged result afterwards
  await online.locator('.submission', { hasText: 'logged result' }).getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Points or tests passed').fill('5')
  await page.locator('.modal').getByRole('button', { name: 'Save' }).click()
  await online.locator('.submission .big', { hasText: '5/8' }).waitFor()
  step('a logged result was edited afterwards')

  // the platform window (played by the dev server in fake mode): open a page, import a task and its code from it
  await page.getByLabel('Platform link').fill('https://expert.ethz.ch/ide/ex5')
  await page.locator('.platform-bar').getByRole('button', { name: 'Open in app' }).click()
  await page.getByRole('button', { name: 'Online task' }).click()
  await page.getByRole('button', { name: 'Fill from the open page' }).click()
  await page.waitForFunction(() => document.querySelector('input[aria-label="Title"]')?.value === 'Exercise 4: Lists', null, { timeout: 5000 }).catch(() => {
    throw new Error('the task title was not taken from the page')
  })
  await page.getByLabel('Title').fill('Exercise 5: Reverse')
  await page.locator('.modal').getByRole('button', { name: 'Add' }).click()
  const imported = page.locator('.work-row', { hasText: 'Exercise 5: Reverse' })
  await imported.getByText('statement pasted').waitFor()
  await imported.getByRole('button', { name: 'Import from page' }).click()
  await page.locator('.import-page', { hasText: 'result 7/8' }).waitFor()
  await page.locator('.modal').getByRole('button', { name: 'Import' }).click()
  await imported.locator('.submission .big', { hasText: '7/8' }).waitFor()
  await imported.locator('.work-task').first().waitFor({ timeout: 60_000 })
  step('a task, the test result and the code were imported from the platform page and checked')

  // Code Expert: link the course once, every series comes in with its points; check a whole series' code in one click
  await page.getByRole('button', { name: 'Connect Code Expert' }).click()
  await page.getByLabel('Code Expert course').selectOption({ label: 'Fixture Systems (AS26)' })
  await page.locator('.ce-panel', { hasText: 'Code Expert' }).getByRole('button', { name: 'Link and sync' }).click()
  const serie1 = page.locator('.work-row', { hasText: 'Serie 1: Basics' })
  await serie1.locator('.work-status', { hasText: '75%' }).waitFor()
  await page.locator('.work-row', { hasText: 'Serie 2: Lists' }).locator('.work-status', { hasText: 'started' }).waitFor()
  await page.locator('.work-row', { hasText: 'Serie 3: Trees' }).locator('.work-status', { hasText: 'to do' }).waitFor()
  await page.locator('.ce-panel', { hasText: 'Linked to Fixture Systems' }).waitFor()
  await page.locator('.ce-panel', { hasText: 'Linked to Fixture Systems' }).getByRole('button', { name: 'Sync now' }).click()
  await page.getByText('Code Expert: 3 series, nothing new.').waitFor()
  await serie1.locator('.work-title').click()
  await serie1.locator('.submission .big', { hasText: '3/4' }).waitFor()
  if ((await serie1.locator('.submission').count()) !== 1) throw new Error('a second sync logged the result twice')
  await serie1.getByRole('button', { name: 'Check my code' }).click()
  await serie1.locator('.work-task').first().waitFor({ timeout: 60_000 })
  await serie1.locator('.ce-task', { hasText: 'Recursion' }).waitFor()
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-exam-code-expert.png`) })
  step('a Code Expert course was linked and synced, and a series checked from its submitted code')

  // GitLab: link a group once, every repository is an exercise with its CI tests; check one's code in one click
  await page.getByLabel('GitLab group or repository').fill('https://gitlab.example.org/fixture')
  await page.locator('.ce-panel', { hasText: 'GitLab' }).getByRole('button', { name: 'Link and sync' }).click()
  const ex2 = page.locator('.work-row', { hasText: 'ex02-queues' })
  await ex2.locator('.work-status', { hasText: '63%' }).waitFor()
  await page.locator('.work-row', { hasText: 'ex01-pointers' }).locator('.work-status', { hasText: 'started' }).waitFor()
  await page.locator('.work-row', { hasText: 'ex10-caches' }).locator('.work-status', { hasText: 'to do' }).waitFor()
  await page.locator('.ce-panel', { hasText: 'Linked to Fixture Course' }).getByRole('button', { name: 'Sync now' }).click()
  await page.getByText('GitLab: 3 exercises, nothing new.').waitFor()
  await ex2.locator('.work-title').click()
  await ex2.locator('.ce-task', { hasText: '5/8 tests' }).waitFor()
  if ((await ex2.locator('.submission').count()) !== 1) throw new Error('a second GitLab sync logged the result twice')
  await ex2.getByRole('button', { name: 'Check my code' }).click()
  await ex2.locator('.work-task').first().waitFor({ timeout: 60_000 })
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-exam-gitlab.png`) })
  step('a GitLab group was linked and synced, and an exercise checked from its repository')

  // a Jupyter notebook in the course folder is a problem set (its solution notebook is not); it is checked from the file
  const notebook = (out) => JSON.stringify({ nbformat: 4, cells: [{ cell_type: 'markdown', source: '# Sheet 4: observers\nDesign an observer.' }, { cell_type: 'code', source: 'L = place(A.T, C.T, poles).T', outputs: out ? [{ output_type: 'stream', text: 'ok' }] : [] }] })
  writeFileSync(join(folder, 'Exercises', 'sheet4.ipynb'), notebook(false))
  writeFileSync(join(folder, 'Exercises', 'sheet4_solution.ipynb'), notebook(true))
  await nav(page, 'Materials').click()
  await page.getByRole('button', { name: /Check now/ }).click()
  await page.getByText('Found 1 Jupyter notebook').waitFor()
  // ... and a material too: what it teaches extends the map, and the reader shows its cells as text
  const nbMat = page.locator('.mat-row').filter({ has: page.locator('.mat-meta', { hasText: /^sheet4\.ipynb/ }) })
  await nbMat.locator('.mat-status', { hasText: 'mapped' }).waitFor({ timeout: 60_000 })
  await nbMat.getByRole('button', { name: 'Open' }).click()
  await page.locator('.notebook-page', { hasText: 'Design an observer' }).waitFor()
  await nav(page, 'Exam prep').click()
  const nbRow = page.locator('.work-row', { hasText: 'Sheet 4: observers' })
  await nbRow.locator('.work-platform', { hasText: 'Jupyter' }).waitFor()
  if ((await nbRow.count()) !== 1) throw new Error('a notebook counted twice as a problem set (task and material)')
  if (await page.locator('.work-row', { hasText: 'solution' }).count()) throw new Error('the solution notebook was added as a problem set')
  writeFileSync(join(folder, 'Exercises', 'sheet4.ipynb'), notebook(true))
  await nav(page, 'Materials').click()
  await page.getByRole('button', { name: /Check now/ }).click()
  await nav(page, 'Exam prep').click()
  await nbRow.locator('.work-status', { hasText: 'started' }).waitFor()
  await nbRow.getByRole('button', { name: 'Check my code' }).click()
  await nbRow.locator('.work-task').first().waitFor({ timeout: 60_000 })
  step('a Jupyter notebook in the course folder became a problem set and a mapped material, was marked started when edited and checked from the file')

  await nav(page, 'Course').click()
  await page.locator('.exam-notice', { hasText: 'Exam in 60 days' }).waitFor()
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-course-exam.png`) })
  step('the course dashboard shows the exam countdown and the goal')
  await page.locator('.mastery-map .cell.here').first().waitFor()
  await page.locator('.exam-pace .pace-note', { hasText: /of 12/ }).waitFor()
  await page.locator('.activity .day.today').waitFor()
  if (shotsDir) {
    await page.setViewportSize({ width: 1380, height: 2000 })
    await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => {})
    await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-course-progress.png`) })
    await page.setViewportSize({ width: 1380, height: 900 })
  }
  step('the course dashboard shows where you are on the course, the pace toward the exam and recent activity')

  // Today, across courses: this course has an exam date, so the plan starts with it; NumCS has none yet
  await nav(page, 'Today').click()
  await page.getByRole('heading', { level: 1, name: /Start with FS/ }).waitFor()
  await page.locator('.plan-notice', { hasText: 'FS' }).waitFor()
  await page.locator('.course-card.first', { hasText: 'Fixture Systems' }).waitFor()
  await page.locator('.course-card', { hasText: 'no exam date' }).waitFor()
  await page.locator('.study-bars .day.today').waitFor()
  if (shotsDir) {
    await page.setViewportSize({ width: 1380, height: 1500 })
    await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-today-overview.png`) })
    await page.setViewportSize({ width: 1380, height: 900 })
  }
  step('Today shows every course in the plan’s order, what is due and study time, whichever course is open')
  // the course card opens that course's dashboard
  await page.locator('.course-card', { hasText: 'Fixture Systems' }).getByRole('button', { name: /Dashboard/ }).click()
  await page.locator('.ce-notice', { hasText: 'Fixture' }).waitFor()
  await page.locator('.cheat-notice').waitFor()
  step('the course dashboard shows Code Expert and the cheat sheet for the open course')
  await nav(page, 'Plan').click()
  await page.locator('.plan-course.first', { hasText: 'Fixture Systems' }).waitFor()
  await page.locator('.plan-course.first .plan-step').first().waitFor()
  await page.locator('.plan-rest .plan-course', { hasText: 'no exam date' }).waitFor()
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-plan.png`) })
  step('the plan puts the course with an exam date first, with its daily time and next steps')
  await nav(page, 'Today').click()

  // a file that arrives in the folder of a course that is not open is added and mapped in the background
  writeFileSync(join(folder, '04-Background.pdf'), makePdf(['Background slide 1: Kalman filter', 'Background slide 2: Kalman filter']))
  await page.locator('.chat-rail').getByRole('radio', { name: /NumCS/ }).click()
  await page.locator('.rail-course-row.on', { hasText: 'NumCS' }).waitFor()
  await page.locator('.toast', { hasText: 'FS: added 1 new file from the course folder' }).waitFor({ timeout: 30000 })
  await page.locator('.toast', { hasText: /FS: .*Background: (\d+ new concepts?|no new concepts)/ }).waitFor({ timeout: 60000 })
  step('a PDF added to the folder of a course that is not open was added and mapped in the background')
  const pointsAfter = (await page.locator('.points').textContent())?.trim()
  if (pointsAfter !== pointsBefore) throw new Error(`switching back changed the points: ${pointsBefore} -> ${pointsAfter}`)
  step('switching back to the first course keeps its progress')
  // switching away while the open course maps a long queue (as after Rebuild map) must not freeze the app
  for (let i = 10; i < 40; i++) writeFileSync(join(folder, `${i}-Queue.pdf`), makePdf([`Queue slide ${i}: observers`, `Queue slide ${i}b: controllers`]))
  for (let round = 0; round < 8; round++) {
    await pickCourse(page, /Fixture Systems|FS/)
    await page.locator('.rail-course-row.on', { hasText: 'FS' }).waitFor({ timeout: 10_000 })
    await page.waitForTimeout(100 + round * 90)
    await pickCourse(page, /NumCS/)
    await page.locator('.rail-course-row.on', { hasText: 'NumCS' }).waitFor({ timeout: 10_000 })
    const alive = await Promise.race([page.evaluate(() => new Promise((r) => setTimeout(() => r(true), 0))), new Promise((r) => setTimeout(() => r(false), 5000))])
    if (!alive) throw new Error('the app froze after switching course while the other course was mapping')
  }
  step('switching course while the other one maps its queue keeps the app responsive')
  // a tutor session survives a trip to another course: the tutor keeps its place and goes on from the open card
  await page.locator('.chat-rail').getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Agent chat' }).click()
  await nav(page, 'Course').click()
  await page.getByRole('button', { name: 'Practice a mix' }).click()
  await page.locator('.session .phases').waitFor()
  const openCard = page.locator('.session .card.current:not(.plan-review)')
  await openCard.waitFor({ timeout: 15_000 })
  const cardText = (await openCard.textContent())?.slice(0, 80)
  await page.locator('.chat-rail').getByRole('radio', { name: /Fixture Systems|FS/ }).click()
  await page.locator('.rail-course-row.on', { hasText: 'FS' }).waitFor({ timeout: 10_000 })
  await page.waitForTimeout(500)
  await page.locator('.chat-rail').getByRole('radio', { name: /NumCS/ }).click()
  await page.locator('.rail-course-row.on', { hasText: 'NumCS' }).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: /Continue/ }).first().click()
  await openCard.waitFor({ timeout: 15_000 })
  if ((await openCard.textContent())?.slice(0, 80) !== cardText) throw new Error('the open card changed after switching course and back')
  if (!((await runChat(page, 'practice across a course switch')) > 0)) throw new Error('the practice session did not go on after switching course and back')
  step('a tutor session goes on where it was after switching to another course and back')
}
let shotN = 0
const seenKinds = new Set()
let reasoned = false

/** Answer whatever the current card asks until the session's done screen appears. */
async function runSession(page, label) {
  for (let i = 0; i < 400; i++) {
    await page.waitForTimeout(200)
    if (await page.locator('.done-hero').count()) {
      const pts = Number(((await page.locator('.done-hero .pts').textContent()) ?? '').replace(/[^\d]/g, ''))
      step(`${label}: done after ${i} moves, +${pts} insight points`)
      return pts
    }
    const walk = page.getByRole('button', { name: /Start walking the tree/ })
    if (await walk.count()) {
      await walk.click()
      continue
    }
    const card = page.locator('.card.current').last()
    if (!(await card.count())) continue
    await answerCard(page, card, label)
  }
  throw new Error(`${label}: the session did not finish`)
}

/** An agent session: the same screen, with cards the agent's tools create; answer them until the results show and the agent is idle. */
async function runChat(page, label, { askMidway = false } = {}) {
  let asked = false
  page.setDefaultTimeout(5_000)
  for (let i = 0; i < 500; i++) {
    await page.waitForTimeout(200)
    const idle = (await page.locator('.agent-status.is-idle').count()) > 0
    const open = page.locator('.session .card.current:not(.plan-review)')
    if (idle && (await page.locator('.done-hero').count()) && !(await open.count())) {
      const pts = Number(((await page.locator('.done-hero .pts').textContent()) ?? '').replace(/[^\d]/g, ''))
      page.setDefaultTimeout(30_000)
      step(`${label}: agent session done after ${i} moves, +${pts} insight points`)
      return pts
    }
    const walk = page.getByRole('button', { name: /Start walking the tree/ })
    if (await walk.count()) {
      if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-${label}-plan.png`) })
      await walk.click().catch(() => {})
      continue
    }
    if (askMidway && !asked && (await page.locator('.agent-status.is-waiting').count()) && (await open.count())) {
      // write to the tutor while it waits on a card: the message becomes the card's result and gets an answer
      const box = page.getByRole('textbox', { name: 'Message to the tutor' })
      await box.fill('Why are the weights computed only once?')
      await box.press('Enter')
      asked = true
      // the open card is paused and a side lesson opens: the tutor's answer card shows at once, not behind it
      await page.locator('.resume-bar').waitFor({ timeout: 15_000 })
      await page.locator('.paused-marker').waitFor({ timeout: 15_000 })
      await page.locator('.assistant-msg', { hasText: 'you asked: Why are the weights' }).waitFor({ timeout: 15_000 })
      await page.locator('.session .card.current', { hasText: 'The idea, step by step' }).waitFor({ timeout: 15_000 })
      if (await page.locator('.card-waiting').count()) throw new Error('the side lesson card waits behind the paused card')
      step(`${label}: a question typed mid-card paused it and opened a side lesson with its cards shown at once`)
      if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-${label}-side-lesson.png`) })
      await page.locator('.session .card.current').getByRole('button', { name: /Continue/ }).click()
      await page.locator('.assistant-msg', { hasText: 'press Resume' }).waitFor({ timeout: 15_000 })
      // a follow-up while nothing is open stays in the side lesson
      await box.fill('And for three nodes?')
      await box.press('Enter')
      await page.locator('.assistant-msg', { hasText: 'you asked: And for three nodes?' }).waitFor({ timeout: 15_000 })
      if (!(await page.locator('.resume-bar').count())) throw new Error('a follow-up closed the side lesson')
      await page.locator('.resume-bar').getByRole('button').click()
      await page.locator('.resume-bar').waitFor({ state: 'detached' })
      await page.locator('.session .card.current:not(.plan-review)').waitFor({ timeout: 15_000 })
      step(`${label}: Resume closed the side lesson and brought the paused card back`)
      if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-${label}-asked.png`) })
      continue
    }
    // a cheat sheet suggestion in the stream: add it to the sheet
    const addCheat = page.locator('.cheat-suggest').getByRole('button', { name: 'Add', exact: true })
    if (await addCheat.count()) {
      if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-${label}-cheat-suggestion.png`) })
      await addCheat.first().click()
      await page.locator('.cheat-suggest .chip.good').first().waitFor()
      cheatAdded = true
      step(`${label}: the tutor suggested a cheat sheet entry and it was added`)
    }
    if (!(await open.count())) continue
    // the agent can add cards while we act: a card that vanished mid-answer is not an error
    await answerCard(page, open.last(), label).catch((e) => {
      if (!/Timeout|detached|not attached/i.test(String(e))) throw e
    })
  }
  throw new Error(`${label}: the agent session did not finish`)
}

/**
 * Math must never show as source: every rendered Markdown element (cards, options, feedback, chat) is checked for
 * dollar signs or TeX commands left in its visible text (code and KaTeX output excluded).
 */
let mathChecks = 0
let cheatAdded = false
let peekChecked = false
async function assertMathRendered(page, where) {
  const raw = await page.evaluate(() => {
    const bad = []
    for (const el of document.querySelectorAll('.md')) {
      const c = el.cloneNode(true)
      c.querySelectorAll('code, pre, .katex, .katex-display, textarea, input').forEach((x) => x.remove())
      const t = (c.textContent || '').replace(/\s+/g, ' ')
      if (/\$[^$]*[\\^_{]|\\(frac|cdot|varepsilon|approx|times|sum|ell|prod|sqrt|alpha|lambda)\b|\\[()[\]]/.test(t)) bad.push(t.slice(0, 160))
    }
    return bad
  })
  if (raw.length) throw new Error(`${where}: math shown as source: ${JSON.stringify(raw.slice(0, 3))}`)
  mathChecks++
}

async function answerCard(page, card, label) {
  await assertMathRendered(page, label)
  // once: a script reference opens the page viewer, and its close button (not only Esc) closes it
  const peekOpen = card.locator('.btn', { hasText: /^\s*Open\s*$/ })
  if (!peekChecked && (await peekOpen.count())) {
    await peekOpen.first().click()
    const peek = page.locator('.peek')
    await peek.waitFor()
    await peek.getByTitle('Close (Esc)').click()
    await peek.waitFor({ state: 'detached', timeout: 5000 })
    peekChecked = true
    step('the script page viewer closes with its close button')
  }
  {
    const kind = ((await card.locator('.kind').first().textContent().catch(() => '')) || '').trim()
    if (shotsDir && kind && !seenKinds.has(kind)) {
      seenKinds.add(kind)
      await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-${label}-${kind.replace(/\W+/g, '_')}.png`) })
    }
    const next = card.locator('.actions .btn.primary', { hasText: /Continue|Next|Finish|See results/ })
    if (await next.count()) {
      await next.first().click()
      return
    }
    const opts = card.locator('.option:not([disabled])')
    if ((await opts.count()) && !(await card.locator('.option.selected').count())) await opts.first().click()
    const num = card.locator('.numeric-input input, input.numeric-input')
    // right for the scripted tutor's practice item (λ0 for nodes 0, 1, 2); wrong for the others, which exercises retries and reveals
    if ((await num.count()) && !(await num.first().inputValue())) await num.first().fill('1/2')
    // once per run: explain the reasoning behind a numeric answer (graded together with the answer)
    const explain = card.locator('button.reasoning-toggle')
    if (label === 'practice' && !reasoned && (await num.count()) && (await explain.count())) {
      // one click starts listening (a fake microphone here); the close button discards the recording
      await page.evaluate(() => {
        window.__micOk = true
        const real = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
        if (!navigator.mediaDevices) return
        navigator.mediaDevices.getUserMedia = async (c) => {
          if (!window.__micOk) throw new Error('no microphone in this test')
          try {
            const ctx = new AudioContext()
            const osc = ctx.createOscillator()
            const dst = ctx.createMediaStreamDestination()
            osc.connect(dst)
            osc.start()
            return dst.stream
          } catch {
            return real(c)
          }
        }
      })
      await explain.click()
      const rec = card.locator('.reasoning-mic.rec')
      if (await rec.waitFor({ timeout: 3_000 }).then(() => true, () => false)) {
        if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-${label}-listening.png`) })
        if (await card.locator('.conf-stop:not([disabled])').count()) throw new Error('the answer can be submitted while still dictating')
        step('practice: one click on "Explain your reasoning" starts listening')
        await card.getByRole('button', { name: 'Answer without reasoning' }).click()
        await card.locator('.reasoning-box').waitFor({ state: 'detached' })
        // the dictation shortcut does the same from anywhere on the card (the answer wins over the chat composer)
        await page.locator('body').click({ position: { x: 5, y: 300 } })
        await page.keyboard.press(electronMode && process.platform === 'darwin' ? 'Meta+D' : 'Control+D')
        await rec.waitFor({ timeout: 3_000 })
        if (await page.locator('.composer .talk.recording').count()) throw new Error('the shortcut started the chat dictation instead of the answer')
        step('practice: the dictation shortcut starts talking through the reasoning')
        await card.getByRole('button', { name: 'Answer without reasoning' }).click()
        await card.locator('.reasoning-box').waitFor({ state: 'detached' })
      }
      // no microphone: the panel opens for typing
      await page.evaluate(() => (window.__micOk = false))
      await explain.click()
      await card.locator('.reasoning-box textarea').waitFor()
      reasoned = true
      step('practice: explaining the reasoning behind a numeric answer')
    }
    const ta = card.locator('textarea')
    if ((await ta.count()) && !(await ta.first().inputValue()))
      await ta.first().fill('The weights depend only on the nodes, so they are computed once in O(n^2); dividing by the interpolant of 1 cancels the node polynomial and leaves an O(n) formula per point.')
    const blanks = card.locator('input.blank')
    for (let b = 0; b < (await blanks.count()); b++) if (!(await blanks.nth(b).inputValue())) await blanks.nth(b).fill('lam/(t-x)')
    const conf = card.locator('.conf-stop:not([disabled])')
    if (await conf.count()) {
      const withReasoning = (await card.locator('.reasoning-box textarea').count()) > 0
      if (withReasoning && shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-${label}-reasoning.png`) })
      // the slider starts unset, so Check waits for a level; then arrow keys move it and Enter submits
      if (await card.locator('.actions .btn.primary').isEnabled()) throw new Error('the answer can be checked before saying how sure you are')
      await card.locator('.conf-track').focus()
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      if ((await card.locator('.conf-track').getAttribute('aria-valuenow')) !== '3') throw new Error('the confidence slider did not step to level 3')
      await page.keyboard.press('Enter')
      if (withReasoning) {
        await card.locator('.reasoning-done, .feedback:not(.neutral)').first().waitFor({ timeout: 15_000 })
        if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-${label}-reasoning-graded.png`) })
        step(`${label}: reasoning graded with the answer`)
      }
      return
    }
    const again = card.locator('.actions .btn.primary', { hasText: 'Check again' })
    if (await again.count()) {
      const reveal = card.locator('button', { hasText: 'Show solution' })
      if (await reveal.count()) {
        await reveal.first().click()
        return
      }
    }
    const check = card.locator('.actions .btn.primary:not([disabled])')
    if (await check.count()) {
      await check.first().click()
      return
    }
    const dk = card.locator('button', { hasText: "I don't know yet" })
    if (await dk.count()) await dk.first().click()
  }
}

// Pick a course from the course menu. The top bar is rebuilt when a switch lands, which closes a menu
// opened a moment before; open it again then.
async function pickCourse(page, name) {
  for (let i = 0; ; i++) {
    try {
      await page.locator('.chat-rail').getByRole('radio', { name }).click({ timeout: 3000 })
      return
    } catch (e) {
      if (i >= 4) throw e
    }
  }
}

const nav = (page, name) => page.getByRole('radiogroup', { name: 'Main' }).getByRole('radio', { name, exact: true })

/** The chat box at the bottom of every screen: it lists concepts and adds one through its app tools, and starts a session. */
async function askBarFlow(page) {
  await nav(page, 'Course map').click()
  const box = page.getByRole('textbox', { name: 'Ask the tutor' })
  await box.waitFor()
  await box.fill('Give me a list of concepts')
  await box.press('Enter')
  const panel = page.getByRole('region', { name: 'Chat with the tutor' })
  await panel.locator('.askbar-tool.done', { hasText: 'Listed concepts' }).waitFor({ timeout: 15_000 })
  await panel.locator('.askbar-msg.tutor', { hasText: /concepts in/ }).waitFor({ timeout: 15_000 })
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-askbar-list.png`) })
  step('chat box: the tutor lists the concepts with its app tool')
  await box.fill('Add a concept "Horner scheme for derivatives"')
  await box.press('Enter')
  await panel.locator('.askbar-tool.done', { hasText: 'Added the concept' }).waitFor({ timeout: 15_000 })
  await panel.locator('.askbar-msg.tutor', { hasText: /to chapter \d+/ }).waitFor({ timeout: 15_000 })
  // it is on the map now: the tutor finds it again
  await box.fill('List the concepts "Horner"')
  await box.press('Enter')
  await panel.locator('.askbar-msg.tutor', { hasText: /Horner scheme for derivatives/ }).waitFor({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await page.locator('.askbar-panel').waitFor({ state: 'detached' })
  step('chat box: the tutor adds a concept to the course map')
  await nav(page, 'Today').click()
  await box.fill('Start a chat session about Chebyshev nodes')
  await box.press('Enter')
  await page.locator('.session').waitFor({ timeout: 15_000 })
  if (await box.count()) throw new Error('the chat box shows inside a tutor session')
  step('chat box: the tutor starts a session (the box hides inside it)')
  // a learning session on a concept named by its title, then back to the session in progress from another screen
  await nav(page, 'Course map').click()
  await box.fill('Teach me "Horner scheme for derivatives"')
  await box.press('Enter')
  await page.locator('.session .phases').waitFor({ timeout: 15_000 })
  step('chat box: the tutor starts a learning session on a concept named by its title')
  await nav(page, 'Today').click()
  await box.fill('Continue my session')
  await box.press('Enter')
  await page.locator('.session .phases').waitFor({ timeout: 15_000 })
  step('chat box: the tutor goes back to the session in progress')
}

async function flow(page) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console] ${m.text()}`)
  })
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`))

  step('onboarding')
  const welcome = page.getByRole('dialog', { name: 'Welcome' })
  await welcome.waitFor({ timeout: 90_000 })
  await welcome.getByRole('button', { name: /Next/ }).click()
  await welcome.getByRole('button', { name: 'Use the demo tutor' }).click()
  await welcome.getByRole('button', { name: 'Using the demo tutor' }).waitFor()
  await welcome.getByRole('button', { name: /Next/ }).click()
  await welcome.getByRole('button', { name: 'Skip' }).click()
  await welcome.locator('.check-item input').first().check()
  await welcome.getByRole('button', { name: 'Start learning' }).click()
  await welcome.waitFor({ state: 'detached' })
  // study time counts only once the timer is started
  await page.locator('.study-timer.paused').waitFor()
  await page.getByRole('button', { name: 'Start the study timer' }).click()
  await page.locator('.study-timer.running').waitFor()
  step('the study timer starts paused and counts once started')

  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-today.png`) })
  // the exam allows a cheat sheet: the tutor gets suggest_cheatsheet and proposes entries while teaching
  await nav(page, 'Exam prep').click()
  await page.getByRole('group', { name: 'Cheat sheet allowed' }).getByRole('button', { name: 'Allowed', exact: true }).click()
  await page.getByLabel('Page sides allowed').fill('2')
  await page.getByLabel('Page sides allowed').press('Enter')
  await page.locator('.cheat-group .eyebrow', { hasText: 'on the sheet · 0 of about 44' }).waitFor()
  step('exam prep: the cheat sheet is allowed (2 page sides)')
  await nav(page, 'Course').click()

  step('learn session (tutor agent with tools)')
  await page.getByRole('button', { name: 'Start with a probe' }).click()
  await page.locator('.session .phases').waitFor()
  if (!((await runChat(page, 'learn', { askMidway: true })) > 0)) throw new Error('the learn session earned no points')
  if (!(await page.locator('.session-side .plan-node').count())) throw new Error('the plan panel is missing')
  step('learn session: plan panel shows the dependency tree')
  // the learner asks for a break: the tutor's break card, the break screen, back early (does not count)
  {
    const composer = page.getByRole('textbox', { name: 'Message to the tutor' })
    await composer.fill('Can I take a break?')
    await composer.press('Enter')
    const card = page.locator('.break-suggest')
    await card.waitFor({ timeout: 15_000 })
    if (shotsDir) await card.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-break-suggestion.png`) })
    await card.getByRole('button', { name: 'Start 10-min break' }).click()
    const screen = page.getByRole('dialog', { name: 'Break' })
    await screen.waitFor()
    await screen.locator('.break-timer').waitFor()
    if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-break-screen.png`) })
    await screen.getByRole('button', { name: "I'm back early" }).click()
    await screen.waitFor({ state: 'detached' })
    await card.getByText('Back early: not counted as a break.').waitFor()
    step('break: the tutor suggests one on request, the break screen runs, coming back early does not count')
    // the top bar clock opens the break dialog
    await page.locator('.study-pill').click()
    const dlg = page.getByRole('dialog', { name: 'Take a break' })
    await dlg.waitFor()
    await dlg.getByRole('button', { name: /Cancel|Not now/ }).click()
    await dlg.waitFor({ state: 'detached' })
  }
  if (!cheatAdded) throw new Error('the tutor suggested no cheat sheet entry')
  await nav(page, 'Exam prep').click()
  await page.locator('.cheat-group .eyebrow', { hasText: 'on the sheet · 1 of about 44' }).waitFor()
  await page.locator('.cheat-row.accepted', { hasText: 'Barycentric weights' }).locator('.katex').first().waitFor()
  await assertMathRendered(page, 'cheat sheet')
  step('the suggested entry is on the cheat sheet in Exam prep')
  if (shotsDir) {
    await page.locator('section[aria-label="Cheat sheet"]').scrollIntoViewIfNeeded()
    await page.locator('section[aria-label="Cheat sheet"]').screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-cheatsheet.png`) })
  }
  await nav(page, 'Course').click()

  step('practice session (agent)')
  await nav(page, 'Course').click()
  await page.getByRole('button', { name: 'Practice a mix' }).click()
  await page.locator('.session .phases').waitFor()
  if (!((await runChat(page, 'practice')) > 0)) throw new Error('the practice session earned no points')
  if (!(await page.locator('.session-side .queue-item').count())) throw new Error('the item list is missing')

  step('open chat from the Tutor screen')
  await nav(page, 'Tutor').click()
  const box = page.getByRole('textbox', { name: 'Message to the tutor' })
  await box.fill('Explain barycentric interpolation to me')
  await box.press('Enter')
  await page.locator('.session .card.current').first().waitFor({ timeout: 15_000 })
  step('open chat: the tutor answers with a card')
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-open-chat.png`) })
  await nav(page, 'Tutor').click()


  step('guided session (classic mode)')
  await page.locator('.chat-rail').getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Guided sessions' }).click()
  if (electronMode) {
    // speech to text can go to Gemini; the settings say plainly that the recording then leaves the computer
    const sttSelect = page.getByLabel('Speech recognition model')
    const before = await sttSelect.inputValue()
    await sttSelect.selectOption('gemini')
    await page.getByText('sent to Google').waitFor()
    await page.getByText('Prepare the local fallback').waitFor()
    await sttSelect.selectOption(before)
    await page.getByText('audio never leaves your Mac').waitFor()
    step('speech recognition can be switched to Gemini, with the privacy note')
  }
  await nav(page, 'Course').click()
  await page.getByRole('button', { name: 'Practice a mix' }).click()
  if (!((await runSession(page, 'practice')) > 0)) throw new Error('the practice session earned no points')

  // study time: the Stats panel lists the tutor sessions with their active time
  await nav(page, 'Stats').click()
  await page.getByRole('heading', { name: 'Study time', level: 3 }).waitFor()
  if (!(await page.locator('.study-sessions .session-row').count())) throw new Error('study time: no tutor session was timed')
  if (shotsDir) await page.locator('[aria-label="Study time"]').screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-study-time.png`) })
  step('Stats: study time per day and per tutor session')
  // the timer in the top bar: Pause stops counting, until Start again
  await page.getByRole('button', { name: 'Pause the study timer' }).click()
  await page.locator('.study-timer.paused').waitFor()
  await page.getByRole('button', { name: /Study time today .*paused/ }).waitFor()
  if (shotsDir) await page.locator('.topbar-end').screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-timer-paused.png`) })
  await page.getByRole('button', { name: 'Start the study timer' }).click()
  await page.locator('.study-timer.running').waitFor()
  step('the study timer starts and pauses from the top bar')
  // the progress sidebar: the meter opens it, it holds the meter, the timer and where you are; the button and Ctrl+Alt+B hide it
  await page.locator('.topbar .progress-meter').click()
  const panel = page.locator('.progress-panel')
  await panel.waitFor()
  await panel.locator('.progress-meter').waitFor()
  await panel.locator('.study-timer').waitFor()
  await panel.getByText(/^(Next up|Learning now)$/).waitFor()
  await panel.getByText('Chapters').waitFor()
  if (await page.locator('.topbar .progress-meter').count()) throw new Error('the progress meter stayed in the top bar with the sidebar open')
  if (shotsDir) await panel.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-progress-sidebar.png`) })
  await page.keyboard.press('Control+Alt+KeyB')
  await panel.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Show progress' }).click()
  await panel.waitFor()
  await panel.getByRole('button', { name: 'Hide progress' }).click()
  await panel.waitFor({ state: 'detached' })
  await page.locator('.topbar .progress-meter').waitFor()
  step('the progress sidebar opens from the meter and hides again')
  // the break rhythm is adjustable
  await page.locator('.chat-rail').getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('group', { name: 'Break rhythm' }).getByRole('button', { name: '25 / 5' }).click()
  await page.getByText('Pomodoro: 25 minutes of work').waitFor()
  if ((await page.getByLabel('Study before a break').inputValue()) !== '25') throw new Error('the break rhythm did not change')
  if (shotsDir) await page.locator('.panel', { hasText: 'Study time and breaks' }).screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-break-settings.png`) })
  await page.getByRole('group', { name: 'Break rhythm' }).getByRole('button', { name: '50 / 10' }).click()
  step('Settings: the break rhythm can be changed')

  for (const [name, heading] of [
    ['Course map', 'Course map'],
    ['Mind model', 'Mind model'],
    ['Stats', 'Stats'],
    ['Materials', 'Materials']
  ]) {
    await nav(page, name).click()
    await page.getByRole('heading', { name: heading, level: 1 }).waitFor()
    step(`${name} screen renders`)
    await assertMathRendered(page, name)
    if (shotsDir) await page.screenshot({ path: join(shotsDir, `${String(++shotN).padStart(2, '0')}-screen-${name.replace(/\W+/g, '_')}.png`) })
    if (name === 'Course map') {
      const pctButton = page.locator('.map-zoom .zoom-pct')
      const before = await pctButton.textContent()
      await page.getByRole('button', { name: 'Zoom out' }).click()
      await page.waitForFunction((b) => document.querySelector('.map-zoom .zoom-pct')?.textContent !== b, before)
      step(`course map zooms out (${before} -> ${await pctButton.textContent()})`)
    }
  }
  await page.locator('.chat-rail').getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor()
  step('Settings screen renders')
  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await page.locator('.chat-rail').waitFor({ state: 'detached' })
  await page.locator('.topbar').getByRole('button', { name: 'Settings' }).waitFor()
  await page.keyboard.press('ControlOrMeta+b')
  await page.locator('.chat-rail').waitFor()
  if (await page.locator('.topbar').getByRole('button', { name: 'Settings' }).count()) throw new Error('Settings stayed in the top bar with the sidebar shown')
  step('the sidebar hides (top bar button) and comes back (Cmd/Ctrl+B); Settings follows it')
  // paying with API credits instead of the subscription (the scripted tutor still answers: ANAMNESIS_FAKE)
  await page.getByRole('button', { name: 'Claude or Gemini', exact: true }).click()
  await page.getByRole('button', { name: 'API credits' }).click()
  if (electronMode) {
    const keyBox = page.getByRole('textbox', { name: 'Anthropic API key' })
    await keyBox.fill('not-a-key')
    await page.getByRole('button', { name: 'Save the Anthropic API key' }).click()
    await page.getByText('does not look like an Anthropic API key').waitFor()
    const canStore = await page.getByText('No encrypted storage on this system').count()
    if (!canStore) {
      await keyBox.fill('sk-ant-api03-e2e-' + 'x'.repeat(40))
      await page.getByRole('button', { name: 'Save the Anthropic API key' }).click()
      await page.getByText('sk-ant-…xxxx').waitFor()
      await page.getByRole('button', { name: 'Remove the Anthropic API key' }).click()
      await keyBox.waitFor()
    }
    step(`API credits: a malformed key is refused${canStore ? ' (no keychain here, so saving is refused too)' : ', a key is saved encrypted and removed'}`)
  } else {
    await page.getByText('ANTHROPIC_API_KEY').waitFor()
    step('API credits: the browser version points to ANTHROPIC_API_KEY')
  }
  await page.getByText(/Today \$/).waitFor()
  await page.getByRole('button', { name: 'Claude subscription' }).click()

  // a model per task: course maps on Gemini asks for a Google key; the model and effort are saved
  const mapProvider = page.getByRole('group', { name: 'Course maps: provider' })
  await mapProvider.getByRole('button', { name: 'Gemini' }).click()
  // Gemini uses an API key by default; the Gemini CLI (company plans) is the alternative
  await page.getByText('Gemini account', { exact: true }).waitFor()
  if (electronMode) await page.getByRole('textbox', { name: 'Google AI API key' }).waitFor()
  else await page.getByText('GEMINI_API_KEY').waitFor()
  await page.getByRole('button', { name: 'Gemini CLI (company plans)', exact: true }).click()
  await page.getByRole('textbox', { name: 'Gemini CLI location' }).waitFor()
  await page.getByRole('button', { name: 'API key', exact: true }).click()
  if (electronMode) await page.getByRole('textbox', { name: 'Google AI API key' }).waitFor()
  else await page.getByText('GEMINI_API_KEY').waitFor()
  step('Gemini: an API key is the default, the Gemini CLI can be chosen instead')
  const mapModel = page.getByLabel('Course maps: model')
  await mapModel.fill('gemini-3.5-flash-lite')
  await mapModel.press('Enter')
  await page.getByRole('group', { name: 'Course maps: effort' }).getByRole('button', { name: 'Low' }).click()
  // Gemini thinking stops at high
  if (await page.getByRole('group', { name: 'Course maps: effort' }).getByRole('button', { name: 'Max' }).count()) throw new Error('Gemini offers a Max effort')
  await page.waitForFunction(() => document.querySelector('[aria-label="Course maps: model"]')?.value === 'gemini-3.5-flash-lite')
  // OpenAI: its own key row, Terra as the default model, efforts up to Max
  await mapProvider.getByRole('button', { name: 'OpenAI' }).click()
  if (electronMode) await page.getByRole('textbox', { name: 'OpenAI API key' }).waitFor()
  else await page.getByText('OPENAI_API_KEY').waitFor()
  await page.waitForFunction(() => document.querySelector('[aria-label="Course maps: model"]')?.placeholder === 'gpt-6.1-terra (default)')
  await page.getByRole('group', { name: 'Course maps: effort' }).getByRole('button', { name: 'Max' }).waitFor()
  if (electronMode) {
    await page.getByRole('textbox', { name: 'OpenAI API key' }).fill('not-a-key')
    await page.getByRole('button', { name: 'Save the OpenAI API key' }).click()
    await page.getByText(/does not look like an OpenAI API key|No encrypted storage/).first().waitFor()
  }
  step('OpenAI: a task can run on OpenAI with its own API key (Terra by default)')
  await mapProvider.getByRole('button', { name: 'Claude' }).click()
  await page.getByRole('row', { name: 'Google AI API key' }).or(page.getByText('Google AI API key', { exact: true })).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {
    throw new Error('the Google key row stays without a Gemini task')
  })
  await page.getByRole('button', { name: 'Demo tutor', exact: true }).click()
  step('a model per task: switching course maps to Gemini asks for a Google key, effort levels follow the provider')
  if (!electronMode) await coursesFlow(page)
  await proofFlow(page)
  await codeFillFlow(page)
  await runBlockFlow(page)
  await askBarFlow(page)
  if (electronMode) {
    // the New course dialog (opened from the sidebar) must sit outside its window-drag region: on macOS that region
    // swallows clicks on inputs (Playwright's synthetic clicks are not affected, so check the CSS)
    await page.locator('.chat-rail').getByRole('button', { name: /New course/ }).click()
    const region = await page.getByPlaceholder('SPCA').evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))
    if (region === 'drag') throw new Error('the New course dialog fields are inside a window-drag region')
    await page.keyboard.press('Escape')
    step('the New course dialog is outside the window-drag region')
  }
}

try {
  if (electronMode) {
    step('launching the built desktop app')
    const args = [join(root, 'out/main/index.js')]
    if (process.platform === 'linux' && process.getuid?.() === 0) args.push('--no-sandbox')
    const app = await playwright._electron.launch({ executablePath: require('electron'), args, env: { ...process.env, ANAMNESIS_DATA_DIR: dataDir } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1380, height: 900 }).catch(() => {})
    await flow(page)
    await app.close()
  } else {
    step('starting the dev server (scripted tutor) and Vite')
    const server = start(join(root, 'node_modules/.bin/jiti'), ['scripts/dev-server.ts'], { PORT: '5318', ANAMNESIS_DATA_DIR: dataDir, ANAMNESIS_FAKE: '1' })
    const vite = start(join(root, 'node_modules/.bin/vite'), ['--config', 'vite.web.config.ts'])
    try {
      await waitFor('http://127.0.0.1:5318/api/info')
      await waitFor('http://127.0.0.1:5317/')
    } catch (e) {
      console.error(server.log(), vite.log())
      throw e
    }
    const browser = await playwright.chromium.launch({ headless: !process.env.E2E_HEADED })
    const page = await browser.newPage({ viewport: { width: 1380, height: 900 } })
    await page.goto('http://127.0.0.1:5317/', { waitUntil: 'load', timeout: 90_000 })
    await flow(page)
    await browser.close()
  }
  if (errors.length) {
    failed = true
    console.error(`\n${errors.length} error(s) in the page:\n${errors.slice(0, 20).join('\n')}`)
  }
} catch (e) {
  failed = true
  console.error(`\nE2E failed: ${e?.stack ?? e}`)
  if (errors.length) console.error(errors.slice(0, 20).join('\n'))
} finally {
  cleanup()
}
if (!failed && !mathChecks) {
  failed = true
  console.error('\nE2E failed: math rendering was never checked')
} else if (!failed) console.log(`· math rendered as KaTeX in all ${mathChecks} checks`)
console.log(failed ? '\nE2E: FAILED' : '\nE2E: passed')
process.exit(failed ? 1 : 0)
