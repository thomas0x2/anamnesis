# Demo mode (branch `demo`, not for master)

Two live tutor sessions are pinned at the top of **Today** and the **Tutor** page:

- **Analysis II · Gradient, tangent plane and the Hessian**: predict MCQ, the 3-D tangent-plane widget, checks, det H, the Hessian widget, a proof card.
- **SPCA · x86-64: a loop with cmov, and the cache**: predict `%rax`, the x86-64 stepper, condition codes, a code-fill card, cache miss rate, the cache simulator (column order, then row order).

The real tutor runs them (your provider and API key, as for any session), so it probes, nudges, names misconceptions and adapts. A hidden brief gives it the lesson's path. The widget cards are ready-made: the tutor puts a widget block with code `demo:<id>` in an explain card and the app swaps in the widget from `src/renderer/src/engine/demoMode.ts`, so the audience always sees the same widgets.

Every open card has a **Skip** button: the card is marked skipped, the tutor is told to move on, and the next card comes up.

Each session opens in its course (found by title: "Analysis", "Systems Programming"/"SPCA"; otherwise the open course) and starts afresh every time. Demo answers and the tutor's notes stay out of the learner model.

Run: `git fetch && git checkout demo && npm install && npm run dev`. Back to normal: `git checkout master`.

## Presenter tour

**Start demo** (next to the pinned sessions on Today) starts a tour: the tab of the next step glows, and a panel at the bottom left shows the step's topics, a clock against 5:00 (each step has its own share) and "Speed up: N s behind" when you fall more than 10 s behind. Opening the glowing tab, or "Next: …", moves the tour on; ⌄ folds the panel to one line.

From Start demo on, the app listens through its own microphone stream and its own local Whisper worker (nothing leaves the computer) and ticks off topics whose key words it hears; click a topic to tick or untick it by hand. The tutor's voice button keeps working at the same time. × (or Finish) ends the tour and shows the run-through: time per step against its budget, and the topics not covered.

Order, topics, key words and times: `STEPS` in `src/renderer/src/engine/demoTour.ts`.
