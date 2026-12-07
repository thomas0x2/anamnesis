import { describe, expect, it } from 'vitest'
import { LiveSttHost, type WsLike } from '../../src/node/liveStt'
import {
  LiveTranscript,
  appendDictation,
  floatToPcm16,
  geminiLiveSetup,
  joinPiece,
  liveProvider,
  liveSampleRate,
  liveVocabulary,
  openaiLivePrompt,
  openaiLiveSession,
  OPENAI_PROMPT_MAX,
  type LiveSttEvent
} from '../../src/shared/liveStt'

class FakeWs implements WsLike {
  binaryType = 'blob'
  readyState = 0
  onopen: ((e: unknown) => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  onclose: ((e: { code?: number; reason?: string }) => void) | null = null
  sent: any[] = []
  closed = false
  constructor(
    readonly url: string,
    readonly headers: Record<string, string> | undefined
  ) {}
  open(): void {
    this.readyState = 1
    this.onopen?.({})
  }
  recv(m: unknown, binary = false): void {
    const s = JSON.stringify(m)
    this.onmessage?.({ data: binary ? new TextEncoder().encode(s).buffer : s })
  }
  send(d: string): void {
    this.sent.push(JSON.parse(d))
  }
  close(): void {
    this.closed = true
    this.readyState = 3
  }
}

function host(keys: { google?: string; openai?: string } = { google: 'gk', openai: 'ok' }) {
  const sockets: FakeWs[] = []
  const h = new LiveSttHost({
    key: (p) => keys[p] ?? null,
    ws: (url, init) => {
      const w = new FakeWs(url, init.headers)
      sockets.push(w)
      queueMicrotask(() => w.open())
      return w
    },
    finishTimeoutMs: 500,
    settleMs: 30
  })
  return { h, sockets }
}

const pcm = (n: number): Uint8Array => floatToPcm16(new Float32Array(n).fill(0.1))

describe('live speech to text: pure parts', () => {
  it('maps settings to providers and rates', () => {
    expect(liveProvider('gemini-live')).toBe('gemini')
    expect(liveProvider('openai-live')).toBe('openai')
    expect(liveProvider('gemini')).toBeNull()
    expect(liveSampleRate('gemini')).toBe(16000)
    expect(liveSampleRate('openai')).toBe(24000)
  })

  it('encodes PCM16 little-endian', () => {
    const b = floatToPcm16(new Float32Array([0, 1, -1, 2]))
    const v = new DataView(b.buffer)
    expect([0, 1, 2, 3].map((i) => v.getInt16(i * 2, true))).toEqual([0, 32767, -32768, 32767])
  })

  it('builds the Gemini setup with language and course vocabulary', () => {
    const s = geminiLiveSetup('german', ['Chebyshev nodes']) as any
    expect(s.setup.model).toBe('models/gemini-3.5-transcribe-live')
    expect(s.setup.generationConfig.responseModalities).toEqual(['TEXT'])
    expect(s.setup.inputAudioTranscription).toEqual({ languageCodes: ['de-DE'], customVocabulary: ['Chebyshev nodes'] })
    expect((geminiLiveSetup('auto', []) as any).setup.inputAudioTranscription).toEqual({ languageCodes: [] })
  })

  it('builds the OpenAI transcription session with manual commit', () => {
    const s = openaiLiveSession('english', { course: 'SPCA', focus: 'Which instruction returns from a procedure?', keywords: ['ret', 'callq', 'a<b'] }) as any
    expect(s.type).toBe('session.update')
    expect(s.session.type).toBe('transcription')
    expect(s.session.audio.input.format).toEqual({ type: 'audio/pcm', rate: 24000 })
    const tr = s.session.audio.input.transcription
    expect(tr.model).toBe('gpt-live-transcribe')
    expect(tr.languages).toEqual(['en'])
    expect(tr.prompt).toContain('the course SPCA')
    expect(tr.prompt).toContain('On screen: "Which instruction returns from a procedure?"')
    expect(tr.keywords).toEqual(['ret', 'callq', 'a b'])
    expect(s.session.audio.input.turn_detection).toBeNull()
    expect((openaiLiveSession('auto') as any).session.audio.input.transcription).toEqual({ model: 'gpt-live-transcribe' })
    const min = (openaiLiveSession('auto', { course: 'SPCA', focus: 'x', keywords: ['ret'], minimal: true }) as any).session.audio.input.transcription
    expect(min).toEqual({ model: 'gpt-live-transcribe', keywords: ['ret'] })
  })

  it('keeps the OpenAI prompt under its limit, cutting what is on screen', () => {
    const p = openaiLivePrompt('Analysis II', 'y'.repeat(5000))
    expect(p.length).toBeLessThanOrEqual(OPENAI_PROMPT_MAX)
    expect(p).toContain('the course Analysis II')
    expect(p).toMatch(/…" Short or ambiguous words/)
    expect(openaiLivePrompt('', '')).toBe('')
  })

  it('keeps vocabulary short and distinct', () => {
    expect(liveVocabulary(['Chebyshev nodes', 'chebyshev nodes', ' ', 'x'.repeat(80), 'The $\\ell_j$ basis', 'Lagrange'], 3)).toEqual(['Chebyshev nodes', 'The basis', 'Lagrange'])
  })

  it('joins transcript pieces', () => {
    expect(joinPiece('', ' hello')).toBe('hello')
    expect(joinPiece('hello', ' world')).toBe('hello world')
    expect(joinPiece('Hello there.', 'Next')).toBe('Hello there. Next')
    expect(joinPiece('nodes', ',')).toBe('nodes,')
    expect(appendDictation('', 'hi')).toBe('hi')
    expect(appendDictation('I think ', 'it is stable')).toBe('I think it is stable')
  })

  it('combines Gemini segments and the live guess', () => {
    const t = new LiveTranscript()
    t.geminiInterim('the Chebyshev')
    expect(t.text()).toBe('the Chebyshev')
    t.geminiInterim('the Chebyshev nodes cluster')
    expect(t.text()).toBe('the Chebyshev nodes cluster')
    t.geminiFinal('The Chebyshev nodes cluster at the ends.')
    expect(t.text()).toBe('The Chebyshev nodes cluster at the ends.')
    t.geminiInterim(' so')
    t.geminiInterim(' the')
    expect(t.text()).toBe('The Chebyshev nodes cluster at the ends. so the')
    t.geminiFinal('So the error is small.')
    expect(t.text()).toBe('The Chebyshev nodes cluster at the ends. So the error is small.')
    // a cumulative final replaces rather than repeats
    t.geminiFinal('The Chebyshev nodes cluster at the ends. So the error is small.')
    expect(t.text()).toBe('The Chebyshev nodes cluster at the ends. So the error is small.')
    t.geminiInterim('and done')
    t.geminiTurnComplete()
    expect(t.finalText).toBe('The Chebyshev nodes cluster at the ends. So the error is small. and done')
  })

  it('combines OpenAI deltas and completed items', () => {
    const t = new LiveTranscript()
    t.openaiDelta('a', 'The weights')
    t.openaiDelta('a', ' depend')
    expect(t.text()).toBe('The weights depend')
    expect(t.openaiDone).toBe(false)
    t.openaiCompleted('a', 'The weights depend only on the nodes.')
    t.openaiDelta('a', ' late')
    expect(t.text()).toBe('The weights depend only on the nodes.')
    expect(t.openaiDone).toBe(true)
  })
})

describe('live speech to text: sessions', () => {
  it('Gemini: key in the URL, audio after setupComplete, partial text streamed, final text on stop', async () => {
    const { h, sockets } = host()
    const events: LiveSttEvent[] = []
    const started = h.start({ id: 's1', provider: 'gemini', language: 'english', context: 'NumCS', vocabulary: ['Chebyshev nodes'] }, (e) => events.push(e))
    h.audio('s1', pcm(1600)) // before the socket opened: queued
    expect(await started).toEqual({ ok: true })
    const ws = sockets[0]
    expect(ws.url).toContain('BidiGenerateContent?key=gk')
    expect(ws.sent[0].setup.inputAudioTranscription.customVocabulary).toEqual(['Chebyshev nodes'])
    expect(ws.sent).toHaveLength(1) // audio waits for setupComplete
    ws.recv({ setupComplete: {} }, true)
    expect(ws.sent[1].realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000')
    expect(Buffer.from(ws.sent[1].realtimeInput.audio.data, 'base64').length).toBe(3200)
    ws.recv({ serverContent: { interimInputTranscription: { text: 'the nodes' } } })
    expect(events.at(-1)).toMatchObject({ type: 'text', text: 'the nodes' })
    const stopping = h.stop('s1')
    expect(ws.sent.at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } })
    ws.recv({ serverContent: { inputTranscription: { text: 'The nodes cluster.' } } })
    expect(await stopping).toEqual({ ok: true, text: 'The nodes cluster.' })
    expect(ws.closed).toBe(true)
  })

  it('OpenAI: sends the course, the question on screen and its terms, and drops the prompt if the API refuses it', async () => {
    const { h, sockets } = host()
    const events: LiveSttEvent[] = []
    const req = { id: 's5', provider: 'openai' as const, language: 'english', context: 'SPCA. Topics: x', course: 'SPCA', focus: 'What does ret pop?', vocabulary: ['ret', 'Procedures'] }
    expect(await h.start(req, (e) => events.push(e))).toEqual({ ok: true })
    const ws = sockets[0]
    const tr = ws.sent[0].session.audio.input.transcription
    expect(tr.prompt).toContain('What does ret pop?')
    expect(tr.keywords).toEqual(['ret', 'Procedures'])
    ws.recv({ type: 'error', error: { message: 'Invalid value for prompt: too long', param: 'session.audio.input.transcription.prompt' } })
    expect(events.filter((e) => e.type === 'error')).toHaveLength(0)
    expect(ws.sent[1].session.audio.input.transcription.prompt).toBeUndefined()
    expect(ws.sent[1].session.audio.input.transcription.keywords).toEqual(['ret', 'Procedures'])
    ws.recv({ type: 'error', error: { message: 'Invalid keywords' } })
    expect(events.at(-1)).toMatchObject({ type: 'error', error: 'OpenAI: Invalid keywords' })
  })

  it('OpenAI: bearer header, append, commit, waits for completed', async () => {
    const { h, sockets } = host()
    const events: LiveSttEvent[] = []
    expect(await h.start({ id: 's2', provider: 'openai', language: 'german', context: '', vocabulary: [] }, (e) => events.push(e))).toEqual({ ok: true })
    const ws = sockets[0]
    expect(ws.url).toBe('wss://api.openai.com/v1/realtime?intent=transcription')
    expect(ws.headers).toEqual({ Authorization: 'Bearer ok' })
    expect(ws.sent[0].session.audio.input.transcription.languages).toEqual(['de'])
    h.audio('s2', pcm(4800))
    expect(ws.sent[1].type).toBe('input_audio_buffer.append')
    ws.recv({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'i1', delta: 'Die Knoten' })
    expect(events.at(-1)).toMatchObject({ type: 'text', text: 'Die Knoten', interim: 'Die Knoten' })
    const stopping = h.stop('s2')
    expect(ws.sent.at(-1)).toEqual({ type: 'input_audio_buffer.commit' })
    ws.recv({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i1', transcript: 'Die Knoten häufen sich.' })
    expect(await stopping).toEqual({ ok: true, text: 'Die Knoten häufen sich.' })
  })

  it('fails without a key, and reports server errors', async () => {
    const { h } = host({})
    expect(await h.start({ id: 's3', provider: 'gemini', language: 'english', context: '', vocabulary: [] }, () => {})).toEqual({ ok: false, error: 'no Google AI API key is saved (Settings → Models)' })

    const b = host()
    const events: LiveSttEvent[] = []
    await b.h.start({ id: 's4', provider: 'openai', language: 'english', context: '', vocabulary: [] }, (e) => events.push(e))
    b.sockets[0].recv({ type: 'error', error: { message: 'Invalid model' } })
    expect(events.at(-1)).toEqual({ id: 's4', type: 'error', error: 'OpenAI: Invalid model' })
    expect(await b.h.stop('s4')).toMatchObject({ ok: false, error: 'OpenAI: Invalid model' })
  })

  it('a dropped connection mid-way is an error', async () => {
    const { h, sockets } = host()
    const events: LiveSttEvent[] = []
    await h.start({ id: 's5', provider: 'gemini', language: 'english', context: '', vocabulary: [] }, (e) => events.push(e))
    sockets[0].onclose?.({ code: 1008, reason: 'model not found' })
    expect(events.at(-1)).toEqual({ id: 's5', type: 'error', error: 'the server closed the connection: model not found' })
  })
})
