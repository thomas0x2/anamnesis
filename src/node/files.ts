// Course materials on disk: the PDFs in a course folder, and reading a material's bytes by its
// entry in the course's materials file (the renderer names a material, never a path).
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { MAX_WORK_FILE_BYTES, WORK_PATH_RE, workFileName, workFilePath } from '../shared/exam'
import { isSourceFile, parseLabReadme, type LabFound } from '../shared/handout'
import type { FolderFile, MaterialsFile, Settings } from '../shared/types'
import type { JsonStore } from './store'

const SKIP = new Set(['node_modules', '.git', '__MACOSX'])

/** PDFs, Jupyter notebooks and handed-out lab folders in `dir` and its subfolders (up to 4 levels, at most 600 entries). */
export async function scanPdfs(dir: string, maxDepth = 4, limit = 600): Promise<FolderFile[] | null> {
  const root = resolve(dir)
  try {
    if (!(await stat(root)).isDirectory()) return null
  } catch {
    return null
  }
  const out: FolderFile[] = []
  const walk = async (d: string, depth: number): Promise<void> => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    if (depth > 0 && out.length < limit) {
      const lab = await readLab(d, entries)
      if (lab) out.push({ path: d, rel: relative(root, d), name: d.split(sep).pop() ?? d, size: 0, mtimeMs: lab.mtimeMs, lab: lab.lab })
    }
    for (const e of entries) {
      if (out.length >= limit) return
      if (e.name.startsWith('.') || SKIP.has(e.name)) continue
      const full = join(d, e.name)
      if (e.isDirectory()) {
        if (depth < maxDepth) await walk(full, depth + 1)
      } else if (e.isFile() && /\.(pdf|ipynb)$/i.test(e.name)) {
        try {
          const s = await stat(full)
          out.push({ path: full, rel: relative(root, full), name: e.name, size: s.size, mtimeMs: s.mtimeMs })
        } catch {
          /* vanished */
        }
      }
    }
  }
  await walk(root, 0)
  return out
}

const README = /^read[ _-]?me(\.(md|txt|markdown))?$/i

/** A lab handed out as a folder: a README that says what to modify and hand in, next to source files. */
async function readLab(dir: string, entries: import('node:fs').Dirent[]): Promise<{ lab: LabFound; mtimeMs: number } | null> {
  const readme = entries.find((e) => e.isFile() && README.test(e.name))
  const sources = entries.filter((e) => e.isFile() && isSourceFile(e.name)).map((e) => e.name)
  if (!readme || !sources.length) return null
  try {
    const rs = await stat(join(dir, readme.name))
    if (rs.size > 256 * 1024) return null
    const text = await readFile(join(dir, readme.name), 'utf8')
    const parsed = parseLabReadme(text)
    if (!parsed) return null
    let file: LabFound['file'] = null
    let mtimeMs = rs.mtimeMs
    if (parsed.file) {
      // "mm.{c,h}" style names: the README's file, or the source file of that name
      const name = sources.find((n) => n.toLowerCase() === parsed.file?.toLowerCase())
      if (name) {
        const fs = await stat(join(dir, name))
        if (fs.size <= 512 * 1024) file = { name, text: (await readFile(join(dir, name), 'utf8')).slice(0, 24_000) }
        mtimeMs = Math.max(mtimeMs, fs.mtimeMs)
      }
    }
    return { lab: { readme: text.slice(0, 16_000), file, title: parsed.title, sources }, mtimeMs }
  } catch {
    return null
  }
}

export async function fileInfo(path: string): Promise<FolderFile | null> {
  try {
    const s = await stat(path)
    const name = path.split(/[\\/]/).pop() ?? path
    return { path, rel: name, name, size: s.size, mtimeMs: s.mtimeMs }
  } catch {
    return null
  }
}

/** The bytes of material `materialId` of course `courseId`; only PDFs listed in the course's materials file. */
export async function readMaterial(store: JsonStore, settings: Settings, courseId: string, materialId: string, fallbackScript: string | null = null): Promise<Uint8Array | null> {
  if (!/^[\w-]+$/.test(courseId) || !/^[\w-]+$/.test(materialId)) return null
  const file = await store.read<MaterialsFile>(`courses/${courseId}/materials`)
  let path = file?.items?.find((m) => m.id === materialId)?.path ?? null
  if (!path && courseId === 'numcs' && materialId === 'script') path = settings.script.path ?? fallbackScript
  if (!path || !/\.pdf$/i.test(path)) return null
  try {
    return new Uint8Array(await readFile(path))
  } catch {
    return null
  }
}

/** The text of a Jupyter notebook (only .ipynb files, at most 20 MB). */
export async function readNotebook(path: unknown): Promise<string | null> {
  if (typeof path !== 'string' || !/\.ipynb$/i.test(path)) return null
  try {
    const full = resolve(path)
    if ((await stat(full)).size > 20 * 1024 * 1024) return null
    return await readFile(full, 'utf8')
  } catch {
    return null
  }
}

/** Save the learner's solution files under <dataDir>/courses/<course>/work/<submission>/ (only readable kinds, at most 40 MB each). */
export async function saveWork(dataDir: string, courseId: string, submissionId: string, files: { name: string; bytes: Uint8Array }[]): Promise<{ name: string; size: number }[]> {
  if (!/^[\w-]+$/.test(String(courseId)) || !/^[\w-]+$/.test(String(submissionId)) || !Array.isArray(files)) return []
  const out: { name: string; size: number }[] = []
  for (const [i, f] of files.slice(0, 40).entries()) {
    const name = workFileName(String(f?.name ?? ''), i)
    const bytes = f?.bytes instanceof Uint8Array ? f.bytes : null
    if (!name || !bytes || bytes.byteLength > MAX_WORK_FILE_BYTES) continue
    const full = resolve(dataDir, workFilePath(courseId, submissionId, name))
    await mkdir(resolve(full, '..'), { recursive: true })
    await writeFile(full, bytes)
    out.push({ name, size: bytes.byteLength })
  }
  return out
}

/** Absolute paths of submission files named by a model request (anything else is dropped). */
export function resolveWorkFiles(dataDir: string, names: unknown): string[] {
  if (!Array.isArray(names)) return []
  const root = resolve(dataDir)
  return names
    .filter((n): n is string => typeof n === 'string' && WORK_PATH_RE.test(n) && !n.includes('..'))
    .map((n) => resolve(root, n))
    .filter((p) => p.startsWith(root + sep))
}
