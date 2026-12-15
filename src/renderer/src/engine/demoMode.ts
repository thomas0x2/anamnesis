// Demo mode (branch "demo" only, not for master): two live tutor sessions pinned on Today and the Tutor page.
// The real tutor (agent) runs them, so it probes, nudges, names misconceptions and adapts as usual; a hidden brief
// gives it the lesson's path. The widget cards are ready-made: the brief tells the tutor to put a widget block with
// code "demo:<id>" in an explain card, and the app swaps in the widget written here (expandDemoWidgets), so the
// audience always sees these widgets. Demo answers and the tutor's notes stay out of the learner model.
import type { Block } from '../../../shared/types'

export interface DemoWidget {
  title: string
  code: string
  caption: string
  /** what the tutor is told the widget shows */
  about: string
}

export interface DemoSession {
  key: string
  /** finds the course in the course menu (title or short name) */
  course: RegExp
  /** shown when the course is not found */
  courseLabel: string
  title: string
  blurb: string
  tags: string[]
  /** the lesson's path, sent to the tutor as its (hidden) opening brief */
  path: string
  widgets: Record<string, DemoWidget>
}

export const DEMO_PREFIX = 'demo_'
export const isDemoId = (id: string | null | undefined): boolean => !!id && (id.startsWith(`c_${DEMO_PREFIX}`) || id.startsWith(`s_${DEMO_PREFIX}`))

// ---------------------------------------------------------------- Analysis II: gradients in 3-D
const TANGENT_PLANE = String.raw`K.demo({
  params: {
    f: K.choice({ label: "f(x, y)", options: [{ value: "saddle", label: "x² − y²" }, { value: "bowl", label: "x² + y²/2" }, { value: "wave", label: "2 sin x · cos y" }], value: "saddle" }),
    plane: K.toggle({ label: "tangent plane", value: true })
  },
  views: [
    K.space({ xMin: -2, xMax: 2, yMin: -2, yMax: 2, zLabel: "f", height: 330, title: "graph of f (drag to turn)" }),
    K.plot({ xMin: -2, xMax: 2, yMin: -2, yMax: 2, equal: true, xLabel: "x", yLabel: "y", height: 330, title: "level curves (drag the point)" })
  ],
  layout: "row",
  draw(p, [s, lv], out) {
    const F = {
      saddle: [(x, y) => x * x - y * y, (x, y) => [2 * x, -2 * y]],
      bowl: [(x, y) => x * x + y * y / 2, (x, y) => [2 * x, y]],
      wave: [(x, y) => 2 * Math.sin(x) * Math.cos(y), (x, y) => [2 * Math.cos(x) * Math.cos(y), -2 * Math.sin(x) * Math.sin(y)]]
    }[p.f]
    const f = F[0]
    lv.level(f, K.linspace(-4, 4, 17), { color: 0 })
    const [x0, y0] = lv.handle("pt", { x: 0.9, y: 0.6, label: "(x₀, y₀)" })
    const [gx, gy] = F[1](x0, y0)
    const z0 = f(x0, y0)
    lv.arrow(x0, y0, x0 + 0.35 * gx, y0 + 0.35 * gy, { color: "brand", width: 2.5, label: "∇f" })
    s.surface(f, { n: 32 })
    if (p.plane) s.plane([-gx, -gy, 1], z0 - gx * x0 - gy * y0, { color: "brand", label: "tangent plane" })
    s.points([[x0, y0, z0]], { color: "brand", r: 5 })
    s.vector([gx * 0.5, gy * 0.5, 0], { from: [x0, y0, z0], color: 0, label: "∇f" })
    out("f(x₀, y₀)", z0)
    out("∇f(x₀, y₀)", "(" + K.fmt(gx, 3) + ", " + K.fmt(gy, 3) + ")")
    out("|∇f|", Math.hypot(gx, gy))
    if (Math.hypot(gx, gy) < 0.08) out.note("∇f ≈ 0: a critical point, the tangent plane is flat.", "brand")
    else out.note("∇f stands at right angles to the level curve through the point and points uphill.")
  }
})`

const HESSIAN = String.raw`K.demo({
  params: {
    a: K.slider({ label: "a", min: -2, max: 2, step: 0.1, value: 1 }),
    b: K.slider({ label: "b", min: -2, max: 2, step: 0.1, value: 2 }),
    c: K.slider({ label: "c", min: -2, max: 2, step: 0.1, value: 1 })
  },
  space: { xMin: -1.5, xMax: 1.5, yMin: -1.5, yMax: 1.5, zMin: -4, zMax: 4, zLabel: "f", height: 360, title: "f(x, y) = a x² + 2b xy + c y²" },
  draw(p, g, out) {
    const f = (x, y) => p.a * x * x + 2 * p.b * x * y + p.c * y * y
    g.surface(f, { n: 30 })
    // eigenvalues and eigenvectors of the Hessian / 2 = [[a, b], [b, c]]
    const m = (p.a + p.c) / 2, r = Math.hypot((p.a - p.c) / 2, p.b)
    const l1 = m + r, l2 = m - r
    const th = 0.5 * Math.atan2(2 * p.b, p.a - p.c)
    const v1 = [Math.cos(th), Math.sin(th)], v2 = [-Math.sin(th), Math.cos(th)]
    g.curve(t => [t * v1[0], t * v1[1], f(t * v1[0], t * v1[1])], -1.4, 1.4, { color: 0, width: 3, label: "λ₁ direction" })
    g.curve(t => [t * v2[0], t * v2[1], f(t * v2[0], t * v2[1])], -1.4, 1.4, { color: 2, width: 3, label: "λ₂ direction" })
    g.points([[0, 0, 0]], { color: "brand", r: 5 })
    const det = 4 * (p.a * p.c - p.b * p.b)
    out("det H", det)
    out("eigenvalues of H", K.fmt(2 * l1, 3) + ", " + K.fmt(2 * l2, 3))
    const kind = Math.abs(det) < 1e-9 ? "degenerate: the test says nothing" : det < 0 ? "saddle point" : p.a > 0 ? "strict local minimum" : "strict local maximum"
    out("(0, 0) is a", kind)
  }
})`


const analysis: DemoSession = {
  key: 'analysis',
  course: /analysis|\bana\s*ii\b|anaii/i,
  courseLabel: 'Analysis II',
  title: 'Gradient, tangent plane and the Hessian',
  blurb: 'Live tutor with a rotatable 3-D tangent plane, the Hessian test in 3-D and a proof card.',
  tags: ['3-D surface', 'level curves', 'proof card'],
  path: `Topic: the gradient, the tangent plane and the Hessian test for critical points (functions R² → R).
1. Open with ONE predict MCQ before any explanation: f(x, y) = x² − y² at (1, 0), which way do you walk in the (x, y)-plane to climb as steeply as possible? Distractors from real misconceptions (along the level curve, towards the saddle at the origin, along (0, 1)).
2. Explain the tangent plane as the graph of the linearization, with the widget demo:tangent-plane.
3. Two short checks on what the widget shows (e.g. the gradient is perpendicular to the level curve; where the tangent plane is flat on the saddle; the directional derivative ∇f·u). Make one of them numeric.
4. Critical points: ask for det H_f(0,0) of f(x, y) = x² + 4xy + y² (it is −12, a saddle) BEFORE explaining the test, then explain the Hessian test with the widget demo:hessian.
5. One proof card: differentiable at x₀ implies continuous at x₀ (given f(x₀+h) = f(x₀) + Ah + r(h), r(h)/‖h‖ → 0), with fill and why steps and at most one write step.
6. A short summary card, then finish.`,
  widgets: {
    'tangent-plane': {
      title: 'Tangent plane and gradient',
      code: TANGENT_PLANE,
      caption: 'Drag the point on the level-curve map and watch the tangent plane follow it on the graph. Turn the 3-D view with the mouse. Try the saddle: where is the plane flat?',
      about: '3-D graph of f with its tangent plane and ∇f at a point, next to the level-curve map where the learner drags the point; choice of f: x² − y² (saddle, default), x² + y²/2 (bowl), 2 sin x cos y (wave); toggle for the plane; readout f(x₀, y₀), ∇f, |∇f| and a note when ∇f ≈ 0.'
    },
    hessian: {
      title: 'Hessian test',
      code: HESSIAN,
      caption: 'It opens on f = x² + 4xy + y² (a = 1, b = 2, c = 1): a saddle. Slide b towards 0 and watch it turn into a bowl exactly when det H crosses 0. Make a and c negative for a cap.',
      about: '3-D graph of f = a x² + 2b xy + c y² with sliders a, b, c (opens at 1, 2, 1), the two eigen-directions of the Hessian drawn on the surface, readout det H, the eigenvalues of H and the classification of (0, 0).'
    }
  }
}

// ---------------------------------------------------------------- SPCA: x86-64 and the cache
const ASM_SRC = `f:                          # long f(long *a, long n)
    movl    $0, %eax            # s = 0
    movl    $0, %ecx            # i = 0
    jmp     .Ltest
.Lloop:
    movq    (%rdi,%rcx,8), %rdx # x = a[i]
    leaq    (%rax,%rdx), %r8    # s + x, computed either way
    cmpq    $2, %rdx            # compare x with 2
    cmovg   %r8, %rax           # if x > 2: s = s + x
    incq    %rcx                # i++
.Ltest:
    cmpq    %rsi, %rcx          # compare i with n
    jl      .Lloop              # signed i < n: loop again
    ret`

const C_SRC = `long f(long *a, long n) {
    long s = 0;
    for (long i = 0; i < n; i++)
        if (a[i] > 2)
            s += a[i];
    return s;
}`

const ASM_WIDGET = `K.asm({
  title: "f(a, 5) with a = {3, 1, 4, 1, 5}",
  c: ${JSON.stringify(C_SRC)},
  code: ${JSON.stringify(ASM_SRC)},
  regs: { rdi: "a", rsi: 5 },
  memory: [{ label: "a", type: "long", values: [3, 1, 4, 1, 5] }],
  show: ["rax", "rcx", "rdx", "r8", "rdi", "rsi"],
  breakpoints: [".Ltest"],
  editable: true
})`

const CACHE_WIDGET = `K.cache({
  sets: 4, ways: 1, block: 16,
  arrays: { a: { dims: [4, 8], type: "int" } },
  loop(touch) { for (let j = 0; j < 8; j++) for (let i = 0; i < 4; i++) touch("a", i, j) }
})`

const CACHE_ROW_WIDGET = `K.cache({
  sets: 4, ways: 1, block: 16,
  arrays: { a: { dims: [4, 8], type: "int" } },
  loop(touch) { for (let i = 0; i < 4; i++) for (let j = 0; j < 8; j++) touch("a", i, j) }
})`

const spca: DemoSession = {
  key: 'spca',
  course: /systems programming|\bspca\b|computer architecture/i,
  courseLabel: 'SPCA',
  title: 'x86-64: a loop with cmov, and the cache',
  blurb: 'Live tutor with the x86-64 debugger, a code-fill card and the cache simulator.',
  tags: ['x86-64 stepper', 'code fill', 'cache simulator'],
  path: `Topic: reading compiled x86-64 (condition codes, cmov, loops) and cache locality.
1. Open with ONE predict card: show this C and its gcc -Og assembly in code blocks and ask (numeric) what %rax holds at ret for f(a, 5) with a = {3, 1, 4, 1, 5} (answer 12).
~~~c
${C_SRC}
~~~
~~~asm
${ASM_SRC}
~~~
2. Explain cmov (compute both, keep one; no branch to mispredict) with the widget demo:asm, the stepper running exactly this code.
3. A check on condition codes (e.g. what cmpq $2, %rdx computes and which flags make cmovg copy; signed vs unsigned: what changes with cmova).
4. A code-fill card: the loop test (cmpq %rsi, %rcx and jl .Lloop).
5. Cache: int a[4][8], row-major from address 0, summed column by column, direct-mapped cache with 4 sets and 16-byte blocks. Ask for the miss rate first (MCQ, it is 100 %: rows 0 and 2, 1 and 3 share sets), then show demo:cache-column; then ask what changes in row order and show demo:cache-row (25 %).
6. A short summary card, then finish.`,
  widgets: {
    asm: {
      title: 'x86-64 stepper',
      code: ASM_WIDGET,
      caption: 'Watch %r8 being computed on every iteration and cmovg copying it only when the flags say "greater". Step Back if you miss it; Run to breakpoint stops at .Ltest each iteration.',
      about: 'K.asm stepper with the C source and the assembly of f above, a = {3, 1, 4, 1, 5} in memory, %rdi = a, %rsi = 5, a breakpoint on .Ltest; the learner steps, steps back, runs to the breakpoint and can edit the code.'
    },
    'cache-column': {
      title: 'Cache: column order',
      code: CACHE_WIDGET,
      caption: 'Press Play: green is a hit, red a miss. Every access misses: column order alternates between rows that share a set.',
      about: 'K.cache: int a[4][8] summed column by column (for j, for i) through a 4-set direct-mapped cache with 16-byte blocks: 32 misses of 32, conflict misses.'
    },
    'cache-row': {
      title: 'Cache: row order',
      code: CACHE_ROW_WIDGET,
      caption: 'The same array in row order: one miss per 16-byte block, then three hits.',
      about: 'K.cache: the same array and cache in row order (for i, for j): 8 misses of 32 (25 %), all cold.'
    }
  }
}

export const DEMO_SESSIONS: DemoSession[] = [analysis, spca]

/** The hidden opening brief: who the tutor is talking to, the lesson's path and the ready-made widgets. */
export function demoBrief(d: DemoSession): string {
  const ws = Object.entries(d.widgets).map(([id, w]) => `- demo:${id}: ${w.about}`)
  return [
    `[This is a live demo of the app in front of an audience: the learner plays a student, the audience watches the screen. Teach a short, real lesson (about 10 cards, 10-15 minutes) that shows how you teach: predict before explaining, misconception-based distractors, nudges instead of answers, naming and fixing a misconception when an answer shows one, and adapting the next card to the answers (faster when right and sure, a different explanation when wrong). Do not mention the demo or the audience. Greet in at most one short sentence, as part of the first card.]`,
    '',
    d.path,
    '',
    'Ready-made widgets: to show one, call explain with a widget block whose code is exactly the id, e.g. {"type": "widget", "widget": {"code": "demo:' + Object.keys(d.widgets)[0] + '"}}, plus your own short text around it. The app puts in the finished widget with its title and caption. Never write widget code for these, and show each one where the path says (you may show a widget again later). The widgets:',
    ...ws,
    '',
    'If the learner skips a card, move on without asking it again. Keep cards short; the screen is shared.'
  ].join('\n')
}

/** Swaps "demo:<id>" widget blocks for the ready-made widgets of the demo sessions. */
export function expandDemoWidgets(blocks: Block[]): Block[] {
  return blocks.map((b) => {
    const m = b.type === 'widget' ? /^\s*demo:([\w-]+)\s*$/.exec(b.widget?.code ?? '') : null
    if (!m) return b
    const w = DEMO_SESSIONS.map((d) => d.widgets[m[1]]).find(Boolean)
    if (!w) return b
    return { ...b, widget: { title: w.title, code: w.code, caption: w.caption, height: null } }
  })
}
