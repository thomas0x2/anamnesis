// The window: top bar navigation, the recent chats sidebar (with Settings), the routed view, toasts, the script drawer and onboarding.
import { GlassTabs } from './liquid-glass/glass-tabs'
import { GlassLayer } from './liquid-glass/glass-layer'
import { itemsReached } from '@shared/detour'
import { dueConcepts } from '@shared/selection'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { AskBar } from './components/AskBar'
import { ProgressMeter, useTopProgress } from './components/CourseProgress'
import { ChatRail, RailToggle, railOpen } from './components/ChatRail'
import { Icon } from './components/Icon'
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
import { MaterialsView } from './views/MaterialsView'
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
      <ChatRail />
      <main className="main" ref={main}>
        <RouteView key={courseKey} route={route} />
      </main>
      <AskBar />
      <ScriptPeek />
      <Toasts />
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

/** The top bar's capsules: the cross-course screens, the open course's screens and its exam prep, then Stats on its own. */
const NAV_BARS: { label: string; items: NavItem[] }[] = [
  { label: 'Across courses', items: NAV_GROUPS[0] },
  { label: 'This course', items: [...NAV_GROUPS[1], ...NAV_GROUPS[2].filter((n) => n.name !== 'stats')] },
  { label: 'Stats', items: NAV_GROUPS[2].filter((n) => n.name === 'stats') }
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
  // Settings lives at the bottom of the left sidebar only
  const rail = useStore(railOpen)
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

  // The tabs are icons only and centred in the window; when the right-hand cluster would run into them it
  // folds step by step (see the fit levels in glass-theme.css).
  const bar = useRef<HTMLElement>(null)
  const [fit, setFit] = useState(0)
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth))
  useEffect(() => {
    const onResize = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const content = `${width}|${rail}|${route}|${!!sc}|${rewards.total}|${due}|${pending}|${jobRunning}|${checking}|${progress?.label}|${progress?.pct}`
  useLayoutEffect(() => setFit(0), [content])
  useLayoutEffect(() => {
    const el = bar.current
    if (!el || fit >= 4) return
    // Measure the bar's own items, not scrollWidth: the glass canvases bleed a little past their hosts.
    // Fold as if the Continue button were there, so the tabs don't change when it comes and goes.
    const reserve = el.querySelector('.resume-pill') ? 0 : 36
    const right = el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight || '0')
    const kids = [...el.children]
    const items = kids.map((c) => c.getBoundingClientRect())
    // the reserve goes before the right-hand cluster
    const endAt = kids.findIndex((c) => c.classList.contains('topbar-end'))
    const overflows = items.some((r) => r.right > right + 1) || items.some((r, i) => i > 0 && r.left < items[i - 1].right - 1 + (i === endAt ? reserve : 0))
    if (overflows) setFit(fit + 1)
  }, [fit, content])

  return (
    <header className={`topbar fit-${fit}`} ref={bar}>
      <div className="brand">
        {/* just the sidebar button (no brand mark) while the left sidebar is hidden */}
        {!rail && <RailToggle />}
      </div>
      {/* glass capsules like a macOS toolbar: Today and Plan (across courses), the open course's screens, then Stats */}
      <nav className="top-nav" aria-label="Main">
        {NAV_BARS.map(({ label, items }, i) => (
          <div key={i} data-glass-host="" className="glass-nav-wrap">
            <GlassLayer material="clear" swell={false} blur={8} />
            <GlassTabs
              aria-label={label}
              className="glass-nav !bg-transparent"
              size="lg"
              highlightClassName="bg-[var(--brand)] text-white"
              value={items.find((n) => route === n.name || (n.name === 'materials' && route === 'script'))?.name ?? null}
              onValueChange={(v) => app.go({ name: v } as Route)}
              options={items.map((n) => ({
                value: n.name,
                'aria-label': n.label,
                title: n.label,
                icon: <Icon name={n.icon} size={16} />,
                // icons only: the name is the tooltip and the accessible name; a count badge rides beside the icon
                label: badge(n.name)
              }))}
            />
          </div>
        ))}
      </nav>
      <div data-glass-host="" className="topbar-end">
        <GlassLayer material="clear" swell={false} blur={8} />
        {sc && route !== 'session' && route !== 'home' && route !== 'course' && <ResumeCard sc={sc} />}
        {progress && <ProgressMeter p={progress} />}
        <StudyPill />
        <span className="points" title={`Points come from retrieving and understanding, not from time spent${week > 0 ? ` · +${week} this week` : ''}`}>
          {rewards.total.toLocaleString('en-US')} pts
        </span>
      </div>
    </header>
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
          {t.points ? (
            <span className="pts">+{t.points}</span>
          ) : (
            <Icon
              name={t.kind === 'error' ? 'alert' : 'info'}
              size={17}
              style={{
                color: t.kind === 'error' ? 'var(--bad)' : 'var(--info)'
              }}
            />
          )}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  )
}
