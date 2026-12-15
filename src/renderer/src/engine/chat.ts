// A tutor session driven by an agent: one Claude Code agent with the app's tools. The agent writes
// short messages and calls tools; the app runs each tool here. Cards go into the session's
// SessionController in agent mode (the same screen, grading and evidence as guided sessions), a plan
// goes to the plan review and the side panel, look-ups read the course graph, the learner model and
// the lecture notes. The phase in the header follows the tools the agent uses.
import { agentTools, buildAgentSystemPrompt, type AgentMode } from '@shared/agentTools'
import type { AgentEvent, AgentToolResult } from '@shared/agentTypes'
import { addSuggestions, cheatsheetPrompt, suggestResultText, type SuggestInput } from '@shared/cheatsheet'
import { prepSummary } from '@shared/exam'
import { BREAK_IDEAS, BREAK_TOOL_NAME, breaksPrompt } from '@shared/studyTime'
import { captureForTutor } from '@shared/platform'
import { cardGist } from '@shared/detour'
import { sanitizePlan } from '@shared/graph'
import { getConcept, needsReteach } from '@shared/mastery'
import { mcqGiveaway, normalizeCard, normalizeModelUpdate, normalizePlan, type NormalizeContext } from '@shared/normalize'
import { parsePartialJson } from '@shared/partialJson'
import { conceptModelLine, conceptPlaces, describeResponse, pageHeader } from '@shared/prompts'
import { dueConcepts } from '@shared/selection'
import type { Card, CardResponse, PlanNodeState, PlanState, PracticeTarget, Session, SessionType } from '@shared/types'
import { nowIso, truncate, uid } from '@shared/util'
import { CODE_RUN_EVENT, WIDGET_ERROR_EVENT, type CodeRunDetail, type WidgetErrorDetail } from '../widgets/events'
import { codeEnvLine, describeRun, runLanguage, runsNote, type CodeEnv } from '@shared/codeRun'
import type { AppController } from './app'
import { SessionController } from './session'
import { expandDemoWidgets, isDemoId } from './demoMode'
import { createStore, type Store } from './store'

/** Every item remembers how many card steps existed when it was made (pos), to place it in the stream. */
export type ChatItem = { pos?: number } & (
  | { id: string; kind: 'user'; text: string; at: string }
  | { id: string; kind: 'assistant'; text: string; at: string }
  | {
      id: string
      kind: 'tool'
      name: string
      toolUseId: string | null
      callId: string | null
      json: string
      args: Record<string, unknown> | null
      status: 'streaming' | 'running' | 'done' | 'interrupted' | 'error'
      /** card tools: the step in the card session that holds the card */
      step: number | null
      result: string | null
      at: string
    }
  | { id: string; kind: 'note'; tone: 'info' | 'error'; text: string; at: string; /** what the provider said, for "Copy details" */ detail?: string }
)

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>

export interface ChatRecord {
  version: 1
  id: string
  title: string
  mode: AgentMode
  goalConceptId: string | null
  scope: string[]
  createdAt: string
  updatedAt: string
  /** Claude Code session id; resumed when the chat is reopened */
  cliSessionId: string
  cliStarted: boolean
  /** the card session (type "chat") that holds the agent's cards */
  sessionId: string
  items: ChatItem[]
  plan: PlanState | null
  finished: boolean
  costUsd: number
}

export interface ChatIndexEntry {
  id: string
  title: string
  mode: AgentMode
  goalConceptId: string | null
  updatedAt: string
}

export interface ChatView {
  chat: ChatRecord
  agent: 'off' | 'starting' | 'thinking' | 'writing' | 'waiting' | 'idle'
  model: string | null
  error: string | null
  /** what the provider said about the error, for "Copy details" */
  errorDetail?: string | null
}

const CARD_TOOLS = new Set(['explain', 'ask'])
const ASK_KINDS = new Set(['probe', 'predict', 'check', 'practice', 'review', 'reflect'])

export function newChatRecord(mode: AgentMode, goalConceptId: string | null, scope: string[], title: string): ChatRecord {
  const t = nowIso()
  return {
    version: 1,
    id: uid('c_'),
    title,
    mode,
    goalConceptId,
    scope,
    createdAt: t,
    updatedAt: t,
    cliSessionId: crypto.randomUUID(),
    cliStarted: false,
    sessionId: uid('s_'),
    items: [],
    plan: null,
    finished: false,
    costUsd: 0
  }
}

export function sessionType(mode: AgentMode): SessionType {
  return mode === 'open' ? 'chat' : mode
}

export function chatSession(c: ChatRecord): Session {
  const type = sessionType(c.mode)
  return {
    id: c.sessionId,
    type,
    agentChatId: c.id,
    goalConceptId: c.goalConceptId,
    scope: c.scope,
    startedAt: c.createdAt,
    endedAt: null,
    phase: type === 'learn' ? 'probe' : type,
    steps: [],
    plan: null,
    currentNodeId: null,
    queue: [],
    itemsGoal: 0,
    chat: [],
    pointsEarned: 0,
    summary: null
  }
}

/** What the agent learns from one answered card. */
export function describeForAgent(card: Card, r: CardResponse): string {
  if (card.interaction?.type === 'continue' || !card.interaction) return 'read'
  const parts = [`The learner ${describeResponse(card, r)}.`]
  if (r.feedback) parts.push(`Feedback shown: ${truncate(r.feedback, 400)}`)
  if (r.reasoning) parts.push(`Their reasoning (spoken or typed): "${truncate(r.reasoning, 800)}"`)
  if (card.kind === 'probe' || card.kind === 'predict') {
    if (card.interaction.type === 'free' && r.answerText) parts.push(`Their words: "${truncate(r.answerText, 800)}"`)
  }
  parts.push(`Latency ${Math.round(r.latencyMs / 1000)} s.`)
  return parts.join(' ')
}

export class ChatController {
  readonly view: Store<ChatView>
  readonly cards: SessionController
  private ctx: NormalizeContext
  private waiters = new Map<number, (r: CardResponse) => void>()
  private planWaiter: ((s: Record<string, PlanNodeState>) => void) | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private running = false
  /**
   * What the learner wrote (or a late card answer) while the agent was busy with a turn. The CLI only reads a new
   * message once the turn ends, and a tutoring turn runs on from card to card, so these go with the next card result
   * instead (or turn the next card back), never to the end of the turn.
   */
  private notes: string[] = []
  /** the last ask was turned back as a give-away MCQ */
  private giveawayReturned = false
  /** block ids count from 1 in every agent process: this keeps a resumed agent's notes off the old ones */
  private run = ''
  /**
   * Set while the learner is in another course: the agent keeps its conversation and finishes what it is writing, but
   * its tool calls (cards, look-ups, model updates) wait until the course is open again, since they read and write the
   * open course.
   */
  private parkedGate: { promise: Promise<void>; open: () => void } | null = null

  constructor(
    private app: AppController,
    chat: ChatRecord,
    session: Session | null
  ) {
    // tool calls that were waiting when the app closed are gone: their cards stay answerable
    const items = chat.items.map((it) => (it.kind === 'tool' && (it.status === 'running' || it.status === 'streaming') ? { ...it, status: 'interrupted' as const, callId: null } : it))
    this.view = createStore<ChatView>({ chat: { ...chat, items }, agent: 'off', model: null, error: null })
    this.ctx = { conceptIds: new Set(app.course.concepts.map((c) => c.id)), defaultConceptId: chat.goalConceptId ?? chat.scope[0] ?? null }
    this.cards = new SessionController(app, session ?? chatSession(chat), {
      onCardDone: (step, _card, resp) => this.cardDone(step, resp),
      onPlanConfirmed: (nodeState) => this.planConfirmed(nodeState),
      retry: () => this.retry()
    })
  }

  get chat(): ChatRecord {
    return this.view.get().chat
  }

  // ------------------------------------------------------------ persistence
  private patch(fn: (c: ChatRecord) => ChatRecord): void {
    this.view.set((v) => ({ ...v, chat: { ...fn(v.chat), updatedAt: nowIso() } }))
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.save(), 500)
  }

  async save(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    await Promise.all([this.app.backend.writeJson(`chats/${this.chat.id}`, this.chat), this.cards.save()])
    await this.app.touchChatIndex(this.chat)
  }

  private add(item: ChatItem): void {
    const pos = item.pos ?? this.cards.s.steps.length
    this.patch((c) => ({ ...c, items: [...c.items, { ...item, pos }] }))
  }

  private updateItem(id: string, fn: (it: ChatItem) => ChatItem): void {
    this.patch((c) => ({ ...c, items: c.items.map((it) => (it.id === id ? fn(it) : it)) }))
  }

  private setAgent(agent: ChatView['agent'], extra: Partial<ChatView> = {}): void {
    this.view.set((v) => ({ ...v, agent, ...extra }))
    const label = { starting: 'Starting the tutor…', thinking: 'The tutor is thinking…', writing: 'The tutor is writing…' }[agent as string] ?? null
    this.cards.setAgentStatus(label)
    if ('error' in extra) this.cards.setAgentError(extra.error ? { message: extra.error, kind: 'agent', canRetry: true, detail: extra.errorDetail ?? null } : null)
  }

  // ------------------------------------------------------------ parking (course switches)
  /** The learner switches to another course: keep the agent and its open calls, hold its tools until they come back. */
  async park(): Promise<void> {
    if (!this.parkedGate) {
      let open = (): void => {}
      const promise = new Promise<void>((r) => (open = r))
      this.parkedGate = { promise, open }
    }
    await this.cards.pause()
    await this.save()
  }

  /** The learner is back in this course: held tool calls run now. */
  unpark(): void {
    const g = this.parkedGate
    this.parkedGate = null
    g?.open()
  }

  get parked(): boolean {
    return !!this.parkedGate
  }

  private async whenActive(): Promise<void> {
    while (this.parkedGate) await this.parkedGate.promise
  }

  // ------------------------------------------------------------ agent lifecycle
  private async ensureAgent(): Promise<boolean> {
    if (this.running) return true
    // the system prompt describes the open course
    await this.whenActive()
    if (this.running) return true
    this.setAgent('starting', { error: null })
    const c = this.chat
    const cheatsheet = cheatsheetPrompt(this.app.cheatsheet.get())
    const breaks = breaksPrompt(this.app.study.settings)
    const runCode = !!this.app.backend.codeRun && this.app.settings?.get().learning.runCode !== false
    const env = runCode ? await codeEnvOnce(this.app.backend) : null
    const canRun = !!env?.toolchains.some((t) => t.available)
    const system = buildAgentSystemPrompt(
      this.app.course,
      this.app.graph,
      this.app.state.get().learner,
      { mode: c.mode, goalConceptId: c.goalConceptId, scope: c.scope, queue: this.cards.s.queue, examPrep: prepSummary(this.app.exam.get(), this.app.materials.get(), new Date()), cheatsheet, breaks, code: canRun ? codeEnvLine(env) : null },
      new Date()
    )
    const r = await this.app.backend.agentStart(
      { chatId: c.id, system, tools: agentTools({ cheatsheet: !!cheatsheet, breaks: !!breaks, runCode: canRun }), resume: c.cliStarted ? c.cliSessionId : null, sessionId: c.cliSessionId },
      (e) => this.onEvent(e)
    )
    if (!r.ok) {
      this.setAgent('off', { error: r.error ?? 'The tutor could not start.', errorDetail: r.errorDetail ?? null })
      return false
    }
    this.running = true
    this.run = uid('r')
    if (!c.cliStarted) this.patch((x) => ({ ...x, cliStarted: true }))
    return true
  }

  /**
   * The learner writes in the chat. Mid-session this pauses the card they are on and opens a side lesson (the tutor
   * teaches the question with its full toolset, its cards show at once) until they press Resume. A card the agent is
   * waiting on gets the message as its result.
   */
  async send(text: string): Promise<void> {
    const t = text.trim()
    if (!t) return
    this.app.study.tutorActivity()
    this.add({ id: uid('m_'), kind: 'user', text: t, at: nowIso() })
    const waiting = this.chat.items.find((it): it is ToolItem => it.kind === 'tool' && it.status === 'running' && (CARD_TOOLS.has(it.name) || it.name === 'show_plan') && !!it.callId)
    if (waiting?.name === 'show_plan' && this.running) {
      this.planWaiter = null
      this.updateItem(waiting.id, (it) => ({ ...(it as ToolItem), status: 'interrupted' }))
      await this.reply(waiting, { text: `The learner has not confirmed the plan yet (it stays on screen). The learner wrote instead: "${t}"` })
      return
    }
    const s = this.cards.s
    const inDetour = !!s.detour
    const open = this.cards.openCard()
    // a question while a card is open (or while the tutor writes the next one) opens a side lesson
    const opens = !inDetour && (!!open || (this.busy() && s.type !== 'chat'))
    let what = `The learner wrote: "${t}"`
    if (opens || inDetour) {
      const paused = this.cards.startDetour(t)
      const gist = paused ? cardGist(s.steps[paused.step]?.step.cards[paused.card]) : ''
      what = opens
        ? `The learner paused ${paused ? `the card "${gist}"` : 'the session'} to ask you: "${t}". This opens a side lesson (see "Side lessons"): teach it properly now. ${paused ? 'The paused card waits; do not show it again yourself. The learner goes back to it with Resume when satisfied, and you are told what they did.' : 'When the learner presses Resume, you are told to continue where you left off.'}`
        : `In the side lesson, the learner wrote: "${t}". Keep teaching (see "Side lessons").`
    }
    if (waiting && this.running) {
      this.updateItem(waiting.id, (it) => ({ ...(it as ToolItem), status: 'interrupted' }))
      if (waiting.step !== null) this.cards.setAside(waiting.step)
      if (opens || inDetour) {
        await this.reply(waiting, { text: `The learner did not ${waiting.name === 'ask' ? 'answer' : 'finish'} this card. ${what} They never see your thinking: your answer goes in cards and your reply text.` })
        return
      }
      const card = waiting.name === 'ask' ? ' It stays answerable until your next card, which takes its place: ask it again later if it still matters (you are told if they answer it meanwhile).' : ''
      await this.reply(waiting, { text: `The learner did not answer this card yet. The learner wrote instead: "${t}". Answer them first, in your reply text or the reply field of your next card (they never see your thinking).${card}` })
      return
    }
    await this.notify(what)
  }

  /** The side lesson is open (the Resume bar shows). */
  get detour(): Session['detour'] {
    return this.cards.s.detour ?? null
  }

  /** The learner closes the side lesson: the paused card comes back at the end of the conversation. */
  async resume(): Promise<void> {
    const d = this.cards.s.detour
    if (!d) return
    // a side-lesson card the tutor still waits on is done with
    const open = this.chat.items.find((it): it is ToolItem => it.kind === 'tool' && it.status === 'running' && CARD_TOOLS.has(it.name) && !!it.callId)
    const step = this.cards.resumeDetour()
    const gist = d.step !== null ? cardGist(this.cards.s.steps[d.step]?.step.cards[d.card]) : ''
    const text =
      step !== null
        ? `[The learner closed the side lesson and went back to the paused card "${gist}" (it is shown again). Do not show a new card now: end your turn. You get their answer to it as a message.]`
        : `[The learner closed the side lesson. Continue the session where you left off${d.step !== null ? ' (they had already answered the paused card)' : ''}.]`
    if (open && this.running) {
      this.updateItem(open.id, (it) => ({ ...(it as ToolItem), status: 'interrupted' }))
      if (open.step !== null) this.cards.setAside(open.step)
      await this.reply(open, { text: `Not finished: ${text}` })
      return
    }
    // the tutor hears of the paused card when the learner answers it; nothing to say before that unless it is mid-turn
    if (step === null || this.busy()) await this.notify(text)
  }

  /** The agent is in the middle of a turn: a message now would only reach it when the turn ends. */
  private busy(): boolean {
    const a = this.view.get().agent
    return this.running && a !== 'idle' && a !== 'off'
  }

  /** Tell the agent something: now if it is idle, else with its next card (see notes). */
  private async notify(text: string): Promise<void> {
    if (this.busy()) this.notes.push(text)
    else await this.message(text)
  }

  private takeNotes(): string {
    const t = this.notes.join('\n')
    this.notes = []
    return t
  }

  /** Kick off the agent for a fresh chat. */
  async begin(opening: string): Promise<void> {
    await this.message(opening)
  }

  private async message(text: string): Promise<void> {
    if (this.notes.length) text = `${this.takeNotes()}\n${text}`
    if (!(await this.ensureAgent())) return
    this.setAgent('thinking')
    const ok = await this.app.backend.agentSend(this.chat.id, text)
    if (!ok) {
      this.running = false
      if (await this.ensureAgent()) await this.app.backend.agentSend(this.chat.id, text)
    }
  }

  /** The agent is running and waits for nothing: a note can go to it as a message now. */
  idleForNote(): boolean {
    return this.running && !this.hasWaiting() && (this.view.get().agent === 'idle' || this.view.get().agent === 'waiting')
  }

  /** A note from the app (back from a break) as a message to the agent. */
  async note(text: string): Promise<void> {
    await this.message(text)
  }

  async stop(): Promise<void> {
    this.running = false
    await this.app.backend.agentStop(this.chat.id).catch(() => {})
    this.setAgent('off')
    await this.save()
  }

  async retry(): Promise<void> {
    this.setAgent('off', { error: null })
    await this.message('Please continue where we left off.')
  }

  // ------------------------------------------------------------ events
  private onEvent(e: AgentEvent): void {
    switch (e.type) {
      case 'status':
        if (e.status === 'ready') this.view.set((v) => ({ ...v, model: e.model ?? v.model }))
        else if (e.status === 'idle') {
          this.setAgent(this.hasWaiting() ? 'waiting' : 'idle')
          // what the learner wrote while the tutor finished its last words goes now
          if (this.notes.length && !this.hasWaiting()) void this.message(this.takeNotes())
        }
        else if (e.status === 'thinking' || e.status === 'writing') this.setAgent(e.status)
        else this.setAgent('starting')
        return
      case 'text': {
        const id = `a_${this.run}_${e.blockId}`
        const exists = this.chat.items.some((it) => it.id === id)
        if (!exists) this.add({ id, kind: 'assistant', text: e.delta, at: nowIso() })
        else this.updateItem(id, (it) => ({ ...(it as Extract<ChatItem, { kind: 'assistant' }>), text: (it as { text: string }).text + e.delta }))
        return
      }
      case 'tool_input': {
        const existing = this.chat.items.find((it): it is ToolItem => it.kind === 'tool' && it.toolUseId === e.toolUseId)
        if (!existing && CARD_TOOLS.has(e.name)) this.cards.setAgentStatus(e.name === 'ask' ? 'Writing a question…' : 'Writing the next card…')
        if (existing) this.updateItem(existing.id, (it) => ({ ...(it as ToolItem), json: e.json }))
        else
          this.add({ id: uid('tl_'), kind: 'tool', name: e.name, toolUseId: e.toolUseId, callId: null, json: e.json, args: null, status: 'streaming', step: null, result: null, at: nowIso() })
        return
      }
      case 'tool_call':
        void this.runTool(e.callId, e.name, e.args)
        return
      case 'tool_cancel': {
        const it = this.chat.items.find((x): x is ToolItem => x.kind === 'tool' && x.callId === e.callId)
        if (it && it.status === 'running') this.updateItem(it.id, (x) => ({ ...(x as ToolItem), status: 'interrupted' }))
        return
      }
      case 'turn_end':
        if (e.costUsd) this.patch((c) => ({ ...c, costUsd: c.costUsd + (e.costUsd ?? 0) }))
        if (!e.ok) this.add({ id: uid('n_'), kind: 'note', tone: 'error', text: e.error || 'The tutor stopped with an error.', at: nowIso(), ...(e.errorDetail ? { detail: e.errorDetail } : {}) })
        this.setAgent(this.hasWaiting() ? 'waiting' : 'idle')
        if (this.notes.length) void this.message(this.takeNotes())
        return
      case 'exit':
        this.running = false
        for (const it of this.chat.items) if (it.kind === 'tool' && it.status === 'running') this.updateItem(it.id, (x) => ({ ...(x as ToolItem), status: 'interrupted', callId: null }))
        this.setAgent('off', e.error ? { error: e.error, errorDetail: e.errorDetail ?? null } : {})
        return
    }
  }

  private hasWaiting(): boolean {
    return this.chat.items.some((it) => it.kind === 'tool' && it.status === 'running')
  }

  private async reply(item: ToolItem, result: AgentToolResult): Promise<void> {
    if (!item.callId) return
    this.updateItem(item.id, (it) => ({ ...(it as ToolItem), result: truncate(result.text, 2000), status: (it as ToolItem).status === 'interrupted' ? 'interrupted' : result.isError ? 'error' : 'done' }))
    await this.app.backend.agentToolResult(this.chat.id, item.callId, result)
    if (!this.hasWaiting() && this.view.get().agent === 'waiting') this.setAgent('thinking')
  }

  private async runTool(callId: string, name: string, args: Record<string, unknown>): Promise<void> {
    // tools read and write the open course: a call made while the learner is in another course waits for them
    await this.whenActive()
    // the call follows its streamed input: attach it to that item
    let item = [...this.chat.items].reverse().find((it): it is ToolItem => it.kind === 'tool' && it.name === name && !it.callId && it.status === 'streaming')
    if (item) this.updateItem(item.id, (it) => ({ ...(it as ToolItem), callId, args, status: 'running' }))
    else this.add({ id: uid('tl_'), kind: 'tool', name, toolUseId: null, callId, json: JSON.stringify(args), args, status: 'running', step: null, result: null, at: nowIso() })
    item = this.chat.items.find((it): it is ToolItem => it.kind === 'tool' && it.callId === callId)!
    const shows = CARD_TOOLS.has(name) || name === 'show_plan'
    if (shows && this.notes.length) {
      // the learner wrote while this card was being written: answer them before the lesson goes on
      const what = name === 'show_plan' ? 'plan' : 'card'
      await this.reply(item, { text: `This ${what} was not shown, because the learner wrote to you while you prepared it:\n${this.takeNotes()}\nAnswer them now, in your reply text or the reply field of the card you show next (they never see your thinking), then show the ${what} again if it still fits.` })
      return
    }
    if (shows) this.setAgent('waiting')
    let result: AgentToolResult
    try {
      result = await this.execute(item, name, args)
    } catch (e) {
      result = { text: `Tool error: ${String((e as Error)?.message ?? e)}`, isError: true }
    }
    const now = this.chat.items.find((it): it is ToolItem => it.kind === 'tool' && it.id === item!.id)
    if (shows && now && now.status !== 'interrupted' && this.notes.length) result = { ...result, text: `${result.text}\nMeanwhile: ${this.takeNotes()}` }
    if (now && now.status !== 'interrupted') await this.reply(now, result)
  }

  private async execute(item: ToolItem, name: string, args: Record<string, unknown>): Promise<AgentToolResult> {
    switch (name) {
      case 'explain':
      case 'ask': {
        const kind = name === 'explain' ? 'explain' : ASK_KINDS.has(String(args.kind)) ? String(args.kind) : 'check'
        const card = normalizeCard({ ...args, kind, interaction: name === 'explain' ? null : args.interaction }, this.ctx)
        if (!card) return { text: 'The card was empty or invalid: it needs blocks (explain) or an interaction (ask).', isError: true }
        // demo mode: "demo:<id>" widget blocks become the ready-made widgets
        card.blocks = expandDemoWidgets(card.blocks)
        if (name === 'ask' && card.interaction?.type === 'continue') return { text: 'ask needs a real interaction (mcq, numeric, free, order, fill or proof). Use explain for content.', isError: true }
        // a give-away MCQ goes back once; a second try is shown as it is, so the lesson never stalls on this
        const giveaway = card.interaction && !this.giveawayReturned ? mcqGiveaway(card.interaction) : null
        if (giveaway) {
          this.giveawayReturned = true
          return { text: giveaway, isError: true }
        }
        this.giveawayReturned = false
        this.followPhase(card)
        // the tutor's answer to what the learner wrote goes above the card, as one of its notes
        if (typeof args.reply === 'string' && args.reply.trim()) this.add({ id: uid('a_'), kind: 'assistant', text: args.reply.trim(), at: nowIso() })
        const { target, item: itemIndex } = this.target(args.item)
        const step = this.cards.pushStep([card], card.nodeId, target, itemIndex !== null ? { item: itemIndex } : {})
        this.updateItem(item.id, (it) => ({ ...(it as ToolItem), step }))
        const widgetErrors: string[] = []
        const onWidgetError = (e: Event): void => {
          const d = (e as CustomEvent<WidgetErrorDetail>).detail
          if (d && widgetErrors.length < 3) widgetErrors.push(`${d.title ? `"${d.title}": ` : ''}${d.message}`)
        }
        const watch = card.blocks.some((b) => b.type === 'widget') && typeof window !== 'undefined'
        if (watch) window.addEventListener(WIDGET_ERROR_EVENT, onWidgetError)
        const runs: CodeRunDetail[] = []
        let runCount = 0
        const onRun = (e: Event): void => {
          const d = (e as CustomEvent<CodeRunDetail>).detail
          if (!d) return
          runCount++
          runs.push(d)
          if (runs.length > 2) runs.shift()
        }
        const watchRuns = card.blocks.some((b) => b.type === 'run') && typeof window !== 'undefined'
        if (watchRuns) window.addEventListener(CODE_RUN_EVENT, onRun)
        const resp = await new Promise<CardResponse>((resolve) => this.waiters.set(step, resolve)).finally(() => {
          if (watch) window.removeEventListener(WIDGET_ERROR_EVENT, onWidgetError)
          if (watchRuns) window.removeEventListener(CODE_RUN_EVENT, onRun)
        })
        const notes = [describeForAgent(card, resp)]
        // two misses in a row: more questions will not fix it, the concept needs teaching again
        const tested = target?.conceptId ?? (name === 'ask' && card.kind !== 'probe' && card.kind !== 'predict' ? card.interaction?.conceptIds[0] : null)
        if (tested && resp.score !== null && needsReteach(this.app.state.get().learner.concepts[tested]))
          notes.push(
            `${this.app.graph.title(tested)} has now been missed twice in a row: it needs another teaching round. Before the next item, reteach it here as a short branch: predict, explain (another representation than before), check. Then continue. Until a check or item on it passes, the learner's plan also schedules it as Relearn.`
          )
        if (watchRuns) notes.push(runsNote(runCount, runs))
        if (widgetErrors.length) notes.push(`The widget on this card failed in the learner's view (${widgetErrors.join('; ')}). Fix the code if you show it again.`)
        const study = this.app.study.agentNote()
        if (study) notes.push(study)
        return { text: notes.join('\n') }
      }
      case 'show_plan': {
        const p = normalizePlan(args, this.ctx)
        if (!p || !p.nodes.length) return { text: 'The plan needs nodes.', isError: true }
        const plan = sanitizePlan(p)
        const confirmed = new Promise<Record<string, PlanNodeState>>((resolve) => (this.planWaiter = resolve))
        this.cards.showPlan(plan)
        const st = await confirmed
        const known = plan.nodes.filter((n) => st[n.id] === 'known')
        const teach = plan.nodes.filter((n) => st[n.id] !== 'known')
        return {
          text: `The learner reviewed the plan. Already known (skip, use as anchors): ${known.map((n) => `${n.id} "${n.title}"`).join(', ') || 'none'}. To teach, in order: ${teach.map((n) => `${n.id} "${n.title}"`).join(', ') || 'none'}.`
        }
      }
      case 'update_plan': {
        const ps = this.cards.s.plan
        const id = String(args.nodeId ?? '')
        if (!ps || !ps.plan.nodes.some((n) => n.id === id)) return { text: `No plan node "${id}". Call show_plan first.`, isError: true }
        const st = String(args.status)
        this.cards.setNodeState(id, st === 'current' ? 'active' : st === 'done' ? 'done' : st === 'shaky' ? 'shaky' : 'pending')
        return { text: 'ok' }
      }
      case 'read_script':
        return this.readScript(args)
      case 'platform_page': {
        const page = await this.app.backend.capturePage().catch(() => null)
        if (!page) return { text: 'No platform page is open. Ask the learner to open the task in the app: Exam prep → the task → "Open in app" (they sign in there once).' }
        return { text: captureForTutor(page) }
      }
      case 'course':
        return this.course(args)
      case 'learner':
        return this.learner(args)
      case 'update_learner': {
        const u = normalizeModelUpdate(args, this.ctx)
        if (!u) return { text: 'Nothing to update.', isError: true }
        // demo mode: the demo's notes stay out of the learner model
        if (!isDemoId(this.chat.id)) this.app.applyModelUpdate(u)
        return { text: `Recorded ${u.notes.length} note(s), ${u.misconceptions.length} misconception(s), ${u.profile.length} profile line(s).` }
      }
      case 'suggest_cheatsheet': {
        if (isDemoId(this.chat.id)) return { text: 'Cheat sheet suggestions are off in this session. Do not suggest entries.', isError: true }
        const sheet = this.app.cheatsheet.get()
        if (sheet.rules.allowed !== 'yes') return { text: 'The exam does not allow a cheat sheet (the learner changed it). Do not suggest entries.', isError: true }
        const input = (Array.isArray(args.suggestions) ? args.suggestions : []) as SuggestInput[]
        const o = addSuggestions(sheet, input, new Set(this.app.course.concepts.map((x) => x.id)), new Date(), { learnerAsked: args.learnerAsked === true })
        if (!o.added.length && !o.restored.length && !o.skipped.length) return { text: 'No entries: each suggestion needs a text.', isError: true }
        await this.app.setCheatsheet(o.sheet)
        // the card in the stream shows these entries (by id), so the learner decides there
        this.updateItem(item.id, (it) => ({ ...(it as ToolItem), args: { ...args, itemIds: [...o.restored, ...o.added].map((x) => x.id) } }))
        return { text: suggestResultText(o, o.sheet) }
      }
      case BREAK_TOOL_NAME: {
        const set = this.app.study.settings
        if (!set.enabled) return { text: 'Break suggestions are off (the learner turned them off). Do not suggest breaks.', isError: true }
        const st = this.app.study.status()
        if (st.current) return { text: 'The learner is on a break right now.' }
        const kind = args.kind === 'long' || args.kind === 'short' ? args.kind : st.kind
        const asked = Number(args.minutes)
        const minutes = Number.isFinite(asked) && asked > 0 ? Math.min(45, Math.max(3, Math.round(asked))) : kind === 'long' ? set.longMin : set.shortMin
        const idea = BREAK_IDEAS.some((x) => x.id === args.idea) ? String(args.idea) : null
        this.updateItem(item.id, (it) => ({ ...(it as ToolItem), args: { ...args, kind, minutes, idea } }))
        this.app.study.noteSuggested()
        return { text: `The break card is shown (${minutes} minutes). End your turn now without a new card; the app tells you when the learner is back or skipped it.` }
      }
      case 'run_code': {
        if (!this.app.backend.codeRun) return { text: 'Running code is not available here.', isError: true }
        if (this.app.settings.get().learning.runCode === false) return { text: 'The learner turned running code off. Do not use run blocks or run_code.', isError: true }
        const language = runLanguage(args.language)
        if (!language) return { text: 'language must be python, c, cpp or asm.', isError: true }
        const r = await this.app.backend.codeRun(
          {
            runId: uid('tool_'),
            language,
            source: String(args.source ?? ''),
            stdin: typeof args.stdin === 'string' ? args.stdin : null,
            harness: typeof args.harness === 'string' ? args.harness : null,
            flags: Array.isArray(args.flags) ? args.flags.map(String) : null,
            emitAsm: args.emitAsm === true,
            target: args.linux === true ? 'linux' : null,
            timeoutSec: Number(args.timeoutSec) || null
          },
          () => {}
        )
        return { text: describeRun(r, 6000), isError: r.stage === 'unavailable' }
      }
      case 'finish': {
        const takeaways = (Array.isArray(args.takeaways) ? args.takeaways : []).map(String).filter(Boolean)
        const pages = (Array.isArray(args.pages) ? args.pages : []).map(Number).filter((n) => Number.isFinite(n) && n > 0)
        const blocks = [
          { type: 'text', md: takeaways.map((t) => `- ${t}`).join('\n') },
          ...pages.slice(0, 3).map((page) => ({ type: 'script', page, label: null, md: 'Reread' }))
        ]
        const card = normalizeCard({ kind: 'summary', title: 'Takeaways', blocks }, this.ctx)
        if (card) {
          const step = this.cards.pushStep([card])
          this.updateItem(item.id, (it) => ({ ...(it as ToolItem), step }))
        }
        this.patch((c) => ({ ...c, finished: true }))
        this.cards.setPhase('wrap')
        await this.cards.finish()
        return { text: 'Summary shown and the session recorded. The learner can keep chatting.' }
      }
      default:
        return { text: `Unknown tool ${name}`, isError: true }
    }
  }

  /** The header's phase follows what the agent does: probing, teaching a node, wrapping up. */
  private followPhase(card: Card): void {
    const s = this.cards.s
    if (s.type !== 'learn') return
    if (card.kind === 'probe' && !s.plan) this.cards.setPhase('probe')
    else if (card.kind === 'reflect' || card.kind === 'summary') this.cards.setPhase('wrap')
    else if (card.nodeId && s.plan?.plan.nodes.some((n) => n.id === card.nodeId) && s.plan.nodeState[card.nodeId] !== 'active' && s.plan.nodeState[card.nodeId] !== 'done')
      this.cards.setNodeState(card.nodeId, 'active')
    else if (s.plan && s.phase !== 'teach' && s.phase !== 'wrap' && card.kind !== 'probe') this.cards.setPhase('teach')
  }

  /** Practice and review items come from the app's queue (spacing, levels); the agent names the item. */
  private target(item: unknown): { target: PracticeTarget | null; item: number | null } {
    const q = this.cards.s.queue
    const n = Number(item)
    if (!q.length || !Number.isInteger(n) || n < 1 || n > q.length) return { target: null, item: null }
    return { target: q[n - 1], item: n - 1 }
  }

  private planConfirmed(nodeState: Record<string, PlanNodeState>): void {
    const w = this.planWaiter
    this.planWaiter = null
    if (w) return w(nodeState)
    // the plan tool call is gone (the learner wrote meanwhile, or the app restarted)
    const nodes = this.cards.s.plan?.plan.nodes ?? []
    void this.notify(
      `[The learner confirmed the plan. Already known: ${nodes.filter((n) => nodeState[n.id] === 'known').map((n) => n.id).join(', ') || 'none'}. To teach: ${nodes.filter((n) => nodeState[n.id] !== 'known').map((n) => n.id).join(', ') || 'none'}.]`
    )
  }

  private cardDone(step: number, resp: CardResponse): void {
    // a paused card shown again after a side lesson answers for the tool call of the original
    const rec = this.cards.s.steps[step]
    const resumed = rec?.resumeOf !== undefined
    const orig = rec?.resumeOf ?? step
    const item = this.chat.items.find((it): it is ToolItem => it.kind === 'tool' && it.step === orig)
    const w = this.waiters.get(orig)
    if (w) {
      this.waiters.delete(orig)
      w(resp)
      // the tool call already got the learner's message as its result: this answer goes on its own below
      if (item?.status !== 'interrupted') return
    }
    // a card whose tool call is gone (the learner wrote instead, or the app restarted)
    const card = rec?.step.cards[0]
    if (!card) return
    const gist = truncate(card.interaction?.prompt ?? card.title ?? '', 120)
    if (card.interaction?.type === 'continue' || !card.interaction) {
      if (resumed) void this.notify(`[After the side lesson the learner went back to the paused card "${gist}" and read it. Continue the session.]`)
      return
    }
    if (!item && !resumed) return
    if (item) this.updateItem(item.id, (it) => ({ ...(it as ToolItem), result: describeForAgent(card, resp) }))
    void this.notify(
      resumed
        ? `[After the side lesson the learner went back to the paused card "${gist}" and answered it: ${describeForAgent(card, resp)}] Continue the session.`
        : `[The learner went back and answered the earlier card "${gist}": ${describeForAgent(card, resp)}]`
    )
  }

  // ------------------------------------------------------------ look-ups
  private readScript(args: Record<string, unknown>): AgentToolResult {
    const sc = this.app.script
    if (!sc.ready) return { text: 'No course materials are loaded in the app (the learner can add them on the Materials page). Use the page references from the course concepts instead.' }
    const pages = Array.isArray(args.pages) ? args.pages.map(Number).filter((n) => Number.isFinite(n)) : []
    if (pages.length) {
      const a = Math.max(1, Math.round(pages[0]))
      const b = Math.max(a, Math.min(a + 3, Math.round(pages[1] ?? pages[0])))
      const got = sc.range([a, b], 4)
      if (!got.length) return { text: `No text on pages ${a}-${b}.` }
      return { text: got.map((p) => `${pageHeader(p)}\n${p.text.trim()}`).join('\n\n') }
    }
    const q = typeof args.query === 'string' ? args.query : ''
    if (!q.trim()) return { text: 'Give pages or a query.', isError: true }
    const hits = sc.search(q, 12)
    if (!hits.length) return { text: `No matches for "${q}".` }
    return { text: hits.map((h) => `page ${h.page} (${h.title}): ${h.snippet}`).join('\n') }
  }

  private course(args: Record<string, unknown>): AgentToolResult {
    const g = this.app.graph
    const ids = Array.isArray(args.conceptIds) ? args.conceptIds.map(String).filter((id) => g.get(id)) : []
    if (ids.length) {
      return {
        text: ids
          .slice(0, 12)
          .map((id) => {
            const c = g.get(id)!
            return [
              `${c.id}: ${c.title} (${c.de}), chapter ${c.chapter}, ${c.tier}`,
              `  summary: ${c.summary}`,
              `  why: ${c.why}`,
              `  requires: ${c.requires.map((r) => `${r} (${g.title(r)})`).join(', ') || 'nothing'}`,
              `  enables: ${g.descendants(id, 1).map((r) => `${r} (${g.title(r)})`).join(', ') || 'nothing'}`,
              `  script: ${c.refs.join(', ') || 'no labels'}${conceptPlaces(c) ? `, ${conceptPlaces(c)}` : ''}`,
              c.demos.length ? `  demos: ${c.demos.join(', ')}` : ''
            ]
              .filter(Boolean)
              .join('\n')
          })
          .join('\n\n')
      }
    }
    const q = String(args.query ?? '').toLowerCase().trim()
    const list = this.app.course.concepts.filter((c) => !q || `${c.id} ${c.title} ${c.de} ${c.summary}`.toLowerCase().includes(q))
    if (!list.length) return { text: `No concept matches "${q}".` }
    return { text: list.slice(0, 40).map((c) => `${c.id}: ${c.title} (${c.de}) [ch. ${c.chapter}]`).join('\n') }
  }

  private learner(args: Record<string, unknown>): AgentToolResult {
    const g = this.app.graph
    const learner = this.app.state.get().learner
    const now = new Date()
    const due = dueConcepts(learner, now).filter((id) => g.get(id))
    let ids = Array.isArray(args.conceptIds) ? args.conceptIds.map(String).filter((id) => g.get(id)) : []
    if (!ids.length) ids = [...new Set([...Object.keys(learner.concepts).filter((id) => getConcept(learner, id).evidence.length), ...due])].filter((id) => g.get(id))
    const lines = ids.slice(0, 40).map((id) => conceptModelLine(g, learner.concepts[id], id, now))
    const out = [lines.length ? lines.join('\n') : 'No evidence about any concept yet: this learner is new to the app.']
    out.push('', due.length ? `Due for spaced review now: ${due.slice(0, 15).map((id) => `${id} (${g.title(id)})`).join(', ')}` : 'Nothing is due for review.')
    if (learner.profile.length) out.push('', 'Profile:', ...learner.profile.slice(-12).map((p) => `- ${p.text}`))
    return { text: out.join('\n') }
  }

  /** A streamed, not yet called card tool: the parsed partial input, for an early preview. */
  static preview(item: ToolItem): Record<string, unknown> | null {
    if (item.args) return item.args
    const p = parsePartialJson(item.json)
    return p.value && typeof p.value === 'object' ? (p.value as Record<string, unknown>) : null
  }
}


let codeEnvCache: Promise<CodeEnv | null> | null = null
/** The languages this computer runs, found once per app start (a few seconds the first time); null when unknown. */
function codeEnvOnce(backend: AppController['backend']): Promise<CodeEnv | null> {
  if (!backend.codeEnv) return Promise.resolve(null)
  codeEnvCache ??= backend.codeEnv().catch(() => null)
  const found = codeEnvCache
  // never hold the tutor back for long: start without code runs if the search is slow
  return Promise.race([found, new Promise<null>((r) => setTimeout(() => r(null), 12000))]).then((e) => {
    if (!e) codeEnvCache = null
    return e
  })
}
