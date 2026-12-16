// Animate a layout change as a morph (the View Transitions API): elements that carry the same
// view-transition-name before and after glide from their old box to the new one, so the sidebar button moves
// between the sidebar and the top bar while the sidebar slides in and out (the CSS is at the end of
// glass-theme.css). Without the API, or with reduced motion, the change just happens.
import { flushSync } from 'react-dom'

type WithTransitions = Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } }

export function morph(update: () => void): void {
  const doc = document as WithTransitions
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!doc.startViewTransition || reduced) {
    update()
    return
  }
  // React must commit inside the callback, so the new state is what the browser captures
  doc.startViewTransition(() => flushSync(update)).finished.catch(() => undefined)
}
