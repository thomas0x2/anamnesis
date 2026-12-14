// The tutor agent on Gemini through the Gemini CLI (signed in with Google): one headless run per learner
// message, continuing the CLI's saved session, with the app's tutor tools served over MCP (mcpBridge.ts).
//   gemini -p <message on stdin> --output-format stream-json --session-id|--resume <chat session> [--model m]
// Events match the Claude agent (agent.ts), so the chat engine does not care which one runs.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentEvent, AgentStartRequest, AgentToolResult } from '../shared/agentTypes'
import type { LlmErrorKind } from '../shared/types'
import { exitDetail, thrownDetail } from './errorDetail'
import { buildEnv } from './claudeCli'
import { classifyCli, cliArgs, cliEnv, cliError, cliUsage, geminiToolName, NOT_FOUND, parseCliLine, resolveGeminiPath, workspace, type GeminiCliConfig } from './geminiCli'
import { McpBridge, type McpEndpoint } from './mcpBridge'
import { inputRecord } from './inputLog'
import { H, section, systemSections, toolSections } from '../shared/modelInputs'

interface Run {
  req: AgentStartRequest
  cfg: GeminiCliConfig
  bin: string
  emit: (e: AgentEvent) => void
  endpoint: McpEndpoint
  sysFile: string
  dir: string
  pending: Map<string, (r: AgentToolResult) => void>
  queue: string[]
  busy: boolean
  stopped: boolean
  /** the CLI session holds this chat: later messages resume it */
  started: boolean
  child: ChildProcessWithoutNullStreams | null
  /** tool calls the CLI announced on stdout, per tool, and the ones the app has been asked to run */
  announced: Map<string, number>
  called: Map<string, number>
  waiters: (() => void)[]
}

/** How long a tool call waits for the CLI's own line about it, so text written before a card shows before it. */
const ANNOUNCE_WAIT_MS = 1500

const safeId = (id: string): string => id.replace(/[^\w-]/g, '_').slice(0, 80)

export function turnArgs(run: Pick<Run, 'req' | 'cfg' | 'started'>, resumeId: string | null): string[] {
  const model = (run.req.model || run.cfg.model || '').trim()
  const session = resumeId ? ['--resume', resumeId] : ['--session-id', run.req.sessionId]
  return cliArgs(model, ['--allowed-mcp-server-names', 'anamnesis', ...session])
}

export class GeminiCliAgentHost {
  private bridge = new McpBridge()
  private runs = new Map<string, Run>()
  private calls = 0

  running(chatId: string): boolean {
    return this.runs.has(chatId)
  }

  /** Marker files: which chat sessions the CLI holds (a chat that ran elsewhere starts a fresh CLI session). */
  private marker(cfg: GeminiCliConfig, sessionId: string): string {
    return join(cfg.workDir, 'sessions', `${safeId(sessionId)}.json`)
  }

  async start(req: AgentStartRequest, cfg: GeminiCliConfig, emit: (e: AgentEvent) => void): Promise<{ ok: boolean; error?: string; errorKind?: LlmErrorKind }> {
    this.stop(req.chatId)
    const bin = await resolveGeminiPath(cfg.path)
    if (!bin) return { ok: false, errorKind: 'not_found', error: NOT_FOUND }
    const chatId = req.chatId
    await mkdir(join(cfg.workDir, 'prompts'), { recursive: true })
    await mkdir(join(cfg.workDir, 'sessions'), { recursive: true })
    const sysFile = join(cfg.workDir, 'prompts', `agent_${safeId(chatId)}.md`)
    await writeFile(sysFile, req.system, 'utf8')
    const model = (req.model || cfg.model || '').trim()
    const dir = await workspace(cfg.workDir, { model, effort: req.effort ?? cfg.effort, mcp: true, keepSessions: '90d' }, 'tutor')
    const resume = req.resume && existsSync(this.marker(cfg, req.resume)) ? req.resume : null
    const pending = new Map<string, (r: AgentToolResult) => void>()
    const run: Run = {
      req: resume ? { ...req, sessionId: resume } : req,
      cfg,
      bin,
      emit,
      endpoint: null as unknown as McpEndpoint,
      sysFile,
      dir,
      pending,
      queue: [],
      busy: false,
      stopped: false,
      started: !!resume,
      child: null,
      announced: new Map(),
      called: new Map(),
      waiters: []
    }
    run.endpoint = await this.bridge.register(chatId, req.tools, async (name, args, signal) => {
      await this.announcedFor(run, name)
      const callId = `gc${++this.calls}_${Date.now().toString(36)}`
      return new Promise<AgentToolResult>((resolve) => {
        pending.set(callId, resolve)
        signal.addEventListener('abort', () => {
          if (!pending.delete(callId)) return
          emit({ chatId, type: 'tool_cancel', callId })
          resolve({ text: 'cancelled', isError: true })
        })
        emit({ chatId, type: 'tool_call', callId, name, args })
      })
    })
    this.runs.set(chatId, run)
    emit({ chatId, type: 'status', status: 'starting' })
    emit({ chatId, type: 'status', status: 'ready', model: model || null })
    return { ok: true }
  }

  /** Wait until the CLI has printed its line for this call (it prints the text before it first), or a short while. */
  private announcedFor(run: Run, name: string): Promise<void> {
    const n = (run.called.get(name) ?? 0) + 1
    run.called.set(name, n)
    if ((run.announced.get(name) ?? 0) >= n) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(done, ANNOUNCE_WAIT_MS)
      function done(): void {
        clearTimeout(timer)
        run.waiters = run.waiters.filter((w) => w !== check)
        resolve()
      }
      const check = (): void => {
        if ((run.announced.get(name) ?? 0) >= n) done()
      }
      run.waiters.push(check)
    })
  }

  send(chatId: string, text: string): boolean {
    const run = this.runs.get(chatId)
    if (!run) return false
    if (run.busy) run.queue.push(text)
    else void this.turn(run, text)
    return true
  }

  toolResult(chatId: string, callId: string, result: AgentToolResult): boolean {
    const run = this.runs.get(chatId)
    const resolve = run?.pending.get(callId)
    if (!run || !resolve) return false
    run.pending.delete(callId)
    resolve(result)
    return true
  }

  stop(chatId: string): void {
    const run = this.runs.get(chatId)
    if (!run) return
    this.runs.delete(chatId)
    run.stopped = true
    for (const [id, resolve] of run.pending) {
      run.emit({ chatId, type: 'tool_cancel', callId: id })
      resolve({ text: 'cancelled', isError: true })
    }
    run.pending.clear()
    run.endpoint.close()
    try {
      run.child?.kill('SIGTERM')
    } catch {
      /* already gone */
    }
    void rm(run.sysFile, { force: true })
    run.emit({ chatId, type: 'exit' })
  }

  stopAll(): void {
    for (const id of [...this.runs.keys()]) this.stop(id)
    this.bridge.close()
  }

  private async turn(run: Run, text: string): Promise<void> {
    run.busy = true
    const chatId = run.req.chatId
    let r = await this.once(run, text, run.started ? run.req.sessionId : null)
    // the CLI already holds this session (an earlier run ended before the app noted it): continue it
    if (!r.ok && !run.stopped && !run.started && /already exists/i.test(r.error ?? '')) {
      run.started = true
      r = await this.once(run, text, run.req.sessionId)
    }
    // the CLI no longer has the session (cleaned up, or another computer): continue in a fresh one
    if (!r.ok && !run.stopped && run.started && /resuming session|Invalid session identifier/i.test(r.error ?? '')) {
      run.started = false
      run.req = { ...run.req, sessionId: `${run.req.sessionId.replace(/-r[0-9a-z]+$/, '')}-r${Date.now().toString(36)}` }
      r = await this.once(run, text, null)
    }
    if (run.stopped) return
    if (r.ok && !run.started) {
      run.started = true
      void writeFile(this.marker(run.cfg, run.req.sessionId), JSON.stringify({ chatId, at: new Date().toISOString() }), 'utf8').catch(() => {})
    }
    run.emit({ chatId, type: 'turn_end', ok: r.ok, costUsd: null, ...(r.ok ? {} : { error: r.error ?? 'The Gemini CLI stopped.', errorKind: r.kind ?? 'other', ...(r.detail ? { errorDetail: r.detail } : {}) }) })
    run.busy = false
    run.emit({ chatId, type: 'status', status: 'idle' })
    const next = run.queue.shift()
    if (next !== undefined) void this.turn(run, next)
  }

  /** One CLI run for one learner message; the model may call the app's tools any number of times in it. */
  private async once(run: Run, text: string, resumeId: string | null): Promise<{ ok: boolean; error?: string; kind?: LlmErrorKind; detail?: string }> {
    const chatId = run.req.chatId
    const env = cliEnv(await buildEnv(run.bin), run.sysFile)
    env.ANAMNESIS_MCP_URL = run.endpoint.url
    env.ANAMNESIS_MCP_TOKEN = run.endpoint.token
    if (run.stopped) return { ok: false, error: 'Stopped', kind: 'cancelled' }
    const started = Date.now()
    let firstAt: number | null = null
    const tools: string[] = []
    run.announced.clear()
    run.called.clear()
    run.emit({ chatId, type: 'status', status: 'thinking' })
    return new Promise((resolve) => {
      const child = spawn(run.bin, turnArgs(run, resumeId), { cwd: run.dir, env, stdio: ['pipe', 'pipe', 'pipe'] })
      run.child = child
      let buf = ''
      let stderr = ''
      let block = 0
      let blockId = `gcb${Date.now().toString(36)}_${block}`
      let inText = false
      let result: { ok: boolean; error: string | null; stats: Record<string, unknown> | null } | null = null
      const handle = (line: string): void => {
        const ev = parseCliLine(line)
        if (!ev) return
        if (ev.type === 'text') {
          firstAt ??= Date.now()
          if (!inText) {
            inText = true
            blockId = `gcb${Date.now().toString(36)}_${++block}`
            run.emit({ chatId, type: 'status', status: 'writing' })
          }
          run.emit({ chatId, type: 'text', blockId, delta: ev.text })
        } else if (ev.type === 'tool_use') {
          firstAt ??= Date.now()
          inText = false
          const name = geminiToolName(ev.name)
          tools.push(name)
          run.announced.set(name, (run.announced.get(name) ?? 0) + 1)
          for (const w of [...run.waiters]) w()
        } else if (ev.type === 'tool_result') {
          inText = false
          run.emit({ chatId, type: 'status', status: 'thinking' })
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
      child.stdin.on('error', () => {
        /* reported via close */
      })
      const done = (ok: boolean, error?: string, kind?: LlmErrorKind, detail?: string): void => {
        if (run.child === child) run.child = null
        run.cfg.timing?.({
          type: 'agent',
          provider: 'gemini',
          model: (run.req.model || run.cfg.model || null) as string | null,
          chatId,
          firstMs: firstAt === null ? null : firstAt - started,
          totalMs: Date.now() - started,
          ...cliUsage(result?.stats ?? null),
          tools,
          ok
        })
        if (run.cfg.inputs?.on()) {
          const sections = [...systemSections(run.req.system), ...toolSections(run.req.tools), section('history', H.newUser, text)]
          run.cfg.inputs.write(inputRecord({ type: 'agent', provider: 'gemini', via: 'cli', model: (run.req.model || run.cfg.model || null) as string | null, chatId, sections, usage: cliUsage(result?.stats ?? null), ok }))
        }
        resolve(ok ? { ok } : { ok, error, kind, detail })
      }
      child.on('error', (err) => done(false, String(err), classifyCli(String(err)), thrownDetail(err)))
      child.on('close', (code) => {
        if (buf.trim()) handle(buf.trim())
        if (run.stopped) return done(false, 'Stopped', 'cancelled')
        if (result?.ok && code === 0) return done(true)
        const why = `${result?.error ?? ''}\n${stderr}`
        const session = /resuming session|Invalid session identifier/i.test(why) ? 'Error resuming session' : /Session ID .* already exists/i.test(why) ? 'Session already exists' : null
        done(false, session ?? cliError(why, code), classifyCli(why, code), exitDetail('gemini', code, why))
      })
      child.stdin.end(text, 'utf8')
    })
  }
}
