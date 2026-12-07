// Live speech to text over a WebSocket: Gemini Live (key in the URL) or the OpenAI Realtime API in
// transcription mode (key in the Authorization header). The renderer streams 16-bit PCM chunks here;
// every partial transcript goes back through onEvent. stop() ends the audio and waits for the final text.
import {
  GEMINI_LIVE_URL,
  LiveTranscript,
  OPENAI_LIVE_URL,
  geminiLiveSetup,
  liveVocabulary,
  openaiLiveSession,
  type LiveSttEvent,
  type OpenAiLiveContext,
  type LiveSttStart
} from '../shared/liveStt'

/** The subset of the WHATWG WebSocket used here (Node 22's global WebSocket; a fake in tests). */
export interface WsLike {
  binaryType: string
  readyState: number
  onopen: ((e: unknown) => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onerror: ((e: unknown) => void) | null
  onclose: ((e: { code?: number; reason?: string }) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}
export type WsFactory = (url: string, init: { headers?: Record<string, string> }) => WsLike

const defaultWs: WsFactory = (url, init) => new (globalThis as unknown as { WebSocket: new (u: string, i: unknown) => WsLike }).WebSocket(url, init)

export interface LiveSttDeps {
  key: (p: 'google' | 'openai') => string | null
  ws?: WsFactory
  /** how long stop() waits for the last words (ms) */
  finishTimeoutMs?: number
  /** Gemini: quiet time after the last transcript before stop() takes the text as final (ms) */
  settleMs?: number
}

const OPEN = 1

function decode(data: unknown): string | null {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data)
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data as Uint8Array)
  return null
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')

export class LiveSttSession {
  private ws: WsLike | null = null
  private ready = false
  private queue: string[] = []
  private transcript = new LiveTranscript()
  private failed: string | null = null
  private closed = false
  private ending = false
  private finishWaiter: (() => void) | null = null
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  readonly sentBytes = { n: 0 }

  constructor(
    readonly req: LiveSttStart,
    private readonly deps: LiveSttDeps,
    private readonly onEvent: (e: LiveSttEvent) => void
  ) {}

  /** Opens the socket and sends the setup. Resolves with an error when no key is saved or it cannot connect. */
  start(): Promise<{ ok: true } | { ok: false; error: string }> {
    const gem = this.req.provider === 'gemini'
    const key = this.deps.key(gem ? 'google' : 'openai')
    if (!key) return Promise.resolve({ ok: false, error: `no ${gem ? 'Google AI' : 'OpenAI'} API key is saved (Settings → Models)` })
    const make = this.deps.ws ?? defaultWs
    return new Promise((resolve) => {
      let settled = false
      const done = (r: { ok: true } | { ok: false; error: string }): void => {
        if (settled) return
        settled = true
        resolve(r)
      }
      let ws: WsLike
      try {
        ws = gem ? make(`${GEMINI_LIVE_URL}?key=${encodeURIComponent(key)}`, {}) : make(OPENAI_LIVE_URL, { headers: { Authorization: `Bearer ${key}` } })
      } catch (e) {
        done({ ok: false, error: `could not connect: ${String((e as Error)?.message ?? e)}` })
        return
      }
      this.ws = ws
      ws.binaryType = 'arraybuffer'
      const connectTimer = setTimeout(() => {
        this.fail('the connection timed out')
        done({ ok: false, error: 'the connection timed out' })
      }, 10_000)
      ws.onopen = () => {
        clearTimeout(connectTimer)
        if (gem) ws.send(JSON.stringify(geminiLiveSetup(this.req.language, liveVocabulary(this.req.vocabulary))))
        else {
          ws.send(JSON.stringify(openaiLiveSession(this.req.language, this.openaiContext())))
          this.ready = true
          this.flush()
        }
        done({ ok: true })
      }
      ws.onmessage = (e) => {
        const s = decode(e.data)
        if (s === null) return
        let m: Record<string, unknown>
        try {
          m = JSON.parse(s) as Record<string, unknown>
        } catch {
          return
        }
        if (gem) this.onGemini(m)
        else this.onOpenAI(m)
      }
      ws.onerror = () => {
        clearTimeout(connectTimer)
        this.fail('the connection failed')
        done({ ok: false, error: 'the connection failed' })
      }
      ws.onclose = (e) => {
        clearTimeout(connectTimer)
        const why = e?.reason ? `the server closed the connection: ${e.reason}` : `the server closed the connection${e?.code ? ` (${e.code})` : ''}`
        if (!this.closed && !this.ending) this.fail(why)
        done({ ok: false, error: why })
        this.closed = true
        this.finishWaiter?.()
      }
    })
  }

  /** One chunk of 16-bit PCM at the provider's rate. */
  audio(pcm: Uint8Array): void {
    if (this.failed || this.ending || !pcm.byteLength) return
    this.sentBytes.n += pcm.byteLength
    const data = b64(pcm)
    const msg =
      this.req.provider === 'gemini'
        ? JSON.stringify({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } })
        : JSON.stringify({ type: 'input_audio_buffer.append', audio: data })
    if (this.ready && this.ws?.readyState === OPEN) this.ws.send(msg)
    else this.queue.push(msg)
  }

  /** Ends the audio, waits for the last words, closes. The text is what was heard (null when the session failed). */
  async stop(): Promise<{ ok: true; text: string } | { ok: false; error: string; text: string }> {
    if (this.failed) {
      this.close()
      return { ok: false, error: this.failed, text: this.transcript.text() }
    }
    this.ending = true
    const ws = this.ws
    if (ws && ws.readyState === OPEN && this.ready && !this.closed) {
      const waited = new Promise<void>((resolve) => {
        this.finishWaiter = resolve
        setTimeout(resolve, this.deps.finishTimeoutMs ?? 6000)
      })
      if (this.req.provider === 'gemini') {
        ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }))
        this.armSettle()
      } else if (this.sentBytes.n >= 24000 * 2 * 0.1) {
        ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
      } else this.finishWaiter?.()
      await waited
    }
    this.close()
    if (this.req.provider === 'gemini') this.transcript.geminiTurnComplete()
    if (this.failed) return { ok: false, error: this.failed, text: this.transcript.text() }
    return { ok: true, text: this.transcript.text() }
  }

  cancel(): void {
    this.ending = true
    this.close()
  }

  private close(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.closed = true
    try {
      this.ws?.close(1000)
    } catch {
      /* already closed */
    }
  }

  private flush(): void {
    if (!this.ws || this.ws.readyState !== OPEN) return
    for (const m of this.queue) this.ws.send(m)
    this.queue = []
  }

  private fail(error: string): void {
    if (this.failed || this.closed) return
    this.failed = error
    this.onEvent({ id: this.req.id, type: 'error', error })
    this.finishWaiter?.()
  }

  private emit(): void {
    this.onEvent({ id: this.req.id, type: 'text', text: this.transcript.text(), final: this.transcript.finalText, interim: this.transcript.interimText })
  }

  /** Gemini sends no "all done" for the input after audioStreamEnd: a short quiet spell means the last words are in. */
  private armSettle(): void {
    if (!this.ending) return
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = setTimeout(() => this.finishWaiter?.(), this.deps.settleMs ?? 1200)
  }

  private onGemini(m: Record<string, unknown>): void {
    if (m.setupComplete !== undefined) {
      this.ready = true
      this.flush()
      return
    }
    const err = m.error as { message?: string } | undefined
    if (err) {
      this.fail(`Gemini: ${err.message ?? 'error'}`)
      return
    }
    const sc = m.serverContent as Record<string, unknown> | undefined
    if (!sc) return
    const fin = (sc.inputTranscription as { text?: string } | undefined)?.text
    const inter = (sc.interimInputTranscription as { text?: string } | undefined)?.text
    let changed = false
    if (typeof inter === 'string') {
      this.transcript.geminiInterim(inter)
      changed = true
    }
    if (typeof fin === 'string') {
      this.transcript.geminiFinal(fin)
      changed = true
    }
    if (sc.turnComplete === true && this.ending) {
      this.transcript.geminiTurnComplete()
      changed = true
    }
    if (changed) this.emit()
    this.armSettle()
  }

  private openaiContext(minimal = false): OpenAiLiveContext {
    return { course: this.req.course || this.req.context.split('. Topics:')[0], focus: this.req.focus ?? '', keywords: this.req.vocabulary, minimal }
  }

  private retriedMinimal = false

  private onOpenAI(m: Record<string, unknown>): void {
    const type = String(m.type ?? '')
    if (type === 'error') {
      const e = m.error as { message?: string; param?: string } | undefined
      // the course context was refused (too long, a keyword the API does not take): carry on without most of it
      const aboutContext = /prompt|keyword/i.test(`${e?.param ?? ''} ${e?.message ?? ''}`)
      if (aboutContext && !this.retriedMinimal && this.ws?.readyState === OPEN) {
        this.retriedMinimal = true
        this.ws.send(JSON.stringify(openaiLiveSession(this.req.language, this.openaiContext(true))))
        return
      }
      this.fail(`OpenAI: ${e?.message ?? 'error'}`)
      return
    }
    const itemId = String(m.item_id ?? '')
    if (type === 'conversation.item.input_audio_transcription.delta') {
      this.transcript.openaiDelta(itemId, String(m.delta ?? ''))
      this.emit()
    } else if (type === 'conversation.item.input_audio_transcription.completed') {
      this.transcript.openaiCompleted(itemId, String(m.transcript ?? ''))
      this.emit()
      if (this.ending && this.transcript.openaiDone) this.finishWaiter?.()
    } else if (type === 'conversation.item.input_audio_transcription.failed') {
      const e = m.error as { message?: string } | undefined
      this.fail(`OpenAI: ${e?.message ?? 'transcription failed'}`)
    }
  }
}

/** The live dictations of the app, by id. */
export class LiveSttHost {
  private sessions = new Map<string, LiveSttSession>()
  constructor(private readonly deps: LiveSttDeps) {}

  async start(req: LiveSttStart, onEvent: (e: LiveSttEvent) => void): Promise<{ ok: true } | { ok: false; error: string }> {
    this.sessions.get(req.id)?.cancel()
    const s = new LiveSttSession(req, this.deps, onEvent)
    this.sessions.set(req.id, s)
    const r = await s.start()
    if (!r.ok) this.sessions.delete(req.id)
    return r
  }

  audio(id: string, pcm: Uint8Array): void {
    this.sessions.get(id)?.audio(pcm)
  }

  async stop(id: string): Promise<{ ok: true; text: string } | { ok: false; error: string; text: string }> {
    const s = this.sessions.get(id)
    if (!s) return { ok: false, error: 'the live session is gone', text: '' }
    this.sessions.delete(id)
    return s.stop()
  }

  cancel(id: string): void {
    this.sessions.get(id)?.cancel()
    this.sessions.delete(id)
  }

  stopAll(): void {
    for (const s of this.sessions.values()) s.cancel()
    this.sessions.clear()
  }
}
