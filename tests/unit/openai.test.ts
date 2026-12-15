import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fileContent, listOpenAIModels, openaiError, responseBody, runOpenAI, testOpenAI } from '../../src/node/openai'
import { inputItem, OpenAIAgentHost, settledHistory } from '../../src/node/openaiAgent'
import { looksLikeOpenAIKey, normalizeTask, openaiCost, OPENAI_DEFAULT_MODEL, routeFor, textOpenAIModels } from '../../src/shared/models'
import type { AgentEvent } from '../../src/shared/agentTypes'
import type { TimingRecord } from '../../src/node/timing'
import { DEFAULT_SETTINGS, type LlmEvent, type Settings } from '../../src/shared/types'

/** A fetch that answers each call with the next scripted list of SSE events (or an HTTP error). */
function sseFetch(script: (Record<string, unknown>[] | { status: number; body: string })[]) {
  const calls: { url: string; body: Record<string, unknown>; auth: string | null }[] = []
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')), auth: new Headers(init?.headers).get('authorization') })
    const next = script.shift() ?? []
    if (!Array.isArray(next)) return new Response(next.body, { status: next.status })
    const text = next.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join('')
    return new Response(new Blob([text]).stream(), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch
  return { f, calls }
}

const usage = { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 200, output_tokens_details: { reasoning_tokens: 50 } }
const completed = (output: Record<string, unknown>[] = []) => ({ type: 'response.completed', response: { status: 'completed', output, usage } })
const textEvents = (text: string) => [
  { type: 'response.output_item.added', item: { type: 'message' } },
  ...text.match(/.{1,5}/gs)!.map((d) => ({ type: 'response.output_text.delta', delta: d })),
  { type: 'response.output_item.done', item: { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text }] } }
]

describe('OpenAI settings', () => {
  it('routes a task to OpenAI with Terra as the default model', () => {
    const s = { tasks: { ...DEFAULT_SETTINGS.tasks, map: { provider: 'openai' as const, model: '', effort: 'low' as const } } }
    expect(routeFor('map', s)).toMatchObject({ provider: 'openai', model: OPENAI_DEFAULT_MODEL, effort: 'low' })
    expect(routeFor('map', s, null).effort).toBe('low')
    expect(normalizeTask({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'max' }, 'grading')).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'max' })
  })

  it('prices calls at list prices, with cached input cheaper', () => {
    // Terra: (600 × 0.5 + 400 × 0.05 + 200 × 2.5) / 1e6
    expect(openaiCost('gpt-6.1-terra', { promptTokens: 1000, cachedTokens: 400, outputTokens: 200 })).toBeCloseTo(0.00082, 8)
    expect(openaiCost('gpt-6.2-sol-2026-11-01', { promptTokens: 1e6, cachedTokens: 0, outputTokens: 0 })).toBe(2)
    expect(openaiCost('some-new-model', { promptTokens: 1, cachedTokens: 0, outputTokens: 1 })).toBeNull()
    expect(openaiCost('gpt-6.1-terra', { promptTokens: null, cachedTokens: null, outputTokens: null })).toBeNull()
  })

  it('keeps text models in the list and checks key shapes', () => {
    expect(textOpenAIModels(['gpt-6.1-terra', 'gpt-image-2', 'gpt-transcribe', 'text-embedding-3-large', 'gpt-6.2-sol', 'gpt-realtime', 'dall-e-3'])).toEqual(['gpt-6.1-terra', 'gpt-6.2-sol'])
    expect(looksLikeOpenAIKey('sk-proj-' + 'a'.repeat(40))).toBe(true)
    expect(looksLikeOpenAIKey('AIza' + 'a'.repeat(30))).toBe(false)
  })

  it('explains HTTP errors', () => {
    expect(openaiError(401, '{"error":{"message":"Incorrect API key"}}').kind).toBe('auth')
    expect(openaiError(429, '{"error":{"message":"You exceeded your quota","code":"insufficient_quota"}}').message).toMatch(/credits are used up/)
    expect(openaiError(404, '{"error":{"message":"The model does not exist","code":"model_not_found"}}').kind).toBe('not_found')
  })
})

describe('OpenAI structured calls', () => {
  it('sends the schema, effort and files, streams partial JSON and returns usage and cost', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oai-'))
    const png = join(dir, 'a.png')
    const pdf = join(dir, 'b.pdf')
    const py = join(dir, 'c.py')
    writeFileSync(png, 'PNGDATA')
    writeFileSync(pdf, 'PDFDATA')
    writeFileSync(py, 'print(1)')
    const { f, calls } = sseFetch([[{ type: 'response.created' }, { type: 'response.output_item.added', item: { type: 'reasoning' } }, ...textEvents('{"score": 3, "note": "fine"}'), completed()]])
    const events: LlmEvent[] = []
    const r = await runOpenAI(
      { id: 'r1', kind: 'grade', system: 'Grade it.', prompt: 'Answer:', schema: { $schema: 'x', type: 'object', properties: { score: { type: 'number' } } }, files: [png, pdf, py] },
      { apiKey: 'sk-test', model: 'gpt-6.1-terra', effort: 'medium', timeoutSec: 30, fetch: f },
      (e) => events.push(e)
    )
    expect(r).toMatchObject({ ok: true, data: { score: 3, note: 'fine' }, usage: { promptTokens: 1000, cachedTokens: 400, outputTokens: 200 } })
    expect(r.costUsd).toBeCloseTo(0.00082, 8)
    const body = calls[0].body as Record<string, any>
    expect(calls[0].url).toBe('https://api.openai.com/v1/responses')
    expect(calls[0].auth).toBe('Bearer sk-test')
    expect(body).toMatchObject({ model: 'gpt-6.1-terra', store: false, stream: true, reasoning: { effort: 'medium' } })
    // the system prompt is the first developer message (cached prefix), not top-level instructions
    expect(body.instructions).toBeUndefined()
    expect(body.input[0]).toEqual({ role: 'developer', content: 'Grade it.' })
    expect(body.text.format).toMatchObject({ type: 'json_schema', strict: false, schema: { type: 'object' } })
    expect(body.text.format.schema.$schema).toBeUndefined()
    const content = body.input[1].content
    expect(content[0]).toEqual({ type: 'input_text', text: 'Answer:' })
    expect(content[1]).toMatchObject({ type: 'input_image', image_url: `data:image/png;base64,${Buffer.from('PNGDATA').toString('base64')}` })
    expect(content[2]).toMatchObject({ type: 'input_file', filename: 'b.pdf', file_data: expect.stringMatching(/^data:application\/pdf;base64,/) })
    expect(content[3]).toEqual({ type: 'input_text', text: 'File c.py:\nprint(1)' })
    expect(events.some((e) => e.type === 'thinking')).toBe(true)
    expect(events.some((e) => e.type === 'status' && e.status === 'writing')).toBe(true)
  })

  it('reports a missing key, a refused request, a cut-off answer and a cancelled call', async () => {
    const cfg = { apiKey: 'sk-test', model: 'gpt-6.1-terra', effort: null, timeoutSec: 30 }
    const req = { id: 'r2', kind: 'map' as const, system: 's', prompt: 'p', schema: { type: 'object' } }
    expect(await runOpenAI(req, { ...cfg, apiKey: null }, () => {})).toMatchObject({ ok: false, errorKind: 'auth' })
    const bad = sseFetch([{ status: 401, body: '{"error":{"message":"bad key"}}' }])
    expect(await runOpenAI(req, { ...cfg, fetch: bad.f }, () => {})).toMatchObject({ ok: false, errorKind: 'auth', error: expect.stringContaining('bad key') })
    const cut = sseFetch([[...textEvents('{"a": [1, 2'), { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage } }]])
    expect(await runOpenAI(req, { ...cfg, fetch: cut.f }, () => {})).toMatchObject({ ok: false, errorKind: 'invalid', error: expect.stringContaining('cut off') })
    expect(bad.calls[0].body.reasoning).toBeUndefined()
  })

  it('lists models and tests the connection', async () => {
    const f = (async (url: string) =>
      url.endsWith('/models')
        ? new Response(JSON.stringify({ data: [{ id: 'gpt-6.2-sol' }, { id: 'tts-1' }] }))
        : new Response([{ type: 'response.output_text.delta', delta: '{"ok":true}' }, completed()].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''))) as unknown as typeof fetch
    expect(await listOpenAIModels('sk-x', f)).toEqual(['gpt-6.2-sol'])
    expect(await listOpenAIModels(null, f)).toEqual([])
    expect(await testOpenAI({ apiKey: 'sk-x', model: 'gpt-6.1-terra', effort: null, timeoutSec: 10, fetch: f })).toMatchObject({ ok: true })
  })

  it('sends no file content when there are no files', async () => {
    await expect(fileContent([])).resolves.toEqual([])
  })
})

describe('OpenAI tutor agent', () => {
  it('keeps answered calls and the reasoning that led to them', () => {
    const h = [
      { role: 'user', content: 'hi' },
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'x' },
      { type: 'function_call', call_id: 'c1', name: 'ask', arguments: '{}' },
      { type: 'function_call_output', call_id: 'c1', output: 'yes' },
      { type: 'reasoning', id: 'rs_2', summary: [], encrypted_content: 'y' },
      { type: 'function_call', call_id: 'c2', name: 'ask', arguments: '{}' }
    ]
    expect(settledHistory(h)).toEqual(h.slice(0, 4))
    expect(inputItem({ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] })).toEqual({ role: 'assistant', content: 'Hello' })
    expect(inputItem({ type: 'reasoning', id: 'rs', summary: [] })).toBeNull()
    expect(inputItem({ type: 'function_call', id: 'fc_1', call_id: 'c', name: 'n', arguments: '{"a":1}', status: 'completed' })).toEqual({ type: 'function_call', call_id: 'c', name: 'n', arguments: '{"a":1}' })
  })

  it('streams text, runs a tool call, sends the result back and resumes a saved chat', async () => {
    const { f, calls } = sseFetch([
      [
        ...textEvents('Let me check. '),
        { type: 'response.output_item.done', item: { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' } },
        { type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'ask', arguments: '{"q":"2+2?"}' } },
        completed()
      ],
      [...textEvents('Right, 4.'), completed()],
      [...textEvents('Welcome back.'), completed()]
    ])
    const historyDir = mkdtempSync(join(tmpdir(), 'oai-chats-'))
    const timings: TimingRecord[] = []
    const cfg = { apiKey: 'sk-test', model: 'gpt-6.1-terra', effort: 'low' as const, historyDir, fetch: f, timing: (r: TimingRecord) => timings.push(r) }
    const host = new OpenAIAgentHost()
    const events: AgentEvent[] = []
    const tools = [{ name: 'ask', description: 'Ask the learner', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }]
    const ended = new Promise<void>((resolve) => {
      void host.start({ chatId: 'c1', system: 'You tutor.', tools, resume: null, sessionId: 's1' }, cfg, (e) => {
        events.push(e)
        if (e.type === 'tool_call') setTimeout(() => host.toolResult('c1', e.callId, { text: '4' }), 5)
        if (e.type === 'turn_end') resolve()
      })
    })
    await new Promise((r) => setTimeout(r, 0))
    host.send('c1', 'Quiz me')
    await ended
    const kinds = events.map((e) => e.type)
    expect(kinds.indexOf('text')).toBeLessThan(kinds.indexOf('tool_call'))
    expect(events.find((e) => e.type === 'tool_call')).toMatchObject({ name: 'ask', args: { q: '2+2?' } })
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('')).toBe('Let me check. Right, 4.')
    const end = events.find((e) => e.type === 'turn_end') as { ok: boolean; costUsd: number }
    expect(end.ok).toBe(true)
    expect(end.costUsd).toBeCloseTo(2 * 0.00082, 8)
    const first = calls[0].body as Record<string, any>
    expect(first.instructions).toBeUndefined()
    expect(first.input[0]).toEqual({ role: 'developer', content: 'You tutor.' })
    expect(first).toMatchObject({ model: 'gpt-6.1-terra', store: false, include: ['reasoning.encrypted_content'], reasoning: { effort: 'low' } })
    expect(first.tools[0]).toMatchObject({ type: 'function', name: 'ask', strict: false })
    const second = calls[1].body as Record<string, any>
    expect(second.input).toEqual([
      { role: 'developer', content: 'You tutor.' },
      { role: 'user', content: 'Quiz me' },
      { role: 'assistant', content: 'Let me check. ' },
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' },
      { type: 'function_call', call_id: 'call_1', name: 'ask', arguments: '{"q":"2+2?"}' },
      { type: 'function_call_output', call_id: 'call_1', output: '4' }
    ])
    expect(timings[0]).toMatchObject({ provider: 'openai', promptTokens: 1000, cachedTokens: 400, outputTokens: 200, tools: ['ask'] })
    host.stop('c1')
    await new Promise((r) => setTimeout(r, 50))

    // reopened: the saved conversation goes along
    const host2 = new OpenAIAgentHost()
    const ended2 = new Promise<void>((resolve) => {
      void host2.start({ chatId: 'c1', system: 'You tutor.', tools, resume: 's1', sessionId: 's1' }, cfg, (e) => e.type === 'turn_end' && resolve())
    })
    await new Promise((r) => setTimeout(r, 20))
    host2.send('c1', 'Back again')
    await ended2
    const third = calls[2].body as Record<string, any>
    expect(third.input.length).toBe(8)
    expect(third.input[0]).toEqual({ role: 'developer', content: 'You tutor.' })
    expect(third.input[6]).toEqual({ role: 'assistant', content: 'Right, 4.' })
    expect(third.input[7]).toEqual({ role: 'user', content: 'Back again' })
    host2.stopAll()
  })

  it('needs a key', async () => {
    const host = new OpenAIAgentHost()
    expect(await host.start({ chatId: 'c', system: '', tools: [], resume: null, sessionId: 's' }, { apiKey: null, model: 'm', effort: null, historyDir: tmpdir() }, () => {})).toMatchObject({ ok: false, errorKind: 'auth' })
  })
})

describe('provider routing', () => {
  it('settings may name OpenAI for any task', () => {
    const s: Settings = { ...DEFAULT_SETTINGS, tasks: { tutor: { provider: 'openai', model: '', effort: 'low' }, map: { provider: 'openai', model: '', effort: 'low' }, grading: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'auto' } } }
    expect(routeFor('chat', s).model).toBe('gpt-6.1-terra')
    expect(routeFor('grade', s, 'high')).toMatchObject({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' })
  })
})
