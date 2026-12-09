import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { errorLog, fullDetail, httpDetail, redact } from '../../src/node/errorDetail'
import { failedResponse, openaiError, openaiStreamError } from '../../src/node/openai'
import { OpenAIAgentHost } from '../../src/node/openaiAgent'
import { geminiError, geminiStreamError } from '../../src/node/gemini'
import { Providers } from '../../src/node/providers'
import type { AgentEvent } from '../../src/shared/agentTypes'
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/types'

function sseFetch(events: Record<string, unknown>[]) {
  return (async () => {
    const text = events.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join('')
    return new Response(new Blob([text]).stream(), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch
}

describe('error details', () => {
  it('masks API keys', () => {
    expect(redact('Incorrect API key provided: sk-proj-abcdefghijklmnopqrstuvwxyz')).toBe('Incorrect API key provided: sk-proj…')
    expect(redact('key AIzaSyA1234567890abcdefghijklmnop was bad')).toBe('key AIza… was bad')
  })

  it('keeps the status, request id and body of a failed HTTP call', () => {
    const d = httpDetail(400, '{"error":{"message":"bad","code":"x"}}', new Headers({ 'x-request-id': 'req_123' }))
    expect(d).toMatch(/^HTTP 400/)
    expect(d).toContain('x-request-id: req_123')
    expect(d).toContain('"code": "x"')
  })

  it('reads the stream error event as the API sends it (nested) and as the docs show it (flat)', () => {
    const nested = openaiStreamError({ type: 'error', sequence_number: 2, error: { type: 'invalid_request_error', code: null, message: 'There was an issue with your request.', param: null } })
    expect(nested.message).toBe('There was an issue with your request. [invalid_request_error]')
    expect(nested.kind).toBe('invalid')
    expect(nested.detail).toContain('"sequence_number": 2')
    const flat = openaiStreamError({ type: 'error', code: 'rate_limit_exceeded', message: 'Slow down', param: null })
    expect(flat).toMatchObject({ kind: 'rate_limit', message: 'Slow down [rate_limit_exceeded]' })
    const ctx = openaiStreamError({ type: 'error', error: { type: 'invalid_request_error', code: 'context_length_exceeded', message: 'Too long', param: 'input' } })
    expect(ctx.message).toBe('Too long (param: input) [context_length_exceeded, invalid_request_error]')
  })

  it('reads a failed response', () => {
    expect(failedResponse({ status: 'completed' })).toBeNull()
    expect(failedResponse({ status: 'failed', error: { code: 'server_error', message: 'The server had an error' }, output: [] })).toMatchObject({ kind: 'other', message: 'The server had an error [server_error]' })
  })

  it('names the HTTP status and code of a refused request', () => {
    const e = openaiError(400, '{"error":{"message":"Your input exceeds the context window","type":"invalid_request_error","code":"context_length_exceeded"}}')
    expect(e.kind).toBe('invalid')
    expect(e.message).toMatch(/too long for this model.*\[context_length_exceeded, invalid_request_error\]/)
    expect(e.detail).toMatch(/^HTTP 400/)
    const g = geminiError(429, '{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}')
    expect(g.message).toBe('Gemini is busy or the quota is used up (HTTP 429): Quota exceeded [RESOURCE_EXHAUSTED]')
    expect(geminiStreamError({ error: { code: 500, message: 'Internal', status: 'INTERNAL' } })).toMatchObject({ kind: 'other', message: 'Gemini error (HTTP 500): Internal [INTERNAL]' })
    expect(geminiStreamError({ candidates: [] })).toBeNull()
  })

  it('puts provider, model and message in front of the details', () => {
    const t = fullDetail({ type: 'agent', provider: 'openai', model: 'gpt-6.1-terra', errorKind: 'invalid', message: 'OpenAI stopped: x', detail: 'HTTP 400' }, new Date('2026-12-09T10:00:00Z'))
    expect(t).toBe('Time: 2026-12-09T10:00:00.000Z\nProvider: openai (gpt-6.1-terra)\nWhere: tutor chat\nKind: invalid\nMessage: OpenAI stopped: x\n\nHTTP 400')
  })

  it('appends failures to logs/model-errors.jsonl', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'errlog-'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const log = errorLog(() => dir)
    log({ type: 'call', provider: 'gemini', model: 'g', kind: 'grading', message: 'boom', detail: 'HTTP 500' })
    await new Promise((r) => setTimeout(r, 50))
    const line = JSON.parse(readFileSync(join(dir, 'logs', 'model-errors.jsonl'), 'utf8').trim())
    expect(line).toMatchObject({ type: 'call', provider: 'gemini', kind: 'grading', message: 'boom', detail: 'HTTP 500' })
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('tutor errors reach the app with their details', () => {
  it('shows the real cause of a stream error instead of "OpenAI stopped: error", and logs it', async () => {
    const f = sseFetch([
      { type: 'response.created', response: { status: 'in_progress' } },
      { type: 'error', sequence_number: 1, error: { type: 'invalid_request_error', code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model.', param: 'input' } },
      { type: 'response.failed', response: { status: 'failed', error: { code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model.' } } }
    ])
    const dir = mkdtempSync(join(tmpdir(), 'oai-err-'))
    const logged: unknown[] = []
    const p = new Providers({ dataDir: () => dir, key: () => 'sk-test', fetch: f, timing: () => {}, errors: (r) => logged.push(r) })
    const s: Settings = { ...DEFAULT_SETTINGS, tasks: { ...DEFAULT_SETTINGS.tasks, tutor: { provider: 'openai', model: 'gpt-6.1-terra', effort: 'low' } } }
    const events: AgentEvent[] = []
    const ended = new Promise<void>((resolve) => {
      void p.agentStart({ chatId: 'c', system: '', tools: [], resume: null, sessionId: 's' }, s, (e) => {
        events.push(e)
        if (e.type === 'turn_end') resolve()
      })
    })
    await new Promise((r) => setTimeout(r, 0))
    p.agentSend('c', 'hi')
    await ended
    const end = events.find((e) => e.type === 'turn_end') as Extract<AgentEvent, { type: 'turn_end' }>
    expect(end.ok).toBe(false)
    expect(end.error).toBe('OpenAI stopped: Your input exceeds the context window of this model. (param: input) [context_length_exceeded, invalid_request_error]')
    expect(end.errorKind).toBe('invalid')
    expect(end.errorDetail).toContain('Provider: openai (gpt-6.1-terra)')
    expect(end.errorDetail).toContain('"code": "context_length_exceeded"')
    expect(logged).toHaveLength(1)
    p.stopAll()
  })

  it('keeps the HTTP status and body of a refused agent call', async () => {
    const f = (async () => new Response('{"error":{"message":"Rate limit reached","type":"requests","code":"rate_limit_exceeded"}}', { status: 429, headers: { 'x-request-id': 'req_9' } })) as unknown as typeof fetch
    const host = new OpenAIAgentHost()
    const events: AgentEvent[] = []
    const dir = mkdtempSync(join(tmpdir(), 'oai-429-'))
    const ended = new Promise<void>((resolve) => {
      void host.start({ chatId: 'c', system: '', tools: [], resume: null, sessionId: 's' }, { apiKey: 'k', model: 'm', effort: null, historyDir: dir, fetch: f }, (e) => {
        events.push(e)
        if (e.type === 'turn_end') resolve()
      })
    })
    await new Promise((r) => setTimeout(r, 0))
    host.send('c', 'hi')
    await ended
    const end = events.find((e) => e.type === 'turn_end') as Extract<AgentEvent, { type: 'turn_end' }>
    expect(end).toMatchObject({ ok: false, errorKind: 'rate_limit' })
    expect(end.error).toContain('HTTP 429')
    expect(end.errorDetail).toContain('x-request-id: req_9')
    host.stopAll()
  })
})
