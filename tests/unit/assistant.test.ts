import { describe, expect, it } from 'vitest'
import { ASSIST_TOOLS, assistContextLine, buildAssistSystemPrompt, listConcepts, matchFile, resolveConcept } from '../../src/shared/assistantTools'
import { FakeAgentHost } from '../../src/shared/fakeAgent'
import type { AgentEvent } from '../../src/shared/agentTypes'
import { course as numcs, emptyLearner } from './helpers'

describe('assistant tools', () => {
  it('offers app tools, not card tools', () => {
    const names = ASSIST_TOOLS.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['list_concepts', 'add_concept', 'map_file', 'start_session', 'open_screen', 'switch_course', 'course', 'learner', 'read_script']))
    expect(names).not.toContain('ask')
    expect(names).not.toContain('explain')
  })

  it('lists concepts by chapter, filtered by query and chapter', () => {
    const all = listConcepts(numcs, emptyLearner(), new Set(), {})
    expect(all.split('\n')[0]).toMatch(new RegExp(`^${numcs.concepts.length} of ${numcs.concepts.length} concepts`))
    expect(all).toMatch(/^Chapter \d+/m)
    const c = numcs.concepts[3]
    const one = listConcepts(numcs, emptyLearner(), new Set([c.id]), { query: c.id })
    expect(one).toContain(`- ${c.id}: ${c.title}`)
    expect(one).toContain('· due')
    const ch = listConcepts(numcs, emptyLearner(), new Set(), { chapter: c.chapter })
    expect(ch.split('\n').filter((l) => l.startsWith('- ')).length).toBe(numcs.concepts.filter((x) => x.chapter === c.chapter).length)
    expect(listConcepts(numcs, emptyLearner(), new Set(), { query: 'zzzz-nothing' })).toMatch(/No concept matches/)
    expect(listConcepts(numcs, emptyLearner(), new Set(), { status: 'due' })).toMatch(/No concept matches/)
  })

  it('matches files loosely: exact first, then the name without extension, then a part', () => {
    const files = [
      { id: 'm1', name: 'serie01.pdf' },
      { id: 'm2', name: 'serie02.pdf' },
      { id: 'm3', name: 'lecture-notes.pdf' }
    ]
    const keys = (f: { id: string; name: string }): string[] => [f.id, f.name]
    expect(matchFile(files, 'm2', keys).map((f) => f.id)).toEqual(['m2'])
    expect(matchFile(files, 'Serie01', keys).map((f) => f.id)).toEqual(['m1'])
    expect(matchFile(files, 'serie', keys).map((f) => f.id)).toEqual(['m1', 'm2'])
    expect(matchFile(files, 'notes', keys).map((f) => f.id)).toEqual(['m3'])
    expect(matchFile(files, '', keys)).toEqual([])
  })

  it('tells the agent where the learner is and which courses exist', () => {
    expect(assistContextLine(numcs, 'map')).toBe(`[Open course: ${numcs.short} (${numcs.title}) · screen: Course map]`)
    const sys = buildAssistSystemPrompt([{ id: 'numcs', short: 'NumCS', title: 'Numerical Methods' }])
    expect(sys).toContain('- numcs: NumCS (Numerical Methods)')
    expect(sys).toMatch(/Mode: ASSISTANT/)
  })

  it('the scripted tutor lists concepts through the tool when asked', async () => {
    const host = new FakeAgentHost(1)
    const events: AgentEvent[] = []
    await host.start({ chatId: 'a', system: buildAssistSystemPrompt([]), tools: ASSIST_TOOLS, resume: null, sessionId: 's' }, (e) => {
      events.push(e)
      if (e.type === 'tool_call') host.toolResult('a', e.callId, { text: '2 of 2 concepts in X:\nChapter 1\n- a: A · unseen\n- b: B · unseen' })
    })
    host.send('a', '[Open course: X (X) · screen: Today]\nGive me a list of concepts')
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'turn_end'); i++) await new Promise((r) => setTimeout(r, 10))
    expect(events.find((e) => e.type === 'tool_call')).toMatchObject({ name: 'list_concepts' })
    const text = events.filter((e): e is Extract<AgentEvent, { type: 'text' }> => e.type === 'text').map((e) => e.delta).join('')
    expect(text).toContain('- a: A')
    host.stop('a')
  })
})

describe('starting sessions from the chat box', () => {
  it('offers every session kind and the plan', () => {
    const start = ASSIST_TOOLS.find((t) => t.name === 'start_session')!
    const modes = ((start.inputSchema.properties as Record<string, { enum?: string[] }>).mode.enum ?? []).slice().sort()
    expect(modes).toEqual(['chat', 'learn', 'next', 'practice', 'reopen', 'resume', 'review'])
    expect(ASSIST_TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(['study_plan', 'list_chats']))
  })

  it('finds a concept by id, title, German term or a unique part of the title', () => {
    const c = numcs.concepts.find((x) => x.de && x.de !== x.title)!
    expect(resolveConcept(numcs, c.id)).toBe(c.id)
    expect(resolveConcept(numcs, c.title.toUpperCase())).toBe(c.id)
    expect(resolveConcept(numcs, c.de)).toBe(c.id)
    expect(resolveConcept(numcs, 'definitely not a concept')).toBeNull()
    expect(resolveConcept(numcs, '')).toBeNull()
    // a part that several titles share is not enough
    const word = 'interpolation'
    if (numcs.concepts.filter((x) => x.title.toLowerCase().includes(word)).length > 1) expect(resolveConcept(numcs, word)).toBeNull()
  })
})
