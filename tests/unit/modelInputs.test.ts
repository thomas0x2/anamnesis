import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GeminiAgentHost } from '../../src/node/geminiAgent'
import { inputRecord, InputLogFile } from '../../src/node/inputLog'
import { aggregate, estimateTokens, geminiHistorySections, H, MAX_SECTION_CHARS, openaiHistorySections, pdfPages, section, systemSections, toolSections } from '../../src/shared/modelInputs'
import type { ModelInputRecord } from '../../src/shared/modelInputs'
import type { AgentEvent } from '../../src/shared/agentTypes'

describe('model input breakdown', () => {
  it('splits the system prompt at its top-level headings', () => {
    const s = systemSections('You are a tutor.\n\n# How you teach\nRule one.\n## Sub\nmore\n# Widget kit\n' + 'x'.repeat(400))
    expect(s.map((x) => x.label)).toEqual(['Intro', 'How you teach', 'Widget kit'])
    expect(s[1].text).toContain('## Sub')
    expect(s[2].tokens).toBeGreaterThan(100)
    expect(s.every((x) => x.group === 'system')).toBe(true)
  })

  it('estimates about four characters per token and cuts huge texts', () => {
    expect(estimateTokens('abcdefgh')).toBe(2)
    const big = section('prompt', 'Prompt', 'y'.repeat(MAX_SECTION_CHARS + 10))
    expect(big.chars).toBe(MAX_SECTION_CHARS + 10)
    expect(big.text.length).toBeLessThan(MAX_SECTION_CHARS + 100)
    expect(big.tokens).toBe(Math.ceil((MAX_SECTION_CHARS + 10) / 4))
  })

  it('gives one section per tool definition', () => {
    const t = toolSections([{ name: 'ask', description: 'Ask a question', inputSchema: { type: 'object' } }])
    expect(t[0]).toMatchObject({ group: 'tools', label: 'ask' })
    expect(t[0].text).toContain('Ask a question')
  })

  it('groups a Gemini history by kind, the newest learner message apart', () => {
    const s = geminiHistorySections([
      { role: 'user', parts: [{ text: 'Teach me' }] },
      { role: 'model', parts: [{ text: 'Sure. ' }, { functionCall: { name: 'ask', args: { q: 'x?' } }, thoughtSignature: 'S'.repeat(800) }] },
      { role: 'user', parts: [{ functionResponse: { name: 'ask', response: { result: 'the learner said 42' } } }] },
      { role: 'model', parts: [{ functionCall: { name: 'ask', args: { q: 'y?' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'ask', response: { result: 'again' } } }, { text: 'why?' }] }
    ])
    const by = Object.fromEntries(s.map((x) => [x.label, x]))
    expect(by[H.user].text).toBe('Teach me')
    expect(by[H.newUser].text).toBe('why?')
    expect(by[H.model].text).toBe('Sure. ')
    expect(by[H.call('ask')].count).toBe(2)
    expect(by[H.result('ask')].text).toContain('the learner said 42')
    expect(by[H.reasoning]).toMatchObject({ tokens: 0, rough: true, chars: 800 })
  })

  it('groups an OpenAI history the same way and names tool results by their call', () => {
    const s = openaiHistorySections([
      { role: 'user', content: 'Teach me' },
      { type: 'reasoning', id: 'r1', summary: [], encrypted_content: 'E'.repeat(500) },
      { type: 'function_call', call_id: 'c1', name: 'explain', arguments: '{"blocks":[]}' },
      { type: 'function_call_output', call_id: 'c1', output: 'read' },
      { role: 'assistant', content: 'Next.' },
      { role: 'user', content: 'ok' }
    ])
    const by = Object.fromEntries(s.map((x) => [x.label, x]))
    expect(by[H.user].text).toBe('Teach me')
    expect(by[H.newUser].text).toBe('ok')
    expect(by[H.call('explain')].text).toBe('{"blocks":[]}')
    expect(by[H.result('explain')].text).toBe('read')
    expect(by[H.reasoning]).toMatchObject({ tokens: 0, chars: 500 })
  })

  it('counts PDF pages', () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 >>\n2 0 obj << /Type /Page >>\n3 0 obj << /Type/Page /Parent 1 0 R >>').toString('base64')
    expect(pdfPages(pdf)).toBe(2)
  })

  it('totals sections over many calls, biggest first', () => {
    const rec = (n: number) => ({ sections: [section('system', 'Widget kit', 'w'.repeat(n)), section('history', H.newUser, 'hi')] })
    const a = aggregate([rec(4000), rec(4000)])
    expect(a[0]).toMatchObject({ label: 'Widget kit', tokens: 2000, calls: 2 })
  })
})

describe('model input log', () => {
  it('writes records, lists them newest first without texts, and clears', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'anam-inputs-'))
    const log = new InputLogFile(() => dir)
    log.write(inputRecord({ type: 'call', provider: 'openai', via: 'api', model: 'm', kind: 'map', sections: [section('prompt', 'Prompt', 'abcd')], usage: { promptTokens: 3 }, ok: true }))
    log.write(inputRecord({ type: 'agent', provider: 'claude', via: 'cli', model: null, chatId: 'c', sections: [], ok: true }))
    const list = await log.list()
    expect(list.map((r) => r.provider)).toEqual(['claude', 'openai'])
    expect(list[1]).toMatchObject({ estTokens: 1, promptTokens: 3 })
    expect('text' in list[1].sections[0]).toBe(false)
    expect(list[0].note).toMatch(/Claude Code keeps the conversation/)
    expect((await log.get(list[1].id))?.sections[0].text).toBe('abcd')
    await log.clear()
    expect(await log.list()).toEqual([])
  })

  it('records each Gemini agent call only while debug mode is on', async () => {
    const recs: Omit<ModelInputRecord, 'id' | 'at'>[] = []
    let on = true
    const inputs = { on: () => on, write: (r: Omit<ModelInputRecord, 'id' | 'at'>) => recs.push(r) }
    const chunk = (text: string) => ({ candidates: [{ content: { role: 'model', parts: [{ text }] } }], usageMetadata: { promptTokenCount: 120, cachedContentTokenCount: 40, candidatesTokenCount: 5 } })
    const f = (async () => new Response(new Blob([`data: ${JSON.stringify(chunk('Hi.'))}\r\n\r\n`]).stream(), { status: 200 })) as unknown as typeof fetch
    const host = new GeminiAgentHost()
    let idle: () => void = () => {}
    const cfg = { apiKey: 'k', model: 'gemini-x', effort: null, historyDir: mkdtempSync(join(tmpdir(), 'anam-gin-')), fetch: f, inputs }
    await host.start({ chatId: 'c', system: 'Intro\n# Rules\nBe kind.', tools: [{ name: 'ask', description: 'Ask', inputSchema: {} }], resume: null, sessionId: 's' }, cfg, (e: AgentEvent) => e.type === 'status' && e.status === 'idle' && idle())
    let done = new Promise<void>((r) => (idle = r))
    host.send('c', 'Teach me')
    await done
    expect(recs).toHaveLength(1)
    expect(recs[0]).toMatchObject({ type: 'agent', provider: 'gemini', via: 'api', promptTokens: 120, cachedTokens: 40, chatId: 'c' })
    expect(recs[0].sections.map((s) => `${s.group}:${s.label}`)).toEqual(['system:Intro', 'system:Rules', 'tools:ask', `history:${H.newUser}`])
    on = false
    done = new Promise<void>((r) => (idle = r))
    host.send('c', 'More')
    await done
    expect(recs).toHaveLength(1)
    host.stop('c')
  })
})

describe('OpenAI cache accounting', () => {
  it('reads cache writes and bills them at 1.25× input', async () => {
    const { openaiUsage } = await import('../../src/node/openai')
    const { openaiCost } = await import('../../src/shared/models')
    const u = openaiUsage({ input_tokens: 20000, output_tokens: 1000, input_tokens_details: { cached_tokens: 16000, cache_write_tokens: 3000 } })
    expect(u).toEqual({ promptTokens: 20000, cachedTokens: 16000, cacheWriteTokens: 3000, outputTokens: 1000 })
    // gpt-6.2-sol: $2 in, $0.10 cached, $10 out per million
    expect(openaiCost('gpt-6.2-sol', u)).toBeCloseTo((1000 * 2 + 3000 * 2.5 + 16000 * 0.1 + 1000 * 10) / 1e6, 10)
  })
})
