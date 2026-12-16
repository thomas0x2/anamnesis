// A scripted stand-in for the tutor agent: same events and tool calls as the Claude Code agent,
// with the demo tutor's generic content. Used by the in-browser demo, the dev server's fake mode and tests.
import type { AgentEvent, AgentStartRequest, AgentToolResult } from './agentTypes'
import { planStep, practiceStep, probeStep, teachStep, wrapStep, type Meta } from './fakeTutor'

type Emit = (e: AgentEvent) => void
interface FakeCard {
  kind: string
  title?: string | null
  nodeId?: string | null
  blocks: unknown[]
  interaction?: { type: string } | null
  speech?: string | null
}
interface Run {
  emit: Emit
  pending: Map<string, (r: AgentToolResult) => void>
  queue: string[]
  busy: boolean
  stopped: boolean
  started: boolean
  mode: string
  goal: string | null
  /** practice/review: how many items the app listed */
  items: number
  /** the exam allows a cheat sheet: the app offered suggest_cheatsheet */
  cheat: boolean
  /** break suggestions are on: the app offered suggest_break */
  breaks: boolean
}

const ASK = new Set(['probe', 'predict', 'check', 'practice', 'review', 'reflect'])

export class FakeAgentHost {
  private runs = new Map<string, Run>()
  private n = 0
  constructor(private delayMs = 120) {}

  async start(req: AgentStartRequest, emit: Emit): Promise<{ ok: boolean }> {
    this.stop(req.chatId)
    const mode = /Mode: (\w+)/.exec(req.system)?.[1]?.toLowerCase() ?? 'open'
    const goal = /\(id ([\w-]+)\)/.exec(req.system)?.[1] ?? null
    const items = (/Items \(number[^\n]*\n((?:\d+\. [^\n]*\n?)*)/.exec(req.system)?.[1] ?? '').split('\n').filter(Boolean).length
    this.runs.set(req.chatId, { emit, pending: new Map(), queue: [], busy: false, stopped: false, started: !!req.resume, mode, goal, items, cheat: req.tools.some((t) => t.name === 'suggest_cheatsheet'), breaks: req.tools.some((t) => t.name === 'suggest_break') })
    emit({ chatId: req.chatId, type: 'status', status: 'ready', model: 'demo' })
    return { ok: true }
  }

  send(chatId: string, text: string): boolean {
    const run = this.runs.get(chatId)
    if (!run) return false
    if (run.busy) run.queue.push(text)
    else void this.turn(chatId, run, text)
    return true
  }

  toolResult(chatId: string, callId: string, result: AgentToolResult): boolean {
    const p = this.runs.get(chatId)?.pending
    const fn = p?.get(callId)
    if (!fn) return false
    p!.delete(callId)
    fn(result)
    return true
  }

  stop(chatId: string): void {
    const run = this.runs.get(chatId)
    if (!run) return
    run.stopped = true
    this.runs.delete(chatId)
    for (const [id, fn] of run.pending) {
      run.emit({ chatId, type: 'tool_cancel', callId: id })
      fn({ text: 'cancelled', isError: true })
    }
    run.emit({ chatId, type: 'exit' })
  }

  private sleep(ms = this.delayMs): Promise<void> {
    return new Promise((r) => setTimeout(r, ms))
  }

  private async say(chatId: string, run: Run, text: string): Promise<void> {
    const blockId = `fb${++this.n}`
    run.emit({ chatId, type: 'status', status: 'writing' })
    for (const part of text.match(/.{1,24}(\s|$)/g) ?? [text]) {
      if (run.stopped) return
      run.emit({ chatId, type: 'text', blockId, delta: part })
      await this.sleep(this.delayMs / 6)
    }
  }

  private async tool(chatId: string, run: Run, name: string, args: Record<string, unknown>): Promise<AgentToolResult> {
    if (run.stopped) throw new Error('stopped')
    const toolUseId = `ftu${++this.n}`
    const json = JSON.stringify(args)
    run.emit({ chatId, type: 'tool_input', toolUseId, name, json: json.slice(0, Math.floor(json.length / 2)), done: false })
    await this.sleep()
    run.emit({ chatId, type: 'tool_input', toolUseId, name, json, done: true })
    const callId = `fcall${++this.n}`
    const result = new Promise<AgentToolResult>((resolve) => run.pending.set(callId, resolve))
    run.emit({ chatId, type: 'tool_call', callId, name, args })
    const r = await result
    if (run.stopped) throw new Error('stopped')
    return r
  }

  /** Show one card; if the learner wrote instead of answering, reply and continue. */
  private async card(chatId: string, run: Run, c: FakeCard, item: number | null = null): Promise<void> {
    const ask = ASK.has(c.kind) && c.interaction && c.interaction.type !== 'continue'
    const r = ask
      ? await this.tool(chatId, run, 'ask', { kind: c.kind, title: c.title ?? null, blocks: c.blocks, interaction: c.interaction, speech: c.speech ?? null, nodeId: c.nodeId ?? null, item })
      : await this.tool(chatId, run, 'explain', { title: c.title ?? null, blocks: c.blocks, speech: c.speech ?? null, nodeId: c.nodeId ?? null })
    // the learner paused this card to ask something: a side lesson, then wait until they resume and answer it
    const paused = /to ask you: "([\s\S]*?)"\. This opens a side lesson/.exec(r.text)?.[1]
    if (paused !== undefined) return this.sideLesson(chatId, run, paused)
    const wrote = /learner wrote(?: instead)?: "([\s\S]*?)"/i.exec(r.text)?.[1]
    if (wrote) await this.say(chatId, run, `Good question. Think about what stays the same for every $j$. *(demo tutor; you asked: ${wrote.slice(0, 80)})* `)
    // the learner wrote while the card was on its way: it was not shown, so show it again after the answer
    if (/^This card was not shown/.test(r.text)) await this.card(chatId, run, c, item)
  }

  /** A side lesson on the learner's question: a worked card, follow-ups, then wait until they resume the paused card. */
  private async sideLesson(chatId: string, run: Run, question: string): Promise<void> {
    await this.say(chatId, run, `Good question, let us go through it properly. *(demo tutor; you asked: ${question.slice(0, 80)})* `)
    const card = (n: number) => ({
      title: n ? 'One more angle' : 'The idea, step by step',
      blocks: [
        { type: 'text', md: 'Write the quantity twice, once with step $h$ and once with $h/2$:' },
        { type: 'equation', latex: 'A(h) = A + c\\,h^2 + O(h^4), \\qquad A(h/2) = A + \\tfrac{c}{4}\\,h^2 + O(h^4)' },
        { type: 'text', md: 'Combining them so that the $h^2$ terms cancel leaves the true value plus a smaller error. *(demo tutor)*' }
      ],
      speech: null,
      nodeId: null
    })
    let r = await this.tool(chatId, run, 'explain', card(0))
    let n = 0
    for (;;) {
      const more = /In the side lesson, the learner wrote: "([\s\S]*?)"/.exec(r.text)?.[1]
      if (more === undefined) break
      await this.say(chatId, run, `Here is that from another side. *(demo tutor; you asked: ${more.slice(0, 80)})* `)
      r = await this.tool(chatId, run, 'explain', card(++n))
    }
    if (!/closed the side lesson/.test(r.text)) await this.say(chatId, run, 'That is the core of it. Ask more, or press Resume to go back to your card. ')
    // like a real tutor, end the turn here; the app tells us when the learner resumed and answered
    run.emit({ chatId, type: 'status', status: 'idle' })
    for (;;) {
      const msg = await this.nextMessage(run)
      if (/^\[After the side lesson|^\[The learner closed the side lesson/.test(msg)) break
      const more = /In the side lesson, the learner wrote: "([\s\S]*?)"/.exec(msg)?.[1] ?? msg
      run.emit({ chatId, type: 'status', status: 'thinking' })
      await this.say(chatId, run, `Sure. *(demo tutor; you asked: ${more.slice(0, 80)})* `)
      run.emit({ chatId, type: 'status', status: 'idle' })
    }
    run.emit({ chatId, type: 'status', status: 'thinking' })
    await this.say(chatId, run, 'Welcome back, on we go. ')
  }

  /** The next message the app sends while this turn waits (it queues up because the turn is still running). */
  private async nextMessage(run: Run): Promise<string> {
    while (!run.queue.length) {
      if (run.stopped) throw new Error('stopped')
      await this.sleep(50)
    }
    return run.queue.shift() as string
  }

  private async turn(chatId: string, run: Run, text: string): Promise<void> {
    run.busy = true
    run.emit({ chatId, type: 'status', status: 'thinking' })
    await this.sleep()
    try {
      if (run.mode === 'assistant') await this.assistTurn(chatId, run, text)
      else if (!run.started) {
        run.started = true
        if (run.mode === 'open' && /\bproofs?\b/i.test(text)) await this.proofCard(chatId, run)
        else if (run.mode === 'open' && /\bassembly\b/i.test(text)) await this.codeFillCard(chatId, run)
        else if (run.mode === 'open' && /\b(run|code|program)\b/i.test(text)) await this.runCard(chatId, run)
        else await this.script(chatId, run)
      } else if (run.breaks && /\bbreak\b/i.test(text) && !text.startsWith('[')) {
        // the learner asks for a break: the break card, then the turn ends
        await this.tool(chatId, run, 'suggest_break', { minutes: 10, kind: 'short', reason: 'You asked for one, and a pause now helps the last idea settle.', idea: 'rest' })
      } else if (/\bproofs?\b/i.test(text) && !text.startsWith('[')) await this.proofCard(chatId, run)
      else if (/\bassembly\b/i.test(text) && !text.startsWith('[')) await this.codeFillCard(chatId, run)
      else if (/\b(run|code|program)\b/i.test(text) && !text.startsWith('[')) await this.runCard(chatId, run)
      else if (/^\[The learner is back/.test(text)) await this.say(chatId, run, 'Welcome back. Quick recall before we go on: what did the weights depend on? *(demo tutor)*')
      else if (text.startsWith('[')) await this.say(chatId, run, 'Alright, let us carry on. *(demo tutor)*')
      else await this.say(chatId, run, `Good question. Think about what stays the same for every $j$. *(demo tutor; you asked: ${text.slice(0, 80)})*`)
      run.emit({ chatId, type: 'turn_end', ok: true, costUsd: 0 })
    } catch {
      /* stopped */
    }
    run.busy = false
    run.emit({ chatId, type: 'status', status: 'idle' })
    const next = run.queue.shift()
    if (next !== undefined && !run.stopped) void this.turn(chatId, run, next)
  }

  /** The app-wide assistant (chat box): plain answers, and app tools for the requests it recognises. */
  private async assistTurn(chatId: string, run: Run, raw: string): Promise<void> {
    const text = raw.replace(/^\[[^\]\n]*\]\n?/, '').trim()
    const quoted = /["“'‘]([^"”'’]+)["”'’]/.exec(text)?.[1]
    if (/\bconcepts?\b/i.test(text) && /\b(list|which|all|give|show)\b/i.test(text) && !/\badd\b/i.test(text)) {
      const r = await this.tool(chatId, run, 'list_concepts', { query: quoted ?? null })
      const lines = r.text.split('\n')
      const items = lines.filter((l) => l.startsWith('- ')).slice(0, 8)
      await this.say(chatId, run, `${lines[0]}\n\n${items.join('\n')}${lines.length > items.length + 1 ? '\n\n…and more. Ask about a chapter to narrow it down.' : ''} *(demo tutor)*`)
    } else if (/\badd\b/i.test(text) && /\bconcept\b/i.test(text)) {
      const title = quoted ?? (/concept\s+(?:called\s+|named\s+)?(.+)$/i.exec(text)?.[1] ?? 'New concept').replace(/[.?!]$/, '')
      const r = await this.tool(chatId, run, 'add_concept', { title, summary: `${title}, added from the chat box. *(demo tutor)*`, why: null, chapter: null, requires: [] })
      await this.say(chatId, run, r.isError ? `That did not work: ${r.text}` : `${r.text} You find it on the course map. *(demo tutor)*`)
    } else if (/\bmap\b/i.test(text) && /\b(file|pdf|slides|sheet|notes|serie|notebook)\b/i.test(text)) {
      const file = quoted ?? /([\w.-]+\.(?:pdf|ipynb))/i.exec(text)?.[1] ?? text.split(/\s+/).pop() ?? ''
      const r = await this.tool(chatId, run, 'map_file', { file, again: null })
      await this.say(chatId, run, `${r.text} *(demo tutor)*`)
    } else if (/\b(continue|resume|go back to)\b/i.test(text) && /\b(session|lesson|chat)\b/i.test(text)) {
      const r = await this.tool(chatId, run, 'start_session', { mode: 'resume' })
      await this.say(chatId, run, `${r.text} *(demo tutor)*`)
    } else if (/\b(let'?s study|what('?s| is) next|next step)\b/i.test(text)) {
      const r = await this.tool(chatId, run, 'start_session', { mode: 'next' })
      await this.say(chatId, run, `${r.text} *(demo tutor)*`)
    } else if (/\b(teach me|learn)\b/i.test(text) && quoted) {
      const r = await this.tool(chatId, run, 'start_session', { mode: 'learn', concept: quoted })
      await this.say(chatId, run, `${r.text} *(demo tutor)*`)
    } else if (/\b(start|begin)\b.*\b(session|lesson|chat|review|practice)\b/i.test(text)) {
      const mode = /\breview\b/i.test(text) ? 'review' : /\bpractice\b/i.test(text) ? 'practice' : 'chat'
      const r = await this.tool(chatId, run, 'start_session', { mode, message: mode === 'chat' ? text : null, concepts: quoted ? [quoted] : [] })
      await this.say(chatId, run, `${r.text} *(demo tutor)*`)
    } else await this.say(chatId, run, `Good question. In short: think about what stays the same for every $j$. For a proper walk-through, ask me to start a session. *(demo tutor; you asked: ${text.slice(0, 80)})*`)
  }

  /** A proof card: arrange nothing, justify two steps, fill the decisive choice, write the last estimate. */
  private async proofCard(chatId: string, run: Run): Promise<void> {
    await this.say(chatId, run, 'Let us prove it together. You do the decisive parts. ')
    await this.card(chatId, run, { kind: 'practice', title: 'Sums of continuous functions', blocks: [], interaction: DEMO_PROOF })
    await this.say(chatId, run, 'That is the $\\varepsilon/2$ trick: split the budget between the two terms. *(demo tutor)*')
  }

  /** A code-completion fill card (as on exams): one assembly listing with the blanks on their lines. */
  private async codeFillCard(chatId: string, run: Run): Promise<void> {
    await this.card(chatId, run, {
      kind: 'practice',
      title: 'Jump to the middle',
      blocks: [],
      interaction: {
        type: 'fill',
        prompt: 'The C loop `while (x < 0) { count++; x++; }` keeps `x` in `%edi` and `count` in `%eax`. Fill in the three control-flow instructions in AT&T syntax.',
        template: 'Complete the jump-to-middle translation.\n\n```asm\n    movl $0, %eax\n    [[1]]\n.Lbody:\n    incl %eax\n    incl %edi\n.Ltest:\n    [[2]]\n    [[3]]\n    ret\n```',
        blanks: [
          { id: '1', accepted: ['jmp .Ltest'] },
          { id: '2', accepted: ['cmpl $0, %edi', 'cmp $0, %edi', 'testl %edi, %edi', 'test %edi, %edi'] },
          { id: '3', accepted: ['jl .Lbody', 'js .Lbody', 'jnge .Lbody'] }
        ],
        hints: ['Jump-to-middle enters the loop at the test, not at the body.', 'The loop runs while x < 0: compare x with 0, then jump back if it is less (signed).'],
        solution: '`jmp .Ltest` before the body; at `.Ltest`, `cmpl $0, %edi` sets the flags from $x - 0$ and `jl .Lbody` jumps back while $x < 0$ (signed).'
      } as FakeCard['interaction']
    })
    await this.say(chatId, run, 'Jump-to-middle tests once at the bottom, so each iteration costs one conditional jump. *(demo tutor)*')
  }

  /** A card with a run block: code the learner edits and runs on their computer. */
  private async runCard(chatId: string, run: Run): Promise<void> {
    // a run block the learner can edit and run (the app runs it on this computer)
    await this.tool(chatId, run, 'explain', {
      title: 'Rounding error, live',
      blocks: [
        { type: 'text', md: 'Predict first: does adding $0.1$ ten times give exactly $1$? Then run it, and change the step to $0.5$.' },
        {
          type: 'run',
          run: {
            language: 'python',
            title: 'Sum of tenths',
            caption: 'Run it, then try a step of 0.5 or 0.25.',
            source: 'step = 0.1\ns = 0.0\nfor i in range(10):\n    s += step\n    print(f"{i+1:2d}  {s:.17f}")\nprint("equal to 1?", s == 1.0)\n'
          }
        }
      ],
      speech: null
    })
  }

  private async script(chatId: string, run: Run): Promise<void> {
    const m: Meta = { conceptId: run.goal ?? undefined }
    if (run.mode === 'practice' || run.mode === 'review') {
      await this.say(chatId, run, 'A few items at your level. Answer in the cards; type below any time to ask me something. ')
      const n = Math.min(3, run.items || 3)
      for (let i = 0; i < n; i++) {
        const step = practiceStep({ ...m, itemIndex: i, level: 1 + i }, run.mode as 'practice' | 'review') as { cards: FakeCard[] }
        for (const c of step.cards) await this.card(chatId, run, c, run.items ? i + 1 : null)
      }
      await this.tool(chatId, run, 'finish', { takeaways: [`Practised ${n} items at rising levels.`], pages: null })
      await this.say(chatId, run, 'That was the set. Well done.')
      return
    }
    await this.say(chatId, run, "Let's first see what you already know. Answer what you can; \"I don't know\" is a fine answer. ")
    for (const c of (probeStep(m) as { cards: FakeCard[] }).cards) await this.card(chatId, run, c)
    const plan = planStep(m) as { plan: { goal: string; approach: string; nodes: { id: string; kind: string; title: string }[] } }
    await this.say(chatId, run, `Here is a plan: ${plan.plan.approach} Mark what you already know. `)
    const reviewed = await this.tool(chatId, run, 'show_plan', plan.plan)
    // teach what the learner left to be taught (as listed in the tool result)
    const teach = /To teach, in order: (.*)\.$/.exec(reviewed.text)?.[1] ?? ''
    const nodes = plan.plan.nodes.filter((n) => n.kind !== 'known' && (!teach || teach.includes(n.id)))
    for (const node of nodes) {
      await this.tool(chatId, run, 'update_plan', { nodeId: node.id, status: 'current' })
      for (const c of (teachStep({ ...m, nodeId: node.id, nodeTitle: node.title }) as { cards: FakeCard[] }).cards) await this.card(chatId, run, c)
      await this.tool(chatId, run, 'update_plan', { nodeId: node.id, status: 'done' })
      if (run.cheat && node === nodes[0])
        await this.tool(chatId, run, 'suggest_cheatsheet', {
          suggestions: [{ kind: 'formula', text: 'Barycentric weights: $\\lambda_j = 1 / \\prod_{k \\ne j} (x_j - x_k)$', why: 'Exact product, easy to get the index wrong under time pressure.', conceptIds: [] }]
        })
    }
    for (const c of (wrapStep(m) as { cards: FakeCard[] }).cards.filter((c) => c.kind !== 'summary')) await this.card(chatId, run, c)
    await this.tool(chatId, run, 'update_learner', { notes: [], misconceptions: [], profile: [] })
    await this.tool(chatId, run, 'finish', { takeaways: ['The weights depend only on the nodes.', 'Dividing by the interpolant of 1 cancels the shared factor.'], pages: null })
    await this.say(chatId, run, 'That is the whole chain. Nicely done.')
  }
}

/** The demo tutor's proof card (also used by the tests). */
export const DEMO_PROOF = {
  type: 'proof',
  prompt: 'Complete the proof: justify the marked steps, fill in the choice of $\\delta$ and write the last estimate.',
  hints: ['Each function gets half of the error budget $\\varepsilon$.', 'You need $|x - x_0|$ small enough for both $f$ and $g$ at once.'],
  solution:
    'Let $x_0$ and $\\varepsilon > 0$. By continuity of $f$ and $g$ at $x_0$ choose $\\delta_1, \\delta_2 > 0$ with $|f(x) - f(x_0)| < \\varepsilon/2$ for $|x - x_0| < \\delta_1$ and $|g(x) - g(x_0)| < \\varepsilon/2$ for $|x - x_0| < \\delta_2$. Let $\\delta = \\min(\\delta_1, \\delta_2)$. For $|x - x_0| < \\delta$ the triangle inequality gives $|(f+g)(x) - (f+g)(x_0)| \\le |f(x) - f(x_0)| + |g(x) - g(x_0)| < \\varepsilon/2 + \\varepsilon/2 = \\varepsilon$.',
  confidence: true,
  conceptIds: [],
  level: 2,
  cue: 'familiar',
  proof: {
    claim: 'If $f, g : \\mathbb{R} \\to \\mathbb{R}$ are continuous at $x_0$, then $f + g$ is continuous at $x_0$.',
    given: '$f$ and $g$ continuous at $x_0$.',
    arrange: false,
    steps: [
      { id: 's1', md: 'Let $\\varepsilon > 0$.', why: null, task: 'shown' },
      {
        id: 's2',
        md: 'Choose $\\delta_1, \\delta_2 > 0$ with $|f(x) - f(x_0)| < \\varepsilon/2$ for $|x - x_0| < \\delta_1$ and $|g(x) - g(x_0)| < \\varepsilon/2$ for $|x - x_0| < \\delta_2$.',
        why: 'continuity of $f$ and $g$ at $x_0$, applied with $\\varepsilon/2$',
        task: 'why',
        nudge: 'Which hypothesis hands you a $\\delta$ for any tolerance you name?'
      },
      { id: 's3', md: 'Let $\\delta =$ [[d]].', why: 'small enough for both estimates at once', task: 'fill', blanks: [{ id: 'd', accepted: ['\\min(\\delta_1, \\delta_2)', 'min(delta1, delta2)', 'min(d1,d2)', 'min(δ1,δ2)'] }], nudge: 'It has to work for $f$ and for $g$ at the same time.' },
      {
        id: 's4',
        md: 'For $|x - x_0| < \\delta$: $|(f+g)(x) - (f+g)(x_0)| \\le |f(x) - f(x_0)| + |g(x) - g(x_0)|$.',
        why: 'triangle inequality',
        task: 'why',
        nudge: 'Which inequality splits the absolute value of a sum?'
      },
      { id: 's5', md: '$|f(x) - f(x_0)| + |g(x) - g(x_0)| < \\varepsilon/2 + \\varepsilon/2 = \\varepsilon$, so $f + g$ is continuous at $x_0$.', why: 'step 2, since $|x - x_0| < \\delta \\le \\delta_1, \\delta_2$', task: 'write', nudge: 'Use both estimates from step 2.' }
    ],
    reasons: ['uniform continuity of $f$', 'the mean value theorem', 'differentiability of $f + g$']
  }
}
