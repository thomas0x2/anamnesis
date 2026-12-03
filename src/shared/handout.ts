// Code labs handed out as a folder (e.g. a "datalab-handout" with a README and the file to fill in) whose tasks are
// written only in that folder, not in any assignment PDF. Found while scanning a course folder, each becomes a problem
// set with the README and the file to hand in as its statement. Labs that an assignment PDF next to them already
// describes (the PDF names the lab or its hand-in file) are left to that PDF, and identical copies count once.
import { guessConcepts } from './codeExpert'
import { newOnlineTask } from './exam'
import type { ExamPrep, FolderFile, Material, OnlineTask } from './types'

/** the README says what to change and hand in: it is a lab, not a demo or a tool's manual */
const LAB_CUE = /(hand(ing)?[ -]?in|you will (be )?modify|you will be modifying|should modify|only file you|directions to students)/i
const SOURCE = /\.(c|h|cc|cpp|hpp|py|s|asm|java|kt|rs|go|ml|hs|js|ts|jl|m|r|sv|v|vhd|sql)$/i

export interface LabReadme {
  /** the file the learner changes and hands in, when the README names one */
  file: string | null
  /** the README's own title ("The CS:APP Data Lab"), when it has one */
  title: string | null
}

/** Is this README the directions of a lab? Which file is handed in, and what is the lab called? */
export function parseLabReadme(readme: string): LabReadme | null {
  const cue = LAB_CUE.exec(readme)
  if (!cue) return null
  // the source file named closest before a "hand in / modify" phrase ("bits.c - the file you will be modifying", "mm.c is
  // the file you will be handing in"); one named after a phrase only when none comes before
  let file: string | null = null
  let best = Infinity
  const cues = [...readme.matchAll(new RegExp(LAB_CUE.source, 'gi'))].map((m) => ({ at: m.index ?? 0, end: (m.index ?? 0) + m[0].length }))
  for (const m of readme.matchAll(/(?<![\w.])([\w-]+\.(?:c|h|cc|cpp|py|s|asm|java|kt|rs|go|ml|hs|js|ts|jl|sv|v))(?![\w])/gi)) {
    const at = m.index ?? 0
    const end = at + m[1].length
    const d = Math.min(...cues.map((c) => (end <= c.at ? (c.at - end <= 120 ? c.at - end : Infinity) : at >= c.end && at - c.end <= 120 ? 1000 + at - c.end : Infinity)))
    if (d < best) {
      best = d
      file = m[1]
    }
  }
  const title =
    readme
      .split('\n')
      .map((l) => l.replace(/[#*=_~`-]+/g, ' ').replace(/\s+/g, ' ').trim())
      .find((l) => /[a-z]{3}/i.test(l) && l.length <= 60 && !/^(directions|handout files|copyright)/i.test(l)) ?? null
  return { file, title }
}

/** a lab found in the course folder (filled in by the scan) */
export interface LabFound {
  readme: string
  /** the file to hand in, as found in the folder */
  file: { name: string; text: string } | null
  title: string | null
  /** source files in the folder (names only) */
  sources: string[]
}

export function isSourceFile(name: string): boolean {
  return SOURCE.test(name)
}

/** The statement of a lab: its README, then the file to fill in (its comments hold the tasks). */
export function labStatement(lab: LabFound, limit = 30_000): string {
  const parts = [`Handout folder with ${lab.sources.length} source file${lab.sources.length === 1 ? '' : 's'}: ${lab.sources.slice(0, 40).join(', ')}`, '', 'README:', lab.readme.trim().slice(0, 12_000)]
  if (lab.file) parts.push('', `The file to complete and hand in, ${lab.file.name}:`, lab.file.text.trim())
  return parts.join('\n').slice(0, limit)
}

export function labTitle(folderName: string, lab: Pick<LabFound, 'title'>): string {
  if (lab.title) return lab.title.replace(/^the\s+/i, '').slice(0, 80)
  const t = folderName.replace(/[-_ ]?handouts?$/i, '').replace(/[-_]+/g, ' ').trim() || folderName
  return t[0].toUpperCase() + t.slice(1)
}

/** a stable key of a lab's content, so copies of the same lab in two folders count once */
export function labKey(lab: LabFound): string {
  const s = `${lab.readme}\n${lab.file?.text ?? ''}`
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return `${s.length}:${(h >>> 0).toString(36)}`
}

const parentOf = (rel: string): string => rel.replace(/\\/g, '/').split('/').slice(0, -1).join('/')

/**
 * Labs found in a scan that are not problem sets yet. A lab waits while a PDF next to it (in the folder that holds the
 * lab folder) is not read yet, and is skipped when such a PDF names the lab or its hand-in file: that PDF is the
 * problem set. `pdfText` gives a PDF's text by path (null: not read yet, or not a material).
 */
export function handoutTasks(
  files: FolderFile[],
  prep: Pick<ExamPrep, 'online'>,
  ignored: string[],
  pdfText: (path: string) => string | null,
  concepts: { id: string; title: string; de?: string }[],
  now: Date
): OnlineTask[] {
  const known = new Set(prep.online.flatMap((t) => (t.handout ? [t.handout.path, t.handout.key] : [])))
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name))
  const out: OnlineTask[] = []
  for (const f of files) {
    const lab = f.lab
    if (!lab || ignored.includes(f.path) || known.has(f.path)) continue
    const key = labKey(lab)
    if (known.has(key)) continue
    const here = parentOf(f.rel)
    const near = pdfs.filter((p) => parentOf(p.rel) === here)
    const texts = near.map((p) => pdfText(p.path))
    if (texts.some((t) => t === null)) continue
    const base = f.name.replace(/[-_ ]?handouts?$/i, '').toLowerCase()
    const names = [base.length >= 4 ? base : null, f.name.toLowerCase(), lab.file?.name.toLowerCase() ?? null].filter((x): x is string => !!x)
    if (texts.some((t) => names.some((n) => (t ?? '').toLowerCase().includes(n)))) continue
    const statement = labStatement(lab)
    const task = newOnlineTask({ kind: 'exercises', title: labTitle(f.name, lab), platform: 'Handout', url: null, statement, conceptIds: guessConcepts(`${f.name}\n${statement}`, concepts) }, now)
    if (!task) continue
    out.push({ ...task, handout: { path: f.path, key, file: lab.file?.name ?? null } })
    known.add(f.path)
    known.add(key)
  }
  return out
}

/** Add found labs to an exam prep (once per folder and content, even if another scan added it meanwhile). */
export function withHandouts(p: ExamPrep, added: OnlineTask[]): ExamPrep {
  const have = new Set(p.online.flatMap((t) => (t.handout ? [t.handout.path, t.handout.key] : [])))
  return { ...p, online: [...p.online, ...added.filter((t) => t.handout && !have.has(t.handout.path) && !have.has(t.handout.key))] }
}

/** The text of a PDF in the course folder for handoutTasks: '' when it is not a material (ignored or not added), null while it is not read yet. */
export function materialPdfText(materials: Material[], texts: { materialText(id: string): { pages: string[] } | null }, path: string): string | null {
  const m = materials.find((x) => x.path === path)
  if (!m) return ''
  if (m.status === 'skipped' && !m.numPages) return ''
  const t = texts.materialText(m.id)
  return t ? t.pages.join('\n') : null
}
