# Demo mode (branch `demo`, not for master)

Two tutor sessions written in advance are pinned at the top of **Today** and the **Tutor** page:

- **Analysis II · Gradient, tangent plane and the Hessian**: MCQ, a rotatable 3-D graph with a live tangent plane and a draggable point on the level curves, a numeric check, the Hessian test in 3-D, a proof card.
- **SPCA · x86-64: a loop with cmov, and the cache**: predict `%rax`, the x86-64 stepper, a code-fill card, a cache MCQ, the cache simulator.

Each opens in its course (found by title: "Analysis", "Systems Programming"/"SPCA"; otherwise the open course) and starts from the first card every time. Cards are graded in the app (no model call), the tutor is not started unless you type in the composer, and answers stay out of the learner model.

Run: `git fetch && git checkout demo && npm install && npm run dev`. Back to normal: `git checkout master`.
Code: `src/renderer/src/engine/demoMode.ts` (content), `components/DemoPins.tsx` (pinned cards), `AppController.openDemo`.
