// What went wrong in a failed model call, in full: the HTTP status, the provider's error type, code and
// message, its request id and the raw body (or a CLI's stderr). The app shows a short message; this text is
// behind "Details" / "Copy details" on the error, and every failure is also appended to
// <data>/logs/model-errors.jsonl. Keys are masked; prompts and answers are never written.
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { LlmErrorKind } from '../shared/types'

export const MAX_DETAIL = 6000

/** Masks anything that looks like an API key (OpenAI sk-…, Google AIza…, Anthropic sk-ant-…). */
export function redact(s: string): string {
  return s.replace(/\b(sk-[A-Za-z0-9_-]{4})[A-Za-z0-9_*-]{8,}/g, '$1…').replace(/\b(AIza)[A-Za-z0-9_-]{20,}/g, '$1…')
}

export function clip(s: string, n = MAX_DETAIL): string {
  return s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more characters)` : s
}

/** A JSON body pretty-printed, anything else as it came. */
function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}

const REQUEST_ID_HEADERS = ['x-request-id', 'request-id', 'x-goog-request-id', 'cf-ray']

/** The details of a failed HTTP call. */
export function httpDetail(status: number, body: string, headers?: Headers | null): string {
  const lines = [`HTTP ${status}`]
  for (const h of REQUEST_ID_HEADERS) {
    const v = headers?.get(h)
    if (v) lines.push(`${h}: ${v}`)
  }
  const b = body.trim()
  lines.push(b ? `Response body:\n${pretty(b)}` : 'Response body: (empty)')
  return clip(redact(lines.join('\n')))
}

/** The details of an error that arrived inside a stream (an SSE event, a CLI result line). */
export function eventDetail(label: string, ev: unknown): string {
  let json: string
  try {
    json = JSON.stringify(ev, null, 2)
  } catch {
    json = String(ev)
  }
  return clip(redact(`${label}:\n${json}`))
}

/** The details of a thrown error (a network failure, a CLI that would not start). */
export function thrownDetail(e: unknown): string {
  const err = e as (Error & { cause?: unknown; code?: string }) | undefined
  const lines = [String(err?.stack ?? err?.message ?? e)]
  if (err?.code) lines.push(`code: ${err.code}`)
  if (err?.cause) lines.push(`cause: ${String((err.cause as Error)?.stack ?? (err.cause as Error)?.message ?? err.cause)}`)
  return clip(redact(lines.join('\n')))
}

export interface ErrorRecord {
  /** agent: the tutor chat; call: a one-shot structured call (grading, maps, steps) */
  type: 'agent' | 'call'
  provider: string
  model: string | null
  /** request kind of a one-shot call, chat id of an agent call */
  kind?: string
  chatId?: string
  errorKind?: LlmErrorKind
  message: string
  detail?: string
}

/** The full text behind "Copy details": who failed, when, and everything the provider said. */
export function fullDetail(r: ErrorRecord, at = new Date()): string {
  const head = [
    `Time: ${at.toISOString()}`,
    `Provider: ${r.provider}${r.model ? ` (${r.model})` : ''}`,
    r.type === 'agent' ? 'Where: tutor chat' : `Where: ${r.kind ?? 'model call'}`,
    `Kind: ${r.errorKind ?? 'other'}`,
    `Message: ${r.message}`
  ]
  return redact([...head, ...(r.detail ? ['', r.detail] : [])].join('\n'))
}

const MAX_BYTES = 2 * 1024 * 1024

export type ErrorLog = (r: ErrorRecord) => void

/** A logger that prints to the console and appends to <dataDir>/logs/model-errors.jsonl (rotated at 2 MB). */
export function errorLog(dataDir: () => string): ErrorLog {
  let chain: Promise<void> = Promise.resolve()
  return (r) => {
    const rec = { at: new Date().toISOString(), ...r, message: redact(r.message), ...(r.detail ? { detail: redact(r.detail) } : {}) }
    console.error(`[model error] ${rec.provider}${rec.model ? `/${rec.model}` : ''} ${rec.type}${rec.kind ? ` ${rec.kind}` : ''}: ${rec.message}${rec.detail ? `\n${rec.detail}` : ''}`)
    const line = JSON.stringify(rec) + '\n'
    chain = chain
      .then(async () => {
        const dir = join(dataDir(), 'logs')
        const file = join(dir, 'model-errors.jsonl')
        await mkdir(dir, { recursive: true })
        const size = await stat(file).then((s) => s.size, () => 0)
        if (size > MAX_BYTES) await rename(file, join(dir, 'model-errors.old.jsonl')).catch(() => {})
        await appendFile(file, line, 'utf8')
      })
      .catch(() => {
        /* the log is optional */
      })
  }
}

/** A Claude Code CLI result line, with its result text cut short (it can hold the model's answer). */
export function cliResultDetail(msg: Record<string, unknown>): string {
  const { result, ...rest } = msg
  return eventDetail('CLI result', { ...rest, ...(typeof result === 'string' ? { result: result.slice(0, 1500) } : result !== undefined ? { result } : {}) })
}

/** A CLI's exit, with the end of its stderr. */
export function exitDetail(bin: string, code: number | null, stderr: string): string {
  return clip(redact(`${bin} exited with code ${code}\nstderr (last part):\n${stderr.trim() || '(empty)'}`))
}
