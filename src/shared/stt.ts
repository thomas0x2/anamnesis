// Speech to text in the cloud (Gemini): the recording as a WAV file, and the prompt that keeps the
// transcript verbatim while writing the course's terms and math correctly. Pure functions, unit tested.

/** The value of Settings.voice.sttModel that sends recordings to Gemini instead of the local Whisper. */
export const GEMINI_STT = 'gemini'
/** The local model used when Gemini cannot transcribe (no key, offline, an error). */
export const LOCAL_STT_FALLBACK = 'onnx-community/whisper-base'

/** 16-bit PCM mono WAV from float samples in [-1, 1]. */
export function encodeWav(samples: Float32Array, sampleRate = 16000): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2)
  const v = new DataView(out.buffer)
  const str = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i))
  }
  str(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true) // fmt chunk size
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 2, true) // byte rate
  v.setUint16(32, 2, true) // block align
  v.setUint16(34, 16, true) // bits per sample
  str(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true)
  }
  return out
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export interface CloudSttRequest {
  /** WAV, base64 */
  audio: string
  /** what the learner is studying: course name and its concept titles */
  context: string
  /** 'english' | 'german' | 'auto' */
  language: string
}

export function sttPrompt(context: string, language: string): string {
  const lang = language === 'german' ? 'The speaker speaks German.' : language === 'english' ? 'The speaker speaks English.' : 'The speaker may speak English or German.'
  return [
    'Transcribe this recording of a student answering or asking a question while studying.',
    lang,
    'Write exactly what was said, in the spoken language: do not translate, summarise, answer or add anything.',
    'Leave out filler sounds (um, uh) and false starts.',
    'Spell technical terms and names as they are usually written in the course (context below).',
    'Read short or ambiguous words in the sense of the course and of what is on screen: a word that sounds like a command, instruction, function or symbol from the course is written as the course writes it.',
    'Write spoken math as LaTeX in $…$: "x sub k" becomes $x_k$, "ten to the minus sixteen" becomes $10^{-16}$, "the sum over j of y j times l j of x" becomes $\\sum_j y_j \\ell_j(x)$.',
    'Reply with the transcript only. If nothing intelligible was said, reply with an empty text.',
    context ? `\nCourse context: ${context}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

/** Short course context for the prompt: the course, what is on screen (focus), and up to `max` concept titles. */
export function sttContext(course: { title: string; short?: string }, conceptTitles: string[], max = 80, focus = ''): string {
  const titles = [...new Set(conceptTitles.map((t) => t.trim()).filter(Boolean))].slice(0, max)
  const f = focus.trim()
  return `${course.title}${course.short ? ` (${course.short})` : ''}${f ? `. On screen right now (the learner is answering or asking about this): ${f}` : ''}${titles.length ? `. Topics: ${titles.join('; ')}` : ''}`.slice(0, 4000)
}

// ------------------------------------------------------------ what is on screen while the learner speaks

/** Markdown and LaTeX turned into plain words: enough for a speech model to know the subject. */
function plain(md: string): string {
  return md
    .replace(/```[a-zA-Z0-9]*\n?/g, ' ')
    .replace(/[*_#>`]+/g, (m) => (m.includes('`') ? '' : ' '))
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The parts of a card a speech model needs: its question first, then its title, text and code. */
export interface FocusCard {
  title?: string | null
  blocks?: { md?: string | null; items?: string[] | null; code?: { source: string } | null; table?: { headers: string[]; rows: string[][] } | null; latex?: string | null }[] | null
  interaction?: { prompt?: string | null; options?: { md: string }[] | null; items?: string[] | null; template?: string | null } | null
}

/** Plain text of what is on screen (a card, or a card and the tutor's last message), at most `max` characters. */
export function focusText(card: FocusCard | null, extra: string | null = null, max = 700): string {
  const parts: string[] = []
  const it = card?.interaction
  if (it?.prompt) parts.push(it.prompt)
  if (it?.template) parts.push(it.template)
  if (it?.options?.length) parts.push(`Options: ${it.options.map((o) => o.md).join(' | ')}`)
  if (it?.items?.length) parts.push(it.items.join(' | '))
  if (card?.title) parts.push(card.title)
  for (const b of card?.blocks ?? []) {
    if (b.md) parts.push(b.md)
    if (b.items?.length) parts.push(b.items.join('; '))
    if (b.code?.source) parts.push(b.code.source)
    if (b.table) parts.push([b.table.headers, ...b.table.rows].map((r) => r.join(' ')).join('; '))
  }
  if (extra) parts.push(extra)
  const text = parts.map(plain).filter(Boolean).join(' / ')
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

const STOP = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'what', 'which', 'from', 'into', 'your', 'does', 'will', 'why', 'how', 'are', 'not'])

/**
 * Literal terms from what is on screen that a speech model should spell exactly as written: inline code,
 * words in code blocks (instructions, registers, functions), identifiers like snake_case, camelCase or
 * names with digits, and acronyms. Up to `max`, in order of appearance.
 */
export function focusTerms(card: FocusCard | null, extra: string | null = null, max = 40): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (t: string): void => {
    const s = t.replace(/[<>\r\n]/g, ' ').replace(/\s+/g, ' ').trim()
    if (!s || s.length > 40 || s.length < 2 || seen.has(s.toLowerCase()) || STOP.has(s.toLowerCase())) return
    seen.add(s.toLowerCase())
    out.push(s)
  }
  const texts: string[] = []
  const it = card?.interaction
  if (it?.prompt) texts.push(it.prompt)
  if (it?.template) texts.push(it.template)
  for (const o of it?.options ?? []) texts.push(o.md)
  for (const x of it?.items ?? []) texts.push(x)
  if (card?.title) texts.push(card.title)
  const code: string[] = []
  for (const b of card?.blocks ?? []) {
    if (b.md) texts.push(b.md)
    for (const x of b.items ?? []) texts.push(x)
    if (b.code?.source) code.push(b.code.source)
  }
  if (extra) texts.push(extra)
  for (const t of texts) {
    for (const m of t.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) code.push(m[1])
    for (const m of t.replace(/```[\s\S]*?```/g, ' ').matchAll(/`([^`\n]+)`/g)) add(m[1])
  }
  // every word of code: in assembly or C, short words like ret, leaq or %rsp are exactly what gets misheard
  for (const c of code) for (const m of c.matchAll(/[%$.]?[A-Za-z_][A-Za-z0-9_]*/g)) add(m[0])
  for (const t of texts) {
    const prose = t.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/\$[^$]*\$/g, ' ')
    for (const m of prose.matchAll(/(?<![\w$])(?:%[a-z][a-z0-9]*|[A-Za-z]+_[A-Za-z0-9_]+|[a-z]+[A-Z][A-Za-z0-9]*|[A-Z]{2,}[A-Za-z0-9]*|[A-Za-z]+[0-9]+[A-Za-z0-9]*|[A-Za-z_]+\(\))(?![\w])/g)) add(m[0])
  }
  return out.slice(0, max)
}
