// Demo mode (demo branch): the presenter's tour through the app. "Start demo" (on the pinned demo cards) begins it;
// the tab of the next step glows, and a small panel shows the current step's talking points. Opening the next
// step's screen moves the tour on by itself. Edit STEPS to change the order or the points.
import { createStore, type Store } from './store'

export interface TourStep {
  /** the nav tab that glows when this step is next */
  tab: 'home' | 'plan' | 'course' | 'chat' | 'map' | 'materials' | 'mind' | 'exam' | 'stats'
  /** screens that count as being on this step */
  routes: string[]
  label: string
  points: string[]
}

export const STEPS: TourStep[] = [
  {
    tab: 'home',
    routes: ['home'],
    label: 'Today',
    points: ['All five courses on one screen, whichever course is open', 'Today’s target comes from the exam dates and what is left', 'Due soon: deadlines, exams, concepts that are fading', 'Study time per course: timer and break suggestions']
  },
  {
    tab: 'materials',
    routes: ['materials', 'script'],
    label: 'Materials',
    points: ['Point it at the course folder: lecture notes, slides, problem sets', 'Watched folders: new files are picked up on their own', 'Code Expert and GitLab sync; Jupyter notebooks count as problem sets', 'Everything stays local, from my own PDFs']
  },
  {
    tab: 'map',
    routes: ['map'],
    label: 'Course map',
    points: ['Built from the materials: concepts with their prerequisites', 'Every concept knows its pages and the problem-set tasks that use it', 'Order: what the next problem set needs, in lecture order', 'Click a concept → Learn this']
  },
  {
    tab: 'chat',
    routes: ['chat', 'session'],
    label: 'Tutor',
    points: ['Open a pinned demo session at the top', 'Predict before it explains; wrong options come from real misconceptions', 'Answer one wrong on purpose: it names the misconception and nudges', 'Widgets built for the course: 3-D graphs, assembly debugger, cache', 'Talk through your reasoning by voice; the confidence slider feeds calibration', 'Ask a question mid-card: side lesson, then Resume (Skip if stuck)']
  },
  {
    tab: 'mind',
    routes: ['mind'],
    label: 'Mind model',
    points: ['What the tutor believes I know: mastery per concept, with its uncertainty', 'Misconceptions and the tutor’s notes, which I can edit', 'Spaced repetition decides when a concept comes back', 'This is from my real weeks (demo runs don’t write here)']
  },
  {
    tab: 'exam',
    routes: ['exam'],
    label: 'Exam prep',
    points: ['Exam date, problem sets and mock exams per course', 'Upload a solved set: the AI grades it and updates the mind model', '“Can solve”: which sets I can do and which concepts are missing']
  },
  {
    tab: 'plan',
    routes: ['plan'],
    label: 'Plan',
    points: ['Exam dates + work left → a daily target per course', 'Course blocks: stay with one course, switch at a break', 'Reviews capped at about a quarter of the day']
  },
  {
    tab: 'home',
    routes: ['home'],
    label: 'Back to Today',
    points: ['Close the loop: that is why it tells me where to start today', 'Questions?']
  }
]

/** The step the presenter is on (null: no tour) and whether the notes panel is folded. */
export const tour: Store<{ step: number; folded: boolean } | null> = createStore<{ step: number; folded: boolean } | null>(null)

export function startTour(): void {
  tour.set({ step: 0, folded: false })
}

export function endTour(): void {
  tour.set(null)
}

export function goStep(step: number): void {
  tour.set((t) => (t ? { ...t, step: Math.max(0, Math.min(STEPS.length - 1, step)) } : t))
}

/** The learner opened a screen: the tour moves on when it is the next step's. */
export function followRoute(route: string): void {
  const t = tour.get()
  if (!t) return
  const next = STEPS[t.step + 1]
  if (next && next.routes.includes(route) && !STEPS[t.step].routes.includes(route)) goStep(t.step + 1)
}
