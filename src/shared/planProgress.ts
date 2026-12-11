// Agent sessions: the dependency tree in the side panel follows the learner's answers, not only the tutor's
// update_plan calls. The tutor often skips the bookkeeping call (it goes straight from a passed check to the next
// card, or to the wrap-up), which left a step showing "now" and the goal never learned.
import { effectiveScore } from './mastery'
import type { PlanNodeState, PlanState, StepRecord } from './types'

/** A graded answer on a teaching check passes at this effective score (as in guided sessions). */
export const NODE_PASS = 0.6

interface Evidence {
  /** the last graded check on each node: passed or not */
  last: Record<string, boolean>
  /** the explain-back of the whole chain passed */
  reflectPassed: boolean
}

function collect(ps: PlanState, steps: StepRecord[], currentNodeId: string | null): Evidence {
  const ids = new Set(ps.plan.nodes.map((n) => n.id))
  const last: Record<string, boolean> = {}
  let reflectPassed = false
  // the node being taught: cards without a nodeId belong to the node the cards before them were for
  let current: string | null = null
  for (const rec of steps) {
    rec.step.cards.forEach((c, i) => {
      const own = c.nodeId && ids.has(c.nodeId) ? c.nodeId : rec.nodeId && ids.has(rec.nodeId) ? rec.nodeId : null
      if (own && !rec.side) current = own
      const r = rec.responses[i]
      if (!r || r.score === null || !c.interaction || c.interaction.type === 'continue') return
      const passed = effectiveScore(r.score, r.hintsUsed ?? 0, r.attempts ?? 1, r.revealed ?? false) >= NODE_PASS
      if (c.kind === 'reflect') {
        reflectPassed = passed
        return
      }
      if (c.kind !== 'check') return
      // a quick check in a side lesson only counts when the tutor named the node
      const node = own ?? (rec.side ? null : (current ?? currentNodeId))
      if (node) last[node] = passed
    })
  }
  return { last, reflectPassed }
}

/**
 * The node states the evidence supports. live: a node whose last check passed is learned, and the goal is learned
 * once every step before it was worked through and its own check or the explain-back passed. final (the session ends): in addition,
 * nothing stays "now": a node in progress whose last check failed is shaky, one without any check goes back to pending.
 * Returns null when nothing changes.
 */
export function settlePlan(
  ps: PlanState,
  steps: StepRecord[],
  opts: { currentNodeId?: string | null; final?: boolean } = {}
): Record<string, PlanNodeState> | null {
  const ev = collect(ps, steps, opts.currentNodeId ?? null)
  const next = { ...ps.nodeState }
  const goal = ps.plan.nodes.find((n) => n.kind === 'goal')
  for (const n of ps.plan.nodes) {
    if (n === goal) continue
    const st = next[n.id] ?? 'pending'
    if (st === 'known' || st === 'done' || st === 'skipped') continue
    if (ev.last[n.id] === true) next[n.id] = 'done'
    else if (opts.final && st === 'active') next[n.id] = ev.last[n.id] === false ? 'shaky' : 'pending'
  }
  if (goal) {
    const st = next[goal.id] ?? 'pending'
    if (st !== 'done' && st !== 'known' && st !== 'skipped') {
      const before = ps.plan.nodes.filter((n) => n !== goal)
      // every step before it was worked through (a shaky one too: it gets its review later)
      const ready = before.every((n) => ['known', 'done', 'skipped', 'shaky'].includes(next[n.id] ?? 'pending'))
      if (ready && (ev.last[goal.id] === true || ev.reflectPassed)) next[goal.id] = 'done'
      else if (opts.final && st === 'active') next[goal.id] = ev.last[goal.id] === false ? 'shaky' : 'pending'
    }
  }
  const changed = Object.keys(next).some((k) => next[k] !== ps.nodeState[k])
  return changed ? next : null
}
