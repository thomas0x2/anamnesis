// The window: top bar navigation, the routed view, toasts, the script drawer and onboarding.
import { DemoTourPanel } from './components/DemoTour'
import { STEPS, tour } from './engine/demoTour'
import { GlassTabs } from './liquid-glass/glass-tabs'
import { GlassLayer } from './liquid-glass/glass-layer'
import { itemsReached } from '@shared/detour'
import { dueConcepts } from '@shared/selection'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ProgressMeter, useTopProgress } from './components/CourseProgress'
import { BrandMark, Icon } from './components/Icon'
import { ScriptPeek } from './components/PdfPage'
import { BreakLayer, StudyPill } from './components/StudyTime'
import { useApp, type Route } from './engine/app'
import type { SessionController } from './engine/session'
import { useStore } from './engine/store'
import { useNow } from './lib/hooks'
import { ChatScreen } from './views/ChatView'
import { ExamView } from './views/ExamView'
import { CourseView } from './views/CourseView'
import { HomeView } from './views/HomeView'
import { PlanView } from './views/PlanView'
import { CourseDialog, MaterialsView } from './views/MaterialsView'
import { MapView } from './views/MapView'
import { MindView } from './views/MindView'
import { Onboarding } from './views/Onboarding'
import { ScriptView } from './views/ScriptView'
import { SessionScreen } from './views/SessionView'
import { SettingsView } from './views/SettingsView'
import { StatsView } from './views/StatsView'

export function App(): ReactElement {
  const app = useApp()
  const route = useStore(app.ui, (u) => u.route)
  const onboarding = useStore(app.ui, (u) => u.onboarding)
  const courseKey = useStore(app.ui, (u) => u.courseKey)
  const main = useRef<HTMLElement>(null)

  useEffect(() => {
    if (main.current) main.current.scrollTop = 0
  }, [route.name])

  // new PDFs in the course folders are picked up when the window comes to the front (the other courses' in the background)
  useEffect(() => {
    const onFocus = (): void => {
      void app.scanFolder()
      app.background.kick()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [app])

  // a map build that failed because the connection dropped goes on once the computer is back online
  useEffect(() => {
    const onOnline = (): void => app.resumeAfterReconnect()
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [app])

  return (
    <div className="app">
      <div className="drag-strip" />
      <TopBar key={`top-${courseKey}`} />
      <main className="main" ref={main}>
        <RouteView key={courseKey} route={route} />
      </main>
      <ScriptPeek />
      <Toasts />
      <DemoTourPanel />
      <BreakLayer />
      {onboarding && <Onboarding />}
    </div>
  )
}

function RouteView({ route }: { route: Route }): ReactElement {
  switch (route.name) {
    case 'materials':
      return <MaterialsView />
    case 'exam':
      return <ExamView materialId={route.materialId} />
    case 'plan':
      return <PlanView />
    case 'home':
      return <HomeView />
    case 'course':
      return <CourseView />
    case 'map':
      return <MapView conceptId={route.conceptId} />
    case 'session':
      return <SessionScreen />
    case 'chat':
      return <ChatScreen />
    case 'mind':
      return <MindView conceptId={route.conceptId} />
    case 'stats':
      return <StatsView />
    case 'script':
      return <ScriptView page={route.page} />
    case 'settings':
      return <SettingsView />
    default:
      return <HomeView />
  }
}

type NavItem = { name: Route['name']; label: string; icon: string }
// Three groups: across all courses (Today, the plan), the open course (its dashboard, tutor, map,
// materials, mind model), and its exam and stats. Everything after the first group shows only the
// course picked in the course menu.
const NAV_GROUPS: NavItem[][] = [
  [
    { name: 'home', label: 'Today', icon: 'home' },
    { name: 'plan', label: 'Plan', icon: 'calendar' }
  ],
  [
    { name: 'course', label: 'Course', icon: 'layers' },
    { name: 'chat', label: 'Tutor', icon: 'chat' },
    { name: 'map', label: 'Course map', icon: 'map' },
    { name: 'materials', label: 'Materials', icon: 'book' },
    { name: 'mind', label: 'Mind model', icon: 'mind' }
  ],
  [
    { name: 'exam', label: 'Exam prep', icon: 'target' },
    { name: 'stats', label: 'Stats', icon: 'stats' }
  ]
]

function TopBar(): ReactElement {
  const app = useApp()
  const route = useStore(app.ui, (u) => u.route.name)
  const learner = useStore(app.state, (s) => s.learner)
  const rewards = useStore(app.state, (s) => s.rewards)
  const sc = useStore(app.session, (s) => s)
  const now = useNow()
  const due = useMemo(() => dueConcepts(learner, now).filter((id) => app.graph.get(id)).length, [app, learner, now])
  const week = useMemo(() => rewards.events.filter((e) => now.getTime() - Date.parse(e.at) < 7 * 86_400_000).reduce((s, e) => s + e.points, 0), [rewards, now])
  const jobRunning = useStore(app.job, (j) => !!j)
  const pending = useStore(app.pending, (p) => p.length)
  const checking = useStore(app.exam, (e) => e.submissions.filter((x) => x.status === 'grading').length)
  const progress = useTopProgress(route)
  // demo mode: the tab of the tour's next step glows
  const tourStep = useStore(tour, (t) => (t && t.endedAt === null ? t.step : null))
  const tourNext = tourStep !== null ? (STEPS[tourStep + 1]?.tab ?? null) : null
  // Count badges on the tabs: new files in the course folder, a solution being checked, reviews due.
  const badge = (name: Route['name']): ReactElement | null => {
    if (name === 'materials' && (jobRunning || pending > 0))
      return (
        <span className={`count ${pending ? 'hot' : ''}`} title={jobRunning ? 'Reading new material' : `${pending} new files in the course folder`}>
          {pending || '…'}
        </span>
      )
    if (name === 'exam' && checking > 0)
      return (
        <span className="count" title="Checking your solution">
          …
        </span>
      )
    if (name === 'course' && due > 0)
      return (
        <span className="count hot" title={`${due} concepts due for review in ${app.course.short}`}>
          {due}
        </span>
      )
    return null
  }

  // Fold the bar only as far as it has to: try the full bar, and step down while it overflows.
  const bar = useRef<HTMLElement>(null)
  const [fit, setFit] = useState(0)
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth))
  useEffect(() => {
    const onResize = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const content = `${width}|${route}|${!!sc}|${rewards.total}|${due}|${pending}|${jobRunning}|${checking}|${progress?.label}|${progress?.pct}`
  useLayoutEffect(() => setFit(0), [content])
  useLayoutEffect(() => {
    const el = bar.current
    if (!el || fit >= 4) return
    // Measure the bar's own items, not scrollWidth: the glass canvases bleed a little past their hosts.
    // Fold as if the Continue button were there, so the tabs don't change when it comes and goes.
    const reserve = el.querySelector('.resume-pill') ? 0 : 36
    const right = el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight || '0')
    const items = [...el.children].map((c) => c.getBoundingClientRect())
    const overflows = items.some((r) => r.right > right + 1) || items.some((r, i) => i > 0 && r.left < items[i - 1].right - 1 + (i === items.length - 1 ? reserve : 0))
    if (overflows) setFit(fit + 1)
  }, [fit, content])

  return (
    <header className={`topbar fit-${fit}`} ref={bar}>
      <div className="brand">
        <BrandMark />
        <span className="brand-name">anamnesis</span>
        <CourseSwitcher />
      </div>
      <div data-glass-host="" className="glass-nav-wrap">
        <GlassLayer material="clear" swell={false} blur={8} />
        <GlassTabs
          aria-label="Main"
          className="glass-nav !bg-transparent"
          size="lg"
          highlightClassName="bg-[var(--brand)] text-white"
          value={NAV_GROUPS.flat().find((n) => route === n.name || (n.name === 'materials' && route === 'script'))?.name ?? null}
          onValueChange={(v) => app.go({ name: v } as Route)}
          options={NAV_GROUPS.flat().map((n) => ({
            value: n.name,
            'aria-label': n.label,
            icon: <Icon name={n.icon} size={15} />,
            label: (
              <span className={`nav-label-wrap ${tourNext === n.name ? 'demo-next' : ''}`}>
                <span className="nav-label">{n.label}</span>
                {badge(n.name)}
              </span>
            )
          }))}
        />
      </div>
      <div data-glass-host="" className="topbar-end">
        <GlassLayer material="clear" swell={false} blur={8} />
        {sc && route !== 'session' && route !== 'home' && route !== 'course' && <ResumeCard sc={sc} />}
        {progress && <ProgressMeter p={progress} />}
        <StudyPill />
        <button className={`nav-item icon ${route === 'settings' ? 'active' : ''}`} onClick={() => app.go({ name: 'settings' })} aria-label="Settings" title="Settings">
          <Icon name="settings" size={16} />
        </button>
        <span className="points" title={`Points come from retrieving and understanding, not from time spent${week > 0 ? ` · +${week} this week` : ''}`}>
          {rewards.total.toLocaleString('en-US')} pts
        </span>
      </div>
    </header>
  )
}

function CourseSwitcher(): ReactElement {
  const app = useApp()
  const courses = useStore(app.courses)
  const { course } = useStore(app.courseView)
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div className="course-switch" ref={ref}>
      <button data-glass-host="" className="brand-sub course-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title={`${course.title}${course.term ? ` · ${course.term}` : ''}: switch course`}>
        <GlassLayer material="clear" swell={false} blur={8} />
        {course.short}
        {course.term ? ` · ${course.term}` : ''}
        <Icon name="chev-down" size={12} />
      </button>
      {open && (
        <div className="course-menu" role="menu">
          {courses.map((c) => (
            <button
              key={c.id}
              role="menuitemradio"
              aria-checked={c.id === course.id}
              className={`course-item ${c.id === course.id ? 'on' : ''}`}
              onClick={() => {
                setOpen(false)
                void app.switchCourse(c.id)
              }}
            >
              <span className="dot" />
              <span className="t">{c.short}</span>
              <span className="s">{c.title}</span>
            </button>
          ))}
          <div className="course-sep" />
          <button
            role="menuitem"
            className="course-item"
            onClick={() => {
              setOpen(false)
              setCreating(true)
            }}
          >
            <Icon name="plus" size={13} />
            <span className="t">New course…</span>
          </button>
        </div>
      )}
      {creating && <CourseDialog onClose={() => setCreating(false)} />}
    </div>
  )
}

function ResumeCard({ sc }: { sc: SessionController }): ReactElement {
  const app = useApp()
  const s = useStore(sc.view, (v) => v.session)
  const title = s.type === 'learn' ? app.graph.title(s.goalConceptId ?? '') : s.type === 'review' ? 'Review' : 'Practice'
  const phase = s.type === 'learn' ? ({ probe: 'Probe', plan: 'Plan', teach: 'Teach', wrap: 'Wrap up' } as Record<string, string>)[s.phase] ?? '' : `${itemsReached(s.steps, s.queue)} of ${s.itemsGoal}`
  return (
    <button className="resume-pill" onClick={() => app.go({ name: 'session' })} aria-label="Continue session" title={`Continue: ${title}${phase ? ` · ${phase}` : ''}`}>
      <Icon name="play" size={13} />
    </button>
  )
}

function Toasts(): ReactElement {
  const app = useApp()
  const toasts = useStore(app.ui, (u) => u.toasts)
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.points ? <span className="pts">+{t.points}</span> : <Icon name={t.kind === 'error' ? 'alert' : 'info'} size={17} style={{ color: t.kind === 'error' ? 'var(--bad)' : 'var(--info)' }} />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  )
}
