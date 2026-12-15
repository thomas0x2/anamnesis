// Demo mode (demo branch): the presenter's panel for the tour (engine/demoTour.ts): the step's topics (ticked off
// as they are heard, or by a click) and a quiet clock against DEMO_SECONDS.
import { useEffect, useState, type ReactElement } from 'react'
import { useApp } from '../engine/app'
import { closeTour, DEMO_SECONDS, fmtClock, followRoute, goStep, pace, STEPS, topicKey, toggleTopic, tour } from '../engine/demoTour'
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
  closeTour()
}

export function DemoTourPanel(): ReactElement | null {
  const app = useApp()
  const route = useStore(app.ui, (u) => u.route.name)
  const t = useStore(tour, (x) => x)
  const now = useTick(!!t && t.endedAt === null)
  useEffect(() => followRoute(route), [route])
  if (!t) return null
  if (t.endedAt !== null) return null
  const step = STEPS[t.step]
  const next = STEPS[t.step + 1]
  const p = pace(t, now)
  const fold = (folded: boolean): void => tour.set((x) => (x ? { ...x, folded } : x))
  const covered = step.topics.filter((_, i) => t.covered[topicKey(t.step, i)]).length
  const clock = (
    <span className="demo-clock" title={`Talk time so far, of ${fmtClock(DEMO_SECONDS)}`}>
      {fmtClock(p.elapsed)} / {fmtClock(DEMO_SECONDS)}
    </span>
  )
  if (t.folded)
    return (
      <button className="demo-tour folded" onClick={() => fold(false)} title="Show the topics">
        <span className="demo-tour-n">
          {t.step + 1}/{STEPS.length}
        </span>
        {step.label} {covered}/{step.topics.length}
        {next && <span className="muted"> · next: {next.label}</span>}
        {clock}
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
      <div className="demo-pace">
        <span>
          step {fmtClock(p.onStep)} / {fmtClock(step.sec)}
        </span>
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
