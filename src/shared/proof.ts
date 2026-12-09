// Proof cards: the learner works through a proof step by step. Steps can be put in order (arrange), completed
// (fill blanks), justified (pick the reason from a bank) or written (graded by the model against the reference step).
// Closed parts are graded here, at once; written steps go to the model in one call. After a wrong attempt the learner
// sees which parts are off and the step's nudge, never the answer, until the card is final.
import { blankMatches, gradeOrder } from './grading'
import type { Interaction, ProofSpec, ProofStep } from './types'
import { hashString, shuffle, truncate } from './util'

export interface ProofAnswer {
  kind: 'proof'
  /** step ids in the learner's order (arrange); the reference order otherwise */
  order: string[]
  /** step id → blank id → value */
  fills: Record<string, Record<string, string>>
  /** step id → the reason picked from the bank */
  whys: Record<string, string>
  /** step id → the step as the learner wrote (or said) it */
  writes: Record<string, string>
  /** the model's grades of the written steps, kept with the answer so a finished card can show them again */
  written?: Record<string, WriteGrade>
}

export interface WriteGrade {
  score: number
  feedback: string
}

export interface ProofStepMark {
  fill?: Record<string, boolean>
  why?: boolean
  write?: WriteGrade
}

export interface ProofMarks {
  /** arrange: score of the order and the first position (0-based) whose step is out of place */
  order: { score: number; exact: boolean; firstWrong: number | null } | null
  steps: Record<string, ProofStepMark>
  /** the answer these marks are for: a part the learner has changed since loses its mark */
  at?: ProofAnswer
}

/** Steps the learner has to do something with. */
export const activeSteps = (p: ProofSpec): ProofStep[] => p.steps.filter((s) => s.task !== 'shown')

/** The justifications offered for why steps: every step's reason plus the distractors, in a stable shuffled order. */
export function reasonBank(p: ProofSpec): string[] {
  const all = [...p.steps.map((s) => s.why ?? ''), ...(p.reasons ?? [])].map((x) => x.trim()).filter(Boolean)
  const uniq = [...new Set(all)]
  return shuffle(uniq, hashString(p.claim + '\n' + uniq.join('\n')))
}

/** The learner's starting order: shuffled for arrange (never already right), the reference order otherwise. */
export function startOrder(p: ProofSpec): string[] {
  const ids = p.steps.map((s) => s.id)
  if (!p.arrange || ids.length < 2) return ids
  let s = shuffle(ids, hashString(p.claim + ids.join(',')))
  if (s.every((x, i) => x === ids[i])) s = [...s.slice(1), s[0]]
  return s
}

export const emptyProofAnswer = (p: ProofSpec): ProofAnswer => ({ kind: 'proof', order: startOrder(p), fills: {}, whys: {}, writes: {} })

/** True when every part the learner has to do has an answer. */
export function proofComplete(p: ProofSpec, a: ProofAnswer): boolean {
  return activeSteps(p).every((s) => {
    if (s.task === 'fill') return (s.blanks ?? []).every((b) => (a.fills[s.id]?.[b.id] ?? '').trim())
    if (s.task === 'why') return !!a.whys[s.id]
    if (s.task === 'write') return !!(a.writes[s.id] ?? '').trim()
    return true
  })
}

/** Marks for the closed parts (order, blanks, reasons); written steps are marked from the model's grades. */
export function markProof(p: ProofSpec, a: ProofAnswer, written: Record<string, WriteGrade> = {}): ProofMarks {
  let order: ProofMarks['order'] = null
  if (p.arrange) {
    const ref = p.steps.map((s) => s.id)
    const g = gradeOrder(ref, a.order)
    const firstWrong = a.order.findIndex((id, i) => id !== ref[i])
    order = { score: g.score, exact: g.verdict === 'correct', firstWrong: firstWrong < 0 ? null : firstWrong }
  }
  const steps: Record<string, ProofStepMark> = {}
  for (const s of activeSteps(p)) {
    if (s.task === 'fill') {
      const fill: Record<string, boolean> = {}
      for (const b of s.blanks ?? []) fill[b.id] = blankMatches(b.accepted, a.fills[s.id]?.[b.id] ?? '')
      steps[s.id] = { fill }
    } else if (s.task === 'why') steps[s.id] = { why: !!a.whys[s.id] && norm(a.whys[s.id]) === norm(s.why ?? '') }
    else if (s.task === 'write' && written[s.id]) steps[s.id] = { write: written[s.id] }
  }
  return { order, steps }
}

const norm = (x: string): string => x.trim().replace(/\s+/g, ' ')

/** A written step counts as right from this score on. */
export const WRITE_PASS = 0.8

/** One score for the whole proof: the mean over its parts (the order, each blank step, reason and written step). */
export function scoreProof(p: ProofSpec, m: ProofMarks): { score: number; verdict: 'correct' | 'partial' | 'incorrect' } {
  const parts: { score: number; ok: boolean }[] = []
  if (m.order) parts.push({ score: m.order.score, ok: m.order.exact })
  for (const s of activeSteps(p)) {
    const mk = m.steps[s.id]
    if (s.task === 'fill') {
      const v = Object.values(mk?.fill ?? {})
      const ok = v.filter(Boolean).length
      parts.push({ score: v.length ? ok / v.length : 0, ok: v.length > 0 && ok === v.length })
    } else if (s.task === 'why') parts.push({ score: mk?.why ? 1 : 0, ok: !!mk?.why })
    else if (s.task === 'write') parts.push({ score: mk?.write?.score ?? 0, ok: (mk?.write?.score ?? 0) >= WRITE_PASS })
  }
  if (!parts.length) return { score: 1, verdict: 'correct' }
  if (parts.every((x) => x.ok)) return { score: 1, verdict: 'correct' }
  const score = Math.min(0.9, parts.reduce((t, x) => t + x.score, 0) / parts.length)
  return { score: Math.round(score * 100) / 100, verdict: score >= 0.4 ? 'partial' : 'incorrect' }
}

/** Nudges after a wrong attempt: where to look, never the answer. */
export function proofNudges(p: ProofSpec, m: ProofMarks): string[] {
  const out: string[] = []
  if (m.order && !m.order.exact) {
    const k = m.order.firstWrong ?? 0
    out.push(
      k === 0
        ? 'The proof does not start right yet: which step needs nothing but the hypotheses?'
        : `The order holds up to position ${k}. From position ${k + 1} on, check what each step relies on: it can only use what comes before it.`
    )
  }
  const n = (s: ProofStep): number => p.steps.indexOf(s) + 1
  const wrongFill = activeSteps(p).filter((s) => s.task === 'fill' && Object.values(m.steps[s.id]?.fill ?? {}).some((x) => !x))
  const wrongWhy = activeSteps(p).filter((s) => s.task === 'why' && !m.steps[s.id]?.why)
  if (wrongFill.length) out.push(`Check the marked blank${wrongFill.length > 1 ? 's' : ''} in step${wrongFill.length > 1 ? 's' : ''} ${wrongFill.map(n).join(', ')}.`)
  if (wrongWhy.length) out.push(`The reason for step${wrongWhy.length > 1 ? 's' : ''} ${wrongWhy.map(n).join(', ')} does not carry ${wrongWhy.length > 1 ? 'them' : 'it'}: what exactly does the step use?`)
  return out
}

/** What the tutor (and the transcript) learns from a proof answer. */
export function describeProofAnswer(p: ProofSpec, a: ProofAnswer, m: ProofMarks): string {
  const parts: string[] = []
  if (m.order) parts.push(m.order.exact ? 'order ✓' : `order ✗ (gave ${a.order.map((id) => p.steps.findIndex((s) => s.id === id) + 1).join(',')}; first slip at position ${(m.order.firstWrong ?? 0) + 1})`)
  p.steps.forEach((s, i) => {
    const mk = m.steps[s.id]
    if (s.task === 'fill')
      parts.push(`step ${i + 1} blanks ${(s.blanks ?? []).map((b) => `[${b.id}]=${truncate(a.fills[s.id]?.[b.id] ?? '', 40) || '∅'} ${mk?.fill?.[b.id] ? '✓' : '✗'}`).join(' ')}`)
    else if (s.task === 'why') parts.push(`step ${i + 1} reason "${truncate(a.whys[s.id] ?? '', 60)}" ${mk?.why ? '✓' : `✗ (key: ${truncate(s.why ?? '', 60)})`}`)
    else if (s.task === 'write') parts.push(`step ${i + 1} written "${truncate(a.writes[s.id] ?? '', 200)}" ${mk?.write ? `${Math.round(mk.write.score * 100)}%${mk.write.feedback ? `: ${truncate(mk.write.feedback, 160)}` : ''}` : 'not graded'}`)
  })
  return parts.join('; ')
}

/** The model's task: grade the steps the learner wrote, each against its reference step in the context of the proof. */
export function buildProofGradePrompt(it: Interaction, a: ProofAnswer, toGrade: string[], attempt: number, previous: Record<string, WriteGrade>): string {
  const p = it.proof!
  const lines = p.steps.map((s, i) => {
    const mine = toGrade.includes(s.id)
    const ref = `${s.md.replace(/\[\[([^\]]+)\]\]/g, (_m, id: string) => s.blanks?.find((b) => b.id === id.trim())?.accepted[0] ?? '…')}${s.why ? ` (because: ${s.why})` : ''}`
    return mine
      ? `Step ${i + 1} [id ${s.id}], TO GRADE. Reference: ${ref}\n  Learner wrote: """${(a.writes[s.id] ?? '').slice(0, 1500)}"""${previous[s.id] ? `\n  Your feedback on the previous attempt: ${previous[s.id].feedback}` : ''}`
      : `Step ${i + 1}: ${ref}`
  })
  return [
    '# Your task: GRADE the written steps of a proof',
    'Do not produce cards. The learner is working through the proof below; some steps were given, and they wrote the steps marked TO GRADE themselves (often transcribed from speech: ignore filler words and transcription slips in formulas). Grade each such step on its own: does it state what the reference step establishes (or something equivalent that carries the proof just as well) and give a valid reason? An argument that differs from the reference but is correct and fits the surrounding steps counts as correct. score 0..1: 1 = right and justified, 0.5 = the right idea with a gap (missing justification, wrong constant, a case left out), 0 = wrong, circular, or assumes what is to be shown. feedback per step: one or two sentences in Markdown with LaTeX; for a score below 0.8 a nudge (a question, or the hypothesis or definition to look at), never the step itself. misconceptions: wrong beliefs visible in what they wrote, phrased as the belief (e.g. "thinks pointwise convergence preserves continuity").',
    `\nItem: ${it.prompt}`,
    `Claim: ${p.claim}`,
    p.given ? `Given: ${p.given}` : '',
    attempt > 1 ? `This is attempt ${attempt}.` : '',
    '\nThe proof (reference, for you only):',
    ...lines,
    it.solution ? `\nWorked solution (for you only): ${it.solution}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}
