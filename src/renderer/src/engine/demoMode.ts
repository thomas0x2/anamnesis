// Demo mode (branch "demo" only, not for master): two tutor sessions written in advance, pinned on Today and
// the Tutor page, that show off the widgets without a model call. Each opens in the course it belongs to (found
// by title), starts from its first card every time, and is graded locally (mcq, numeric, fill, proof steps):
// its cards have no tutor tool calls behind them, so answering them never starts the agent, and the app keeps
// them out of the learner model (see AppController.recordCard).
import type { Card, Interaction, Session, StepRecord } from '@shared/types'
import { nowIso } from '@shared/util'
import type { ChatRecord } from './chat'

export interface DemoSession {
  key: string
  /** finds the course in the course menu (title or short name) */
  course: RegExp
  /** shown when the course is not found */
  courseLabel: string
  title: string
  blurb: string
  widgets: string[]
  cards: Card[]
}

export const DEMO_PREFIX = 'demo_'
export const isDemoId = (id: string | null | undefined): boolean => !!id && (id.startsWith(`c_${DEMO_PREFIX}`) || id.startsWith(`s_${DEMO_PREFIX}`))

const card = (kind: Card['kind'], title: string, blocks: Card['blocks'], interaction: Interaction | null = null): Card => ({
  kind,
  title,
  nodeId: null,
  blocks,
  interaction: interaction ?? cont(),
  speech: null
})

const cont = (): Interaction => ({ type: 'continue', prompt: '', hints: [], solution: '', confidence: false, conceptIds: [] })

const text = (md: string): Card['blocks'][number] => ({ type: 'text', md })
const callout = (md: string, tone: 'info' | 'insight' | 'warning' | 'example' = 'insight'): Card['blocks'][number] => ({ type: 'callout', md, tone })
const widget = (title: string, code: string, caption: string): Card['blocks'][number] => ({ type: 'widget', widget: { title, code, caption } })
const bullets = (items: string[]): Card['blocks'][number] => ({ type: 'text', md: items.map((x) => `- ${x}`).join('\n') })
const code = (language: string, source: string): Card['blocks'][number] => ({ type: 'code', code: { language, source } })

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
  blurb: 'Rotatable 3-D graphs with a live tangent plane, the Hessian test in 3-D, and a proof card.',
  widgets: ['3-D surface', 'level curves', 'proof card'],
  cards: [
    card('predict', 'Where does the gradient point?', [
      text("Before we look at pictures: take $f(x,y) = x^2 - y^2$ at the point $(1, 0)$. You stand on the graph and want to climb as steeply as possible.")
    ], {
      type: 'mcq',
      prompt: 'Which way do you walk in the $(x, y)$-plane?',
      options: [
        { id: 'a', md: 'Along $\\nabla f(1,0) = (2, 0)$, straight away from the origin', correct: true, feedback: 'Right: the gradient points in the direction of steepest ascent, and here it is $(2, 0)$.' },
        { id: 'b', md: 'Along the level curve through $(1, 0)$', correct: false, feedback: 'Along a level curve $f$ does not change at all: that is the direction of zero slope.' },
        { id: 'c', md: 'Towards the origin, where the graph has its saddle', correct: false, feedback: 'At the origin $f = 0 < f(1, 0) = 1$: walking there goes downhill.' },
        { id: 'd', md: 'Along $(0, 1)$, the direction in which $-y^2$ changes', correct: false, feedback: 'At $y = 0$ the slope in $y$ is $-2y = 0$: that direction is flat to first order.' }
      ],
      hints: ['Compute both partial derivatives at $(1, 0)$.', 'The gradient collects them into one vector.'],
      solution: '$\\nabla f = (2x, -2y)$, so $\\nabla f(1,0) = (2, 0)$. The directional derivative $D_u f = \\nabla f \\cdot u$ is largest for $u$ parallel to $\\nabla f$.',
      confidence: true,
      conceptIds: [],
      misconceptions: [{ optionId: 'b', text: 'confuses the level-curve direction with the steepest direction' }]
    }),
    card('explain', 'The tangent plane, in 3-D', [
      text('The tangent plane at $(x_0, y_0)$ is the graph of the linearization'),
      { type: 'equation', latex: 'T(x,y) = f(x_0,y_0) + \\nabla f(x_0,y_0)\\cdot\\begin{pmatrix}x-x_0\\\\ y-y_0\\end{pmatrix}' },
      widget('Tangent plane and gradient', TANGENT_PLANE, 'Drag the point on the level-curve map and watch the tangent plane follow it on the graph. Turn the 3-D view with the mouse. Try the saddle: where is the plane flat?'),
      callout('The gradient is always at right angles to the level curve through the point. Its length is the slope of the tangent plane in its steepest direction.')
    ]),
    card('check', 'Critical points', [
      text('At a critical point $\\nabla f = 0$, the second-order Taylor term decides. For $f(x,y) = x^2 + 4xy + y^2$:')
    ], {
      type: 'numeric',
      prompt: 'Compute $\\det H_f(0,0)$.',
      answer: { value: '-12', tolerance: 0.001 },
      hints: ['$H_f = \\begin{pmatrix} f_{xx} & f_{xy} \\\\ f_{xy} & f_{yy} \\end{pmatrix}$', '$f_{xx} = 2$, $f_{xy} = 4$, $f_{yy} = 2$.'],
      solution: '$H_f = \\begin{pmatrix} 2 & 4 \\\\ 4 & 2 \\end{pmatrix}$, so $\\det H_f = 4 - 16 = -12 < 0$: the origin is a saddle point.',
      confidence: true,
      conceptIds: []
    }),
    card('explain', 'Why the determinant decides', [
      text('The Hessian\'s eigenvectors are the directions of strongest and weakest curvature. Two positive eigenvalues: a bowl. Two negative: a cap. One of each ($\\det H < 0$): a saddle.'),
      widget('Hessian test', HESSIAN, 'It opens on the function from the last card (a = 1, b = 2, c = 1): a saddle. Slide b towards 0 and watch it turn into a bowl exactly when det H crosses 0. Make a and c negative for a cap.')
    ]),
    card('practice', 'Proof: differentiable implies continuous', [], {
      type: 'proof',
      prompt: 'Complete the proof: fill the blank and justify the marked steps.',
      proof: {
        claim: 'If $f:\\mathbb{R}^n\\to\\mathbb{R}$ is differentiable at $x_0$, then $f$ is continuous at $x_0$.',
        given: '$f(x_0+h) = f(x_0) + Ah + r(h)$ with $A = df(x_0)$ linear and $\\frac{r(h)}{\\|h\\|}\\to 0$ as $h\\to 0$.',
        arrange: false,
        steps: [
          { id: 's1', md: 'Write $f(x_0+h) - f(x_0) = Ah + r(h)$.', why: 'definition of differentiability', task: 'shown' },
          { id: 's2', md: '$|f(x_0+h) - f(x_0)| \\le \\|A\\|\\,\\|h\\| +$ [[a]]', why: 'triangle inequality and $|Ah| \\le \\|A\\|\\,\\|h\\|$', task: 'fill', blanks: [{ id: 'a', accepted: ['|r(h)|', '\\lvert r(h)\\rvert', 'abs(r(h))', '\\left|r(h)\\right|'] }], nudge: 'What is left of $Ah + r(h)$ after you bound $Ah$?' },
          { id: 's3', md: '$|r(h)| = \\frac{|r(h)|}{\\|h\\|}\\,\\|h\\| \\to 0 \\cdot 0 = 0$ as $h \\to 0$.', why: 'the remainder is $o(\\|h\\|)$', task: 'why', nudge: 'Which property of $r$ did the definition give you?' },
          { id: 's4', md: '$\\|A\\|\\,\\|h\\| \\to 0$ as $h \\to 0$.', why: 'a linear map on $\\mathbb{R}^n$ is bounded', task: 'why', nudge: 'Why is $\\|A\\|$ a finite number?' },
          { id: 's5', md: 'Hence $f(x_0+h) \\to f(x_0)$: $f$ is continuous at $x_0$.', why: 'squeeze theorem', task: 'shown' }
        ],
        reasons: ['$f$ has all partial derivatives at $x_0$', 'mean value theorem', '$f$ is uniformly continuous']
      },
      hints: ['Bound the two terms $Ah$ and $r(h)$ separately.', 'Both bounds go to 0 with $h$.'],
      solution: '$|f(x_0+h)-f(x_0)| \\le \\|A\\|\\|h\\| + |r(h)|$. The first term goes to 0 since $\\|A\\| < \\infty$, the second since $r(h)/\\|h\\| \\to 0$ and $\\|h\\| \\to 0$. By the squeeze theorem $f(x_0+h)\\to f(x_0)$.',
      confidence: false,
      conceptIds: [],
      level: 2
    }),
    card('summary', 'What you take away', [
      bullets(['$\\nabla f$ points uphill, at right angles to the level curves; $|\\nabla f|$ is the steepest slope.', 'The tangent plane is the graph of the linearization.', 'At a critical point: $\\det H < 0$ saddle, $\\det H > 0$ extremum (sign of $f_{xx}$), $\\det H = 0$ undecided.', 'Differentiable implies continuous, not the other way round.'])
    ])
  ]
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

const spca: DemoSession = {
  key: 'spca',
  course: /systems programming|\bspca\b|computer architecture/i,
  courseLabel: 'SPCA',
  title: 'x86-64: a loop with cmov, and the cache',
  blurb: 'Step through real x86-64 in the assembly debugger, complete the loop, then watch a cache thrash.',
  widgets: ['x86-64 stepper', 'code fill', 'cache simulator'],
  cards: [
    card('predict', 'Read the assembly', [
      text('gcc -Og turned this C function into the assembly below. It is called as `f(a, 5)` with `a = {3, 1, 4, 1, 5}`.'),
      code('c', C_SRC),
      code('asm', ASM_SRC)
    ], {
      type: 'numeric',
      prompt: 'What does `%rax` hold when `ret` runs?',
      answer: { value: '12', tolerance: 0 },
      hints: ['`cmovg` copies only when the last compare said "greater" (signed).', 'Which elements are greater than 2?'],
      solution: 'Only $3$, $4$ and $5$ pass $x > 2$, so $s = 3 + 4 + 5 = 12$.',
      confidence: true,
      conceptIds: []
    }),
    card('explain', 'Step through it', [
      text('Now run it on the simulated CPU. Press **Step** (or →) and watch the registers, the flags and `a` in memory. A breakpoint sits on `.Ltest`: **Run to breakpoint** stops there every iteration.'),
      widget('x86-64 stepper', ASM_WIDGET, 'Watch %r8 being computed on every iteration and cmovg copying it only when the flags say "greater". Step Back if you miss it. Edit the code to try jle and an add instead.'),
      callout('`cmov` has no jump to mispredict: the CPU computes $s + x$ either way and keeps it or not. That is why gcc likes it for short, unpredictable branches.')
    ]),
    card('practice', 'Complete the loop test', [], {
      type: 'fill',
      prompt: 'Fill in the two instructions of the loop test.',
      template: 'The loop runs while $i < n$ (signed). `%rcx` holds $i$, `%rsi` holds $n$.\n~~~asm\n.Ltest:\n    [[1]]\n    [[2]]\n    ret\n~~~',
      blanks: [
        { id: '1', accepted: ['cmpq %rsi, %rcx', 'cmp %rsi, %rcx', 'cmpq %rsi,%rcx', 'cmp %rsi,%rcx'] },
        { id: '2', accepted: ['jl .Lloop', 'jnge .Lloop'] }
      ],
      hints: ['AT&T order: `cmp b, a` sets the flags for $a - b$.', 'Signed "less than" is `jl`.'],
      solution: '`cmpq %rsi, %rcx` computes $i - n$; `jl .Lloop` jumps when that is negative (signed), i.e. while $i < n$.',
      confidence: true,
      conceptIds: [],
      level: 2
    }),
    card('check', 'Loop order and the cache', [
      text('`int a[4][8]` (row-major, 128 bytes, starting at address 0) is summed **column by column**: `for j … for i … s += a[i][j]`. The cache is direct-mapped with 4 sets and 16-byte blocks.')
    ], {
      type: 'mcq',
      prompt: 'What is the miss rate?',
      options: [
        { id: 'a', md: '25 %', correct: false, feedback: 'That is the row-by-row rate: one cold miss per 16-byte block of 4 ints.' },
        { id: 'b', md: '50 %', correct: false, feedback: 'Check which sets rows 0 and 2 map to.' },
        { id: 'c', md: '100 %', correct: true, feedback: 'Right: rows 0 and 2 (and rows 1 and 3) map to the same sets, so every access evicts the block the next column needs.' },
        { id: 'd', md: '12.5 %', correct: false, feedback: 'Even a perfect order cannot beat one miss per block: 4 ints per block gives at least 25 %.' }
      ],
      hints: ['One row is 32 bytes: two blocks.', 'Block of `a[i][j]` is $2i + \\lfloor j/4 \\rfloor$; its set is that mod 4.'],
      solution: '`a[0][j]` and `a[2][j]` fall into the same set (blocks 0 and 4), as do rows 1 and 3. Going down a column alternates between them, so each access evicts the next one\'s block: 32 misses out of 32.',
      confidence: true,
      conceptIds: [],
      misconceptions: [{ optionId: 'a', text: 'assumes spatial locality helps whatever the loop order' }]
    }),
    card('explain', 'Watch it thrash', [
      text('Here is exactly that loop on that cache. Press **Play**: green is a hit, red a miss, and every access says its set, tag and kind of miss.'),
      widget('Cache simulator', CACHE_WIDGET, 'Every access misses: column order alternates between rows that share a set. Swapping the two loops (row order) would hit 3 times out of 4.')
    ]),
    card('summary', 'What you take away', [
      bullets(['`cmp b, a` sets the flags for $a - b$; `jl`/`cmovg` read them as signed.', '`cmov` replaces a short branch with "compute both, keep one".', 'Loop order decides locality: row-major arrays want the last index in the inner loop.', 'Conflict misses happen when hot blocks share a set, even in a mostly empty cache.'])
    ])
  ]
}

export const DEMO_SESSIONS: DemoSession[] = [analysis, spca]

/** A fresh chat record and card session for a demo, every card unanswered. */
export function demoRecords(d: DemoSession): { chat: ChatRecord; session: Session } {
  const t = nowIso()
  const chatId = `c_${DEMO_PREFIX}${d.key}`
  const sessionId = `s_${DEMO_PREFIX}${d.key}`
  const steps: StepRecord[] = d.cards.map((c, i) => ({
    id: `st_${DEMO_PREFIX}${d.key}_${i}`,
    phase: 'chat',
    nodeId: null,
    target: null,
    step: { assessment: null, cards: [c], plan: null, model: null, control: { next: 'continue', nodeId: null, nodeStatus: null } },
    responses: {},
    createdAt: t,
    completedAt: null,
    durationMs: null,
    model: null
  }))
  const chat: ChatRecord = {
    version: 1,
    id: chatId,
    title: d.title,
    mode: 'open',
    goalConceptId: null,
    scope: [],
    createdAt: t,
    updatedAt: t,
    cliSessionId: crypto.randomUUID(),
    cliStarted: false,
    sessionId,
    items: [],
    plan: null,
    finished: false,
    costUsd: 0
  }
  const session: Session = {
    id: sessionId,
    type: 'chat',
    agentChatId: chatId,
    goalConceptId: null,
    scope: [],
    startedAt: t,
    endedAt: null,
    phase: 'chat',
    steps,
    plan: null,
    currentNodeId: null,
    queue: [],
    itemsGoal: 0,
    chat: [],
    pointsEarned: 0,
    summary: null
  }
  return { chat, session }
}
