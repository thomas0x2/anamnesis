// Demo mode (demo branch): the presenter's panel for the tour (engine/demoTour.ts): the step's topics (ticked off
// as they are heard, or by a click), the clock against DEMO_SECONDS with a nudge to speed up, and a summary at the end.
import { useEffect, useState, type ReactElement } from 'react'
import { useApp } from '../engine/app'
import { closeTour, DEMO_SECONDS, endTour, fmtClock, followRoute, goStep, pace, STEPS, topicKey, toggleTopic, tour, type TourState } from '../engine/demoTour'
import { useStore } from '../engine/store'
import { tourListener } from '../voice/demoVoice'
import { Icon } from './Icon'

function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [on])
  return now
}

const LISTEN_LABEL = { off: 'mic off', starting: 'mic…', loading: 'loading speech model…', on: 'listening', error: 'not listening' } as const

export function stopTour(): void {
  tourListener.stop()
  endTour()
}

export function DemoTourPanel(): ReactElement | null {
  const app = useApp()
  const route = useStore(app.ui, (u) => u.route.name)
  const t = useStore(tour, (x) => x)
  const now = useTick(!!t && t.endedAt === null)
  useEffect(() => followRoute(route), [route])
  if (!t) return null
  if (t.endedAt !== null) return <Summary t={t} />
  const step = STEPS[t.step]
  const next = STEPS[t.step + 1]
  const p = pace(t, now)
  const fold = (folded: boolean): void => tour.set((x) => (x ? { ...x, folded } : x))
  const covered = step.topics.filter((_, i) => t.covered[topicKey(t.step, i)]).length
  const clock = (
    <span className={`demo-clock ${p.verdict}`} title={`Talk time so far, of ${fmtClock(DEMO_SECONDS)}`}>
      {fmtClock(p.elapsed)} / {fmtClock(DEMO_SECONDS)}
    </span>
  )
  const nudge =
    p.verdict === 'over' ? 'Over time: wrap up' : p.verdict === 'hurry' ? `Speed up: ${Math.round(p.behind)} s behind` : p.behind < -10 ? `On time (${Math.round(-p.behind)} s spare)` : 'On time'
  if (t.folded)
    return (
      <button className={`demo-tour folded ${p.verdict}`} onClick={() => fold(false)} title="Show the topics">
        <span className="demo-tour-n">
          {t.step + 1}/{STEPS.length}
        </span>
        {step.label} {covered}/{step.topics.length}
        {next && <span className="muted"> · next: {next.label}</span>}
        {clock}
        {p.verdict !== 'ok' && <span className={`demo-nudge ${p.verdict}`}>{nudge}</span>}
      </button>
    )
  return (
    <aside className="demo-tour" aria-label="Demo tour">
      <div className="demo-tour-head">
        <span className="demo-tour-n">
          {t.step + 1}/{STEPS.length}
        </span>
        <b>{step.label}</b>
        <span className="spacer" />
        {clock}
        <button className="btn icon sm ghost" onClick={() => fold(true)} title="Fold" aria-label="Fold the notes">
          <Icon name="chev-down" size={14} />
        </button>
        <button className="btn icon sm ghost" onClick={stopTour} title="End the tour" aria-label="End the tour">
          <Icon name="x" size={14} />
        </button>
      </div>
      <div className="demo-topics">
        {step.topics.map((tp, i) => {
          const on = !!t.covered[topicKey(t.step, i)]
          return (
            <button key={tp.t} className={`demo-topic ${on ? 'on' : ''}`} onClick={() => toggleTopic(t.step, i)} title={on ? 'Covered (click to undo)' : 'Not heard yet (click to tick)'}>
              <span className="box">{on ? '✓' : ''}</span>
              {tp.t}
            </button>
          )
        })}
      </div>
      <div className={`demo-pace ${p.verdict}`}>
        <span>
          step {fmtClock(p.onStep)} / {fmtClock(step.sec)}
        </span>
        <span className="spacer" />
        <span>{nudge}</span>
      </div>
      <div className={`demo-listen ${t.listen}`} title={t.listenError ?? (t.heard.length ? `Last heard: ${t.heard[t.heard.length - 1]}` : '')}>
        <span className="dot" /> {LISTEN_LABEL[t.listen]}
        {t.listen === 'error' && t.listenError ? `: ${t.listenError}` : ''}
        {t.listen === 'on' && t.heard.length > 0 && <span className="demo-heard">“{t.heard[t.heard.length - 1].slice(-70)}”</span>}
      </div>
      <div className="demo-tour-foot">
        <button className="btn sm ghost" disabled={t.step === 0} onClick={() => goStep(t.step - 1)}>
          ‹ Back
        </button>
        <span className="spacer" />
        {next ? (
          <button
            className="btn sm"
            onClick={() => {
              goStep(t.step + 1)
              app.go({ name: next.tab } as Parameters<typeof app.go>[0])
            }}
          >
            Next: {next.label} ›
          </button>
        ) : (
          <button className="btn sm" onClick={stopTour}>
            Finish
          </button>
        )}
      </div>
    </aside>
  )
}

function Summary({ t }: { t: TourState }): ReactElement {
  const p = pace(t)
  const reached = (si: number): boolean => si <= t.step || t.spent[si] > 0
  const all = STEPS.flatMap((s, si) => (reached(si) ? s.topics.map((tp, i) => ({ si, label: s.label, t: tp.t, on: !!t.covered[topicKey(si, i)] })) : []))
  const missed = all.filter((x) => !x.on)
  const notReached = STEPS.filter((_, si) => !reached(si)).map((s) => s.label)
  return (
    <aside className="demo-tour summary" aria-label="Demo summary">
      <div className="demo-tour-head">
        <b>Run-through</b>
        <span className="spacer" />
        <span className={`demo-clock ${p.elapsed > DEMO_SECONDS ? 'over' : 'ok'}`}>
          {fmtClock(p.elapsed)} / {fmtClock(DEMO_SECONDS)}
        </span>
        <button className="btn icon sm ghost" onClick={closeTour} title="Close" aria-label="Close">
          <Icon name="x" size={14} />
        </button>
      </div>
      <table className="demo-steps">
        <tbody>
          {STEPS.map((s, i) => {
            const n = s.topics.filter((_, k) => t.covered[topicKey(i, k)]).length
            const over = t.spent[i] > s.sec + 5
            return (
              <tr key={i}>
                <td>{s.label}</td>
                <td className={over ? 'over' : ''}>
                  {fmtClock(t.spent[i])} / {fmtClock(s.sec)}
                </td>
                <td className={n < s.topics.length ? 'miss' : 'ok'}>
                  {n}/{s.topics.length}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {missed.length > 0 ? (
        <div className="demo-missed">
          <div className="muted">Not covered:</div>
          {missed.map((m) => (
            <div key={`${m.si}-${m.t}`}>
              · {m.label}: {m.t}
            </div>
          ))}
        </div>
      ) : (
        <div className="demo-missed ok">Every topic covered.</div>
      )}
      {notReached.length > 0 && <div className="demo-missed" style={{ marginTop: 8 }}>Not reached: {notReached.join(', ')}</div>}
    </aside>
  )
}
