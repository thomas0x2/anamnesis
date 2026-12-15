// Demo mode (demo branch): the presenter's notes panel for the tour (engine/demoTour.ts).
import { useEffect, type ReactElement } from 'react'
import { useApp } from '../engine/app'
import { endTour, followRoute, goStep, STEPS, tour } from '../engine/demoTour'
import { useStore } from '../engine/store'
import { Icon } from './Icon'

export function DemoTourPanel(): ReactElement | null {
  const app = useApp()
  const route = useStore(app.ui, (u) => u.route.name)
  const t = useStore(tour, (x) => x)
  useEffect(() => followRoute(route), [route])
  if (!t) return null
  const step = STEPS[t.step]
  const next = STEPS[t.step + 1]
  const fold = (folded: boolean): void => tour.set((x) => (x ? { ...x, folded } : x))
  if (t.folded)
    return (
      <button className="demo-tour folded" onClick={() => fold(false)} title="Show the talking points">
        <span className="demo-tour-n">
          {t.step + 1}/{STEPS.length}
        </span>
        {step.label}
        {next && <span className="muted"> · next: {next.label}</span>}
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
        <button className="btn icon sm ghost" onClick={() => fold(true)} title="Fold" aria-label="Fold the notes">
          <Icon name="chev-down" size={14} />
        </button>
        <button className="btn icon sm ghost" onClick={endTour} title="End the tour" aria-label="End the tour">
          <Icon name="x" size={14} />
        </button>
      </div>
      <ul className="demo-tour-points">
        {step.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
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
            title="Go to the next screen"
          >
            Next: {next.label} ›
          </button>
        ) : (
          <button className="btn sm" onClick={endTour}>
            End tour
          </button>
        )}
      </div>
    </aside>
  )
}
