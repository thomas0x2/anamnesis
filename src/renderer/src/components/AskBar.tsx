// The chat box at the bottom of every screen (outside tutor sessions): talk to the tutor, ask a quick question, start
// a session, or have it do things in the app (list or add concepts, map a file, open a screen). The conversation opens
// in a panel above the box; ⌘K / Ctrl+K jumps to the box, Esc folds the panel away.
import { appendDictation } from '@shared/liveStt'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { GlassLayer } from '../liquid-glass/glass-layer'
import { useApp } from '../engine/app'
import type { AssistItem, AssistToolItem } from '../engine/assistant'
import { useStore } from '../engine/store'
import { Icon } from './Icon'
import { Markdown } from './Markdown'
import { VoiceButton } from './Voice'

const SUGGESTIONS = ['Give me a list of concepts', 'What is due for review?', 'Start a spaced review', 'Map the newest file in my course folder']

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent)

/** One quiet line for what the tutor did in the app. */
export function assistToolLabel(it: AssistToolItem): string {
  const a = it.args ?? {}
  const s = (k: string): string => (typeof a[k] === 'string' ? (a[k] as string) : '')
  const done = it.status !== 'running'
  switch (it.name) {
    case 'list_concepts':
      return done ? `Listed concepts${s('query') ? ` matching “${s('query')}”` : ''}` : 'Reading the course map…'
    case 'course':
      return done ? 'Looked up the course map' : 'Looking up the course map…'
    case 'learner':
      return done ? 'Read your mind model' : 'Reading your mind model…'
    case 'read_script':
      return done ? 'Read the course materials' : 'Reading the course materials…'
    case 'add_concept':
      return it.status === 'error' ? `Could not add “${s('title')}”` : done ? `Added the concept “${s('title')}”` : 'Adding a concept…'
    case 'list_materials':
      return done ? 'Listed the materials' : 'Looking at the materials…'
    case 'map_file':
      return it.status === 'error' ? `Could not map “${s('file')}”` : done ? `Mapping “${s('file')}”` : 'Mapping a file…'
    case 'list_courses':
      return 'Listed your courses'
    case 'switch_course':
      return done ? 'Switched course' : 'Switching course…'
    case 'open_screen':
      return done ? 'Opened a screen' : 'Opening a screen…'
    case 'start_session':
      return it.status === 'error' ? 'Could not start the session' : done ? 'Started a tutor session' : 'Starting a session…'
    default:
      return it.name
  }
}

export function AskBar(): ReactElement | null {
  const app = useApp()
  const route = useStore(app.ui, (u) => u.route.name)
  const onboarding = useStore(app.ui, (u) => u.onboarding)
  const assistant = app.assistant
  const v = useStore(assistant.view)
  const [text, setText] = useState('')
  const [live, setLive] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // inside a tutor session or on the Tutor page the tutor already has its own box
  const hidden = onboarding || route === 'session' || route === 'chat'

  useEffect(() => {
    document.documentElement.toggleAttribute('data-askbar', !hidden)
    return () => document.documentElement.removeAttribute('data-askbar')
  }, [hidden])

  // ⌘K / Ctrl+K: to the box (and its conversation)
  useEffect(() => {
    if (hidden) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() === 'k' && (isMac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        input.current?.focus()
        assistant.setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [hidden, assistant])

  // a click anywhere else folds the conversation away
  useEffect(() => {
    if (!v.open) return
    const onDown = (e: MouseEvent): void => {
      if (root.current && !root.current.contains(e.target as Node)) assistant.setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [v.open, assistant])

  const items = v.rec.items
  const last = items[items.length - 1]
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [items.length, last && last.kind === 'assistant' ? last.text.length : 0, v.open, v.agent])

  const shown = live !== null ? appendDictation(text, live) : text
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(160, el.scrollHeight)}px`
  }, [shown])

  if (hidden) return null

  const send = (t = text): void => {
    if (!t.trim()) return
    setText('')
    void assistant.send(t)
  }
  const busy = v.agent === 'starting' || v.agent === 'thinking' || v.agent === 'writing'
  const waiting = busy && (!last || last.kind !== 'assistant' || v.agent === 'thinking' || v.agent === 'starting')

  return (
    <div className="askbar" ref={root}>
      <div className="askbar-inner">
        {v.open && (
          <section className="askbar-panel" aria-label="Chat with the tutor">
            <header className="askbar-head">
              <span className={`askbar-dot ${busy ? 'busy' : ''}`} />
              <span className="askbar-title">Tutor</span>
              <span className="askbar-hint">{busy ? (v.agent === 'starting' ? 'Starting…' : 'Thinking…') : 'Ask anything, or ask it to do something in the app'}</span>
              {items.length > 0 && (
                <button className="askbar-icon" onClick={() => void assistant.reset()} title="New chat" aria-label="New chat">
                  <Icon name="plus" size={15} />
                </button>
              )}
              <button className="askbar-icon" onClick={() => assistant.setOpen(false)} title="Hide (Esc)" aria-label="Hide the conversation">
                <Icon name="chev-down" size={15} />
              </button>
            </header>
            <div className="askbar-list" ref={list}>
              {items.length === 0 && (
                <div className="askbar-empty">
                  <p>Chat with your tutor from anywhere: ask a quick question, start a session, or have it work the app for you.</p>
                  <div className="askbar-suggest">
                    {SUGGESTIONS.map((s) => (
                      <button key={s} className="askbar-chip" onClick={() => send(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {items.map((it) => (
                <AskItem key={it.id} it={it} />
              ))}
              {waiting && (
                <div className="askbar-thinking" aria-label="The tutor is thinking">
                  <span />
                  <span />
                  <span />
                </div>
              )}
              {v.error && <div className="askbar-note error">{v.error}</div>}
            </div>
          </section>
        )}
        <div data-glass-host="" className="composer askbar-composer">
          <GlassLayer material="clear" swell={false} blur={10} />
          <Icon name="spark" size={16} className="askbar-lead" />
          <textarea
            ref={input}
            className={`textarea ${live !== null ? 'live-dictation' : ''}`}
            rows={1}
            value={shown}
            readOnly={live !== null}
            placeholder={live !== null ? 'Listening…' : `Ask the tutor or tell it what to do…  ${isMac ? '⌘K' : 'Ctrl+K'}`}
            aria-label="Ask the tutor"
            onFocus={() => assistant.setOpen(true)}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              } else if (e.key === 'Escape') {
                assistant.setOpen(false)
                input.current?.blur()
              }
            }}
          />
          {!v.open && items.length > 0 && (
            <button className="askbar-icon" onClick={() => assistant.setOpen(true)} title="Show the conversation" aria-label="Show the conversation">
              <Icon name="chev-up" size={15} />
            </button>
          )}
          <VoiceButton compact priority={0} onLive={setLive} onText={(t) => setText((x) => (x ? `${x} ${t}` : t))} />
          <button data-glass-host="" className="btn primary icon" onClick={() => send()} disabled={!text.trim()} title="Send (Enter)" aria-label="Send to the tutor">
            <GlassLayer material="tinted" />
            <Icon name="send" size={16} />
          </button>
        </div>
      </div>
    </div>
  )
}

function AskItem({ it }: { it: AssistItem }): ReactElement | null {
  switch (it.kind) {
    case 'user':
      return <div className="askbar-msg user">{it.text}</div>
    case 'assistant':
      return (
        <div className="askbar-msg tutor">
          <Markdown text={it.text} />
        </div>
      )
    case 'tool':
      return (
        <div className={`askbar-tool ${it.status}`} title={it.result ?? undefined}>
          <Icon name={it.status === 'error' ? 'alert' : it.status === 'running' ? 'refresh' : 'check'} size={13} />
          <span>{assistToolLabel(it)}</span>
        </div>
      )
    case 'note':
      return <div className="askbar-note error">{it.text}</div>
  }
}
