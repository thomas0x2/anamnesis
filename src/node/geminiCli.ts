// Google Gemini through the Gemini CLI in headless mode, signed in with the learner's Google account, so
// calls count against their Gemini plan (Google AI Pro / Ultra or the free tier) instead of paid API credits.
//   gemini -p <prompt on stdin> --output-format stream-json [--model <model>]
// Each run gets the app's system prompt (GEMINI_SYSTEM_MD) and a workspace settings file that turns off the
// CLI's own tools, sets the thinking level and, for the tutor agent, adds the app's MCP server.
// The Gemini API (src/node/gemini.ts) stays available for learners who prefer an API key.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { parsePartialJson } from '../shared/partialJson'
import { geminiThinking } from '../shared/models'
import { sttPrompt, type CloudSttRequest } from '../shared/stt'
import type { Effort, LlmErrorKind, LlmEvent, LlmRequest, LlmResult, LlmTestResult } from '../shared/types'
import { exitDetail, thrownDetail } from './errorDetail'
import { buildEnv } from './claudeCli'
import type { TimingLog } from './timing'
import type { InputLog } from './inputLog'

export interface GeminiCliConfig {
  /** the gemini executable (null: look on PATH and the usual install places) */
  path: string | null
  /** empty: the CLI's own default (auto) */
  model: string
  effort: Effort | null
  timeoutSec: number
  /** the app's folder for CLI workspaces (data/gemini-cli) */
  workDir: string
  timing?: TimingLog
  /** debug mode: records what each agent turn sent */
  inputs?: InputLog
}

export const GEMINI_CLI_INSTALL = 'https://github.com/google-gemini/gemini-cli'
export const NOT_FOUND =
  'Gemini CLI not found. Install it (`npm install -g @google/gemini-cli` or `brew install gemini-cli`), run `gemini` once in a terminal and choose "Sign in with Google", or set its path in Settings.'
export const PERSONAL_ENDED =
  'Google no longer lets personal accounts (including Google AI Pro) sign in to the Gemini CLI. In Settings → Models, switch Gemini account to API key, or pick Claude for this task.'
export const NOT_SIGNED_IN = 'The Gemini CLI is not signed in. Open a terminal, run `gemini`, choose "Sign in with Google", then try again.'

/** The CLI's own tools, all turned off: the tutor only gets the app's tools, one-shot calls only read the learner's files. */
export const CLI_TOOLS = [
  'list_directory',
  'read_file',
  'read_many_files',
  'write_file',
  'replace',
  'glob',
  'grep_search',
  'search_file_content',
  'run_shell_command',
  'web_fetch',
  'google_web_search',
  'save_memory',
  'write_todos',
  'update_topic',
  'enter_plan_mode',
  'exit_plan_mode',
  'invoke_agent',
  'activate_skill'
]

/** Tools exposed through MCP are named mcp_<server>_<tool> by the Gemini CLI. */
export const geminiToolName = (name: string): string => name.replace(/^mcp_anamnesis_/, '')

export interface WorkspaceOptions {
  model: string
  effort: Effort | null
  /** the one tool a one-shot call may use: read_file, for the learner's files */
  readFiles?: boolean
  /** the app's MCP server (URL and token come from the environment, so one file serves every chat) */
  mcp?: boolean
  /** how long the CLI keeps its saved sessions in this workspace */
  keepSessions?: string
}

/** The workspace settings (.gemini/settings.json) for a run. */
export function workspaceSettings(o: WorkspaceOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {
    tools: { exclude: CLI_TOOLS.filter((t) => !(o.readFiles && t === 'read_file')) },
    general: { sessionRetention: { enabled: true, maxAge: o.keepSessions ?? '7d' }, checkpointing: { enabled: false } },
    privacy: { usageStatisticsEnabled: false },
    context: { fileName: ['ANAMNESIS_NO_CONTEXT_FILE.md'] }
  }
  const thinking = o.model ? geminiThinking(o.model, o.effort) : null
  if (thinking)
    out.modelConfigs = {
      customOverrides: [{ match: { model: o.model }, modelConfig: { generateContentConfig: { thinkingConfig: { ...thinking, includeThoughts: false } } } }]
    }
  if (o.mcp)
    out.mcpServers = {
      anamnesis: {
        httpUrl: '${ANAMNESIS_MCP_URL}',
        headers: { Authorization: 'Bearer ${ANAMNESIS_MCP_TOKEN}' },
        // the app's own tools: no confirmation, and a learner may take long to answer
        trust: true,
        timeout: 24 * 3600 * 1000
      }
    }
  return out
}

/** Write a workspace folder for these options (one per combination, so the CLI's saved sessions stay in a few places). */
export async function workspace(root: string, o: WorkspaceOptions, name?: string): Promise<string> {
  const settings = workspaceSettings(o)
  const key = name ?? `run-${createHash('sha1').update(JSON.stringify(settings)).digest('hex').slice(0, 10)}`
  const dir = join(root, key)
  await mkdir(join(dir, '.gemini'), { recursive: true })
  await writeFile(join(dir, '.gemini', 'settings.json'), JSON.stringify(settings, null, 1), 'utf8')
  return dir
}

/**
 * Environment for a run: the Google sign-in, never an API key from the shell (that would bill the key),
 * the app's system prompt and a trusted workspace.
 */
export function cliEnv(base: NodeJS.ProcessEnv, systemFile: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_GEMINI_BASE_URL']) delete env[k]
  env.GOOGLE_GENAI_USE_GCA = 'true'
  env.GEMINI_SYSTEM_MD = systemFile
  env.GEMINI_CLI_TRUST_WORKSPACE = 'true'
  env.NO_COLOR = '1'
  env.NO_BROWSER = 'true'
  return env
}

export function cliArgs(model: string, extra: string[] = []): string[] {
  const args = ['--output-format', 'stream-json', ...extra]
  if (model.trim()) args.push('--model', model.trim())
  return args
}

function candidates(): string[] {
  const h = homedir()
  const out = [
    '/opt/homebrew/bin/gemini',
    '/usr/local/bin/gemini',
    join(h, '.local', 'bin', 'gemini'),
    join(h, '.npm-global', 'bin', 'gemini'),
    join(h, '.volta', 'bin', 'gemini'),
    join(h, '.bun', 'bin', 'gemini'),
    '/usr/bin/gemini'
  ]
  try {
    const nvm = join(h, '.nvm', 'versions', 'node')
    for (const v of readdirSync(nvm)) out.push(join(nvm, v, 'bin', 'gemini'))
  } catch {
    /* no nvm */
  }
  return out
}

export async function resolveGeminiPath(explicit: string | null): Promise<string | null> {
  if (explicit && existsSync(explicit)) return explicit
  const env = await buildEnv(null)
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    const p = join(dir, process.platform === 'win32' ? 'gemini.cmd' : 'gemini')
    if (existsSync(p)) return p
  }
  for (const p of candidates()) if (existsSync(p)) return p
  return null
}

/** What a failed run means for the app (exit 41 is the CLI's sign-in error, 42 a bad argument such as an unknown session). */
export function classifyCli(text: string, code: number | null = null): LlmErrorKind {
  if (code === 41 || /manual authorization|not signed in|log ?in|auth method|unauthori[sz]ed|401|credential/i.test(text)) return 'auth'
  if (/quota|429|RESOURCE_EXHAUSTED|rate.?limit|exhausted/i.test(text)) return 'rate_limit'
  if (/ENOENT|command not found|no such file/i.test(text)) return 'not_found'
  if (/model.*not (found|supported|available)|404|NOT_FOUND/i.test(text)) return 'invalid'
  if (/timed? ?out|timeout/i.test(text)) return 'timeout'
  return 'other'
}

/** A readable error from the CLI's output (its stderr carries stack traces). */
export function cliError(stderr: string, code: number | null): string {
  const lines = stderr
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^at |^Warning: |deprecated|256-color|Full report available|^Experiments loaded|^\{|^\}|flags:|experimentIds/.test(l))
  const kind = classifyCli(stderr, code)
  if (/no longer supported for Gemini Code Assist for individuals/i.test(stderr)) return PERSONAL_ENDED
  if (kind === 'auth') return NOT_SIGNED_IN
  const quota = lines.find((l) => /quota|exhausted|429/i.test(l))
  if (quota) return `Your Gemini plan's limit is used up for now: ${quota.replace(/^.*?(TerminalQuotaError: |Error: )/, '').slice(0, 300)}`
  const msg = lines.slice(-3).join(' ').slice(0, 500)
  return msg || `gemini exited with code ${code}`
}

/** One line of `--output-format stream-json`. */
export type CliEvent =
  | { type: 'init'; sessionId: string | null; model: string | null }
  | { type: 'text'; text: string }
  | { type: 'tool_use'; name: string; id: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; ok: boolean }
  | { type: 'result'; ok: boolean; error: string | null; stats: Record<string, unknown> | null }
  | { type: 'error'; message: string }

export function parseCliLine(line: string): CliEvent | null {
  let m: Record<string, unknown>
  try {
    m = JSON.parse(line)
  } catch {
    return null
  }
  switch (m.type) {
    case 'init':
      return { type: 'init', sessionId: typeof m.session_id === 'string' ? m.session_id : null, model: typeof m.model === 'string' ? m.model : null }
    case 'message':
      return m.role === 'assistant' && typeof m.content === 'string' ? { type: 'text', text: m.content } : null
    case 'tool_use':
      return { type: 'tool_use', name: String(m.tool_name ?? ''), id: String(m.tool_id ?? ''), args: (m.parameters as Record<string, unknown>) ?? {} }
    case 'tool_result':
      return { type: 'tool_result', id: String(m.tool_id ?? ''), ok: m.status === 'success' }
    case 'result': {
      const err = m.error as { message?: string } | string | undefined
      return {
        type: 'result',
        ok: m.status === 'success',
        error: typeof err === 'string' ? err : (err?.message ?? null),
        stats: (m.stats as Record<string, unknown>) ?? null
      }
    }
    case 'error':
      return { type: 'error', message: String(m.message ?? m.error ?? 'error') }
    default:
      return null
  }
}

/** The model's JSON answer, without the code fences models like to add. */
export function jsonText(text: string): string {
  const t = text.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*(?:```\s*)?$/i.exec(t)
  if (fenced) return fenced[1]
  const start = t.indexOf('{')
  return start > 0 ? t.slice(start) : t
}

export function structuredSystem(system: string, schema: Record<string, unknown>): string {
  return `${system}\n\n# Answer format\n\nReply with one JSON object and nothing else: no code fences, no text before or after it. It must match this JSON Schema:\n\n${JSON.stringify(schema)}\n`
}

export function filesPrompt(prompt: string, files: string[]): string {
  if (!files.length) return prompt
  return `${prompt}\n\nThe learner's files are below. Read every one of them with read_file before you answer (images, PDFs and text all work):\n${files.map((f) => `- ${f}`).join('\n')}`
}

const usageOf = (stats: Record<string, unknown> | null): { promptTokens: number | null; cachedTokens: number | null; outputTokens: number | null } => ({
  promptTokens: typeof stats?.input_tokens === 'number' ? stats.input_tokens : null,
  cachedTokens: typeof stats?.cached === 'number' ? stats.cached : null,
  outputTokens: typeof stats?.output_tokens === 'number' ? stats.output_tokens : null
})

interface Running {
  kill: () => void
}
const running = new Map<string, Running>()

export function cancelGeminiCli(id: string): boolean {
  const r = running.get(id)
  r?.kill()
  return !!r
}

export interface CliRun {
  ok: boolean
  text: string
  model: string | null
  error: string | null
  errorKind: LlmErrorKind | null
  /** the CLI's own error and the end of its stderr, for "Copy details" */
  detail?: string
  stats: Record<string, unknown> | null
  durationMs: number
}

/** One headless run: the prompt goes in on stdin, assistant text streams to onText. */
export async function runCli(
  opts: { id: string; cfg: GeminiCliConfig; system: string; prompt: string; workspace: WorkspaceOptions; includeDirs?: string[]; timeoutSec: number },
  onText: (text: string, all: string) => void = () => {},
  onStatus: (s: 'started' | 'writing') => void = () => {}
): Promise<CliRun> {
  const started = Date.now()
  const bin = await resolveGeminiPath(opts.cfg.path)
  const fail = (error: string, errorKind: LlmErrorKind): CliRun => ({ ok: false, text: '', model: null, error, errorKind, stats: null, durationMs: Date.now() - started })
  if (!bin) return fail(NOT_FOUND, 'not_found')
  const dir = await workspace(join(opts.cfg.workDir, 'calls'), { keepSessions: '1d', ...opts.workspace })
  await mkdir(join(opts.cfg.workDir, 'prompts'), { recursive: true })
  const sysFile = join(opts.cfg.workDir, 'prompts', `${opts.id.replace(/[^\w-]/g, '_')}.md`)
  await writeFile(sysFile, opts.system, 'utf8')
  const env = cliEnv(await buildEnv(bin), sysFile)
  const extra = opts.includeDirs?.length ? ['--include-directories', [...new Set(opts.includeDirs)].join(',')] : []

  return new Promise<CliRun>((resolve) => {
    const child = spawn(bin, cliArgs(opts.workspace.model, extra), { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let settled = false
    let buf = ''
    let stderr = ''
    let text = ''
    let model: string | null = null
    let writing = false
    let result: { ok: boolean; error: string | null; stats: Record<string, unknown> | null } | null = null
    const finish = (r: Omit<CliRun, 'durationMs' | 'model' | 'text'> & { text?: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      running.delete(opts.id)
      void rm(sysFile, { force: true })
      resolve({ text, model, durationMs: Date.now() - started, ...r })
    }
    const kill = (): void => {
      try {
        child.kill('SIGTERM')
        setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), 3000)
      } catch {
        /* already gone */
      }
    }
    running.set(opts.id, {
      kill: () => {
        kill()
        finish({ ok: false, error: 'Cancelled', errorKind: 'cancelled', stats: null })
      }
    })
    const timer = setTimeout(() => {
      kill()
      finish({ ok: false, error: `No answer within ${opts.timeoutSec} s`, errorKind: 'timeout', stats: null })
    }, opts.timeoutSec * 1000)
    const handle = (line: string): void => {
      const ev = parseCliLine(line)
      if (!ev) return
      if (ev.type === 'init') {
        model = ev.model
        onStatus('started')
      } else if (ev.type === 'text') {
        if (!writing) {
          writing = true
          onStatus('writing')
        }
        text += ev.text
        onText(ev.text, text)
      } else if (ev.type === 'result') result = ev
      else if (ev.type === 'error') stderr += `\n${ev.message}`
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buf += chunk
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line) handle(line)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (c: string) => {
      stderr = (stderr + c).slice(-6000)
    })
    child.on('error', (err) => finish({ ok: false, error: String(err), errorKind: classifyCli(String(err)), detail: thrownDetail(err), stats: null }))
    child.on('close', (code) => {
      if (buf.trim()) handle(buf.trim())
      if (result?.ok && code === 0) finish({ ok: true, error: null, errorKind: null, stats: result.stats })
      else {
        const why = `${result?.error ?? ''}\n${stderr}`
        finish({ ok: false, error: cliError(why, code), errorKind: classifyCli(why, code), detail: exitDetail('gemini', code, why), stats: result?.stats ?? null })
      }
    })
    child.stdin.on('error', () => {
      /* reported via close */
    })
    child.stdin.end(opts.prompt, 'utf8')
  })
}

/** A structured call (course maps, grading, lesson steps) through the CLI. */
export async function runGeminiCli(req: LlmRequest, cfg: GeminiCliConfig, onEvent: (e: LlmEvent) => void): Promise<LlmResult> {
  const files = req.files ?? []
  let lastPartial = 0
  const r = await runCli(
    {
      id: req.id,
      cfg,
      system: structuredSystem(req.system, req.schema),
      prompt: filesPrompt(req.prompt, files),
      workspace: { model: (req.model || cfg.model || '').trim(), effort: req.effort ?? cfg.effort, readFiles: files.length > 0 },
      includeDirs: files.map((f) => dirname(f)),
      timeoutSec: Math.max(30, cfg.timeoutSec, req.timeoutSec ?? 0)
    },
    (_d, all) => {
      if (Date.now() - lastPartial < 150) return
      lastPartial = Date.now()
      const p = parsePartialJson(jsonText(all))
      if (p.value !== undefined) onEvent({ id: req.id, type: 'partial', partial: p.value })
    },
    (s) => onEvent({ id: req.id, type: 'status', status: s })
  )
  const base = { id: req.id, model: r.model, durationMs: r.durationMs, costUsd: null }
  if (!r.ok) return { ...base, ok: false, errorKind: r.errorKind ?? 'other', error: r.error ?? 'The Gemini CLI failed.', ...(r.detail ? { errorDetail: r.detail } : {}) }
  try {
    return { ...base, ok: true, data: JSON.parse(jsonText(r.text)) }
  } catch {
    return { ...base, ok: false, errorKind: 'invalid', error: 'Gemini did not return the structured answer (it was not valid JSON).' }
  }
}

export async function geminiCliVersion(path: string | null): Promise<{ path: string | null; version: string | null; error?: string }> {
  const bin = await resolveGeminiPath(path)
  if (!bin) return { path: null, version: null, error: 'not found' }
  const env = await buildEnv(bin)
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { env, timeout: 20000 }, (err, stdout, stderr) => {
      if (err) resolve({ path: bin, version: null, error: String(stderr || err.message).slice(0, 300) })
      else resolve({ path: bin, version: String(stdout).trim().split('\n').pop() ?? null })
    })
  })
}

export async function testGeminiCli(cfg: GeminiCliConfig): Promise<LlmTestResult> {
  const v = await geminiCliVersion(cfg.path)
  if (!v.path) return { ok: false, message: NOT_FOUND, path: null, version: null }
  if (!v.version) return { ok: false, message: `Found ${v.path} but it did not run: ${v.error}`, path: v.path, version: null }
  const r = await runGeminiCli(
    {
      id: `test_${Date.now()}`,
      kind: 'test',
      system: 'You are a connectivity check.',
      prompt: 'Reply with ok = true.',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      effort: 'low'
    },
    { ...cfg, timeoutSec: 90 },
    () => {}
  )
  const name = cfg.model || 'its default model'
  if (!r.ok) return { ok: false, message: `Gemini CLI ${v.version} found, but a test call with ${name} failed: ${r.error}`, path: v.path, version: v.version }
  return { ok: true, message: `Gemini CLI ${v.version} is working on your Google account with ${r.model ?? name} (test call took ${((r.durationMs ?? 0) / 1000).toFixed(1)} s).`, path: v.path, version: v.version }
}

/** The models the CLI offers on this account (`gemini --list-models`; empty when it cannot run). */
export function parseModelList(out: string): string[] {
  const ids = new Set<string>()
  for (const line of out.split('\n')) {
    const m = /^([a-z0-9][\w.-]*) \(/i.exec(line.trim())
    if (m && m[1] !== 'auto') ids.add(m[1])
  }
  return [...ids]
}

export async function listGeminiCliModels(cfg: Pick<GeminiCliConfig, 'path' | 'workDir'>): Promise<string[]> {
  const bin = await resolveGeminiPath(cfg.path)
  if (!bin) return []
  const dir = await workspace(join(cfg.workDir, 'calls'), { model: '', effort: null, keepSessions: '1d' }, 'models')
  const env = cliEnv(await buildEnv(bin), '')
  delete env.GEMINI_SYSTEM_MD
  return new Promise((resolve) => {
    execFile(bin, ['--list-models'], { env, cwd: dir, timeout: 30000 }, (err, stdout) => resolve(err ? [] : parseModelList(String(stdout))))
  })
}

/** Transcribe a recording through the CLI: the recording is written to a file the model reads. */
export async function transcribeGeminiCli(req: CloudSttRequest, cfg: GeminiCliConfig): Promise<{ ok: true; text: string; model: string } | { ok: false; error: string }> {
  if (!req.audio || req.audio.length > 25_000_000) return { ok: false, error: 'the recording is empty or too long' }
  const id = `stt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const dir = join(cfg.workDir, 'recordings')
  await mkdir(dir, { recursive: true })
  const file = join(dir, `${id}.wav`)
  await writeFile(file, Buffer.from(req.audio, 'base64'))
  try {
    const r = await runCli({
      id,
      cfg,
      system: 'You transcribe recordings. Read the recording file with read_file, then reply with the transcript only.',
      prompt: `${sttPrompt(req.context, req.language)}\n\nThe recording is this file: ${file}`,
      workspace: { model: cfg.model, effort: 'low', readFiles: true },
      includeDirs: [dir],
      timeoutSec: Math.max(30, Math.min(cfg.timeoutSec, 120))
    })
    if (!r.ok) return { ok: false, error: r.error ?? 'the Gemini CLI failed' }
    return { ok: true, text: r.text.trim(), model: r.model ?? (cfg.model || 'gemini') }
  } finally {
    void rm(file, { force: true })
  }
}

export { usageOf as cliUsage }
