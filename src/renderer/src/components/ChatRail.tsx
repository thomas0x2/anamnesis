// The left sidebar: the courses (pick one, or make a new one), the most recent tutor chats of every course
// (a click opens one, switching course when needed), a new chat, and Settings at the bottom. It
// hides completely (its sidebar button, or Cmd/Ctrl+B); the choice is kept.
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useApp } from '../engine/app'
import type { RecentChat } from '../engine/chat'
import { createStore, useStore, type Store } from '../engine/store'
import { morph } from '../lib/morph'
import { Icon } from './Icon'
import { Markdown } from './Markdown'
import { CourseDialog } from '../views/MaterialsView'
import { COURSE_COLORS } from '../views/HomeView'

const KEY = 'anamnesis.chatRail.open'

const MODE_LABEL: Record<RecentChat['mode'], string> = { learn: 'Learn', practice: 'Practice', review: 'Review', open: 'Chat' }

function readOpen(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0'
  } catch {
    return true
  }
}

/** Today / Yesterday / This week / Earlier, the way chat apps group their history. */
function groupOf(iso: string, now: Date): string {
  const t = Date.parse(iso)
  if (!t) return 'Earlier'
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (t >= start) return 'Today'
  if (t >= start - 86_400_000) return 'Yesterday'
  if (t >= start - 6 * 86_400_000) return 'This week'
  return 'Earlier'
}

/** Whether the sidebar is shown; shared by the sidebar and the toggle in the top bar. */
export const railOpen: Store<boolean> = createStore(readOpen())

function applyRail(open: boolean): void {
  document.documentElement.dataset.rail = open ? 'open' : 'hidden'
  try {
    localStorage.setItem(KEY, open ? '1' : '0')
  } catch {
    // private mode: the choice just isn't kept
  }
}
applyRail(railOpen.get())
railOpen.subscribe(() => applyRail(railOpen.get()))

export const toggleRail = (): void => morph(() => railOpen.set((o) => !o))

/** The sidebar button: top right of the sidebar when it is shown, top left of the top bar when it is hidden. */
export function RailToggle(): ReactElement {
  const open = useStore(railOpen)
  const label = open ? 'Hide sidebar' : 'Show sidebar'
  return (
    <button className={`rail-toggle ${open ? 'on' : ''}`} onClick={toggleRail} title={`${label} (⌘B)`} aria-label={label} aria-expanded={open}>
      <Icon name="sidebar" size={17} />
    </button>
  )
}

export function ChatRail(): ReactElement | null {
  const app = useApp()
  const open = useStore(railOpen)
  // Cmd/Ctrl+B shows and hides the sidebar
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        toggleRail()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const recent = useStore(app.recentChats)
  const courses = useStore(app.courses)
  const route = useStore(app.ui, (u) => u.route.name)
  const current = useStore(app.chat, (c) => c?.chat.id ?? null)
  const courseId = useStore(app.courseView, (v) => v.course.id)
  const short = useMemo(() => new Map(courses.map((c) => [c.id, c.short])), [courses])
  const groups = useMemo(() => {
    const now = new Date()
    const out: { label: string; items: RecentChat[] }[] = []
    for (const c of recent.filter((x) => short.has(x.courseId))) {
      const label = groupOf(c.updatedAt, now)
      const g = out[out.length - 1]
      if (g && g.label === label) g.items.push(c)
      else out.push({ label, items: [c] })
    }
    return out
  }, [recent, short])

  const newChat = (): void => app.go({ name: 'chat' })
  const [creating, setCreating] = useState(false)
  const color = (id: string): string => COURSE_COLORS[Math.max(0, courses.findIndex((c) => c.id === id)) % COURSE_COLORS.length]

  if (!open) return null

  return (
    <aside className="chat-rail" aria-label="Courses and recent tutor chats">
      {/* the window's title strip: macOS window buttons on the left, the sidebar button on the right */}
      <div className="rail-top">
        <RailToggle />
      </div>
      <div className="rail-head">
        <span className="rail-title">Courses</span>
      </div>

      <div className="rail-courses" role="radiogroup" aria-label="Courses">
        {courses.map((c) => (
          <button
            key={c.id}
            role="radio"
            aria-checked={c.id === courseId}
            className={`rail-course-row ${c.id === courseId ? 'on' : ''}`}
            onClick={() => void app.switchCourse(c.id)}
            title={`${c.title}${c.term ? ` · ${c.term}` : ''}`}
          >
            <span className="dot" style={{ background: color(c.id) }} />
            <span className="t">{c.short}</span>
            {c.term && <span className="s">{c.term}</span>}
          </button>
        ))}
        <button className="rail-course-row rail-add" onClick={() => setCreating(true)} title="New course" aria-label="New course…">
          <Icon name="plus" size={13} />
          <span className="t">New course…</span>
        </button>
      </div>

      <div className="rail-head rail-chats-head">
        <span className="rail-title">Recent chats</span>
        <button className="rail-icon rail-new" onClick={newChat} title={`New chat in ${short.get(courseId) ?? 'this course'}`} aria-label="New chat">
          <Icon name="plus" size={16} />
        </button>
      </div>

      <nav className="rail-list">
        {groups.length === 0 && <p className="rail-empty">Your tutor chats from every course show up here.</p>}
        {groups.map((g) => (
          <div key={g.label} className="rail-group">
            <div className="rail-group-label">{g.label}</div>
            {g.items.map((c) => (
              <button
                key={`${c.courseId}/${c.id}`}
                className={`rail-chat ${current === c.id && route === 'session' ? 'on' : ''}`}
                onClick={() => void app.openRecentChat(c.courseId, c.id)}
                title={`${short.get(c.courseId)} · ${MODE_LABEL[c.mode] ?? 'Chat'}`}
              >
                <span className="rail-chat-t">
                  <Markdown text={c.title} inline />
                </span>
                <span className="rail-chat-meta">
                  <span className={`rail-course ${c.courseId === courseId ? 'here' : ''}`}>{short.get(c.courseId)}</span>
                  <span>{MODE_LABEL[c.mode] ?? 'Chat'}</span>
                </span>
              </button>
            ))}
          </div>
        ))}
      </nav>

      <div className="rail-foot">
        <button className={`rail-icon rail-settings ${route === 'settings' ? 'on' : ''}`} onClick={() => app.go({ name: 'settings' })} title="Settings" aria-label="Settings">
          <Icon name="settings" size={17} />
          <span>Settings</span>
        </button>
      </div>
      {creating && <CourseDialog onClose={() => setCreating(false)} />}
    </aside>
  )
}
