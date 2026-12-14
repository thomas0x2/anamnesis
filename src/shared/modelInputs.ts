// Debug mode (Settings → Debug → Log model inputs): what each model call sent as input, split into sections
// (system prompt by heading, tool definitions, conversation history by kind, the prompt, attached files), with
// an estimated token count per section next to the count the provider reported. Pure functions, so the
// breakdown is the same for every provider and can be tested.
import type { Provider } from './types'

export type InputGroup = 'system' | 'tools' | 'history' | 'prompt' | 'files' | 'schema'

export interface InputSection {
  group: InputGroup
  label: string
  /** estimated tokens (≈ characters / 4 for text; per page or image for files; 0 when it cannot be told) */
  tokens: number
  chars: number
  /** how many items were joined into this section (messages, tool calls, files) */
  count?: number
  /** the content as sent (cut at MAX_SECTION_CHARS) */
  text: string
  /** the tokens are a rough guess or unknown (files, opaque reasoning data) */
  rough?: boolean
}

export interface ModelInputRecord {
  id: string
  at: string
  /** agent: one round trip of the tutor agent; call: a one-shot structured call (grading, maps, steps) */
  type: 'agent' | 'call'
  provider: Provider
  /** 'api' or 'cli' (Claude Code, Gemini CLI): a CLI adds input of its own the app cannot see */
  via: 'api' | 'cli'
  model: string | null
  /** request kind of a one-shot call (map, grade, work, step, …) */
  kind?: string
  chatId?: string
  sections: InputSection[]
  /** sum of the sections' estimates */
  estTokens: number
  /** what the provider reported for this call */
  promptTokens?: number | null
  cachedTokens?: number | null
  /** written to the prompt cache on this call (OpenAI) */
  cacheWriteTokens?: number | null
  outputTokens?: number | null
  ok: boolean
  /** what is sent but not visible here, or how to read the numbers */
  note?: string
}

/** A record without the section texts (for the list). */
export type ModelInputSummary = Omit<ModelInputRecord, 'sections'> & { sections: Omit<InputSection, 'text'>[] }

export const MAX_SECTION_CHARS = 200_000

export const GROUP_LABEL: Record<InputGroup, string> = {
  system: 'System prompt',
  tools: 'Tool definitions',
  history: 'Conversation history',
  prompt: 'Prompt',
  files: 'Attached files',
  schema: 'Answer schema'
}

/** Rough token count of text: about four characters per token (English, Markdown, JSON). */
export function estimateTokens(text: string): number {
  return text ? Math.ceil(text.length / 4) : 0
}

export function section(group: InputGroup, label: string, text: string, extra: Partial<InputSection> = {}): InputSection {
  return { group, label, tokens: estimateTokens(text), chars: text.length, text: cut(text), ...extra }
}

function cut(text: string): string {
  return text.length > MAX_SECTION_CHARS ? `${text.slice(0, MAX_SECTION_CHARS)}\n… (${text.length - MAX_SECTION_CHARS} more characters not kept)` : text
}

/** The system prompt split at its top-level Markdown headings ("# Widget kit" …), one section per heading. */
export function systemSections(system: string): InputSection[] {
  if (!system) return []
  const out: InputSection[] = []
  let label = 'Intro'
  let buf: string[] = []
  const flush = (): void => {
    const text = buf.join('\n')
    if (text.trim()) out.push(section('system', label, text))
    buf = []
  }
  for (const line of system.split('\n')) {
    const h = /^# (.+)$/.exec(line)
    if (h) {
      flush()
      label = h[1].trim().slice(0, 80)
    }
    buf.push(line)
  }
  flush()
  // the same heading twice (rare) is fine: labels need not be unique
  return out
}

/** One section per tool definition, as JSON (what the provider receives, roughly). */
export function toolSections(tools: { name: string; description: string; inputSchema: Record<string, unknown> }[]): InputSection[] {
  return tools.map((t) => section('tools', t.name, JSON.stringify({ name: t.name, description: t.description, parameters: t.inputSchema })))
}

/** Joins items with the same label into one section; keeps first-seen order. */
class Bucket {
  private map = new Map<string, { group: InputGroup; parts: string[]; tokens: number; chars: number; count: number; rough: boolean }>()
  add(group: InputGroup, label: string, text: string, tokens = estimateTokens(text), rough = false, chars = text.length): void {
    const key = `${group}\u0000${label}`
    const b = this.map.get(key) ?? { group, parts: [], tokens: 0, chars: 0, count: 0, rough: false }
    b.parts.push(text)
    b.tokens += tokens
    b.chars += chars
    b.count++
    b.rough ||= rough
    this.map.set(key, b)
  }
  sections(): InputSection[] {
    return [...this.map.entries()].map(([key, b]) => ({
      group: b.group,
      label: key.split('\u0000')[1],
      tokens: b.tokens,
      chars: b.chars,
      count: b.count,
      text: cut(b.parts.join('\n\n―――\n\n')),
      ...(b.rough ? { rough: true } : {})
    }))
  }
}

/** Pages of a PDF (counts its page objects); 1 when it cannot be told. */
export function pdfPages(base64: string): number {
  try {
    const bin = typeof Buffer !== 'undefined' ? Buffer.from(base64, 'base64').toString('latin1') : atob(base64)
    const m = bin.match(/\/Type\s*\/Page(?![s\w])/g)
    return Math.max(1, m?.length ?? 1)
  } catch {
    return 1
  }
}

/** Gemini bills a PDF page or an image at about 258 tokens; OpenAI adds the page text to a page image, so more. */
export function fileTokens(provider: Provider, mime: string, base64: string): { tokens: number; label: string } {
  const kb = Math.round((base64.length * 3) / 4 / 1024)
  if (mime === 'application/pdf') {
    const pages = pdfPages(base64)
    return { tokens: pages * (provider === 'openai' ? 1000 : 258), label: `PDF, ${pages} page${pages === 1 ? '' : 's'}, ${kb} KB` }
  }
  if (mime.startsWith('image/')) return { tokens: provider === 'openai' ? 765 : 258, label: `${mime}, ${kb} KB` }
  if (mime.startsWith('audio/')) return { tokens: Math.round((base64.length * 3) / 4 / 32000) * 32, label: `${mime}, ${kb} KB` }
  return { tokens: 0, label: `${mime}, ${kb} KB` }
}

type GPart = {
  text?: string
  thought?: boolean
  thoughtSignature?: string
  inlineData?: { mimeType: string; data: string }
  functionCall?: { name: string; args?: Record<string, unknown> }
  functionResponse?: { name: string; response: Record<string, unknown> }
}

/** The labels history sections use, so the list reads the same for every provider. */
export const H = {
  user: 'Learner and app messages',
  newUser: 'New message (this turn)',
  model: 'Tutor text',
  call: (name: string) => `Tool calls · ${name}`,
  result: (name: string) => `Tool results · ${name}`,
  reasoning: 'Reasoning data (opaque)'
}

/**
 * Gemini contents: grouped by what they are. The last user turn's own text is "New message"; thought
 * signatures are opaque (their token cost is unknown, shown with size only).
 */
export function geminiHistorySections(contents: { role: string; parts: GPart[] }[]): InputSection[] {
  const b = new Bucket()
  const lastUser = contents.length && contents[contents.length - 1].role === 'user' ? contents.length - 1 : -1
  contents.forEach((c, i) => {
    for (const p of c.parts) {
      if (p.functionCall) b.add('history', H.call(p.functionCall.name), JSON.stringify(p.functionCall.args ?? {}))
      else if (p.functionResponse) {
        const r = p.functionResponse.response
        const text = typeof r?.result === 'string' ? r.result : typeof r?.error === 'string' ? `Error: ${r.error}` : JSON.stringify(r)
        b.add('history', H.result(p.functionResponse.name), text)
      } else if (p.inlineData) {
        const f = fileTokens('gemini', p.inlineData.mimeType, p.inlineData.data)
        b.add('files', f.label, `(${f.label})`, f.tokens, true, p.inlineData.data.length)
      } else if (typeof p.text === 'string' && p.text) b.add('history', c.role === 'model' ? H.model : i === lastUser ? H.newUser : H.user, p.text)
      if (p.thoughtSignature) b.add('history', H.reasoning, `(thought signature, ${p.thoughtSignature.length} characters)`, 0, true, p.thoughtSignature.length)
    }
  })
  return b.sections()
}

type OItem = Record<string, unknown>

function contentText(content: unknown, b: Bucket, label: string): void {
  if (typeof content === 'string') return b.add('history', label, content)
  if (!Array.isArray(content)) return
  for (const c of content as OItem[]) {
    if ((c.type === 'input_text' || c.type === 'output_text') && typeof c.text === 'string') b.add('history', label, c.text)
    else if (c.type === 'input_file' && typeof c.file_data === 'string') {
      const [, mime = 'application/pdf', data = ''] = /^data:([^;]+);base64,(.*)$/s.exec(c.file_data) ?? []
      const f = fileTokens('openai', mime, data)
      b.add('files', `${String(c.filename ?? 'file')} (${f.label})`, `(${f.label})`, f.tokens, true, data.length)
    } else if (c.type === 'input_image' && typeof c.image_url === 'string') {
      const [, mime = 'image/png', data = ''] = /^data:([^;]+);base64,(.*)$/s.exec(c.image_url) ?? []
      const f = fileTokens('openai', mime, data)
      b.add('files', f.label, `(${f.label})`, f.tokens, true, data.length)
    }
  }
}

/** OpenAI Responses input items, grouped the same way as Gemini's. */
export function openaiHistorySections(items: OItem[]): InputSection[] {
  const b = new Bucket()
  const names = new Map<string, string>()
  for (const i of items) if (i.type === 'function_call') names.set(String(i.call_id), String(i.name))
  let lastUser = -1
  items.forEach((i, k) => {
    if (i.role === 'user') lastUser = k
    else if (i.role === 'assistant' || i.type === 'function_call') lastUser = -1
  })
  items.forEach((i, k) => {
    if (i.type === 'function_call') b.add('history', H.call(String(i.name)), String(i.arguments ?? ''))
    else if (i.type === 'function_call_output') b.add('history', H.result(names.get(String(i.call_id)) ?? 'unknown'), String(i.output ?? ''))
    else if (i.type === 'reasoning') {
      const enc = typeof i.encrypted_content === 'string' ? i.encrypted_content : ''
      const summary = Array.isArray(i.summary) ? (i.summary as OItem[]).map((s) => String(s.text ?? '')).join('\n') : ''
      b.add('history', H.reasoning, `(encrypted reasoning, ${enc.length} characters)${summary ? `\n${summary}` : ''}`, 0, true, enc.length)
    } else if (i.role === 'assistant') contentText(i.content, b, H.model)
    else if (i.role === 'user') contentText(i.content, b, k === lastUser ? H.newUser : H.user)
  })
  return b.sections()
}

export function totalTokens(sections: Pick<InputSection, 'tokens'>[]): number {
  return sections.reduce((s, x) => s + x.tokens, 0)
}

/** What a provider adds that the app does not see, for the note under a record. */
export function hiddenNote(provider: Provider, via: 'api' | 'cli', type: 'agent' | 'call'): string | undefined {
  if (provider === 'claude')
    return type === 'agent'
      ? "Claude Code keeps the conversation itself and adds its own system prompt and built-in tool definitions, so the history is not visible here: the gap to the reported count is Claude Code's part (mostly the earlier turns; cached reads cost a tenth)."
      : "Claude Code adds its own system prompt and tool definitions, and reads attached files itself, so the reported count is higher than what is shown."
  if (via === 'cli') return 'The Gemini CLI adds its own system prompt and tools and keeps the conversation itself, so the reported count is higher than what is shown.'
  return 'Everything sent is shown. Estimates are about four characters per token, so they differ a little from the reported count; opaque reasoning data and files are counted roughly or not at all.'
}

/** Totals per section label over many records (which parts cost the most input overall). */
export function aggregate(records: { sections: Pick<InputSection, 'group' | 'label' | 'tokens'>[] }[]): { group: InputGroup; label: string; tokens: number; calls: number }[] {
  const m = new Map<string, { group: InputGroup; label: string; tokens: number; calls: number }>()
  for (const r of records)
    for (const s of r.sections) {
      const key = `${s.group}\u0000${s.label}`
      const e = m.get(key) ?? { group: s.group, label: s.label, tokens: 0, calls: 0 }
      e.tokens += s.tokens
      e.calls++
      m.set(key, e)
    }
  return [...m.values()].sort((a, b) => b.tokens - a.tokens)
}

export function summarize(r: ModelInputRecord): ModelInputSummary {
  return { ...r, sections: r.sections.map(({ text: _t, ...s }) => s) }
}
