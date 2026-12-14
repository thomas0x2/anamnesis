// Turn model output (possibly partial, possibly sloppy) into well-formed domain objects.
// Rule: never crash the session on a bad field; repair what can be repaired, drop what cannot.
import { sanitizePlan } from './graph'
import {
  BLOCK_TYPES,
  CARD_KINDS,
  DEMO_IDS,
  INTERACTION_TYPES,
  PROOF_TASKS,
  type Block,
  type Card,
  type ChatReply,
  type GradeResult,
  type Interaction,
  type ModelUpdate,
  type Plan,
  type ProofSpec,
  type ProofStep,
  type ProofTask,
  type TutorStep
} from './types'
import { clamp, hashString, shuffle } from './util'
import { runLanguage, RUN_LIMITS } from './codeRun'
import { alignTable } from './table'

type Raw = Record<string, unknown>
const isObj = (x: unknown): x is Raw => !!x && typeof x === 'object' && !Array.isArray(x)
const s = (x: unknown): string => (typeof x === 'string' ? x : x === null || x === undefined ? '' : String(x))
const ns = (x: unknown): string | null => {
  const v = s(x).trim()
  return v ? v : null
}
/** Tool arguments sometimes arrive with a nested array or object sent as a JSON string; parse those back. */
export function jsonish(x: unknown): unknown {
  if (typeof x !== 'string') return x
  const t = x.trim()
  if (!/^[[{][\s\S]*[\]}]$/.test(t)) return x
  try {
    return JSON.parse(t)
  } catch {
    return x
  }
}
const strArr = (x: unknown): string[] => (Array.isArray(x) ? x.map(s).map((v) => v.trim()).filter(Boolean) : [])
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && x.trim() && Number.isFinite(Number(x)) ? Number(x) : null)

export interface NormalizeContext {
  conceptIds: Set<string>
  defaultConceptId: string | null
}

function stripMathDelims(latex: string): string {
  return latex
    .trim()
    .replace(/^\$\$([\s\S]*)\$\$$/, '$1')
    .replace(/^\\\[([\s\S]*)\\\]$/, '$1')
    .replace(/^\$([\s\S]*)\$$/, '$1')
    .trim()
}

/** Widget code as the frame runs it: fences stripped, size bounded (a widget is a few dozen lines). */
export function widgetCode(x: unknown): string | null {
  if (typeof x !== 'string') return null
  const code = x.trim()
  if (!code) return null
  const bare = code.replace(/^```[\w-]*\s*/, '').replace(/```\s*$/, '').trim()
  return bare && bare.length <= 24_000 ? bare : null
}

export function normalizeBlock(raw: unknown): Block | null {
  raw = jsonish(raw)
  if (typeof raw === 'string') return raw.trim() ? { type: 'text', md: raw } : null
  if (!isObj(raw)) return null
  let type = s(raw.type) as Block['type']
  if (!(BLOCK_TYPES as readonly string[]).includes(type)) type = raw.latex ? 'equation' : 'text'
  const b: Block = { type }
  const md = ns(raw.md) ?? ns(raw.text) ?? ns(raw.content)
  switch (type) {
    case 'text':
      if (!md) return null
      b.md = md
      return b
    case 'equation': {
      const latex = ns(raw.latex) ?? md
      if (!latex) return null
      b.latex = stripMathDelims(latex)
      b.md = ns(raw.md) && ns(raw.latex) ? md : null
      return b
    }
    case 'callout': {
      if (!md) return null
      b.md = md
      const tone = s(raw.tone)
      b.tone = (['info', 'insight', 'warning', 'example'].includes(tone) ? tone : 'info') as Block['tone']
      return b
    }
    case 'steps': {
      const items = strArr(raw.items)
      if (!items.length) return md ? { type: 'text', md } : null
      b.items = items
      b.md = md
      return b
    }
    case 'plot': {
      const p = isObj(raw.plot) ? raw.plot : null
      if (!p) return null
      let xMin = num(p.xMin) ?? -1
      let xMax = num(p.xMax) ?? 1
      if (xMax <= xMin) [xMin, xMax] = [Math.min(xMin, xMax), Math.max(xMin, xMax) + 1]
      const series = (Array.isArray(p.series) ? p.series : [])
        .filter(isObj)
        .map((q) => ({
          label: ns(q.label),
          expr: ns(q.expr),
          points: Array.isArray(q.points)
            ? (q.points as unknown[]).filter((pt): pt is number[] => Array.isArray(pt) && pt.length >= 2 && pt.every((v) => typeof v === 'number'))
            : null,
          style: (['line', 'dashed', 'points'].includes(s(q.style)) ? s(q.style) : null) as 'line' | 'dashed' | 'points' | null
        }))
        .filter((q) => q.expr || (q.points && q.points.length))
      if (!series.length) return null
      b.plot = {
        title: ns(p.title),
        xLabel: ns(p.xLabel),
        yLabel: ns(p.yLabel),
        xMin,
        xMax,
        yMin: num(p.yMin),
        yMax: num(p.yMax),
        logX: p.logX === true,
        logY: p.logY === true,
        series
      }
      b.md = md
      return b
    }
    case 'demo': {
      const d = isObj(raw.demo) ? raw.demo : null
      const id = s(d?.id ?? raw.id)
      if (!(DEMO_IDS as readonly string[]).includes(id)) return md ? { type: 'text', md } : null
      let params = d?.params
      if (isObj(params)) params = JSON.stringify(params)
      b.demo = { id, params: ns(params), caption: ns(d?.caption) ?? md }
      return b
    }
    case 'mermaid': {
      const src = md ?? ns(raw.code)
      if (!src) return null
      b.md = src.replace(/^```mermaid\s*/i, '').replace(/```\s*$/, '').trim()
      return b
    }
    case 'widget': {
      const wj = jsonish(raw.widget)
      const w = isObj(wj) ? wj : raw
      const code = widgetCode(w.code ?? raw.code)
      if (!code) return md ? { type: 'text', md } : null
      const h = num(w.height ?? raw.height)
      b.widget = { title: ns(w.title) ?? ns(raw.title), code, caption: ns(w.caption) ?? md, height: h === null ? null : clamp(h, 120, 720) }
      return b
    }
    case 'sketch': {
      // a sketch written against the widget kit is a widget
      const kitCode = widgetCode(raw.code)
      if (kitCode) return normalizeBlock({ ...raw, type: 'widget' })
      const html = ns(raw.html)
      if (!html) return null
      b.html = html
      b.height = clamp(num(raw.height) ?? 320, 120, 720)
      b.md = md
      return b
    }
    case 'script': {
      const page = num(raw.page)
      if (page === null) return null
      b.page = Math.round(page)
      b.label = ns(raw.label)
      b.md = md
      return b
    }
    case 'code': {
      // code may come as { language, source }, as a plain string, or with source and language beside type
      const code = jsonish(raw.code)
      const c = isObj(code) ? code : null
      const source = ns(c?.source) ?? (typeof code === 'string' ? ns(code) : null) ?? ns(raw.source) ?? md
      if (!source) return null
      b.code = { language: ns(c?.language) ?? ns(raw.language) ?? 'python', source: source.replace(/^```\w*\s*/, '').replace(/```\s*$/, '') }
      return b
    }
    case 'run': {
      // { run: { language, source, ... } }, or the fields beside type, or a code object with a language
      const rj = jsonish(raw.run)
      const r = isObj(rj) ? rj : isObj(raw.code) ? (raw.code as Record<string, unknown>) : raw
      const source = (ns(r.source) ?? (typeof raw.code === 'string' ? ns(raw.code) : null) ?? '').replace(/^```[\w+-]*\s*/, '').replace(/```\s*$/, '')
      const language = runLanguage(r.language ?? raw.language)
      if (!source.trim()) return null
      if (!language) return { type: 'code', code: { language: ns(r.language) ?? null, source } }
      const flags = strArr(r.flags)
      b.run = {
        language,
        source: source.slice(0, RUN_LIMITS.maxSourceChars),
        title: ns(r.title) ?? ns(raw.title),
        caption: ns(r.caption) ?? md,
        stdin: ns(r.stdin),
        harness: language === 'asm' ? ns(r.harness) : null,
        flags: flags.length ? flags : null,
        emitAsm: (language === 'c' || language === 'cpp') && r.emitAsm === true,
        autoRun: r.autoRun === true,
        linux: r.linux === true
      }
      return b
    }
    case 'table': {
      const t = isObj(raw.table) ? raw.table : null
      // Keep empty header cells: an empty first header is the corner above the row labels.
      const headers = Array.isArray(t?.headers) ? (t!.headers as unknown[]).map((h) => s(h).trim()) : []
      const rows = Array.isArray(t?.rows) ? (t!.rows as unknown[]).filter(Array.isArray).map((r) => (r as unknown[]).map(s)) : []
      if (!headers.some(Boolean) && !rows.length) return null
      b.table = alignTable(headers, rows)
      b.md = md
      return b
    }
  }
  return null
}

const LETTERS = 'abcdefghij'

export function normalizeInteraction(raw: unknown, ctx: NormalizeContext): Interaction | null {
  raw = jsonish(raw)
  if (!isObj(raw)) return null
  let type = s(raw.type) as Interaction['type']
  if (!(INTERACTION_TYPES as readonly string[]).includes(type)) type = 'free'
  const prompt = s(raw.prompt).trim()
  const hints = strArr(raw.hints).slice(0, 5)
  const solution = s(raw.solution).trim()
  let conceptIds = strArr(raw.conceptIds).filter((c) => ctx.conceptIds.has(c))
  if (!conceptIds.length && ctx.defaultConceptId) conceptIds = [ctx.defaultConceptId]
  const lvl = num(raw.level)
  const it: Interaction = {
    type,
    prompt,
    hints,
    solution,
    explain: ns(raw.explain),
    confidence: raw.confidence !== false,
    conceptIds,
    level: lvl === null ? null : clamp(Math.round(lvl), 1, 5),
    cue: (['familiar', 'shifted', 'novel'].includes(s(raw.cue)) ? s(raw.cue) : null) as Interaction['cue'],
    allowVoice: raw.allowVoice === true,
    rubric: strArr(raw.rubric),
    modelAnswer: ns(raw.modelAnswer)
  }
  const asFree = (): Interaction => ({
    ...it,
    type: 'free',
    options: null,
    rubric: it.rubric?.length ? it.rubric : solution ? [solution.slice(0, 200)] : [],
    modelAnswer: it.modelAnswer ?? (solution || null),
    allowVoice: true
  })
  switch (type) {
    case 'continue':
      return { ...it, confidence: false, hints: [], solution: '' }
    case 'mcq': {
      const optsIn = jsonish(raw.options)
      const rawOpts = Array.isArray(optsIn) ? optsIn : []
      const opts = rawOpts
        .map((o, i) =>
          typeof o === 'string'
            ? { id: LETTERS[i] ?? `o${i}`, md: o, correct: false, feedback: '' }
            : isObj(o)
              ? { id: s(o.id).trim() || LETTERS[i] || `o${i}`, md: s(o.md ?? o.text).trim(), correct: o.correct === true, feedback: s(o.feedback).trim() }
              : null
        )
        .filter((o): o is NonNullable<typeof o> => !!o && !!o.md)
      const ids = new Set<string>()
      for (const [i, o] of opts.entries()) {
        if (ids.has(o.id)) o.id = `${o.id}${i}`
        ids.add(o.id)
      }
      const nCorrect = opts.filter((o) => o.correct).length
      if (opts.length < 2 || nCorrect === 0) return asFree()
      const mcs = Array.isArray(raw.misconceptions)
        ? raw.misconceptions.filter(isObj).map((m) => ({ optionId: s(m.optionId), text: s(m.text).trim() })).filter((m) => ids.has(m.optionId) && m.text)
        : []
      // Models tend to put the right answer first: the app decides the order (stable for the same question) and
      // letters the options a, b, c... in the order they are shown.
      const order = shuffle(opts, hashString(prompt + '\n' + opts.map((o) => o.md).join('\n')))
      const relabel = new Map(order.map((o, i) => [o.id, LETTERS[i] ?? `o${i}`]))
      return {
        ...it,
        options: order.map((o) => ({ ...o, id: relabel.get(o.id)! })),
        multi: raw.multi === true || nCorrect > 1,
        misconceptions: mcs.map((m) => ({ ...m, optionId: relabel.get(m.optionId)! }))
      }
    }
    case 'numeric': {
      const a = isObj(raw.answer) ? raw.answer : null
      const value = ns(a?.value ?? raw.answer)
      if (!value) return asFree()
      return { ...it, answer: { value, tolerance: num(a?.tolerance), relative: a?.relative === true } }
    }
    case 'order': {
      const items = strArr(raw.items)
      if (items.length < 2) return asFree()
      return { ...it, items: [...new Set(items)] }
    }
    case 'fill': {
      let template = s(raw.template)
      const blanks = (Array.isArray(raw.blanks) ? raw.blanks : [])
        .filter(isObj)
        .map((b, i) => ({ id: s(b.id).trim() || String(i + 1), accepted: strArr(b.accepted) }))
        .filter((b) => b.accepted.length)
      if (!template || !blanks.length) return asFree()
      // make sure every blank appears as [[id]] in the template; map positional markers if needed
      const markers = [...template.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1])
      if (blanks.some((b) => !markers.includes(b.id))) {
        if (markers.length === blanks.length) {
          blanks.forEach((b, i) => (b.id = markers[i]))
        } else if (markers.length === 0) {
          template = template + '\n\n' + blanks.map((b) => `[[${b.id}]]`).join(' ')
        } else return asFree()
      }
      return { ...it, template, blanks }
    }
    case 'free':
      return asFree()
    case 'proof': {
      const proof = normalizeProof(raw.proof ?? raw)
      if (!proof) return asFree()
      return { ...it, proof, prompt: prompt || 'Work through the proof.', allowVoice: true }
    }
  }
  return asFree()
}

/**
 * A proof card's spec. Steps without text are dropped; a fill step whose blanks are missing from its text (or have no
 * accepted answers) is shown instead, a why step without a reason too; in an arranged proof written steps are shown
 * (an empty box has no place in the order). Returns null when fewer than two steps remain or nothing is left to do.
 */
export function normalizeProof(raw: unknown): ProofSpec | null {
  raw = jsonish(raw)
  if (!isObj(raw)) return null
  const claim = s(raw.claim).trim()
  const arrange = raw.arrange === true
  const rawSteps = jsonish(raw.steps)
  const ids = new Set<string>()
  const steps: ProofStep[] = (Array.isArray(rawSteps) ? rawSteps : [])
    .map((x, i): ProofStep | null => {
      if (typeof x === 'string') x = { md: x, task: 'shown' }
      if (!isObj(x)) return null
      const md = s(x.md ?? x.text ?? x.statement).trim()
      if (!md) return null
      let id = s(x.id).trim() || String(i + 1)
      if (ids.has(id)) id = `${id}_${i}`
      ids.add(id)
      let task = (PROOF_TASKS as readonly string[]).includes(s(x.task)) ? (s(x.task) as ProofTask) : 'shown'
      const why = ns(x.why)
      const blanks = (Array.isArray(x.blanks) ? x.blanks : [])
        .filter(isObj)
        .map((b, j) => ({ id: s(b.id).trim() || String(j + 1), accepted: strArr(b.accepted) }))
        .filter((b) => b.accepted.length && md.includes(`[[${b.id}]]`))
      if (task === 'fill' && !blanks.length) task = 'shown'
      if (task === 'why' && !why) task = 'shown'
      if (task === 'write' && arrange) task = 'shown'
      return { id, md: task === 'fill' ? md : md.replace(/\[\[([^\]]+)\]\]/g, '…'), why, task, blanks: task === 'fill' ? blanks : null, nudge: ns(x.nudge) }
    })
    .filter((x): x is ProofStep => !!x)
  if (!claim || steps.length < 2) return null
  if (!arrange && steps.every((x) => x.task === 'shown')) return null
  return { claim, given: ns(raw.given), arrange, steps, reasons: strArr(raw.reasons) }
}

export function normalizeCard(raw: unknown, ctx: NormalizeContext): Card | null {
  if (!isObj(raw)) return null
  let kind = s(raw.kind) as Card['kind']
  if (!(CARD_KINDS as readonly string[]).includes(kind)) kind = 'explain'
  const rawBlocks = jsonish(raw.blocks)
  const blocks = (Array.isArray(rawBlocks) ? rawBlocks : isObj(rawBlocks) ? [rawBlocks] : []).map(normalizeBlock).filter((b): b is Block => !!b)
  let interaction = normalizeInteraction(raw.interaction, ctx)
  // a code snippet put on the interaction itself (not a schema field) still belongs above the question
  const ia = jsonish(raw.interaction)
  if (isObj(ia) && ia.code) {
    const cb = normalizeBlock({ type: 'code', code: ia.code, language: ia.language })
    if (cb && !blocks.some((b) => b.type === 'code' && b.code?.source === cb.code?.source)) blocks.push(cb)
  }
  if (interaction && !interaction.prompt && interaction.type !== 'continue') {
    interaction.prompt = kind === 'predict' ? 'What do you predict?' : 'Your answer:'
  }
  if (!interaction) interaction = { type: 'continue', prompt: '', hints: [], solution: '', confidence: false, conceptIds: ctx.defaultConceptId ? [ctx.defaultConceptId] : [] }
  if (!blocks.length && interaction.type === 'continue') return null
  return { kind, title: ns(raw.title), nodeId: ns(raw.nodeId), blocks, interaction, speech: ns(raw.speech) }
}

export function normalizePlan(raw: unknown, ctx: NormalizeContext): Plan | null {
  if (!isObj(raw) || !Array.isArray(raw.nodes)) return null
  const nodes = raw.nodes
    .filter(isObj)
    .map((n, i) => ({
      id: s(n.id).trim() || `n${i + 1}`,
      title: s(n.title).trim() || `Step ${i + 1}`,
      detail: s(n.detail).trim(),
      kind: (['known', 'shaky', 'new', 'goal'].includes(s(n.kind)) ? s(n.kind) : 'new') as Plan['nodes'][number]['kind'],
      requires: strArr(n.requires),
      conceptId: ns(n.conceptId) && ctx.conceptIds.has(s(n.conceptId)) ? s(n.conceptId) : null
    }))
  if (!nodes.length) return null
  return sanitizePlan({ goal: s(raw.goal).trim(), approach: s(raw.approach).trim(), nodes })
}

export function normalizeModelUpdate(raw: unknown, ctx: NormalizeContext): ModelUpdate | null {
  if (!isObj(raw)) return null
  const notes = (Array.isArray(raw.notes) ? raw.notes : [])
    .filter(isObj)
    .map((n) => ({ conceptId: s(n.conceptId), note: s(n.note).trim() }))
    .filter((n) => ctx.conceptIds.has(n.conceptId) && n.note)
  const misconceptions = (Array.isArray(raw.misconceptions) ? raw.misconceptions : [])
    .filter(isObj)
    .map((m) => ({ conceptId: s(m.conceptId), text: s(m.text).trim(), status: (s(m.status) === 'resolved' ? 'resolved' : 'active') as 'active' | 'resolved' }))
    .filter((m) => ctx.conceptIds.has(m.conceptId) && m.text)
  const profile = strArr(raw.profile).slice(0, 3)
  return { notes, misconceptions, profile }
}

export function normalizeStep(raw: unknown, ctx: NormalizeContext): TutorStep {
  const r = isObj(raw) ? raw : {}
  const cards = (Array.isArray(r.cards) ? r.cards : []).map((c) => normalizeCard(c, ctx)).filter((c): c is Card => !!c)
  const control = isObj(r.control) ? r.control : {}
  const next = (['continue', 'phase_done', 'session_done'].includes(s(control.next)) ? s(control.next) : 'continue') as TutorStep['control']['next']
  const nodeStatus = (['done', 'shaky', 'needs_more'].includes(s(control.nodeStatus)) ? s(control.nodeStatus) : null) as TutorStep['control']['nodeStatus']
  return {
    assessment: ns(r.assessment),
    cards,
    plan: normalizePlan(r.plan, ctx),
    model: normalizeModelUpdate(r.model, ctx),
    control: { next, nodeId: ns(control.nodeId), nodeStatus }
  }
}

/** Cards that are complete in a streaming partial step (all but the last, unless later keys exist). */
export function completeCardsFromPartial(partial: unknown, ctx: NormalizeContext): Card[] {
  if (!isObj(partial) || !Array.isArray(partial.cards)) return []
  const closed = 'plan' in partial || 'model' in partial || 'control' in partial
  const raws = closed ? partial.cards : partial.cards.slice(0, -1)
  return raws.map((c) => normalizeCard(c, ctx)).filter((c): c is Card => !!c)
}

export function normalizeGrade(raw: unknown): GradeResult {
  const r = isObj(raw) ? raw : {}
  const score = clamp(num(r.score) ?? 0, 0, 1)
  const v = s(r.verdict)
  const verdict = (['correct', 'partial', 'incorrect'].includes(v) ? v : score >= 0.8 ? 'correct' : score >= 0.4 ? 'partial' : 'incorrect') as GradeResult['verdict']
  return { score, verdict, feedback: s(r.feedback).trim(), missing: strArr(r.missing), misconceptions: strArr(r.misconceptions) }
}

export function normalizeChat(raw: unknown): ChatReply {
  const r = isObj(raw) ? raw : {}
  const blocks = (Array.isArray(r.blocks) ? r.blocks : []).map(normalizeBlock).filter((b): b is Block => !!b)
  return { blocks: blocks.length ? blocks : [{ type: 'text', md: s(r.text) || '…' }], speech: ns(r.speech) }
}

/** One claim of an option, compared loosely (case, spacing, final punctuation). */
function claimKey(x: string): string {
  return x.toLowerCase().replace(/\s+/g, ' ').replace(/^[\s,.;:]+|[\s,.;:!]+$/g, '').trim()
}

/** An option split into its claims: at semicolons and sentence ends (outside code and math). */
export function optionClaims(md: string): string[] {
  const out: string[] = []
  let cur = ''
  let code = false
  let math = false
  for (let i = 0; i < md.length; i++) {
    const ch = md[i]
    if (ch === '`') code = !code
    else if (ch === '$' && !code) math = !math
    const next = md[i + 1] ?? ''
    if (!code && !math && (ch === ';' || (ch === '.' && /\s/.test(next))) ) {
      if (ch === '.') cur += ch
      out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  out.push(cur)
  return out.map(claimKey).filter((c) => c.length >= 3)
}

/**
 * Whether a single-answer MCQ gives its answer away by its structure: options built from part-claims where the
 * correct one shares more of its claims with the other options than any distractor does. The classic case is
 * "A; B" (correct) against "A; not B" and "not A; B": the answer is the option whose halves each appear twice.
 * Returns a note for the tutor, or null when the options are fine.
 */
export function mcqGiveaway(it: Pick<Interaction, 'type' | 'options' | 'multi'>): string | null {
  const opts = it.options ?? []
  if (it.type !== 'mcq' || it.multi || opts.length < 3 || opts.filter((o) => o.correct).length !== 1) return null
  const claims = opts.map((o) => new Set(optionClaims(o.md)))
  const shared = claims.map((cs, i) => [...cs].filter((c) => claims.some((other, j) => j !== i && other.has(c))).length)
  const ci = opts.findIndex((o) => o.correct)
  const best = Math.max(...shared.filter((_, i) => i !== ci))
  if (shared[ci] < 2 || shared[ci] <= best) return null
  return (
    'This question was not shown: its options give the answer away. The correct option is the only one whose parts all appear in other options ' +
    '(each distractor changes one part of it), so the learner can pick it without knowing the material. Ask it again with options that do not leak: ' +
    'ask the parts as separate questions, or offer every combination of the parts, or write each option as one whole claim with its own plausible misconception.'
  )
}
