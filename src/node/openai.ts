// OpenAI as a model provider, over the Responses API (POST /v1/responses, streamed as server-sent events).
// Structured calls send the app's JSON schema as text.format; the learner's files go inline.
// Nothing is stored on OpenAI's side (store: false): the app keeps the conversation itself.
import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { parsePartialJson } from '../shared/partialJson'
import { CODE_EXTENSIONS } from '../shared/exam'
import { openaiCost, textOpenAIModels } from '../shared/models'
import type { Effort, LlmErrorKind, LlmEvent, LlmRequest, LlmResult, LlmTestResult } from '../shared/types'
import { sseJson } from './gemini'
import { eventDetail, httpDetail, thrownDetail } from './errorDetail'

export const OPENAI_BASE = 'https://api.openai.com/v1'

export interface OpenAIConfig {
  apiKey: string | null
  model: string
  effort: Effort | null
  timeoutSec: number
  /** for tests */
  fetch?: typeof fetch
  base?: string
}

/** One input item of the Responses API (a message, a function call or its output, or a reasoning item). */
export type OpenAIItem = Record<string, unknown>

export const NO_KEY = 'OpenAI is chosen in Settings, but no OpenAI API key is saved. Add one under Settings → Models, or pick another provider for this task.'

/** What a failed HTTP call means for the app. */
export function openaiError(status: number, body: string, headers?: Headers | null): { kind: LlmErrorKind; message: string; detail: string } {
  let msg = body
  let code = ''
  try {
    const j = JSON.parse(body) as { error?: { message?: string; code?: string; type?: string } }
    if (j.error?.message) msg = j.error.message
    code = `${j.error?.code ?? ''} ${j.error?.type ?? ''}`
  } catch {
    /* not JSON */
  }
  msg = msg.trim().slice(0, 500) || `HTTP ${status}`
  const detail = httpDetail(status, body, headers)
  const tag = codeTag(code)
  const r = (kind: LlmErrorKind, message: string): { kind: LlmErrorKind; message: string; detail: string } => ({ kind, message: `${message}${tag}`, detail })
  if (status === 401 || status === 403) return r('auth', `OpenAI rejected the API key (HTTP ${status}): ${msg}`)
  if (status === 429 && /insufficient_quota/.test(code + body)) return r('rate_limit', `Your OpenAI credits are used up: ${msg}`)
  if (status === 429) return r('rate_limit', `OpenAI is busy or the rate limit is reached (HTTP 429): ${msg}`)
  if (status === 404 || /model_not_found/.test(code)) return r('not_found', `OpenAI does not know this model: ${msg}`)
  if (/context_length_exceeded/.test(code + body)) return r('invalid', `The conversation is too long for this model: ${msg}`)
  if (status === 400) return r('invalid', `OpenAI refused the request (HTTP 400): ${msg}`)
  return r('other', `OpenAI error (HTTP ${status}): ${msg}`)
}

/** " [code]" for a message, from the error's code and type (empty when there are none). */
function codeTag(code: string): string {
  const parts = [...new Set(code.split(/\s+/).filter((c) => c && c !== 'null' && c !== 'undefined'))]
  return parts.length ? ` [${parts.join(', ')}]` : ''
}

interface OpenAIErrorBody {
  type?: string | null
  code?: string | null
  message?: string | null
  param?: string | null
}

/** The kind of a failure the API names by code or type. */
function kindOfCode(code: string): LlmErrorKind {
  if (/rate_limit|insufficient_quota|quota/.test(code)) return 'rate_limit'
  if (/invalid_api_key|authentication|permission/.test(code)) return 'auth'
  if (/model_not_found/.test(code)) return 'not_found'
  if (/context_length_exceeded|invalid_request|invalid_prompt|invalid_/.test(code)) return 'invalid'
  return 'other'
}

/**
 * An `error` event in the stream. The API nests the details ({ type: 'error', error: { type, code, message, param } }),
 * although the docs show them flat ({ type: 'error', code, message, param }): both are read.
 */
export function openaiStreamError(ev: Record<string, unknown>): { kind: LlmErrorKind; message: string; detail: string } {
  const nested = ev.error && typeof ev.error === 'object' ? (ev.error as OpenAIErrorBody) : null
  const e: OpenAIErrorBody = nested ?? (ev as OpenAIErrorBody)
  const type = nested ? nested.type : null
  const code = `${e.code ?? ''} ${type ?? ''}`
  const msg = (typeof e.message === 'string' && e.message.trim()) || (typeof ev.error === 'string' && ev.error) || 'no message'
  const param = e.param ? ` (param: ${e.param})` : ''
  return { kind: kindOfCode(code), message: `${msg}${param}${codeTag(code)}`, detail: eventDetail('Stream error event', ev) }
}

/** A failed response (response.failed): its error, or null when it did not fail. */
export function failedResponse(response: Record<string, unknown> | undefined): { kind: LlmErrorKind; message: string; detail: string } | null {
  if (!response || response.status !== 'failed') return null
  const e = (response.error ?? {}) as OpenAIErrorBody
  const code = e.code ?? ''
  const { output: _o, instructions: _i, tools: _t, input: _in, ...meta } = response
  return { kind: kindOfCode(code), message: `${e.message || 'the response failed'}${codeTag(code)}`, detail: eventDetail('Failed response', meta) }
}

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.txt': 'text/plain',
  '.md': 'text/plain',
  ...Object.fromEntries(CODE_EXTENSIONS.map((e) => [`.${e}`, 'text/plain']))
}

/** A request may carry up to about 50 MB of files. */
export const MAX_INLINE_BYTES = 40 * 1024 * 1024

/** The learner's files as input content (images and PDFs as data URLs, text files as text). */
export async function fileContent(paths: string[]): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  let total = 0
  for (const p of paths) {
    const mime = MIME[extname(p).toLowerCase()]
    if (!mime) continue
    total += (await stat(p)).size
    if (total > MAX_INLINE_BYTES) throw new Error('The files are too large to send to OpenAI at once (about 40 MB in total). Send fewer or smaller files.')
    const bytes = await readFile(p)
    const name = p.split(/[\\/]/).pop() ?? 'file'
    if (mime === 'text/plain') out.push({ type: 'input_text', text: `File ${name}:\n${bytes.toString('utf8')}` })
    else if (mime === 'application/pdf') out.push({ type: 'input_file', filename: name, file_data: `data:${mime};base64,${bytes.toString('base64')}` })
    else out.push({ type: 'input_image', image_url: `data:${mime};base64,${bytes.toString('base64')}`, detail: 'high' })
  }
  return out
}

/** JSON Schema as a json_schema format takes it ($schema and $id are not part of it). */
export function openaiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _s, $id: _i, ...rest } = schema
  return rest
}

export function reasoningOf(effort: Effort | null): Record<string, unknown> {
  return effort ? { reasoning: { effort } } : {}
}

/**
 * The system prompt as the first developer message. Top-level `instructions` are placed after the input from
 * GPT-6.2 on and billed at the uncached rate on every call; a leading developer message is part of the cached prefix.
 */
export function systemMessage(system: string): OpenAIItem {
  return { role: 'developer', content: system }
}

export function responseBody(req: Pick<LlmRequest, 'system' | 'prompt' | 'schema'>, model: string, effort: Effort | null, files: Record<string, unknown>[] = []): Record<string, unknown> {
  return {
    model,
    input: [systemMessage(req.system), { role: 'user', content: [{ type: 'input_text', text: req.prompt }, ...files] }],
    text: { format: { type: 'json_schema', name: 'answer', schema: openaiSchema(req.schema), strict: false } },
    ...reasoningOf(effort),
    store: false,
    stream: true
  }
}

/** Token counts from a Responses usage object (output includes reasoning). */
export function openaiUsage(u: Record<string, unknown> | null | undefined): { promptTokens: number | null; cachedTokens: number | null; cacheWriteTokens: number | null; outputTokens: number | null } {
  const n = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null)
  if (!u) return { promptTokens: null, cachedTokens: null, cacheWriteTokens: null, outputTokens: null }
  const details = u.input_tokens_details as Record<string, unknown> | undefined
  return {
    promptTokens: n(u.input_tokens),
    cachedTokens: n(details?.cached_tokens) ?? 0,
    // tokens written to the prompt cache (GPT-5.6 on), billed at 1.25× the input price
    cacheWriteTokens: n(details?.cache_write_tokens) ?? n(u.cache_write_tokens) ?? 0,
    outputTokens: n(u.output_tokens)
  }
}

/** Why a finished response has no usable answer (null: it completed). */
export function stopReason(response: Record<string, unknown> | undefined): string | null {
  if (!response) return 'the stream ended early'
  if (response.status === 'completed') return null
  const why = (response.incomplete_details as { reason?: string } | undefined)?.reason
  if (why === 'max_output_tokens') return 'the answer was cut off (too long)'
  if (why === 'content_filter') return 'OpenAI blocked the answer (content filter)'
  const err = (response.error as { message?: string } | undefined)?.message
  return err ?? `it stopped (${String(response.status ?? 'unknown')})`
}

const running = new Map<string, AbortController>()

export function cancelOpenAI(id: string): boolean {
  const c = running.get(id)
  c?.abort('cancelled')
  return !!c
}

export async function runOpenAI(req: LlmRequest, cfg: OpenAIConfig, onEvent: (e: LlmEvent) => void): Promise<LlmResult> {
  const started = Date.now()
  if (!cfg.apiKey) return { id: req.id, ok: false, errorKind: 'auth', error: NO_KEY }
  const model = cfg.model
  let files: Record<string, unknown>[]
  try {
    files = await fileContent(req.files ?? [])
  } catch (e) {
    return { id: req.id, ok: false, errorKind: 'invalid', error: String((e as Error).message ?? e) }
  }
  const ctl = new AbortController()
  running.set(req.id, ctl)
  const timeoutSec = Math.max(cfg.timeoutSec, req.timeoutSec ?? 0)
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctl.abort('timeout')
  }, timeoutSec * 1000)
  let usage: Record<string, unknown> | null = null
  const done = (r: Omit<LlmResult, 'id'>): LlmResult => ({ id: req.id, model, durationMs: Date.now() - started, usage: openaiUsage(usage), ...r })
  try {
    const f = cfg.fetch ?? fetch
    const res = await f(`${cfg.base ?? OPENAI_BASE}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify(responseBody(req, model, req.effort ?? cfg.effort, files)),
      signal: ctl.signal
    })
    if (!res.ok) {
      const e = openaiError(res.status, await res.text().catch(() => ''), res.headers)
      return done({ ok: false, errorKind: e.kind, error: e.message, errorDetail: e.detail })
    }
    onEvent({ id: req.id, type: 'status', status: 'started' })
    let text = ''
    let final: Record<string, unknown> | undefined
    let failure: ReturnType<typeof openaiStreamError> | null = null
    let lastPartial = 0
    let writing = false
    let reasoning = 0
    for await (const ev of sseJson(res.body)) {
      const type = ev.type as string
      if (type === 'response.output_text.delta' && typeof ev.delta === 'string') {
        if (!writing) {
          writing = true
          onEvent({ id: req.id, type: 'status', status: 'writing' })
        }
        text += ev.delta
      } else if (type === 'response.output_item.added' && (ev.item as { type?: string } | undefined)?.type === 'reasoning') {
        onEvent({ id: req.id, type: 'thinking', tokens: ++reasoning })
      } else if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
        final = ev.response as Record<string, unknown>
        usage = (final?.usage as Record<string, unknown>) ?? null
      } else if (type === 'error') failure = openaiStreamError(ev)
      if (Date.now() - lastPartial > 150 && text) {
        lastPartial = Date.now()
        const pp = parsePartialJson(text)
        if (pp.value !== undefined) onEvent({ id: req.id, type: 'partial', partial: pp.value })
      }
    }
    const costUsd = openaiCost(model, openaiUsage(usage))
    const failed = failure ?? failedResponse(final)
    if (failed) return done({ ok: false, errorKind: failed.kind, error: `OpenAI stopped: ${failed.message}`, errorDetail: failed.detail, costUsd })
    const why = stopReason(final)
    try {
      const data = JSON.parse(text)
      if (why && !text.trim()) throw new Error(why)
      return done({ ok: true, data, costUsd })
    } catch {
      return done({ ok: false, errorKind: 'invalid', error: `OpenAI did not return the structured answer: ${why ?? 'it was not valid JSON'}.`, errorDetail: final ? eventDetail('Final response', { status: final.status, incomplete_details: final.incomplete_details, error: final.error, usage: final.usage }) : 'The stream ended without a final response event.', costUsd })
    }
  } catch (e) {
    if (ctl.signal.aborted) return done(timedOut ? { ok: false, errorKind: 'timeout', error: `No answer within ${timeoutSec} s` } : { ok: false, errorKind: 'cancelled', error: 'Cancelled' })
    return done({ ok: false, errorKind: 'other', error: `Could not reach OpenAI: ${String((e as Error)?.message ?? e)}`, errorDetail: thrownDetail(e) })
  } finally {
    clearTimeout(timer)
    running.delete(req.id)
  }
}

/** The text models the key can use (empty when the list cannot be read). */
export async function listOpenAIModels(apiKey: string | null, f: typeof fetch = fetch, base = OPENAI_BASE): Promise<string[]> {
  if (!apiKey) return []
  try {
    const res = await f(`${base}/models`, { headers: { authorization: `Bearer ${apiKey}` } })
    if (!res.ok) return []
    const j = (await res.json()) as { data?: { id?: string }[] }
    return textOpenAIModels((j.data ?? []).map((m) => m.id ?? ''))
  } catch {
    return []
  }
}

export async function testOpenAI(cfg: OpenAIConfig): Promise<LlmTestResult> {
  if (!cfg.apiKey) return { ok: false, message: NO_KEY, path: null, version: null }
  const r = await runOpenAI(
    {
      id: `test_${Date.now()}`,
      kind: 'test',
      system: 'You are a connectivity check.',
      prompt: 'Reply with ok = true.',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      effort: 'low'
    },
    { ...cfg, timeoutSec: 60 },
    () => {}
  )
  if (!r.ok) return { ok: false, message: `OpenAI (${cfg.model}) failed a test call: ${r.error}`, path: null, version: cfg.model }
  return { ok: true, message: `OpenAI ${cfg.model} is working (test call took ${((r.durationMs ?? 0) / 1000).toFixed(1)} s).`, path: null, version: cfg.model }
}
