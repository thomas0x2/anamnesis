// The tutor agent on OpenAI: the same tools and events as the Claude agent (agent.ts), run as a
// function-calling loop over the Responses API. Nothing is stored at OpenAI (store: false): the app keeps
// the conversation (with the model's encrypted reasoning) and saves it per chat, so a reopened chat continues.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentEvent, AgentStartRequest, AgentToolResult } from '../shared/agentTypes'
import { openaiCost } from '../shared/models'
import type { Effort, LlmErrorKind } from '../shared/types'
import { sseJson } from './gemini'
import { eventDetail, thrownDetail } from './errorDetail'
import { failedResponse, systemMessage, NO_KEY, OPENAI_BASE, openaiError, openaiSchema, openaiStreamError, openaiUsage, reasoningOf, stopReason, type OpenAIItem } from './openai'
import type { TimingLog } from './timing'
import { inputRecord, type InputLog } from './inputLog'
import { openaiHistorySections, systemSections, toolSections } from '../shared/modelInputs'

export interface OpenAIAgentConfig {
  apiKey: string | null
  model: string
  effort: Effort | null
  /** where chats are saved (one JSON file per session id) */
  historyDir: string
  fetch?: typeof fetch
  base?: string
  /** records how long each model call took (no content) */
  timing?: TimingLog
  /** debug mode: records what each call sent */
  inputs?: InputLog
}

interface Run {
  req: AgentStartRequest
  cfg: OpenAIAgentConfig
  emit: (e: AgentEvent) => void
  history: OpenAIItem[]
  pending: Map<string, (r: AgentToolResult) => void>
  queue: string[]
  busy: boolean
  stopped: boolean
  ctl: AbortController | null
  cost: number
}

/** Most tool rounds in one turn before the agent is stopped (a runaway loop). */
const MAX_STEPS = 40

const safeId = (id: string): string => id.replace(/[^\w-]/g, '_').slice(0, 80)

/** A history that ends with function calls that have no output cannot be sent again: drop those calls. */
export function settledHistory(h: OpenAIItem[]): OpenAIItem[] {
  const answered = new Set(h.filter((i) => i.type === 'function_call_output').map((i) => i.call_id))
  const out = h.filter((i) => i.type !== 'function_call' || answered.has(i.call_id))
  // a reasoning item must be followed by the item it led to
  while (out.length && out[out.length - 1].type === 'reasoning') out.pop()
  return out
}

/** An output item as it goes back in as input (messages as plain assistant text). */
export function inputItem(item: OpenAIItem): OpenAIItem | null {
  if (item.type === 'function_call') return { type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments }
  if (item.type === 'reasoning') return item.encrypted_content ? { type: 'reasoning', id: item.id, summary: item.summary ?? [], encrypted_content: item.encrypted_content } : null
  if (item.type === 'message') {
    const text = ((item.content as { type?: string; text?: string }[] | undefined) ?? [])
      .filter((c) => c.type === 'output_text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('')
    return text ? { role: 'assistant', content: text } : null
  }
  return null
}

export function agentBody(run: Pick<Run, 'req' | 'cfg' | 'history'>): Record<string, unknown> {
  return {
    model: run.cfg.model,
    // the system prompt goes in as the first developer message, not as `instructions`: from GPT-6.2 on, top-level
    // instructions are placed after the input and billed uncached on every call
    input: [systemMessage(run.req.system), ...run.history],
    tools: run.req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: openaiSchema(t.inputSchema), strict: false })),
    tool_choice: 'auto',
    ...reasoningOf(run.req.effort ?? run.cfg.effort),
    include: ['reasoning.encrypted_content'],
    store: false,
    stream: true
  }
}

export class OpenAIAgentHost {
  private runs = new Map<string, Run>()
  private calls = 0
  /** saves in flight per session, so a chat reopened right away reads the finished file */
  private saving = new Map<string, Promise<void>>()

  running(chatId: string): boolean {
    return this.runs.has(chatId)
  }

  async start(req: AgentStartRequest, cfg: OpenAIAgentConfig, emit: (e: AgentEvent) => void): Promise<{ ok: boolean; error?: string; errorKind?: LlmErrorKind }> {
    this.stop(req.chatId)
    if (!cfg.apiKey) return { ok: false, errorKind: 'auth', error: NO_KEY }
    let history: OpenAIItem[] = []
    if (req.resume) {
      await this.saving.get(safeId(req.resume))
      try {
        history = settledHistory(JSON.parse(await readFile(join(cfg.historyDir, `${safeId(req.resume)}.json`), 'utf8')) as OpenAIItem[])
      } catch {
        history = []
      }
    }
    const run: Run = { req, cfg, emit, history, pending: new Map(), queue: [], busy: false, stopped: false, ctl: null, cost: 0 }
    this.runs.set(req.chatId, run)
    emit({ chatId: req.chatId, type: 'status', status: 'starting' })
    emit({ chatId: req.chatId, type: 'status', status: 'ready', model: cfg.model })
    return { ok: true }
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
    run.ctl?.abort('stopped')
    for (const [id, resolve] of run.pending) {
      run.emit({ chatId, type: 'tool_cancel', callId: id })
      resolve({ text: 'cancelled', isError: true })
    }
    run.pending.clear()
    void this.save(run)
    run.emit({ chatId, type: 'exit' })
  }

  stopAll(): void {
    for (const id of [...this.runs.keys()]) this.stop(id)
  }

  private save(run: Run): Promise<void> {
    const id = safeId(run.req.sessionId)
    const json = JSON.stringify(settledHistory(run.history))
    const next = (this.saving.get(id) ?? Promise.resolve())
      .then(async () => {
        await mkdir(run.cfg.historyDir, { recursive: true })
        await writeFile(join(run.cfg.historyDir, `${id}.json`), json, 'utf8')
      })
      .catch(() => {
        /* the chat continues; only a later resume loses context */
      })
    this.saving.set(id, next)
    void next.then(() => this.saving.get(id) === next && this.saving.delete(id))
    return next
  }

  private async turn(run: Run, text: string): Promise<void> {
    const chatId = run.req.chatId
    run.busy = true
    run.cost = 0
    run.history.push({ role: 'user', content: text })
    let ended = false
    const end = (ok: boolean, error?: string, errorKind?: LlmErrorKind, errorDetail?: string): void => {
      if (ended) return
      ended = true
      run.emit({ chatId, type: 'turn_end', ok, costUsd: run.cost || null, ...(ok ? {} : { error, errorKind, ...(errorDetail ? { errorDetail } : {}) }) })
    }
    try {
      for (let step = 0; step < MAX_STEPS && !run.stopped; step++) {
        const r = await this.call(run)
        if (run.stopped) return
        if ('error' in r) return end(false, r.error, r.kind, r.detail)
        for (const item of r.items) {
          const i = inputItem(item)
          if (i) run.history.push(i)
        }
        const calls = r.items.filter((i) => i.type === 'function_call')
        if (!calls.length) return end(true)
        for (const fc of calls) {
          const callId = `o${++this.calls}_${Date.now().toString(36)}`
          const name = String(fc.name ?? '')
          let args: Record<string, unknown> = {}
          try {
            args = JSON.parse(String(fc.arguments ?? '{}')) as Record<string, unknown>
          } catch {
            args = {}
          }
          run.emit({ chatId, type: 'tool_input', toolUseId: callId, name, json: JSON.stringify(args), done: true })
          const result = await new Promise<AgentToolResult>((resolve) => {
            run.pending.set(callId, resolve)
            run.emit({ chatId, type: 'tool_call', callId, name, args })
          })
          if (run.stopped) return
          run.history.push({ type: 'function_call_output', call_id: fc.call_id, output: result.isError ? `Error: ${result.text}` : result.text })
        }
      }
      if (!run.stopped) end(false, `The tutor used tools ${MAX_STEPS} times in a row without answering; it was stopped.`, 'other')
    } finally {
      if (!run.stopped) {
        end(true)
        await this.save(run)
        run.busy = false
        run.emit({ chatId, type: 'status', status: 'idle' })
        const next = run.queue.shift()
        if (next !== undefined) void this.turn(run, next)
      }
    }
  }

  /** One model call: streams the text to the app and returns the model's output items. */
  private async call(run: Run): Promise<{ items: OpenAIItem[] } | { error: string; kind: LlmErrorKind; detail?: string }> {
    const chatId = run.req.chatId
    const ctl = new AbortController()
    run.ctl = ctl
    run.emit({ chatId, type: 'status', status: 'thinking' })
    const t0 = Date.now()
    let firstAt: number | null = null
    let usage: Record<string, unknown> | null = null
    const sent = run.cfg.inputs?.on() ? [...systemSections(run.req.system), ...toolSections(run.req.tools), ...openaiHistorySections(run.history)] : null
    const log = (ok: boolean, items: OpenAIItem[] = []): void => {
      const u = openaiUsage(usage)
      if (sent) run.cfg.inputs?.write(inputRecord({ type: 'agent', provider: 'openai', via: 'api', model: run.cfg.model, chatId, sections: sent, usage: u, ok }))
      run.cost += openaiCost(run.cfg.model, u) ?? 0
      run.cfg.timing?.({
        type: 'agent',
        provider: 'openai',
        model: run.cfg.model,
        chatId,
        firstMs: firstAt === null ? null : firstAt - t0,
        totalMs: Date.now() - t0,
        ...u,
        tools: items.filter((i) => i.type === 'function_call').map((i) => String(i.name)),
        ok
      })
    }
    try {
      const f = run.cfg.fetch ?? fetch
      const res = await f(`${run.cfg.base ?? OPENAI_BASE}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${run.cfg.apiKey ?? ''}` },
        body: JSON.stringify(agentBody(run)),
        signal: ctl.signal
      })
      if (!res.ok) {
        const e = openaiError(res.status, await res.text().catch(() => ''), res.headers)
        log(false)
        return { error: e.message, kind: e.kind, detail: e.detail }
      }
      const items: OpenAIItem[] = []
      let blockId = `o${++this.calls}`
      let writing = false
      let final: Record<string, unknown> | undefined
      let failure: ReturnType<typeof openaiStreamError> | null = null
      for await (const ev of sseJson(res.body)) {
        const type = ev.type as string
        if (firstAt === null && (type === 'response.output_item.added' || type === 'response.output_text.delta')) firstAt = Date.now()
        if (type === 'response.output_text.delta' && typeof ev.delta === 'string' && ev.delta) {
          if (!writing) {
            writing = true
            run.emit({ chatId, type: 'status', status: 'writing' })
          }
          run.emit({ chatId, type: 'text', blockId, delta: ev.delta })
        } else if (type === 'response.output_item.done' && ev.item) {
          const item = ev.item as OpenAIItem
          items.push(item)
          // text after a tool call is a new block
          if (item.type === 'message') {
            blockId = `o${++this.calls}`
            writing = false
          }
        } else if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
          final = ev.response as Record<string, unknown>
          usage = (final?.usage as Record<string, unknown>) ?? null
        } else if (type === 'error') failure = openaiStreamError(ev)
      }
      const failed = failure ?? failedResponse(final)
      const why = failed ? null : items.length ? null : stopReason(final)
      log(!failed && !why, items)
      if (failed) return { error: `OpenAI stopped: ${failed.message}`, kind: failed.kind, detail: failed.detail }
      if (why)
        return {
          error: `OpenAI stopped: ${why}`,
          kind: 'other',
          detail: final ? eventDetail('Final response', { status: final.status, incomplete_details: final.incomplete_details, error: final.error, usage: final.usage }) : 'The stream ended without a final response event (response.completed / incomplete / failed).'
        }
      return { items }
    } catch (e) {
      if (ctl.signal.aborted) return { error: 'Stopped', kind: 'cancelled' }
      log(false)
      return { error: `Could not reach OpenAI: ${String((e as Error)?.message ?? e)}`, kind: 'other', detail: thrownDetail(e) }
    } finally {
      run.ctl = null
    }
  }
}
