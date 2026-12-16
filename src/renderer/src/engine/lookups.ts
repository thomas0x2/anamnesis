// Look-ups the tutor agent and the app-wide assistant share: the course materials, the course map and the learner model.
import type { AgentToolResult } from '@shared/agentTypes'
import { getConcept } from '@shared/mastery'
import { conceptModelLine, conceptPlaces, pageHeader } from '@shared/prompts'
import { dueConcepts } from '@shared/selection'
import type { AppController } from './app'

/** read_script: pages or a search in the course materials. */
export function lookupScript(app: AppController, args: Record<string, unknown>): AgentToolResult {
  const sc = app.script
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

/** course: concept details by id, or a search over titles and terms. */
export function lookupCourse(app: AppController, args: Record<string, unknown>): AgentToolResult {
  const g = app.graph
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
  const list = app.course.concepts.filter((c) => !q || `${c.id} ${c.title} ${c.de} ${c.summary}`.toLowerCase().includes(q))
  if (!list.length) return { text: `No concept matches "${q}".` }
  return { text: list.slice(0, 40).map((c) => `${c.id}: ${c.title} (${c.de}) [ch. ${c.chapter}]`).join('\n') }
}

/** learner: the learner model for some concepts, or everything with evidence and everything due. */
export function lookupLearner(app: AppController, args: Record<string, unknown>): AgentToolResult {
  const g = app.graph
  const learner = app.state.get().learner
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
