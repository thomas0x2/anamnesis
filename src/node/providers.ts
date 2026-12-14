// Sends each model call to the provider its task is set to (Settings → Models): Claude through the
// Claude Code CLI, Gemini through the Gemini API (API key) or the Gemini CLI, or OpenAI's API.
// Used by the desktop app and the browser dev server.
import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import type { AgentEvent, AgentStartRequest, AgentToolResult } from '../shared/agentTypes'
import { GEMINI_DEFAULT_MODEL, MODEL_SUGGESTIONS, OPENAI_DEFAULT_MODEL, routeFor, type Route } from '../shared/models'
import type { KeyProvider, LlmErrorKind, LlmEvent, LlmRequest, LlmResult, LlmTestResult, Provider, Settings } from '../shared/types'
import { AgentHost } from './agent'
import { cancelClaude, runClaude, testClaude, type CliConfig } from './claudeCli'
import { cancelGemini, listGeminiModels, runGemini, testGemini, transcribeGemini, type GeminiConfig } from './gemini'
import type { CloudSttRequest } from '../shared/stt'
import { GeminiAgentHost } from './geminiAgent'
import { cancelGeminiCli, listGeminiCliModels, runGeminiCli, testGeminiCli, transcribeGeminiCli, type GeminiCliConfig } from './geminiCli'
import { GeminiCliAgentHost } from './geminiCliAgent'
import { cancelOpenAI, listOpenAIModels, runOpenAI, testOpenAI, type OpenAIConfig } from './openai'
import { OpenAIAgentHost } from './openaiAgent'
import { errorLog, fullDetail, type ErrorLog, type ErrorRecord } from './errorDetail'
import { timingLog, type TimingLog } from './timing'
import { inputRecord, InputLogFile, type InputLog } from './inputLog'
import { fileTokens, section, systemSections, type InputSection } from '../shared/modelInputs'

export interface ProviderDeps {
  dataDir: () => string
  /** the saved key of a provider, decrypted (null when none) */
  key: (p: KeyProvider) => string | null
  fetch?: typeof fetch
  /** where model call timings go (default: <data>/logs/model-timing.jsonl) */
  timing?: TimingLog
  /** where failed model calls go (default: console and <data>/logs/model-errors.jsonl) */
  errors?: ErrorLog
}

type Host = AgentHost | GeminiAgentHost | GeminiCliAgentHost | OpenAIAgentHost

export class Providers {
  readonly claudeAgents = new AgentHost()
  readonly geminiAgents = new GeminiAgentHost()
  readonly geminiCliAgents = new GeminiCliAgentHost()
  readonly openaiAgents = new OpenAIAgentHost()
  private hostOf = new Map<string, Host>()
  private readonly timing: TimingLog
  private readonly errors: ErrorLog
  /** debug mode: every call's input (Settings → Debug → Log model inputs) */
  readonly inputLog: InputLogFile
  private debug = false
  private readonly inputs: InputLog

  constructor(private readonly deps: ProviderDeps) {
    this.timing = deps.timing ?? timingLog(deps.dataDir)
    this.errors = deps.errors ?? errorLog(deps.dataDir)
    this.inputLog = new InputLogFile(deps.dataDir)
    this.inputs = { on: () => this.debug, write: (r) => {
        if (this.debug) this.inputLog.write(r)
      }
    }
  }

  /** Debug mode follows the settings (also for agents already running). */
  setDebug(s: Pick<Settings, 'debug'> | null | undefined): void {
    this.debug = !!s?.debug?.modelInputs
  }

  /** The sections of a one-shot call: system prompt, prompt, answer schema and the learner's files. */
  private async callSections(req: LlmRequest, provider: Provider): Promise<InputSection[]> {
    const out = [...systemSections(req.system), section('prompt', 'Prompt', req.prompt), section('schema', 'Answer schema', JSON.stringify(req.schema))]
    for (const p of req.files ?? []) {
      const name = p.split(/[\\/]/).pop() ?? p
      const ext = extname(p).toLowerCase()
      const bytes = await readFile(p).catch(() => null)
      if (!bytes) continue
      if (ext === '.pdf' || ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic'].includes(ext)) {
        const mime = ext === '.pdf' ? 'application/pdf' : `image/${ext === '.jpg' ? 'jpeg' : ext.slice(1)}`
        const f = fileTokens(provider, mime, bytes.toString('base64'))
        out.push({ ...section('files', `${name} (${f.label})`, `(${f.label})`), tokens: f.tokens, chars: bytes.length, rough: true })
      } else out.push(section('files', name, bytes.toString('utf8')))
    }
    return out
  }

  /** Logs a failure and returns the full text behind "Copy details" (who failed, when, what the provider said). */
  private failed(r: ErrorRecord): string {
    this.errors(r)
    return fullDetail(r)
  }

  /** The agent's events, with each failure logged and its details completed. */
  private watchAgent(chatId: string, provider: Provider, model: string | null, emit: (e: AgentEvent) => void): (e: AgentEvent) => void {
    return (e) => {
      if ((e.type === 'turn_end' && !e.ok) || (e.type === 'exit' && e.error)) {
        if (e.errorKind === 'cancelled') return emit(e)
        const errorDetail = this.failed({ type: 'agent', provider, model, chatId, errorKind: e.errorKind, message: e.error ?? 'The tutor stopped with an error.', detail: e.errorDetail })
        return emit({ ...e, errorDetail })
      }
      emit(e)
    }
  }

  cliConfig(s: Settings, route?: Route): CliConfig {
    const auth = s.cli.auth === 'api-key' ? 'api-key' : 'subscription'
    return {
      path: s.cli.path,
      fallbackModel: s.cli.fallbackModel,
      timeoutSec: s.cli.timeoutSec,
      model: route?.model ?? '',
      effort: route?.effort ?? 'medium',
      auth,
      apiKey: auth === 'api-key' ? this.deps.key('anthropic') : null,
      workDir: join(this.deps.dataDir(), 'claude-workdir'),
      timing: this.timing,
      inputs: this.inputs
    }
  }

  geminiConfig(s: Settings, route: Route): GeminiConfig {
    return { apiKey: this.deps.key('google'), model: route.model, effort: route.effort, timeoutSec: s.cli.timeoutSec, fetch: this.deps.fetch }
  }

  openaiConfig(s: Settings, route: Route): OpenAIConfig {
    return { apiKey: this.deps.key('openai'), model: route.model || OPENAI_DEFAULT_MODEL, effort: route.effort, timeoutSec: s.cli.timeoutSec, fetch: this.deps.fetch }
  }

  /** Gemini through the CLI: an empty model means the CLI's own default. */
  geminiCliConfig(s: Settings, route: Route | null): GeminiCliConfig {
    return {
      path: s.gemini?.path ?? null,
      model: route ? route.explicitModel : '',
      effort: route?.effort ?? null,
      timeoutSec: s.cli.timeoutSec,
      workDir: join(this.deps.dataDir(), 'gemini-cli'),
      timing: this.timing,
      inputs: this.inputs
    }
  }

  /** Gemini goes through the CLI (Google sign-in) unless the learner chose an API key. */
  private viaCli(s: Settings): boolean {
    return (s.gemini?.access ?? 'api-key') === 'cli'
  }

  /** Run a structured call on the provider of its task; the task's model and effort win over the request's. */
  async generate(req: LlmRequest, s: Settings, onEvent: (e: LlmEvent) => void): Promise<LlmResult & { route: Route }> {
    this.setDebug(s)
    const route = routeFor(req.kind, s, req.effort)
    const r = { ...req, model: route.model || null, effort: route.effort }
    const sent = this.debug && req.kind !== 'test' ? this.callSections(req, route.provider).catch(() => null) : null
    const started = Date.now()
    let firstAt: number | null = null
    const watch = (e: LlmEvent): void => {
      if (firstAt === null && (e.type === 'partial' || e.type === 'thinking' || (e.type === 'status' && e.status === 'writing'))) firstAt = Date.now()
      onEvent(e)
    }
    const out =
      route.provider === 'openai'
        ? await runOpenAI(r, this.openaiConfig(s, route), watch)
        : route.provider === 'gemini'
        ? this.viaCli(s)
          ? await runGeminiCli({ ...r, model: route.explicitModel || null }, this.geminiCliConfig(s, route), watch)
          : await runGemini(r, this.geminiConfig(s, route), watch)
        : await runClaude(r, this.cliConfig(s, route), watch)
    if (req.kind !== 'test')
      this.timing({ type: 'call', provider: route.provider, model: out.model ?? (route.model || null), kind: req.kind, firstMs: firstAt === null ? null : firstAt - started, totalMs: Date.now() - started, ...(out.usage ?? {}), ok: out.ok })
    const sections = await sent
    if (sections)
      this.inputs.write(
        inputRecord({ type: 'call', provider: route.provider, via: route.provider === 'claude' || (route.provider === 'gemini' && this.viaCli(s)) ? 'cli' : 'api', model: out.model ?? (route.model || null), kind: req.kind, sections, usage: out.usage, ok: out.ok })
      )
    if (!out.ok && out.errorKind !== 'cancelled') {
      const errorDetail = this.failed({ type: 'call', provider: route.provider, model: out.model ?? (route.model || null), kind: req.kind, errorKind: out.errorKind, message: out.error ?? 'The call failed.', detail: out.errorDetail })
      return { ...out, errorDetail, route }
    }
    return { ...out, route }
  }

  cancel(id: string): void {
    if (!cancelGemini(id) && !cancelGeminiCli(id) && !cancelOpenAI(id)) cancelClaude(id)
  }

  /** Test the provider the tutor runs on. */
  test(s: Settings): Promise<LlmTestResult> {
    const route = routeFor('step', s)
    if (route.provider === 'openai') return testOpenAI(this.openaiConfig(s, route))
    if (route.provider === 'gemini') return this.viaCli(s) ? testGeminiCli(this.geminiCliConfig(s, route)) : testGemini(this.geminiConfig(s, route))
    return testClaude(this.cliConfig(s, route))
  }

  /** Speech to text on Gemini: the tutor's Gemini model when the tutor runs on Gemini, else the default one; low thinking for speed. */
  transcribe(req: CloudSttRequest, s: Settings): Promise<{ ok: true; text: string; model: string } | { ok: false; error: string }> {
    const tutor = routeFor('chat', s)
    if (this.viaCli(s)) return transcribeGeminiCli(req, this.geminiCliConfig(s, tutor.provider === 'gemini' ? tutor : null))
    const model = tutor.provider === 'gemini' && tutor.model ? tutor.model : GEMINI_DEFAULT_MODEL
    return transcribeGemini(req, { apiKey: this.deps.key('google'), model, effort: 'low', timeoutSec: s.cli.timeoutSec, fetch: this.deps.fetch })
  }

  async listModels(p: Provider, s?: Settings): Promise<string[]> {
    if (p === 'openai') return listOpenAIModels(this.deps.key('openai'), this.deps.fetch)
    if (p === 'gemini') return s && this.viaCli(s) ? listGeminiCliModels(this.geminiCliConfig(s, null)) : listGeminiModels(this.deps.key('google'), this.deps.fetch)
    return MODEL_SUGGESTIONS.claude.map((m) => m.id)
  }

  private get historyDir(): string {
    return join(this.deps.dataDir(), 'gemini-chats')
  }

  private get openaiHistoryDir(): string {
    return join(this.deps.dataDir(), 'openai-chats')
  }

  async agentStart(req: AgentStartRequest, s: Settings, emit: (e: AgentEvent) => void): Promise<{ ok: boolean; error?: string; errorKind?: LlmErrorKind; errorDetail?: string }> {
    this.setDebug(s)
    const route = routeFor('chat', s, req.effort ?? null)
    const model = route.provider === 'openai' ? route.model || OPENAI_DEFAULT_MODEL : route.model || null
    const r = await this.startAgent(req, s, route, this.watchAgent(req.chatId, route.provider, model, emit))
    if (r.ok || r.errorKind === 'cancelled') return r
    return { ...r, errorDetail: this.failed({ type: 'agent', provider: route.provider, model, chatId: req.chatId, errorKind: r.errorKind, message: r.error ?? 'The tutor could not start.' }) }
  }

  private async startAgent(req: AgentStartRequest, s: Settings, route: Route, emit: (e: AgentEvent) => void): Promise<{ ok: boolean; error?: string; errorKind?: LlmErrorKind }> {
    this.agentStop(req.chatId)
    const r = { ...req, model: route.model || undefined, effort: route.effort ?? undefined }
    if (route.provider === 'gemini' && this.viaCli(s)) {
      this.hostOf.set(req.chatId, this.geminiCliAgents)
      return this.geminiCliAgents.start({ ...r, model: route.explicitModel || undefined }, this.geminiCliConfig(s, route), emit)
    }
    if (route.provider === 'openai') {
      this.hostOf.set(req.chatId, this.openaiAgents)
      const c = this.openaiConfig(s, route)
      return this.openaiAgents.start({ ...r, model: c.model }, { ...c, historyDir: this.openaiHistoryDir, timing: this.timing, inputs: this.inputs }, emit)
    }
    if (route.provider === 'gemini') {
      this.hostOf.set(req.chatId, this.geminiAgents)
      return this.geminiAgents.start(r, { apiKey: this.deps.key('google'), model: route.model, effort: route.effort, historyDir: this.historyDir, fetch: this.deps.fetch, timing: this.timing, inputs: this.inputs }, emit)
    }
    // a chat that ran on Gemini or OpenAI has no Claude Code session to resume: start a fresh one with the same id
    const file = req.resume ? `${req.resume.replace(/[^\w-]/g, '_').slice(0, 80)}.json` : ''
    const fromGemini = !!req.resume && (existsSync(join(this.historyDir, file)) || existsSync(join(this.openaiHistoryDir, file)))
    this.hostOf.set(req.chatId, this.claudeAgents)
    return this.claudeAgents.start(fromGemini ? { ...r, resume: null } : r, this.cliConfig(s, route), emit)
  }

  agentSend(chatId: string, text: string): boolean {
    return this.hostOf.get(chatId)?.send(chatId, text) ?? false
  }

  agentToolResult(chatId: string, callId: string, result: AgentToolResult): boolean {
    return this.hostOf.get(chatId)?.toolResult(chatId, callId, result) ?? false
  }

  agentStop(chatId: string): void {
    this.hostOf.get(chatId)?.stop(chatId)
    this.hostOf.delete(chatId)
  }

  stopAll(): void {
    this.claudeAgents.stopAll()
    this.geminiAgents.stopAll()
    this.geminiCliAgents.stopAll()
    this.openaiAgents.stopAll()
  }
}
