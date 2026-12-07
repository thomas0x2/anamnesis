// Live speech to text: the words appear while the learner speaks. The microphone streams raw PCM to the
// main process, which keeps a WebSocket open to Gemini Live (gemini-3.5-transcribe-live) or the OpenAI
// Realtime API (gpt-live-transcribe). This file holds the pure parts: the setup messages, audio encoding,
// and LiveTranscript, which turns the providers' partial and final events into one text. Unit tested.

/** Settings.voice.sttModel values that stream the microphone to a live cloud model. */
export const GEMINI_LIVE_STT = 'gemini-live'
export const OPENAI_LIVE_STT = 'openai-live'

export type LiveSttProvider = 'gemini' | 'openai'

export const GEMINI_LIVE_MODEL = 'gemini-3.5-transcribe-live'
export const OPENAI_LIVE_MODEL = 'gpt-live-transcribe'

export const GEMINI_LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
export const OPENAI_LIVE_URL = 'wss://api.openai.com/v1/realtime?intent=transcription'

export function liveProvider(sttModel: string): LiveSttProvider | null {
  return sttModel === GEMINI_LIVE_STT ? 'gemini' : sttModel === OPENAI_LIVE_STT ? 'openai' : null
}

/** The PCM sample rate each provider expects (16-bit mono little-endian). */
export function liveSampleRate(p: LiveSttProvider): number {
  return p === 'openai' ? 24000 : 16000
}

export interface LiveSttStart {
  /** one dictation */
  id: string
  provider: LiveSttProvider
  /** 'english' | 'german' | 'auto' */
  language: string
  /** course name and topics (see sttContext) */
  context: string
  /** terms the model should spell right: literal terms from the screen first (focusTerms), then concept titles */
  vocabulary: string[]
  /** the course's name, e.g. "Systems Programming and Computer Architecture (SPCA)" */
  course?: string
  /** what is on screen while the learner speaks: the question or the tutor's last message (focusText) */
  focus?: string
}

export type LiveSttEvent =
  | { id: string; type: 'text'; text: string; final: string; interim: string }
  | { id: string; type: 'error'; error: string }

/** Float samples in [-1, 1] as 16-bit little-endian PCM. */
export function floatToPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2)
  const v = new DataView(out.buffer)
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true)
  }
  return out
}

/** Up to `max` distinct short terms for vocabulary biasing. */
export function liveVocabulary(terms: string[], max = 100): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of terms) {
    const s = t.replace(/\$[^$]*\$/g, ' ').replace(/\s+/g, ' ').trim()
    if (!s || s.length > 60 || seen.has(s.toLowerCase())) continue
    seen.add(s.toLowerCase())
    out.push(s)
    if (out.length >= max) break
  }
  return out
}

export function geminiLiveSetup(language: string, vocabulary: string[], model = GEMINI_LIVE_MODEL): Record<string, unknown> {
  const languageCodes = language === 'german' ? ['de-DE'] : language === 'english' ? ['en-US'] : []
  return {
    setup: {
      model: `models/${model}`,
      generationConfig: { responseModalities: ['TEXT'] },
      inputAudioTranscription: { languageCodes, ...(vocabulary.length ? { customVocabulary: vocabulary } : {}) }
    }
  }
}

/** The longest prompt sent to OpenAI: the API rejects a session whose prompt is over the model's limit. */
export const OPENAI_PROMPT_MAX = 1000
export const OPENAI_KEYWORDS_MAX = 80

/**
 * The prompt for gpt-live-transcribe: who is speaking, in which course, about what is on screen. The model
 * uses it to settle words that sound alike, so "ret" during an assembly question comes out as `ret`.
 */
export function openaiLivePrompt(course: string, focus: string): string {
  const c = course.trim()
  const f = focus.trim()
  if (!c && !f) return ''
  const head = `A university student dictating an answer or a question while studying${c ? ` the course ${c}` : ''}.`
  const tail = ' Short or ambiguous words belong to this course: write commands, instructions, code, symbols and terms the way the course writes them.'
  if (!f) return `${head}${tail}`.slice(0, OPENAI_PROMPT_MAX)
  const room = OPENAI_PROMPT_MAX - head.length - tail.length - ' On screen: ""'.length
  const shown = f.length > room ? `${f.slice(0, Math.max(0, room - 1)).trimEnd()}…` : f
  return `${head} On screen: "${shown}"${tail}`
}

/** Keywords for gpt-live-transcribe: one line each, no angle brackets (the API rejects the session otherwise). */
export function openaiKeywords(terms: string[], max = OPENAI_KEYWORDS_MAX): string[] {
  return liveVocabulary(terms.map((t) => t.replace(/[<>\r\n]/g, ' ')), max)
}

export interface OpenAiLiveContext {
  course?: string
  focus?: string
  keywords?: string[]
  /** leave the prompt out and send only a few keywords (after the API refused the full context) */
  minimal?: boolean
}

export function openaiLiveSession(language: string, ctx: OpenAiLiveContext = {}, model = OPENAI_LIVE_MODEL): Record<string, unknown> {
  const languages = language === 'german' ? ['de'] : language === 'english' ? ['en'] : undefined
  const transcription: Record<string, unknown> = { model }
  if (languages) transcription.languages = languages
  const prompt = ctx.minimal ? '' : openaiLivePrompt(ctx.course ?? '', ctx.focus ?? '')
  if (prompt) transcription.prompt = prompt
  const keywords = openaiKeywords(ctx.keywords ?? [], ctx.minimal ? 20 : OPENAI_KEYWORDS_MAX)
  if (keywords.length) transcription.keywords = keywords
  return {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: { input: { format: { type: 'audio/pcm', rate: liveSampleRate('openai') }, transcription, turn_detection: null } }
    }
  }
}

/** Joins two pieces of a transcript: pieces that bring their own space are concatenated as they are. */
export function joinPiece(a: string, b: string): string {
  if (!a) return b.replace(/^\s+/, '')
  if (!b) return a
  if (/\s$/.test(a) || /^\s/.test(b) || /^[.,;:!?)\]]/.test(b)) return a + b
  return `${a} ${b}`
}

const firstWord = (s: string): string => s.trim().split(/\s+/)[0]?.toLowerCase() ?? ''

/**
 * The running transcript of one dictation. Gemini sends finished segments (inputTranscription) and a
 * speculative guess at the words since (interimInputTranscription); OpenAI sends deltas per item and a
 * final transcript per item. Either way: text() is the finished part followed by the current guess.
 */
export class LiveTranscript {
  private final = ''
  private interim = ''
  private items = new Map<string, { text: string; done: boolean }>()

  /** Gemini: a finished segment. Accepts both new segments and the whole text so far. */
  geminiFinal(t: string): void {
    if (!t) return
    if (this.final && t.trim().startsWith(this.final.trim()) && t.trim().length >= this.final.trim().length) this.final = t.trim()
    else this.final = joinPiece(this.final, t)
    this.interim = ''
  }

  /** Gemini: the guess at what is being said right now. Usually the whole guess; tiny pieces with a leading space are added on. */
  geminiInterim(t: string): void {
    const prev = this.interim
    if (!prev || !t || firstWord(t) === firstWord(prev) || !/^\s/.test(t)) this.interim = t.trim()
    else this.interim = joinPiece(prev, t)
  }

  /** Gemini: the turn ended, so the guess is all there is. */
  geminiTurnComplete(): void {
    if (this.interim) this.final = joinPiece(this.final, this.interim)
    this.interim = ''
  }

  openaiDelta(itemId: string, delta: string): void {
    const it = this.items.get(itemId) ?? { text: '', done: false }
    if (!it.done) it.text += delta
    this.items.set(itemId, it)
  }

  openaiCompleted(itemId: string, transcript: string): void {
    this.items.set(itemId, { text: transcript, done: true })
  }

  /** every OpenAI item has its final transcript */
  get openaiDone(): boolean {
    return [...this.items.values()].every((i) => i.done)
  }

  get finalText(): string {
    if (this.items.size) return [...this.items.values()].filter((i) => i.done).map((i) => i.text.trim()).filter(Boolean).join(' ')
    return this.final.trim()
  }

  get interimText(): string {
    if (this.items.size) return [...this.items.values()].filter((i) => !i.done).map((i) => i.text.trim()).filter(Boolean).join(' ')
    return this.interim.trim()
  }

  text(): string {
    return joinPiece(this.finalText, this.interimText).trim()
  }
}

/** Text already in a field followed by dictated text. */
export function appendDictation(cur: string, add: string): string {
  if (!add) return cur
  return cur.trim() ? `${cur.trimEnd()} ${add}` : add
}
