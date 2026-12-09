// The control-systems part of the widget kit (src/renderer/src/widgets/kit-control.js) as the tutor sees it.
// Kept apart from the general widget kit doc so other course extensions can grow next to it, and only sent
// to courses that are about control (it costs prompt tokens on every call).
import type { Course } from "./types";

const CONTROL_WORDS = /\b(control|regelung|regeltechnik|regelungstechnik|feedback|servo|mechatronic)/i;
const CONTROL_CONCEPTS = /transfer function|übertragungsfunktion|bode|nyquist|root locus|wurzelortskurve|feedback|rückkopplung|pid\b|laplace|phase margin|loop shaping|closed[- ]loop|state[- ]space/i;

/** A course about feedback control: its title, number or exam says so, or several of its concepts do. */
export function isControlCourse(course: Course): boolean {
  if (CONTROL_WORDS.test([course.title, course.short, course.courseNumber].filter(Boolean).join(" "))) return true;
  const hits = (course.concepts ?? []).filter((c) => CONTROL_CONCEPTS.test(`${c.title} ${c.de ?? ""}`)).length;
  return hits >= 3;
}

export const CONTROL_KIT_DOC = String.raw`# Control systems in the widget kit
The kit knows LTI systems and draws the standard control plots. Use it for every control widget instead of hand-coding formulas: poles come from the polynomial, step responses are exact, the phase is continuous, margins are computed. Conventions: negative unity feedback, magnitude in dB, phase in degrees, ω in rad/s, poles ×, zeros ○.
Systems: K.tf(num, den, { delay }) (coefficients highest power first: K.tf([2], [1, 3, 2]) is 2/(s² + 3s + 2)) · K.zpk(zeros, poles, k, { delay }) (zeros, poles: numbers or [re, im]; [re, im] with im ≠ 0 stands for the pair re ± i·im) · K.ss(A, B, C, D) (one input, one output) · K.pid(kp, ki, kd, tau) (tau: derivative filter; 0 is ideal) · K.pade(T, order) · K.tf.s (s itself, for algebra).
Methods of a system G: G.times(H or number) · G.plus(H) · G.minus(H) · G.div(H) · G.feedback(H = 1, sign = −1) (closed loop L/(1 + L·H)) · G.sensitivity() (S = 1/(1 + L)) · G.poles() and G.zeros() as [re, im] · G.isStable() · G.dcGain() · G.at(ω) → { mag, db, deg, re, im } · G.margins() → { gm, gmDb, wpc, pm, wc } (null when there is no crossing) · G.step(tEnd) · G.impulse(tEnd) · G.response(t => u, tEnd) → { t, y } · G.stepInfo({ d: 2 }) → { final, peak, Tp, Mp (overshoot in %), T90, T100, Td (settling into ±d %) } · G.str() (the formula as text, for out).
Drawing on a view from draw (each helper sets the ranges, log axis and axis labels it needs; give each view a title):
K.step(g, G, { specs, tEnd, label, color }) step response; specs marks Mp, Tp, Td and the ±d % band; returns stepInfo · K.bode([mag, phase], L, { margins, asymptotes, w: [ωmin, ωmax], label, color }) (a single plot: magnitude only); margins marks ωc with φm and ωpc with gm, asymptotes adds the straight-line sketch; returns the margins · K.nyquist(g, L, { circle, max }) ω > 0 solid with its direction, ω < 0 dashed, −1 marked; returns { P, Z, N } (open-loop poles in the right half plane, closed-loop ones, clockwise encirclements of −1, N = Z − P) · K.rlocus(g, L, { k, negative, asymptotes }) root locus of 1 + k·L = 0 (negative: k < 0), with the closed-loop poles at gain k in brand; returns them · K.pzmap(g, G) · K.blocks(g, { C, P, F, H, d, n, highlight: ["e", "C"], show: { e: 0.2 } }) the standard loop r → [F] → ○ → [C] → [P] → y with feedback through [H]; d adds an input disturbance, n sensor noise; draw it on a plot of its own.
Draggable poles and zeros: K.pole(g, "p1", { x: -1, y: 2, label }) and K.zero(g, "z1", { x, y, real }) return [re, im] to pass straight to K.zpk. Off the real axis it is a conjugate pair (the mirror is drawn); near the axis it snaps onto it; real: true keeps it there.
Several plots: views: { rl: K.plot({ title }), y: K.plot({ title }), mag: K.plot({ title }), ph: K.plot({ title }) } with layout: "grid" (two columns).
Build one whenever a change should be seen moving everything at once: gain k on the root locus with the step response; a dragged pole against overshoot and settling (ζ, ωn); a zero or a lead/lag element reshaping the Bode plot and the margins; a delay turning the Nyquist plot toward −1; P, PI, PID gains against steady-state error and overshoot; open loop vs. closed loop; S and T; the loop diagram with the signal under discussion highlighted. Delays are exact in frequency responses and step responses; poles and the root locus use a Padé approximation.
Control example:
K.demo({
  params: { k: K.slider({ label: "gain k", min: 0.1, max: 100, value: 3, log: true }), margins: K.toggle({ label: "margins", value: true }) },
  views: { rl: K.plot({ title: "Root locus of L (drag the pole and the zero)", height: 280 }), y: K.plot({ title: "Closed-loop step response", height: 280 }), mag: K.plot({ title: "Bode plot of k·L", height: 200 }), ph: K.plot({ title: "Phase", height: 200 }) },
  layout: "grid",
  draw(p, g, out) {
    const pole = K.pole(g.rl, "p", { x: -1, y: 2, label: "p" })
    const zero = K.zero(g.rl, "z", { x: -3, real: true, label: "z" })
    const L = K.zpk([zero], [0, pole], 1)
    K.rlocus(g.rl, L, { k: p.k })
    const T = L.times(p.k).feedback()
    const info = K.step(g.y, T, { specs: true })
    const m = K.bode([g.mag, g.ph], L.times(p.k), { margins: p.margins })
    out("closed loop", T.isStable() ? "stable" : "unstable")
    if (T.isStable()) out("overshoot", K.fmt(info.Mp, 1) + " %")
    if (m.pm !== null) out("phase margin", K.fmt(m.pm, 1) + "°")
  }
})`;
