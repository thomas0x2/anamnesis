// Debug mode: every model call's input, one JSON line per call in <data>/logs/model-inputs.jsonl (rotated at
// 40 MB). Unlike the timing log this holds prompts and answers' history, so it is only written while
// Settings → Debug → Log model inputs is on. Keys are never part of a request body we log.
import { appendFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { hiddenNote, summarize, totalTokens, type InputSection, type ModelInputRecord, type ModelInputSummary } from '../shared/modelInputs'

const MAX_BYTES = 40 * 1024 * 1024

/** Where a provider reports what it sent; `on()` is false unless debug mode is on (then nothing is built). */
export interface InputLog {
  on(): boolean
  write(r: Omit<ModelInputRecord, 'id' | 'at'>): void
}

let seq = 0

export class InputLogFile {
  private chain: Promise<void> = Promise.resolve()

  constructor(private readonly dataDir: () => string) {}

  private get dir(): string {
    return join(this.dataDir(), 'logs')
  }
  private get file(): string {
    return join(this.dir, 'model-inputs.jsonl')
  }

  /** Append one record; failures are ignored (debugging must never break a call). */
  write(r: Omit<ModelInputRecord, 'id' | 'at'>): void {
    const rec: ModelInputRecord = { id: `in${Date.now().toString(36)}_${++seq}`, at: new Date().toISOString(), ...r }
    const line = JSON.stringify(rec) + '\n'
    this.chain = this.chain
      .then(async () => {
        await mkdir(this.dir, { recursive: true })
        const size = await stat(this.file).then((s) => s.size, () => 0)
        if (size > MAX_BYTES) await rename(this.file, join(this.dir, 'model-inputs.old.jsonl')).catch(() => {})
        await appendFile(this.file, line, 'utf8')
      })
      .catch(() => {})
  }

  private async all(): Promise<ModelInputRecord[]> {
    await this.chain
    const text = await readFile(this.file, 'utf8').catch(() => '')
    const out: ModelInputRecord[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line) as ModelInputRecord)
      } catch {
        /* a cut line is skipped */
      }
    }
    return out
  }

  /** The newest records first, without section texts. */
  async list(limit = 300): Promise<ModelInputSummary[]> {
    const all = await this.all()
    return all.slice(-Math.max(1, limit)).reverse().map(summarize)
  }

  async get(id: string): Promise<ModelInputRecord | null> {
    return (await this.all()).find((r) => r.id === id) ?? null
  }

  async clear(): Promise<void> {
    await this.chain
    await rm(this.file, { force: true })
    await rm(join(this.dir, 'model-inputs.old.jsonl'), { force: true })
  }
}

/** A record from its sections and the provider's usage (estTokens and the note filled in). */
export function inputRecord(x: {
  type: 'agent' | 'call'
  provider: ModelInputRecord['provider']
  via: 'api' | 'cli'
  model: string | null
  kind?: string
  chatId?: string
  sections: InputSection[]
  usage?: { promptTokens?: number | null; cachedTokens?: number | null; cacheWriteTokens?: number | null; outputTokens?: number | null }
  ok: boolean
}): Omit<ModelInputRecord, 'id' | 'at'> {
  const { usage, ...rest } = x
  return { ...rest, estTokens: totalTokens(x.sections), ...(usage ?? {}), note: hiddenNote(x.provider, x.via, x.type) }
}
