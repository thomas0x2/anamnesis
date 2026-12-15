// Demo mode (demo branch only): the two demo tutor sessions, pinned at the top of Today and the Tutor page.
import type { ReactElement } from 'react'
import { useApp } from '../engine/app'
import { DEMO_SESSIONS } from '../engine/demoMode'
import { useStore } from '../engine/store'
import { GlassLayer } from '../liquid-glass/glass-layer'
import { Icon } from './Icon'

export function DemoPins({ className = '' }: { className?: string }): ReactElement {
  const app = useApp()
  const courses = useStore(app.courses, (c) => c)
  return (
    <section className={`demo-pins ${className}`} aria-label="Demo sessions">
      <div className="row between">
        <div className="eyebrow" style={{ color: 'var(--brand)' }}>
          pinned · demo sessions
        </div>
        <span className="eyebrow">live tutor · ready-made widgets · starts fresh every time</span>
      </div>
      <div className="demo-pin-list">
        {DEMO_SESSIONS.map((d) => {
          const course = courses.find((c) => d.course.test(`${c.title} ${c.short}`))
          return (
            <button key={d.key} data-glass-host="" className="demo-pin" onClick={() => void app.openDemo(d.key)}>
              <GlassLayer material="clear" swell={false} />
              <span className="chip outline">{course?.short ?? d.courseLabel}</span>
              <span className="demo-pin-title">{d.title}</span>
              <span className="demo-pin-desc">{d.blurb}</span>
              <span className="demo-pin-tags">
                {d.tags.map((w) => (
                  <span key={w} className="chip">
                    {w}
                  </span>
                ))}
              </span>
              <span className="demo-pin-go">
                Open <Icon name="chev-right" size={14} />
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
