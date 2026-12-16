// The right sidebar: where you are in the course. Collapsed (the default) it is just the progress meter and
// the study timer in the top bar, as before; expanding or collapsing morphs them between the two (lib/morph.ts). Expanded (the button at the top right, a click on the progress
// meter, or Cmd/Ctrl+Alt+B) it is a full-height panel down the right edge with the meter and the timer at the
// top, then the detail: the concept you are on and its place in the concept map, its chapter and every
// chapter's progress, the problem set the plan works towards and all sets and mock exams, and (on Today and
// Plan) every course's share. Everything comes from the same models as the Plan (progress.ts, ordering.ts).
import { courseProgress, percent, type Progress } from '@shared/progress'
import { prepProgress } from '@shared/exam'
import { fmtStudyShort, totalsSince } from '@shared/studyTime'
import { whereNow, type ConceptLink, type SetSpot } from '@shared/whereNow'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useApp } from '../engine/app'
import { createStore, useStore, type Store } from '../engine/store'
import { useNow } from '../lib/hooks'
import { STATUS_LABEL } from '../lib/format'
import { morph } from '../lib/morph'
import { ProgressMeter, useTopProgress } from './CourseProgress'
import { Icon } from './Icon'
import { Markdown } from './Markdown'
import { StudyPill } from './StudyTime'
import { COURSE_COLORS } from '../views/HomeView'

const KEY = 'anamnesis.progressPanel.open'

function readOpen(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

/** Whether the progress sidebar is expanded; shared by the panel, its toggle and the top bar. */
export const panelOpen: Store<boolean> = createStore(readOpen())

function applyPanel(open: boolean): void {
  document.documentElement.dataset.panel = open ? 'open' : 'hidden'
  try {
    localStorage.setItem(KEY, open ? '1' : '0')
  } catch {
    // private mode: the choice just isn't kept
  }
}
applyPanel(panelOpen.get())
panelOpen.subscribe(() => applyPanel(panelOpen.get()))

/** Expand or collapse, morphing the meter and the timer between the top bar and the panel. */
export const setPanel = (open: boolean): void => morph(() => panelOpen.set(open))
export const togglePanel = (): void => setPanel(!panelOpen.get())

/** The progress sidebar button: at the top right of the window, in the top bar or in the panel's top strip. */
export function PanelToggle(): ReactElement {
  const open = useStore(panelOpen)
  const label = open ? 'Hide progress' : 'Show progress'
  return (
    <button className={`rail-toggle panel-toggle ${open ? 'on' : ''}`} onClick={togglePanel} title={`${label} (⌥⌘B)`} aria-label={label} aria-expanded={open}>
      <Icon name="sidebar-right" size={17} />
    </button>
  )
}

const dot = (c: ConceptLink): ReactElement => <span className={`status-dot ${c.status}`} title={STATUS_LABEL[c.status]} />

function Bar({ value, total, hot = false }: { value: number; total: number; hot?: boolean }): ReactElement {
  const w = total > 0 ? Math.min(100, (value / total) * 100) : 0
  return (
    <span className={`pp-bar ${hot ? 'hot' : ''}`} aria-hidden="true">
      <span style={{ width: `${w}%` }} />
    </span>
  )
}

function ConceptRow({ c }: { c: ConceptLink }): ReactElement {
  const app = useApp()
  return (
    <button className="pp-concept" onClick={() => app.go({ name: 'map', conceptId: c.id })} title={`${STATUS_LABEL[c.status]} · show in the course map`}>
      {dot(c)}
      <span className="t">
        <Markdown text={c.title} inline />
      </span>
    </button>
  )
}

function SetRow({ s }: { s: SetSpot }): ReactElement {
  const app = useApp()
  const state = s.done ? 'done' : s.solvable ? 'ready to solve' : s.topics ? `${s.covered} of ${s.topics} topics` : 'topics not mapped'
  return (
    <button
      className={`pp-set ${s.target ? 'target' : ''} ${s.done ? 'done' : ''} ${s.solvable ? 'solvable' : ''}`}
      onClick={() => app.go({ name: 'exam', materialId: s.id })}
      title={`${s.title}: ${state}${s.target ? ' · the plan works towards this one now' : ''}`}
    >
      <span className="pp-set-mark">{s.done ? <Icon name="check" size={12} /> : s.target ? <span className="pp-here" /> : null}</span>
      <span className="t">{s.title}</span>
      <span className="pp-set-bar">{s.done ? null : <Bar value={s.covered} total={s.topics} hot={s.target || s.solvable} />}</span>
      <span className="n">{s.done ? 'done' : s.solvable ? 'solve' : s.topics ? `${s.covered}/${s.topics}` : '–'}</span>
    </button>
  )
}

/** Every course's share, for the cross-course screens (the others read from disk). */
function useAllCourses(active: boolean, mine: Progress): { id: string; short: string; pct: number | null }[] | null {
  const app = useApp()
  const courses = useStore(app.courses)
  const courseId = useStore(app.courseView, (v) => v.course.id)
  const skipOptional = useStore(app.settings, (s) => s.learning.skipOptional !== false)
  const now = useNow(5 * 60_000)
  const [others, setOthers] = useState<Map<string, Progress> | null>(null)
  useEffect(() => {
    if (!active) return
    let live = true
    void app
      .planSnapshots()
      .then((snaps) => live && setOthers(new Map(snaps.map((s) => [s.course.id, courseProgress(s, { skipOptional })]))))
      .catch(() => live && setOthers(new Map()))
    return () => {
      live = false
    }
  }, [app, active, courses, courseId, now, skipOptional])
  return useMemo(() => {
    if (!active || !others) return null
    return courses.map((c) => ({
      id: c.id,
      short: c.short,
      pct: percent((c.id === courseId ? mine : others.get(c.id))?.share ?? null)
    }))
  }, [active, others, courses, courseId, mine])
}

export function ProgressPanel(): ReactElement | null {
  const app = useApp()
  const open = useStore(panelOpen)
  // Cmd/Ctrl+Alt+B shows and hides the panel (Cmd/Ctrl+B is the left sidebar)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.altKey && !e.shiftKey && e.code === 'KeyB') {
        e.preventDefault()
        togglePanel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  if (!open) return null
  return <PanelBody />
}

function PanelBody(): ReactElement {
  const app = useApp()
  const route = useStore(app.ui, (u) => u.route.name)
  const learner = useStore(app.state, (s) => s.learner)
  const prep = useStore(app.exam)
  const materials = useStore(app.materials)
  const { course } = useStore(app.courseView)
  const skipOptional = useStore(app.settings, (s) => s.learning.skipOptional !== false)
  const sc = useStore(app.session)
  const goal = sc ? (sc.view.get().session.goalConceptId ?? null) : null
  const log = useStore(app.study.log)
  useStore(app.study.tick)
  const now = useNow()
  const progress = useTopProgress(route)
  const overall = route === 'home' || route === 'plan'

  const ctx = useMemo(() => ({ materials, prep, skipOptional }), [materials, prep, skipOptional])
  const mine = useMemo(() => courseProgress({ course, learner, materials, prep }, { skipOptional }), [course, learner, materials, prep, skipOptional])
  const where = useMemo(() => whereNow(course, learner, ctx, app.nextConcepts(learner), goal), [app, course, learner, ctx, goal])
  const all = useAllCourses(overall, mine)
  const exam = useMemo(() => prepProgress(prep, materials, now), [prep, materials, now])
  const today = totalsSince(log, now, 1)
  const week = totalsSince(log, now, 7)
  const pct = percent(mine.share)
  const points = useStore(app.state, (s) => s.rewards.total)
  const sets = where.sets.filter((s) => s.kind === 'exercises')
  const mocks = where.sets.filter((s) => s.kind === 'exam')
  const color = (id: string): string => COURSE_COLORS[Math.max(0, all?.findIndex((c) => c.id === id) ?? 0) % COURSE_COLORS.length]

  return (
    <aside className="progress-panel" aria-label="Where you are in the course">
      <div className="pp-top">
        <span className="rail-title">Progress</span>
        <PanelToggle />
      </div>

      <div className="pp-scroll">
        <section className="pp-sec pp-now">
          <div className="pp-meter-row">{progress && <ProgressMeter p={progress} />}</div>
          <div className="pp-timer-row">
            <StudyPill />
          </div>
          <div className="pp-kv">
            <span>Today</span>
            <b>{fmtStudyShort(today.sec)}</b>
            <span>This week</span>
            <b>{fmtStudyShort(week.sec)}</b>
            <span>{course.short} this week</span>
            <b>{fmtStudyShort(week.byCourse[course.id] ?? 0)}</b>
            <span title="Points come from retrieving and understanding, not from time spent">Points</span>
            <b>{points.toLocaleString('en-US')}</b>
          </div>
        </section>

        {all && all.length > 1 && (
          <section className="pp-sec">
            <div className="pp-h">Courses</div>
            {all.map((c) => (
              <button key={c.id} className={`pp-course ${c.id === course.id ? 'on' : ''}`} onClick={() => void app.switchCourse(c.id)} title={`Open ${c.short}`}>
                <span className="dot" style={{ background: color(c.id) }} />
                <span className="t">{c.short}</span>
                <Bar value={c.pct ?? 0} total={100} hot={c.id === course.id} />
                <span className="n">{c.pct === null ? '–' : `${c.pct}%`}</span>
              </button>
            ))}
          </section>
        )}

        <section className="pp-sec">
          <div className="pp-h">
            {course.short}
            <span className="pp-h-n">{pct === null ? '' : `${pct}%`}</span>
          </div>
          <div className="pp-kv">
            <span>Concepts proficient</span>
            <b>
              {mine.concepts.proficient} / {mine.concepts.total}
            </b>
            {mine.sets.total > 0 && (
              <>
                <span>Problem sets done</span>
                <b>
                  {mine.sets.done} / {mine.sets.total}
                </b>
              </>
            )}
            {mine.mocks.goal > 0 && (
              <>
                <span>Mock exams done</span>
                <b>
                  {Math.min(mine.mocks.done, mine.mocks.goal)} / {mine.mocks.goal}
                </b>
              </>
            )}
            {exam.daysLeft !== null && exam.daysLeft >= 0 && (
              <>
                <span>Exam</span>
                <b>{exam.daysLeft === 0 ? 'today' : `in ${exam.daysLeft} days`}</b>
              </>
            )}
          </div>
        </section>

        <section className="pp-sec">
          <div className="pp-h">{where.focus?.learning ? 'Learning now' : 'Next up'}</div>
          {where.focus ? (
            <>
              <button className="pp-focus" onClick={() => app.go({ name: 'map', conceptId: where.focus!.id })} title="Show in the course map">
                {dot(where.focus)}
                <span className="t">
                  <Markdown text={where.focus.title} inline />
                </span>
              </button>
              {where.focus.why && (
                <p className="pp-why">
                  <Markdown text={where.focus.why} inline />
                </p>
              )}
              {!where.focus.learning && (
                <button className="btn sm pp-go" onClick={() => void app.startLearn(where.focus!.id)}>
                  Learn it <Icon name="chev-right" size={13} />
                </button>
              )}
              {where.buildsOn.length > 0 && (
                <>
                  <div className="pp-sub">Builds on</div>
                  {where.buildsOn.map((c) => (
                    <ConceptRow key={c.id} c={c} />
                  ))}
                </>
              )}
              {where.opens.length > 0 && (
                <>
                  <div className="pp-sub">Opens up</div>
                  {where.opens.slice(0, 4).map((c) => (
                    <ConceptRow key={c.id} c={c} />
                  ))}
                  {where.opens.length > 4 && <div className="pp-more">and {where.opens.length - 4} more</div>}
                </>
              )}
              {where.upNext.length > 0 && (
                <>
                  <div className="pp-sub">After that</div>
                  {where.upNext.map((c) => (
                    <ConceptRow key={c.id} c={c} />
                  ))}
                </>
              )}
              <button className="pp-link" onClick={() => app.go({ name: 'map', conceptId: where.focus!.id })}>
                <Icon name="map" size={13} /> Show in the course map
              </button>
            </>
          ) : (
            <p className="pp-why">Every concept has been started. Practice and reviews keep it alive.</p>
          )}
        </section>

        {where.chapters.length > 0 && (
          <section className="pp-sec">
            <div className="pp-h">Chapters</div>
            {where.chapters.map((ch) => (
              <div key={ch.number} className={`pp-chapter ${where.chapter?.number === ch.number ? 'on' : ''}`} title={`${ch.started} of ${ch.total} started · ${ch.proficient} proficient`}>
                <span className="num">{ch.number === 0 ? '·' : ch.number}</span>
                <span className="t">
                  <Markdown text={ch.title} inline />
                </span>
                <span className="pp-chbar" aria-hidden="true">
                  <span className="started" style={{ width: `${(ch.started / ch.total) * 100}%` }} />
                  <span className="prof" style={{ width: `${(ch.proficient / ch.total) * 100}%` }} />
                </span>
                <span className="n">
                  {ch.started}/{ch.total}
                </span>
              </div>
            ))}
          </section>
        )}

        {(sets.length > 0 || mocks.length > 0) && (
          <section className="pp-sec">
            <div className="pp-h">Problem sets</div>
            {where.solve && (
              <button className="pp-callout" onClick={() => app.go({ name: 'exam', materialId: where.solve!.id })}>
                <Icon name="target" size={13} />
                <span>
                  <b>{where.solve.title}</b> is ready to solve: you have met every topic it practises.
                </span>
              </button>
            )}
            {where.target && (
              <div className="pp-target">
                <div className="pp-sub">
                  Working towards <b>{where.target.title}</b>
                  {where.target.missing.length > 0 && `, ${where.target.missing.length} ${where.target.missing.length === 1 ? 'topic' : 'topics'} to go`}
                </div>
                {where.target.missing.slice(0, 4).map((c) => (
                  <ConceptRow key={c.id} c={c} />
                ))}
                {where.target.missing.length > 4 && <div className="pp-more">and {where.target.missing.length - 4} more</div>}
              </div>
            )}
            <div className="pp-sets">
              {sets.map((s) => (
                <SetRow key={s.id} s={s} />
              ))}
            </div>
            {mocks.length > 0 && (
              <>
                <div className="pp-sub">Mock exams</div>
                <div className="pp-sets">
                  {mocks.map((s) => (
                    <SetRow key={s.id} s={s} />
                  ))}
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </aside>
  )
}
