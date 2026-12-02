import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { classifyCli, cliArgs, cliEnv, cliError, filesPrompt, geminiToolName, jsonText, NOT_SIGNED_IN, parseCliLine, PERSONAL_ENDED, parseModelList, workspace, workspaceSettings } from '../../src/node/geminiCli'
import { GeminiCliAgentHost, turnArgs } from '../../src/node/geminiCliAgent'
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/types'
import { routeFor } from '../../src/shared/models'
import type { AgentEvent, AgentStartRequest } from '../../src/shared/agentTypes'

describe('Gemini CLI settings and arguments', () => {
  it('defaults to the API key (the CLI sign-in is for company plans only)', () => {
    expect(DEFAULT_SETTINGS.gemini).toEqual({ access: 'api-key', path: null })
  })

  it('keeps only the model a task names (empty means the CLI chooses)', () => {
    const s: Settings = { ...DEFAULT_SETTINGS, tasks: { ...DEFAULT_SETTINGS.tasks, tutor: { provider: 'gemini', model: ' ', effort: 'low' } } }
    expect(routeFor('chat', s).explicitModel).toBe('')
    s.tasks.tutor = { provider: 'gemini', model: ' gemini-3-flash-preview ', effort: 'low' }
    expect(routeFor('chat', s).explicitModel).toBe('gemini-3-flash-preview')
  })

  it('turns off the built-in tools, keeps read_file for files, and serves the app tools over MCP', () => {
    const plain = workspaceSettings({ model: '', effort: null }) as { tools: { exclude: string[] }; mcpServers?: unknown; modelConfigs?: unknown }
    expect(plain.tools.exclude).toContain('read_file')
    expect(plain.tools.exclude).toContain('run_shell_command')
    expect(plain.mcpServers).toBeUndefined()
    expect(plain.modelConfigs).toBeUndefined()
    const files = workspaceSettings({ model: '', effort: null, readFiles: true }) as { tools: { exclude: string[] } }
    expect(files.tools.exclude).not.toContain('read_file')
    const agent = workspaceSettings({ model: 'gemini-3-flash-preview', effort: 'low', mcp: true }) as {
      mcpServers: { anamnesis: { httpUrl: string; headers: Record<string, string>; trust: boolean } }
      modelConfigs: { customOverrides: { match: { model: string }; modelConfig: { generateContentConfig: { thinkingConfig: Record<string, unknown> } } }[] }
    }
    expect(agent.mcpServers.anamnesis.httpUrl).toBe('${ANAMNESIS_MCP_URL}')
    expect(agent.mcpServers.anamnesis.headers.Authorization).toBe('Bearer ${ANAMNESIS_MCP_TOKEN}')
    expect(agent.mcpServers.anamnesis.trust).toBe(true)
    const o = agent.modelConfigs.customOverrides[0]
    expect(o.match.model).toBe('gemini-3-flash-preview')
    expect(o.modelConfig.generateContentConfig.thinkingConfig.includeThoughts).toBe(false)
  })

  it('writes one workspace folder per combination of options', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gcli-ws-'))
    const a = await workspace(root, { model: '', effort: null })
    const b = await workspace(root, { model: '', effort: null })
    const c = await workspace(root, { model: '', effort: null, readFiles: true })
    expect(a).toBe(b)
    expect(c).not.toBe(a)
    expect(JSON.parse(readFileSync(join(a, '.gemini', 'settings.json'), 'utf8')).privacy.usageStatisticsEnabled).toBe(false)
  })

  it('never bills an API key from the shell and always uses the Google sign-in', () => {
    const env = cliEnv({ PATH: '/bin', GEMINI_API_KEY: 'k', GOOGLE_API_KEY: 'k', GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_GEMINI_BASE_URL: 'http://x' }, '/tmp/sys.md')
    expect(env.GEMINI_API_KEY).toBeUndefined()
    expect(env.GOOGLE_API_KEY).toBeUndefined()
    expect(env.GOOGLE_GENAI_USE_VERTEXAI).toBeUndefined()
    expect(env.GOOGLE_GEMINI_BASE_URL).toBeUndefined()
    expect(env.GOOGLE_GENAI_USE_GCA).toBe('true')
    expect(env.GEMINI_SYSTEM_MD).toBe('/tmp/sys.md')
    expect(env.GEMINI_CLI_TRUST_WORKSPACE).toBe('true')
    expect(env.PATH).toBe('/bin')
  })

  it('passes the model only when one is set, and starts or resumes the chat session', () => {
    expect(cliArgs('')).toEqual(['--output-format', 'stream-json'])
    expect(cliArgs(' m1 ', ['-x'])).toEqual(['--output-format', 'stream-json', '-x', '--model', 'm1'])
    const req = { chatId: 'c', system: '', tools: [], resume: null, sessionId: 's1', model: '' } as AgentStartRequest
    const cfg = { path: null, model: 'gemini-3-flash-preview', effort: null, timeoutSec: 60, workDir: '/w' }
    const first = turnArgs({ req, cfg, started: false }, null)
    expect(first).toContain('--session-id')
    expect(first).toContain('s1')
    expect(first.slice(-2)).toEqual(['--model', 'gemini-3-flash-preview'])
    expect(first).toContain('--allowed-mcp-server-names')
    const later = turnArgs({ req, cfg, started: true }, 's1')
    expect(later).toContain('--resume')
    expect(later).not.toContain('--session-id')
  })
})

describe('Gemini CLI output', () => {
  it('parses stream-json lines', () => {
    expect(parseCliLine('{"type":"init","session_id":"s","model":"m"}')).toEqual({ type: 'init', sessionId: 's', model: 'm' })
    expect(parseCliLine('{"type":"message","role":"assistant","content":"Hi","delta":true}')).toEqual({ type: 'text', text: 'Hi' })
    expect(parseCliLine('{"type":"message","role":"user","content":"Hi"}')).toBeNull()
    expect(parseCliLine('{"type":"tool_use","tool_name":"mcp_anamnesis_ask","tool_id":"t1","parameters":{"q":1}}')).toEqual({ type: 'tool_use', name: 'mcp_anamnesis_ask', id: 't1', args: { q: 1 } })
    expect(parseCliLine('{"type":"tool_result","tool_id":"t1","status":"success"}')).toEqual({ type: 'tool_result', id: 't1', ok: true })
    expect(parseCliLine('{"type":"result","status":"success","stats":{"input_tokens":5}}')).toEqual({ type: 'result', ok: true, error: null, stats: { input_tokens: 5 } })
    expect(parseCliLine('{"type":"result","status":"error","error":{"message":"bad"}}')).toMatchObject({ ok: false, error: 'bad' })
    expect(parseCliLine('Loaded cached credentials.')).toBeNull()
    expect(geminiToolName('mcp_anamnesis_show_check')).toBe('show_check')
  })

  it('reads JSON answers with or without code fences', () => {
    expect(jsonText('```json\n{"a":1}\n```')).toBe('{"a":1}')
    expect(jsonText('Here it is: {"a":1}')).toBe('{"a":1}')
    expect(jsonText(' {"a":1} ')).toBe('{"a":1}')
  })

  it('asks the model to read the learner files', () => {
    expect(filesPrompt('Grade', [])).toBe('Grade')
    expect(filesPrompt('Grade', ['/a/b.pdf'])).toContain('- /a/b.pdf')
  })

  it('explains sign-in, quota and other failures', () => {
    expect(classifyCli('', 41)).toBe('auth')
    expect(cliError('Failed to sign in. Message: This client is no longer supported for Gemini Code Assist for individuals.', 1)).toBe(PERSONAL_ENDED)
    expect(cliError('Manual authorization is required but the current session is non-interactive.', 41)).toBe(NOT_SIGNED_IN)
    expect(classifyCli('TerminalQuotaError: You have exhausted your daily quota', 1)).toBe('rate_limit')
    expect(cliError('    at foo (x.js:1)\nTerminalQuotaError: You have exhausted your daily quota on this model.\n    at bar', 1)).toMatch(/^Your Gemini plan's limit is used up for now: You have exhausted/)
    expect(classifyCli('spawn gemini ENOENT')).toBe('not_found')
    expect(cliError('', 3)).toBe('gemini exited with code 3')
  })

  it('lists the models the CLI offers, without auto', () => {
    const out = 'Available models:\n  auto (default)\n  gemini-3-flash-preview (Fast)\n  gemini-2.5-pro (Pro)\nnot a model line'
    expect(parseModelList(out)).toEqual(['gemini-3-flash-preview', 'gemini-2.5-pro'])
  })
})

/** A stand-in `gemini` that prints stream-json and calls the app's tool over MCP, like the real CLI. */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, gca: process.env.GOOGLE_GENAI_USE_GCA, key: process.env.GEMINI_API_KEY ?? null }) + '\\n')
let input = ''
process.stdin.on('data', (c) => (input += c))
process.stdin.on('end', async () => {
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
  say({ type: 'init', session_id: 'x', model: 'm' })
  say({ type: 'message', role: 'assistant', content: 'Let me check. ', delta: true })
  say({ type: 'tool_use', tool_name: 'mcp_anamnesis_ask', tool_id: 't1', parameters: { q: input } })
  const res = await fetch(process.env.ANAMNESIS_MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + process.env.ANAMNESIS_MCP_TOKEN },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask', arguments: { q: input } } })
  })
  const body = await res.text()
  const answer = /"text":"([^"]*)"/.exec(body)?.[1] ?? 'none'
  say({ type: 'tool_result', tool_id: 't1', status: 'success' })
  say({ type: 'message', role: 'assistant', content: 'You said ' + answer, delta: true })
  say({ type: 'result', status: 'success', stats: { input_tokens: 10, output_tokens: 3 } })
})
`

describe('Gemini CLI tutor', () => {
  it('runs a turn with a tool call, then resumes the same session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gcli-agent-'))
    const bin = join(dir, 'gemini')
    writeFileSync(bin, FAKE)
    chmodSync(bin, 0o755)
    const log = join(dir, 'log.jsonl')
    process.env.FAKE_LOG = log
    process.env.GEMINI_API_KEY = 'should-not-reach-the-cli'
    const host = new GeminiCliAgentHost()
    const events: AgentEvent[] = []
    let ends = 0
    let onEnd: () => void = () => {}
    const emit = (e: AgentEvent): void => {
      events.push(e)
      if (e.type === 'tool_call') setTimeout(() => host.toolResult('c1', e.callId, { text: 'yes' }), 10)
      if (e.type === 'turn_end') {
        ends++
        onEnd()
      }
    }
    const cfg = { path: bin, model: '', effort: null, timeoutSec: 60, workDir: join(dir, 'work') }
    const tools = [{ name: 'ask', description: 'Ask', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }]
    const r = await host.start({ chatId: 'c1', system: 'You tutor.', tools, resume: null, sessionId: 'sess-1' }, cfg, emit)
    expect(r.ok).toBe(true)
    const turn = (text: string, n: number): Promise<void> =>
      new Promise((resolve) => {
        onEnd = () => ends >= n && resolve()
        host.send('c1', text)
      })
    try {
      await turn('hello', 1)
      const kinds = events.map((e) => e.type)
      // the text before the card arrives before the card
      expect(kinds.indexOf('text')).toBeLessThan(kinds.indexOf('tool_call'))
      expect(events.find((e) => e.type === 'tool_call')).toMatchObject({ name: 'ask', args: { q: 'hello' } })
      expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('')).toBe('Let me check. You said yes')
      expect(events.find((e) => e.type === 'turn_end')).toMatchObject({ ok: true })
      await turn('again', 2)
    } finally {
      host.stopAll()
      delete process.env.FAKE_LOG
      delete process.env.GEMINI_API_KEY
    }
    const runs = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; gca: string; key: string | null })
    expect(runs).toHaveLength(2)
    expect(runs[0].args).toContain('--session-id')
    expect(runs[1].args).toContain('--resume')
    expect(runs[1].args).toContain('sess-1')
    expect(runs.every((x) => x.gca === 'true' && x.key === null)).toBe(true)
  }, 20000)
})
