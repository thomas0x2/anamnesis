import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDLE_GRACE_MIN, idleAction, normalizeBreakSettings, totalsSince } from '../../src/shared/studyTime'
import { DEFAULT_BREAKS, type BreakSettings } from '../../src/shared/types'
import { StudyClock } from '../../src/renderer/src/engine/studyClock'
import { createStore } from '../../src/renderer/src/engine/store'

const MIN = 60_000

describe('idle settings', () => {
  it('defaults to pausing after 15 minutes and starting with the tutor', () => {
    const b = normalizeBreakSettings({})
    expect(b.idlePauseMin).toBe(15)
    expect(b.autoStart).toBe(true)
    expect(normalizeBreakSettings({ idlePauseMin: 0 }).idlePauseMin).toBe(0)
    expect(normalizeBreakSettings({ idlePauseMin: 1 }).idlePauseMin).toBe(IDLE_GRACE_MIN + 1)
    expect(normalizeBreakSettings({ idlePauseMin: 999 }).idlePauseMin).toBe(120)
    expect(normalizeBreakSettings({ autoStart: false }).autoStart).toBe(false)
  })
  it('counts the first quiet minutes, holds the rest back, then pauses', () => {
    const s = { idlePauseMin: 15 }
    expect(idleAction(0, s)).toBe('count')
    expect(idleAction(IDLE_GRACE_MIN * MIN, s)).toBe('count')
    expect(idleAction(IDLE_GRACE_MIN * MIN + 1, s)).toBe('hold')
    expect(idleAction(15 * MIN - 1, s)).toBe('hold')
    expect(idleAction(15 * MIN, s)).toBe('pause')
    expect(idleAction(10 * 3600_000, { idlePauseMin: 0 })).toBe('count')
  })
})

/** A study clock on a stand-in app: one course, no session on screen, settings in memory. */
function makeClock(breaks: Partial<BreakSettings> = {}, systemIdle?: () => number): { clock: StudyClock; tick: () => void } {
  const app = {
    settings: createStore({ breaks: { ...DEFAULT_BREAKS, ...breaks } }),
    ui: createStore({ route: { name: 'home' } }),
    session: createStore(null),
    chat: createStore(null),
    courseId: 'c1',
    backend: {
      readJson: async () => null,
      writeJson: async () => {},
      ...(systemIdle ? { systemIdleSec: async () => systemIdle() } : {})
    }
  } as never
  const clock = new StudyClock(app)
  const tick = (): void => (clock as unknown as { onTick(): void }).onTick()
  return { clock, tick }
}

/** Advance the fake time in 15 s ticks. */
async function run(tick: () => void, minutes: number): Promise<void> {
  for (let i = 0; i < minutes * 4; i++) {
    vi.advanceTimersByTime(15_000)
    tick()
    await Promise.resolve()
  }
}

const todaySec = (c: StudyClock): number => totalsSince(c.log.get(), new Date(), 1).sec

describe('the study clock pauses and starts by itself', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T10:00:00'))
  })
  afterEach(() => vi.useRealTimers())

  it('pauses after the set time without activity and does not count the idle stretch', async () => {
    const { clock, tick } = makeClock({ idlePauseMin: 15 })
    await clock.init()
    clock.startTimer()
    await run(tick, 30)
    expect(clock.mode).toBe('paused')
    expect(clock.autoPaused.get()?.idleMin).toBe(15)
    // only the first IDLE_GRACE_MIN quiet minutes counted
    expect(todaySec(clock)).toBeCloseTo(IDLE_GRACE_MIN * 60, -1)
  })

  it('counts held-back quiet time once the learner is active again', async () => {
    const { clock, tick } = makeClock({ idlePauseMin: 15 })
    await clock.init()
    clock.startTimer()
    await run(tick, 10)
    expect(todaySec(clock)).toBeCloseTo(IDLE_GRACE_MIN * 60, -1)
    clock.tutorActivity()
    await run(tick, 1)
    expect(clock.mode).toBe('running')
    expect(todaySec(clock)).toBeCloseTo(11 * 60, -1)
  })

  it('treats activity in other apps (the computer is not idle) as study', async () => {
    const { clock, tick } = makeClock({ idlePauseMin: 15 }, () => 5)
    await clock.init()
    clock.startTimer()
    await run(tick, 30)
    expect(clock.mode).toBe('running')
    expect(todaySec(clock)).toBeCloseTo(30 * 60, -1)
  })

  it('never pauses when the setting is off', async () => {
    const { clock, tick } = makeClock({ idlePauseMin: 0 })
    await clock.init()
    clock.startTimer()
    await run(tick, 40)
    expect(clock.mode).toBe('running')
  })

  it('starts when the learner talks to the tutor, unless turned off or on a break', async () => {
    const on = makeClock()
    await on.clock.init()
    expect(on.clock.mode).toBe('paused')
    on.clock.tutorActivity()
    expect(on.clock.mode).toBe('running')
    expect(on.clock.autoPaused.get()).toBeNull()

    const off = makeClock({ autoStart: false })
    await off.clock.init()
    off.clock.tutorActivity()
    expect(off.clock.mode).toBe('paused')

    const brk = makeClock()
    await brk.clock.init()
    brk.clock.beginBreak(brk.clock.defaultOffer())
    brk.clock.tutorActivity()
    expect(brk.clock.mode).toBe('paused')
  })

  it('keeps manual Pause: talking to the tutor after it starts the timer again', async () => {
    const { clock } = makeClock()
    await clock.init()
    clock.startTimer()
    clock.pauseTimer()
    expect(clock.mode).toBe('paused')
    clock.tutorActivity()
    expect(clock.mode).toBe('running')
  })
})
