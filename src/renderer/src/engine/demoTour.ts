// Demo mode (demo branch): the presenter's tour through the app. "Start demo" (on the pinned demo cards) begins it:
// the tab of the next step glows, a small panel shows the step's topics, a timer keeps the talk to DEMO_SECONDS
// (each step has its own share), and the presenter's voice is transcribed on this computer (its own microphone
// stream and speech model, so the tutor's dictation runs alongside untouched) to tick off the topics they covered.
// Opening the next step's screen moves the tour on by itself. Edit STEPS to change the order, topics or times.
import { createStore, type Store } from './store'

export interface TourTopic {
  /** what the panel shows: a few words */
  t: string
  /** words that, when heard, tick the topic off (lower case; a word matches as a prefix: "plan" hears "planning") */
  keys: string[]
}

export interface TourStep {
  /** the nav tab that glows when this step is next */
  tab: 'home' | 'plan' | 'course' | 'chat' | 'map' | 'materials' | 'mind' | 'exam' | 'stats'
  /** screens that count as being on this step */
  routes: string[]
  label: string
  /** this step's share of the talk, in seconds */
  sec: number
  topics: TourTopic[]
}

export const DEMO_SECONDS = 300

export const STEPS: TourStep[] = [
  {
    tab: 'home',
    routes: ['home'],
    label: 'Today',
    sec: 25,
    topics: [
      { t: 'All courses', keys: ['all course', 'five course', 'every course', 'overview'] },
      { t: 'Daily target', keys: ['target', 'today', 'daily'] },
      { t: 'Due soon', keys: ['due', 'deadline', 'fading'] },
      { t: 'Study time', keys: ['study time', 'timer', 'break'] }
    ]
  },
  {
    tab: 'materials',
    routes: ['materials', 'script'],
    label: 'Materials',
    sec: 25,
    topics: [
      { t: 'Course folder', keys: ['folder', 'pdf', 'slides', 'script', 'lecture'] },
      { t: 'Auto pick-up', keys: ['automatic', 'watch', 'new file', 'picks up', 'picked up'] },
      { t: 'Code Expert / GitLab', keys: ['code expert', 'gitlab', 'git lab', 'notebook', 'jupyter'] }
    ]
  },
  {
    tab: 'map',
    routes: ['map'],
    label: 'Course map',
    sec: 30,
    topics: [
      { t: 'Concept graph', keys: ['concept', 'graph', 'map'] },
      { t: 'Prerequisites', keys: ['prerequisite', 'depend', 'builds on', 'needs'] },
      { t: 'Linked to problem sets', keys: ['problem set', 'exercise', 'page', 'serie'] }
    ]
  },
  {
    tab: 'chat',
    routes: ['chat', 'session'],
    label: 'Tutor',
    sec: 120,
    topics: [
      { t: 'Predict first', keys: ['predict', 'guess', 'before'] },
      { t: 'Wrong on purpose → misconception', keys: ['misconception', 'wrong', 'mistake'] },
      { t: 'Nudges, not answers', keys: ['nudge', 'hint'] },
      { t: 'Widgets', keys: ['widget', '3d', '3-d', 'three d', 'debugger', 'assembly', 'cache', 'rotate'] },
      { t: 'Voice + confidence', keys: ['voice', 'confiden', 'sure', 'calibrat', 'speak', 'talk'] },
      { t: 'Side question', keys: ['question', 'side lesson', 'resume', 'ask'] }
    ]
  },
  {
    tab: 'mind',
    routes: ['mind'],
    label: 'Mind model',
    sec: 30,
    topics: [
      { t: 'Mastery + uncertainty', keys: ['mastery', 'uncertain', 'confidence', 'know'] },
      { t: 'Misconceptions & notes', keys: ['misconception', 'note', 'edit'] },
      { t: 'Spaced repetition', keys: ['spaced', 'repetition', 'review', 'forget', 'fsrs'] }
    ]
  },
  {
    tab: 'exam',
    routes: ['exam'],
    label: 'Exam prep',
    sec: 25,
    topics: [
      { t: 'Exam date, sets, mocks', keys: ['exam date', 'mock', 'problem set', 'exam'] },
      { t: 'AI grading', keys: ['grade', 'grading', 'upload', 'solution', 'correct'] },
      { t: '“Can solve”', keys: ['can solve', 'solve', 'missing'] }
    ]
  },
  {
    tab: 'plan',
    routes: ['plan'],
    label: 'Plan',
    sec: 25,
    topics: [
      { t: 'Daily target per course', keys: ['daily', 'per day', 'target', 'minutes', 'hours'] },
      { t: 'Course blocks', keys: ['block', 'switch', 'stay'] },
      { t: 'Reviews capped', keys: ['review', 'quarter', 'cap'] }
    ]
  },
  {
    tab: 'home',
    routes: ['home'],
    label: 'Wrap-up',
    sec: 20,
    topics: [
      { t: 'Close the loop', keys: ['that is why', "that's why", 'start with', 'loop', 'so '] },
      { t: 'Questions', keys: ['question', 'thank'] }
    ]
  }
]

export type ListenState = 'off' | 'starting' | 'loading' | 'on' | 'error'

export interface TourState {
  step: number
  folded: boolean
  /** Date.now() at Start demo */
  startedAt: number
  /** when each step was entered (index = step), for the per-step clock */
  enteredAt: number[]
  /** seconds spent on each step so far (closed visits) */
  spent: number[]
  /** covered topics, "step:topic" */
  covered: Record<string, boolean>
  listen: ListenState
  listenError: string | null
  /** the words heard, newest last */
  heard: string[]
  /** set when the tour ended: the summary shows */
  endedAt: number | null
}

/** The tour (null: no tour). */
export const tour: Store<TourState | null> = createStore<TourState | null>(null)

export const topicKey = (step: number, topic: number): string => `${step}:${topic}`

export function startTour(now = Date.now()): void {
  tour.set({ step: 0, folded: false, startedAt: now, enteredAt: [now], spent: STEPS.map(() => 0), covered: {}, listen: 'off', listenError: null, heard: [], endedAt: null })
}

export function endTour(now = Date.now()): void {
  tour.set((t) => (t && t.endedAt === null ? { ...closeStep(t, now), endedAt: now, folded: false } : t))
}

export function closeTour(): void {
  tour.set(null)
}

function closeStep(t: TourState, now: number): TourState {
  const spent = [...t.spent]
  spent[t.step] += Math.max(0, (now - (t.enteredAt[t.step] ?? now)) / 1000)
  return { ...t, spent }
}

export function goStep(step: number, now = Date.now()): void {
  tour.set((t) => {
    if (!t || t.endedAt !== null) return t
    const s = Math.max(0, Math.min(STEPS.length - 1, step))
    if (s === t.step) return t
    const c = closeStep(t, now)
    const enteredAt = [...c.enteredAt]
    enteredAt[s] = now
    return { ...c, step: s, enteredAt }
  })
}

/** The presenter opened a screen: the tour moves on when it is the next step's. */
export function followRoute(route: string): void {
  const t = tour.get()
  if (!t || t.endedAt !== null) return
  const next = STEPS[t.step + 1]
  if (next && next.routes.includes(route) && !STEPS[t.step].routes.includes(route)) goStep(t.step + 1)
}

export function toggleTopic(step: number, topic: number): void {
  tour.set((t) => (t ? { ...t, covered: { ...t.covered, [topicKey(step, topic)]: !t.covered[topicKey(step, topic)] } } : t))
}

/** Normalized words of a transcript, for matching. */
export function norm(text: string): string {
  return ` ${text.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' -]+/g, ' ').replace(/\s+/g, ' ').trim()} `
}

/** Which topics of a step a piece of transcript covers (word-start prefix match of any key). */
export function topicsHeard(step: number, text: string): number[] {
  const n = norm(text)
  const out: number[] = []
  STEPS[step]?.topics.forEach((tp, i) => {
    if (tp.keys.some((k) => n.includes(` ${norm(k).trim()}`))) out.push(i)
  })
  return out
}

/** A transcribed piece of speech that started while the presenter was on `step`: tick what it covers. */
export function heard(step: number, text: string): void {
  const words = text.trim()
  if (!words) return
  tour.set((t) => {
    if (!t) return t
    const covered = { ...t.covered }
    // speech that runs over a step change counts for both sides of it
    for (const s of [step, step + 1]) for (const i of topicsHeard(s, words)) covered[topicKey(s, i)] = true
    return { ...t, covered, heard: [...t.heard, words].slice(-40) }
  })
}

export function setListen(listen: ListenState, error: string | null = null): void {
  tour.set((t) => (t ? { ...t, listen, listenError: error } : t))
}

export interface Pace {
  elapsed: number
  /** seconds on the current step */
  onStep: number
  /** where the clock should be at most by now: the budget of the steps before plus this one's */
  budgetToHere: number
  /** seconds behind plan (negative: ahead): elapsed beyond the budget of the steps before, or the step overrunning */
  behind: number
  verdict: 'ok' | 'hurry' | 'over'
}

export function pace(t: TourState, now = Date.now()): Pace {
  const end = t.endedAt ?? now
  const elapsed = (end - t.startedAt) / 1000
  const onStep = t.endedAt !== null ? 0 : (end - (t.enteredAt[t.step] ?? end)) / 1000
  const before = STEPS.slice(0, t.step).reduce((a, s) => a + s.sec, 0)
  const budgetToHere = before + (STEPS[t.step]?.sec ?? 0)
  // behind: what is used beyond the plan, either by arriving late or by staying too long on this step
  const behind = Math.max(elapsed - budgetToHere, elapsed - onStep - before)
  const verdict = elapsed > DEMO_SECONDS ? 'over' : behind > 10 ? 'hurry' : 'ok'
  return { elapsed, onStep, budgetToHere, behind, verdict }
}

export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
