// Control systems for the widget kit: LTI systems (transfer functions, zeros/poles/gain, state space,
// time delays), their responses (step, impulse, any input), frequency response and stability margins,
// and drawing helpers that put a step response, Bode plot, Nyquist plot, root locus, pole-zero map or a
// feedback-loop block diagram on an ordinary kit view. It runs after kit.js in the same sandboxed frame
// and only adds to window.K; see CONTROL_KIT_DOC in src/shared/controlKitDoc.ts for the API as the
// tutor sees it. Conventions follow a first control course: polynomials highest power first, negative
// unity feedback, magnitude in dB, phase in degrees, frequency in rad/s, poles × and zeros ○.
;(function () {
  'use strict'
  var K = window.K
  if (!K) return

  function finite(v) {
    return typeof v === 'number' && isFinite(v)
  }
  function fail(msg) {
    throw new Error(msg)
  }

  // ---------------------------------------------------------------- complex numbers as [re, im]
  function cx(v) {
    if (Array.isArray(v)) return [Number(v[0]) || 0, Number(v[1]) || 0]
    if (v && typeof v === 'object') return [Number(v.re) || 0, Number(v.im) || 0]
    return [Number(v) || 0, 0]
  }
  function cadd(a, b) {
    return [a[0] + b[0], a[1] + b[1]]
  }
  function csub(a, b) {
    return [a[0] - b[0], a[1] - b[1]]
  }
  function cmul(a, b) {
    return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]
  }
  function cdiv(a, b) {
    var d = b[0] * b[0] + b[1] * b[1]
    return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]
  }
  function cabs(a) {
    return Math.hypot(a[0], a[1])
  }

  // ---------------------------------------------------------------- polynomials, highest power first
  function poly(p) {
    var a = (Array.isArray(p) ? p : [p]).map(Number)
    if (a.some(function (v) { return !finite(v) })) fail('a polynomial coefficient is not a number: [' + a.join(', ') + ']')
    var scale = Math.max.apply(null, a.map(Math.abs).concat([0]))
    var i = 0
    while (i < a.length - 1 && Math.abs(a[i]) <= 1e-13 * scale) i++
    a = a.slice(i)
    return a.length ? a : [0]
  }
  function padd(a, b) {
    var n = Math.max(a.length, b.length)
    var r = []
    for (var i = 0; i < n; i++) r.push((a[i - n + a.length] || 0) + (b[i - n + b.length] || 0))
    return poly(r)
  }
  function pmul(a, b) {
    var r = []
    for (var i = 0; i < a.length + b.length - 1; i++) r.push(0)
    for (var j = 0; j < a.length; j++) for (var k = 0; k < b.length; k++) r[j + k] += a[j] * b[k]
    return poly(r)
  }
  function pscale(a, k) {
    return poly(a.map(function (v) { return v * k }))
  }
  function pval(p, s) {
    var r = [0, 0]
    for (var i = 0; i < p.length; i++) r = cadd(cmul(r, s), [p[i], 0])
    return r
  }
  function pder(p) {
    var n = p.length - 1
    if (n <= 0) return [0]
    return p.slice(0, n).map(function (c, i) { return c * (n - i) })
  }
  function isZero(p) {
    return p.length === 1 && p[0] === 0
  }
  /** Polynomial from its roots (each a number or [re, im]; a complex root brings its conjugate along). */
  function fromRoots(rs) {
    var p = [1]
    expandRoots(rs).forEach(function (r) {
      if (Math.abs(r[1]) > 0) {
        if (r[1] > 0) p = pmul(p, [1, -2 * r[0], r[0] * r[0] + r[1] * r[1]])
      } else p = pmul(p, [1, -r[0]])
    })
    return p
  }
  /** Roots as given by the tutor: numbers or [re, im]; [re, im] with im ≠ 0 stands for the pair re ± i·im. */
  function expandRoots(rs) {
    var out = []
    ;(Array.isArray(rs) ? rs : rs === undefined || rs === null ? [] : [rs]).forEach(function (r) {
      var c = cx(r)
      if (Math.abs(c[1]) > 1e-12) {
        out.push([c[0], Math.abs(c[1])])
        out.push([c[0], -Math.abs(c[1])])
      } else out.push([c[0], 0])
    })
    return out
  }

  /** All roots of a real polynomial (Aberth iteration, polished with Newton), conjugate pairs made exact. */
  function roots(p) {
    p = poly(p)
    var out = []
    // roots at the origin first: exact, and they would slow the iteration
    while (p.length > 1 && p[p.length - 1] === 0) {
      out.push([0, 0])
      p = p.slice(0, -1)
    }
    var n = p.length - 1
    if (n < 1) return out
    var a = p.map(function (c) { return c / p[0] })
    if (n === 1) return out.concat([[-a[1], 0]])
    if (n === 2) {
      var disc = a[1] * a[1] - 4 * a[2]
      if (disc >= 0) {
        var sq = Math.sqrt(disc)
        var r1 = a[1] >= 0 ? (-a[1] - sq) / 2 : (-a[1] + sq) / 2
        var r2 = r1 !== 0 ? a[2] / r1 : 0
        return out.concat([[r1, 0], [r2, 0]])
      }
      return out.concat([[-a[1] / 2, Math.sqrt(-disc) / 2], [-a[1] / 2, -Math.sqrt(-disc) / 2]])
    }
    var R = 0
    for (var i = 1; i <= n; i++) R = Math.max(R, Math.pow(Math.abs(a[i]), 1 / i))
    R = Math.max(R, 1e-6)
    var z = []
    for (var k = 0; k < n; k++) {
      var th = (2 * Math.PI * k) / n + 0.4
      z.push([R * Math.cos(th), R * Math.sin(th)])
    }
    var d = pder(a)
    for (var it = 0; it < 600; it++) {
      var moved = 0
      for (var j = 0; j < n; j++) {
        var f = pval(a, z[j])
        var fp = pval(d, z[j])
        if (cabs(f) === 0) continue
        var ratio = cdiv(f, fp)
        var sum = [0, 0]
        for (var m = 0; m < n; m++) if (m !== j) {
          var diff = csub(z[j], z[m])
          if (cabs(diff) > 0) sum = cadd(sum, cdiv([1, 0], diff))
        }
        var w = cdiv(ratio, csub([1, 0], cmul(ratio, sum)))
        if (!finite(w[0]) || !finite(w[1])) w = ratio
        z[j] = csub(z[j], w)
        moved = Math.max(moved, cabs(w) / (1 + cabs(z[j])))
      }
      if (moved < 1e-15) break
    }
    // polish against the original polynomial, then clean up near-real roots and pair conjugates
    z = z.map(function (r) {
      for (var q = 0; q < 3; q++) {
        var fp2 = pval(d, r)
        if (cabs(fp2) === 0) break
        var step = cdiv(pval(a, r), fp2)
        if (!finite(step[0]) || cabs(step) > 1e-3 * (1 + cabs(r))) break
        r = csub(r, step)
      }
      return r
    })
    var real = []
    var upper = []
    var lower = []
    z.forEach(function (r) {
      if (Math.abs(r[1]) <= 1e-7 * (1 + Math.abs(r[0]))) real.push([r[0], 0])
      else if (r[1] > 0) upper.push(r)
      else lower.push(r)
    })
    if (upper.length === lower.length) {
      var pairs = []
      upper.forEach(function (u) {
        var best = -1
        var bd = Infinity
        lower.forEach(function (l, li) {
          if (!l) return
          var dd = Math.hypot(u[0] - l[0], u[1] + l[1])
          if (dd < bd) {
            bd = dd
            best = li
          }
        })
        var l = lower[best]
        lower[best] = null
        var re = (u[0] + l[0]) / 2
        var im = (u[1] - l[1]) / 2
        pairs.push([re, im], [re, -im])
      })
      z = real.concat(pairs)
    } else z = real.concat(upper, lower)
    z.sort(function (x, y) {
      return x[0] - y[0] || y[1] - x[1]
    })
    return out.concat(z)
  }

  // ---------------------------------------------------------------- matrices (small, dense)
  function mat(A) {
    if (!Array.isArray(A)) return [[Number(A)]]
    if (!Array.isArray(A[0])) return [A.map(Number)]
    return A.map(function (r) { return r.map(Number) })
  }
  function mmul(A, B) {
    var n = A.length
    var m = B[0].length
    var r = []
    for (var i = 0; i < n; i++) {
      var row = []
      for (var j = 0; j < m; j++) {
        var s = 0
        for (var k = 0; k < B.length; k++) s += A[i][k] * B[k][j]
        row.push(s)
      }
      r.push(row)
    }
    return r
  }
  function eye(n) {
    var r = []
    for (var i = 0; i < n; i++) {
      var row = []
      for (var j = 0; j < n; j++) row.push(i === j ? 1 : 0)
      r.push(row)
    }
    return r
  }
  function madd(A, B, s) {
    return A.map(function (r, i) { return r.map(function (v, j) { return v + (s === undefined ? 1 : s) * B[i][j] }) })
  }
  /** e^A by scaling and squaring with a Taylor series; fine for the small systems of a demo. */
  function expm(A) {
    var n = A.length
    var norm = 0
    A.forEach(function (r) {
      norm = Math.max(norm, r.reduce(function (s, v) { return s + Math.abs(v) }, 0))
    })
    var sq = Math.max(0, Math.ceil(Math.log2(norm || 1)) + 1)
    var S = A.map(function (r) { return r.map(function (v) { return v / Math.pow(2, sq) }) })
    var E = eye(n)
    var T = eye(n)
    for (var k = 1; k <= 18; k++) {
      T = mmul(T, S).map(function (r) { return r.map(function (v) { return v / k }) })
      E = madd(E, T)
    }
    for (var q = 0; q < sq; q++) E = mmul(E, E)
    return E
  }

  // ---------------------------------------------------------------- systems
  /**
   * A SISO LTI system: num(s)/den(s) · e^(−s·delay). `loop` (set by feedback when a delay sits inside the
   * loop) keeps the open loop so the closed loop is evaluated and simulated exactly; num/den are then a
   * Padé-based rational approximation used for poles and zeros.
   */
  function Sys(num, den, delay, loop) {
    num = poly(num)
    den = poly(den)
    if (isZero(den)) fail('the denominator is zero')
    // scale so the denominator is monic
    var lead = den[0]
    this.num = num.map(function (v) { return v / lead })
    this.den = den.map(function (v) { return v / lead })
    this.delay = finite(delay) && delay > 0 ? delay : 0
    this._loop = loop || null
  }
  var S = Sys.prototype
  function sys(x) {
    if (x instanceof Sys) return x
    if (finite(x)) return new Sys([x], [1])
    fail('expected a system made with K.tf, K.zpk or K.ss, or a number')
  }

  S.eval = function (s) {
    s = cx(s)
    if (this._loop) {
      var L = this._loop.L.eval(s)
      var H = this._loop.H.eval(s)
      return cdiv(L, csub([1, 0], cmul([this._loop.sign, 0], cmul(L, H))))
    }
    var v = cdiv(pval(this.num, s), pval(this.den, s))
    if (this.delay) {
      var e = Math.exp(-s[0] * this.delay)
      v = cmul(v, [e * Math.cos(-s[1] * this.delay), e * Math.sin(-s[1] * this.delay)])
    }
    return v
  }
  S.poles = function () {
    return roots(this.den)
  }
  S.zeros = function () {
    return isZero(this.num) ? [] : roots(this.num)
  }
  S.gain = function () {
    // the root-locus gain: leading coefficient ratio (the denominator is monic)
    return this.num[0]
  }
  S.order = function () {
    return this.den.length - 1
  }
  S.relDegree = function () {
    return this.den.length - this.num.length
  }
  S.isProper = function () {
    return this.num.length <= this.den.length
  }
  /** All poles strictly in the left half plane (with a delay in the loop: through a Padé approximation). */
  S.isStable = function () {
    return this.poles().every(function (p) { return p[0] < -1e-9 })
  }
  S.dcGain = function () {
    var a = this.den[this.den.length - 1]
    var b = this.num[this.num.length - 1]
    if (this._loop) {
      var v = this.eval([0, 0])
      return v[0]
    }
    if (a === 0) return b === 0 ? this.num[this.num.length - 2] / this.den[this.den.length - 2] : Infinity
    return b / a
  }

  S.times = function (o) {
    o = sys(o)
    if (this._loop || o._loop) return approx(this).times(approx(o))
    return new Sys(pmul(this.num, o.num), pmul(this.den, o.den), this.delay + o.delay)
  }
  S.plus = function (o) {
    o = sys(o)
    if (this._loop || o._loop) return approx(this).plus(approx(o))
    if (Math.abs(this.delay - o.delay) > 1e-12) {
      if (isZero(this.num)) return o
      if (isZero(o.num)) return this
      // different delays cannot share one rational form: approximate them
      return padeOf(this).plus(padeOf(o))
    }
    return new Sys(padd(pmul(this.num, o.den), pmul(o.num, this.den)), pmul(this.den, o.den), this.delay)
  }
  S.minus = function (o) {
    return this.plus(sys(o).times(-1))
  }
  S.div = function (o) {
    o = sys(o)
    if (o.delay || o._loop) fail('cannot divide by a system with a delay')
    if (isZero(o.num)) fail('division by a zero system')
    return new Sys(pmul(this.num, o.den), pmul(this.den, o.num), this.delay, null)
  }
  /** Closed loop of this open loop with feedback H (default 1), negative feedback unless sign = +1. */
  S.feedback = function (H, sign) {
    H = H === undefined ? new Sys([1], [1]) : sys(H)
    sign = sign === 1 || sign === '+' ? 1 : -1
    if (this.delay || H.delay) {
      var L = this
      var cl = new Sys([0], [1])
      var a = padeOf(L).feedback(padeOf(H), sign)
      cl.num = a.num
      cl.den = a.den
      cl._loop = { L: L, H: H, sign: sign }
      return cl
    }
    // L / (1 − sign·L·H) = nL·dH / (dL·dH − sign·nL·nH)
    return new Sys(pmul(this.num, H.den), padd(pmul(this.den, H.den), pscale(pmul(this.num, H.num), -sign)))
  }
  /** Sensitivity S = 1/(1 + L) of this open loop L. */
  S.sensitivity = function () {
    return new Sys([1], [1]).minus(this.feedback())
  }
  /** Closed loop with gain k in the loop: k·L/(1 + k·L). */
  S.closed = function (k) {
    return this.times(k === undefined ? 1 : k).feedback()
  }
  S.withDelay = function (T) {
    return new Sys(this.num, this.den, (finite(T) ? T : 0))
  }

  function approx(G) {
    return G._loop ? new Sys(G.num, G.den) : padeOf(G)
  }
  function padeOf(G) {
    if (!G.delay) return new Sys(G.num, G.den)
    var P = pade(G.delay, 6)
    return new Sys(pmul(G.num, P.num), pmul(G.den, P.den))
  }

  // ---- frequency response
  /** Magnitude and phase at ω; the phase is the sum of the factor angles, so it is continuous in ω. */
  S.at = function (w) {
    var s = [0, w]
    var v = this.eval(s)
    var mag = cabs(v)
    return { w: w, re: v[0], im: v[1], mag: mag, db: 20 * Math.log10(mag), deg: this._phase(w) }
  }
  S._phase = function (w) {
    if (this._loop) {
      var v = this.eval([0, w])
      return (Math.atan2(v[1], v[0]) * 180) / Math.PI
    }
    var ph = 0
    var s = [0, w]
    var k = this.num[0]
    // the angle of jω − r, continuous in ω > 0: for a right-half-plane root above the axis the vector passes
    // through the negative real direction at ω = Im r, so its angle is taken in (−2π, 0]
    var ang = function (r) {
      var d = csub(s, r)
      var a = Math.atan2(d[1], d[0])
      if (r[0] > 0 && r[1] > 0 && a > 0) a -= 2 * Math.PI
      return a
    }
    this.zeros().forEach(function (z) {
      ph += ang(z)
    })
    this.poles().forEach(function (p) {
      ph -= ang(p)
    })
    if (k < 0) ph -= Math.PI
    ph -= w * this.delay
    return (ph * 180) / Math.PI
  }
  /** A log-spaced frequency grid around the corner frequencies, denser near lightly damped poles. */
  S.wRange = function () {
    var ms = this.poles().concat(this.zeros()).map(cabs).filter(function (m) { return m > 1e-9 })
    if (this.delay) ms.push(1 / this.delay)
    if (!ms.length) return [0.01, 100]
    var lo = Math.min.apply(null, ms)
    var hi = Math.max.apply(null, ms)
    return [Math.pow(10, Math.floor(Math.log10(lo)) - 1), Math.pow(10, Math.ceil(Math.log10(hi)) + 1)]
  }
  S.freq = function (o) {
    o = o || {}
    var r = o.w || this.wRange()
    var n = o.n || 400
    var ws = []
    var a = Math.log10(r[0])
    var b = Math.log10(r[1])
    for (var i = 0; i < n; i++) ws.push(Math.pow(10, a + ((b - a) * i) / (n - 1)))
    // resonances: add points around |p| for poles (and zeros) near the imaginary axis
    this.poles().concat(this.zeros()).forEach(function (p) {
      var wn = cabs(p)
      if (!(wn > 0) || p[1] === 0) return
      var zeta = Math.abs(p[0]) / wn
      if (zeta > 0.3) return
      for (var j = -20; j <= 20; j++) {
        var w = wn * (1 + (j / 20) * Math.max(4 * zeta, 0.01))
        if (w >= r[0] && w <= r[1]) ws.push(w)
      }
    })
    ws.sort(function (x, y) { return x - y })
    var self = this
    return ws.map(function (w) { return self.at(w) })
  }
  /** Gain and phase margins of this open loop (negative unity feedback). */
  S.margins = function () {
    var fr = this.freq({ n: 800 })
    var self = this
    var refine = function (w0, w1, f) {
      var f0 = f(w0)
      for (var i = 0; i < 60; i++) {
        var wm = Math.sqrt(w0 * w1)
        var fm = f(wm)
        if ((fm > 0) === (f0 > 0)) {
          w0 = wm
          f0 = fm
        } else w1 = wm
      }
      return Math.sqrt(w0 * w1)
    }
    var pm = null
    var wc = null
    var magF = function (w) { return self.at(w).db }
    for (var i = 1; i < fr.length; i++) {
      if ((fr[i - 1].db > 0) !== (fr[i].db > 0) && finite(fr[i - 1].db) && finite(fr[i].db)) {
        var w = refine(fr[i - 1].w, fr[i].w, magF)
        var ph = self._phase(w)
        // distance to −180° modulo 360°
        var m = ((((ph + 180) % 360) + 540) % 360) - 180
        if (pm === null || Math.abs(m) < Math.abs(pm)) {
          pm = m
          wc = w
        }
      }
    }
    var gm = null
    var wpc = null
    var phF = function (w) {
      var x = self._phase(w) + 180
      return x - 360 * Math.round(x / 360)
    }
    for (var j = 1; j < fr.length; j++) {
      var a = fr[j - 1].deg + 180
      var b = fr[j].deg + 180
      var ka = Math.floor(a / 360 + 0.5)
      var kb = Math.floor(b / 360 + 0.5)
      // a crossing of −180° (mod 360°), not a wrap of the reference
      var cross = ka !== kb || (a - 360 * ka) * (b - 360 * kb) < 0
      if (!cross || Math.abs(b - a) > 170) continue
      var wp = refine(fr[j - 1].w, fr[j].w, phF)
      var mg = 1 / self.at(wp).mag
      if (finite(mg) && (gm === null || Math.abs(Math.log(mg)) < Math.abs(Math.log(gm)))) {
        gm = mg
        wpc = wp
      }
    }
    return { gm: gm, gmDb: gm === null ? null : 20 * Math.log10(gm), wpc: wpc, pm: pm, wc: wc }
  }

  // ---- time responses
  /** Controllable canonical realization of the rational part: { A, B, C, D } (proper systems only). */
  S.ss = function () {
    var num = this.num
    var den = this.den
    var n = den.length - 1
    if (num.length > den.length) fail('the system is improper (more zeros than poles), so it has no step response: add a filter pole, e.g. a derivative kd·s/(τs + 1)')
    var D = num.length === den.length ? num[0] : 0
    // strictly proper remainder b(s) = num − D·den
    var b = padd(num, pscale(den, -D))
    var bb = []
    for (var i = 0; i < n; i++) bb.push(b[i - n + b.length] || 0)
    var A = []
    for (var r = 0; r < n; r++) {
      var row = []
      for (var c = 0; c < n; c++) row.push(r === 0 ? -den[c + 1] : r === c + 1 ? 1 : 0)
      A.push(row)
    }
    var B = []
    for (var k = 0; k < n; k++) B.push([k === 0 ? 1 : 0])
    return { A: A, B: B, C: [bb], D: D }
  }
  /** A time horizon that shows the response settle: a few slowest time constants, or a few periods. */
  S.horizon = function () {
    var ps = this.poles()
    var slow = Infinity
    var per = 0
    ps.forEach(function (p) {
      if (p[0] < -1e-9) slow = Math.min(slow, -p[0])
      if (Math.abs(p[1]) > 1e-9) per = Math.max(per, (2 * Math.PI) / Math.abs(p[1]))
    })
    var t = finite(slow) ? 6 / slow : 10
    if (ps.some(function (p) { return p[0] >= -1e-9 })) t = Math.min(t, 10)
    t = Math.max(t, 2 * per)
    if (this.delay) t += this.delay * 3
    if (this._loop) t += this._loop.L.delay * 6
    if (!ps.length) t = 1
    var e = Math.pow(10, Math.floor(Math.log10(t)))
    return Math.ceil(t / e) * e
  }
  /** Response to the input u(t) (a function, or a number for a step of that size), zero initial state. */
  S.response = function (u, tEnd, n) {
    tEnd = finite(tEnd) && tEnd > 0 ? tEnd : this.horizon()
    n = Math.max(20, Math.min(5000, Math.round(n || 600)))
    var uf = typeof u === 'function' ? u : (function (a) { return function () { return a } })(finite(u) ? u : 1)
    var dt = tEnd / (n - 1)
    var t = []
    for (var i = 0; i < n; i++) t.push(i * dt)
    if (this._loop) return { t: t, y: loopSim(this._loop, uf, t, dt) }
    var y = lsim(this, uf, t, dt)
    return { t: t, y: y }
  }
  S.step = function (tEnd, n) {
    return this.response(function (t) { return t >= 0 ? 1 : 0 }, tEnd, n)
  }
  S.impulse = function (tEnd, n) {
    if (this._loop) fail('impulse response of a loop with a delay: use step or response')
    tEnd = finite(tEnd) && tEnd > 0 ? tEnd : this.horizon()
    n = Math.max(20, Math.min(5000, Math.round(n || 600)))
    var m = this.ss()
    var dt = tEnd / (n - 1)
    var Ad = expm(m.A.map(function (r) { return r.map(function (v) { return v * dt }) }))
    var x = m.B.map(function (r) { return r[0] })
    var t = []
    var y = []
    var shift = Math.round(this.delay / dt)
    for (var i = 0; i < n; i++) {
      t.push(i * dt)
      var k = i - shift
      if (k < 0) {
        y.push(0)
        continue
      }
      if (k === 0) x = m.B.map(function (r) { return r[0] })
      y.push(m.C[0].reduce(function (s, c, j) { return s + c * x[j] }, 0))
      x = Ad.map(function (r) { return r.reduce(function (s, a, j) { return s + a * x[j] }, 0) })
    }
    return { t: t, y: y }
  }
  /** Discrete-time model with a first-order hold on u: exact for steps and ramps. */
  function discretize(m, dt) {
    var n = m.A.length
    var M = []
    for (var i = 0; i < n + 2; i++) {
      var row = []
      for (var j = 0; j < n + 2; j++) {
        var v = 0
        if (i < n && j < n) v = m.A[i][j] * dt
        else if (i < n && j === n) v = m.B[i][0] * dt
        else if (i === n && j === n + 1) v = 1
        row.push(v)
      }
      M.push(row)
    }
    var E = expm(M)
    return {
      Ad: E.slice(0, n).map(function (r) { return r.slice(0, n) }),
      G1: E.slice(0, n).map(function (r) { return r[n] }),
      G2: E.slice(0, n).map(function (r) { return r[n + 1] })
    }
  }
  function stepper(G, dt) {
    var m = G.ss()
    var n = m.A.length
    var d = n ? discretize(m, dt) : null
    var x = []
    for (var i = 0; i < n; i++) x.push(0)
    return {
      out: function (u) {
        var s = m.D * u
        for (var j = 0; j < n; j++) s += m.C[0][j] * x[j]
        return s
      },
      advance: function (u0, u1) {
        if (!n) return
        var nx = []
        for (var r = 0; r < n; r++) {
          var s = d.G1[r] * u0 + d.G2[r] * (u1 - u0)
          for (var c = 0; c < n; c++) s += d.Ad[r][c] * x[c]
          nx.push(s)
        }
        x = nx
      }
    }
  }
  function lsim(G, uf, t, dt) {
    var st = stepper(G, dt)
    var T = G.delay
    var u = t.map(function (tt) {
      var v = tt - T >= 0 ? Number(uf(tt - T)) : 0
      return finite(v) ? v : 0
    })
    // the input just before each sample, so a jump (a step) is not smeared over the step before it
    var left = function (i) {
      var tt = t[i] - T - dt * 1e-9
      var v = tt >= 0 ? Number(uf(tt)) : 0
      return finite(v) ? v : 0
    }
    var y = []
    for (var i = 0; i < t.length; i++) {
      y.push(st.out(u[i]))
      if (i + 1 < t.length) st.advance(u[i], left(i + 1))
    }
    return y
  }
  /** A loop with a delay, simulated in time: e = r − sign·H(y_L delayed), with the delay as a buffer. */
  function loopSim(loop, uf, t, dt) {
    var L = loop.L
    var H = loop.H
    var Lr = new Sys(L.num, L.den)
    var Hr = new Sys(H.num, H.den)
    var dL = Math.max(0, Math.round(L.delay / dt))
    var dH = Math.max(0, Math.round(H.delay / dt))
    if (dL + dH === 0) fail('internal: loop without delay')
    var sL = stepper(Lr, dt)
    var sH = stepper(Hr, dt)
    var z = [] // output of the rational part of L
    var yv = [] // y = z delayed by dL
    var hz = [] // output of the rational part of H
    var e = []
    var r = t.map(function (tt) {
      var v = Number(uf(tt))
      return finite(v) ? v : 0
    })
    var fb = function (i) {
      // feedback signal at step i: H's output delayed by dH (0 before the start)
      var k = i - dH
      return k >= 0 ? hz[k] : 0
    }
    for (var i = 0; i < t.length; i++) {
      // a delay in the loop means no algebraic loop: compute in causal order
      if (dL > 0) {
        yv[i] = z[i - dL] || 0
        hz[i] = sH.out(yv[i])
        e[i] = r[i] + loop.sign * fb(i)
        z[i] = sL.out(e[i])
      } else {
        e[i] = r[i] + loop.sign * fb(i)
        z[i] = sL.out(e[i])
        yv[i] = z[i]
        hz[i] = sH.out(yv[i])
      }
      if (i + 1 < t.length) {
        // the next inputs depend on the delayed loop, so hold them over one small step
        sL.advance(e[i], e[i])
        sH.advance(yv[i], yv[i])
      }
    }
    return yv
  }
  /** Time-domain specifications of the step response (course definitions; d = settling band in %). */
  S.stepInfo = function (o) {
    o = o || {}
    var d = finite(o.d) ? o.d : 2
    var tEnd = o.tEnd || this.horizon() * 1.5
    var r = this.step(tEnd, o.n || 1500)
    var fin = this.isStable() ? this.dcGain() : NaN
    var info = { final: fin, stable: this.isStable(), peak: NaN, Tp: NaN, Mp: NaN, T90: NaN, T100: NaN, Td: NaN, d: d }
    if (!finite(fin) || fin === 0) return info
    var sgn = fin > 0 ? 1 : -1
    var pk = -Infinity
    var tp = 0
    r.y.forEach(function (y, i) {
      if (sgn * y > pk) {
        pk = sgn * y
        tp = r.t[i]
      }
    })
    info.peak = sgn * pk
    info.Tp = tp
    info.Mp = Math.max(0, (pk / Math.abs(fin) - 1) * 100)
    for (var i = 0; i < r.y.length; i++)
      if (sgn * r.y[i] >= 0.9 * Math.abs(fin)) {
        info.T90 = r.t[i]
        break
      }
    for (var j = 0; j < r.y.length; j++)
      if (sgn * r.y[j] >= Math.abs(fin) * (1 - 1e-6)) {
        info.T100 = r.t[j]
        break
      }
    var band = (Math.abs(fin) * d) / 100
    var ts = 0
    for (var k = r.y.length - 1; k >= 0; k--)
      if (Math.abs(r.y[k] - fin) > band) {
        ts = r.t[Math.min(r.y.length - 1, k + 1)]
        break
      }
    info.Td = ts
    if (info.Mp < 1e-6) {
      info.Tp = NaN
      info.T100 = NaN
    }
    return info
  }

  // ---- text
  function num(v) {
    return K.fmt(Math.abs(v) < 1e-12 ? 0 : v)
  }
  function polyStr(p, v) {
    v = v || 's'
    var n = p.length - 1
    var parts = []
    p.forEach(function (c, i) {
      if (c === 0) return
      var e = n - i
      var sign = c < 0 ? '−' : '+'
      var a = Math.abs(c)
      var coef = e > 0 && Math.abs(a - 1) < 1e-12 ? '' : num(a)
      var pw = e === 0 ? '' : e === 1 ? v : v + String(e).split('').map(function (dch) { return '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(dch)] }).join('')
      parts.push({ sign: sign, s: coef + pw })
    })
    if (!parts.length) return '0'
    return parts.map(function (q, i) { return i === 0 ? (q.sign === '−' ? '−' : '') + q.s : ' ' + q.sign + ' ' + q.s }).join('')
  }
  S.str = function () {
    var n = polyStr(this.num)
    var d = polyStr(this.den)
    var wrap = function (s) { return /[ ]/.test(s) ? '(' + s + ')' : s }
    var body = d === '1' ? n : wrap(n) + ' / ' + wrap(d)
    if (this.delay) body += ' · e^(−' + num(this.delay) + 's)'
    return body
  }
  S.toString = S.str

  // ---------------------------------------------------------------- constructors
  function tf(n, d, o) {
    if (n instanceof Sys) return n
    if (d === undefined) d = [1]
    if (finite(o)) o = { delay: o }
    return new Sys(n, d, o && o.delay)
  }
  tf.s = new Sys([1, 0], [1])
  function zpk(zs, ps, k, o) {
    if (finite(o)) o = { delay: o }
    var kk = finite(k) ? k : 1
    return new Sys(pscale(fromRoots(zs), kk), fromRoots(ps), o && o.delay)
  }
  /** Transfer function C(sI − A)⁻¹B + D of a single-input single-output state-space model (Faddeev–LeVerrier). */
  function ss(A, B, C, D) {
    A = mat(A)
    var n = A.length
    B = mat(B)
    if (B.length === 1 && n > 1) B = B[0].map(function (v) { return [v] })
    C = mat(C)
    if (C[0].length === 1 && n > 1) C = [C.map(function (r) { return r[0] })]
    D = finite(D) ? D : Array.isArray(D) ? Number(mat(D)[0][0]) || 0 : 0
    if (A.some(function (r) { return r.length !== n })) fail('A must be square')
    if (B.length !== n || C[0].length !== n) fail('B must be n×1 and C 1×n for an n×n A')
    var c = [1]
    var M = eye(n)
    var numer = []
    for (var k = 1; k <= n; k++) {
      // M_k = A·M_{k−1} + c_{k−1}·I, c_k = −tr(A·M_k)/k
      if (k > 1) M = madd(mmul(A, M), eye(n), c[k - 1])
      numer.push(mmul(mmul(C, M), B)[0][0])
      var AM = mmul(A, M)
      var tr = 0
      for (var i = 0; i < n; i++) tr += AM[i][i]
      c.push(-tr / k)
    }
    var den = c
    var nm = padd(numer, [0])
    return new Sys(padd(nm, pscale(den, D)), den)
  }
  /** Padé approximation of e^(−sT) of the given order (default 3). */
  function pade(T, order) {
    order = Math.max(1, Math.min(10, Math.round(order || 3)))
    if (!(T > 0)) return new Sys([1], [1])
    var fact = function (m) {
      var r = 1
      for (var i = 2; i <= m; i++) r *= i
      return r
    }
    var nn = []
    var dd = []
    for (var k = order; k >= 0; k--) {
      var c = (fact(2 * order - k) * fact(order)) / (fact(2 * order) * fact(k) * fact(order - k))
      nn.push(c * Math.pow(-T, k))
      dd.push(c * Math.pow(T, k))
    }
    return new Sys(nn, dd)
  }
  /** PID controller kp + ki/s + kd·s/(tau·s + 1); tau = 0 gives the ideal (improper) derivative. */
  function pid(kp, ki, kd, tau) {
    kp = kp || 0
    ki = ki || 0
    kd = kd || 0
    tau = tau || 0
    var C = new Sys([kp], [1])
    if (ki) C = C.plus(new Sys([ki], [1, 0]))
    if (kd) C = C.plus(tau > 0 ? new Sys([kd, 0], [tau, 1]) : new Sys([kd, 0], [1]))
    return C
  }

  // ---------------------------------------------------------------- drawing on kit views
  function pick(views, i) {
    if (views && typeof views.fn === 'function' && !Array.isArray(views) && i === 0) return views
    if (views && typeof views.length === 'number') return views[i]
    return i === 0 ? views : undefined
  }
  // A view's options live across draws, so a range this file filled in is remembered as its own and
  // recomputed on the next draw (the system may have changed); a range the tutor gave is left alone.
  function free(g, k) {
    return g.o[k] === undefined || !!(g._ctlAuto && g._ctlAuto[k])
  }
  function auto(g, patch) {
    g._ctlAuto = g._ctlAuto || {}
    var p = {}
    for (var k in patch)
      if (free(g, k)) {
        p[k] = patch[k]
        g._ctlAuto[k] = true
      }
    g.set(p)
  }
  function deg(v) {
    return K.fmt(v, Math.abs(v) >= 100 ? 0 : 1) + '°'
  }
  /** Poles × and zeros ○ on a plot; o.color, o.label, o.r. */
  function marks(g, pts, shape, o) {
    o = o || {}
    // poles and zeros the learner drags (K.pole, K.zero) are drawn by their handles already
    var dragged = (g._ctlDraw === g.list && g._ctlDragged || []).filter(function (h) { return h.shape === shape })
    pts = pts.filter(function (p) {
      return !dragged.some(function (h) { return Math.abs(h.p[0] - p[0]) < 1e-9 && Math.abs(h.p[1] - Math.abs(p[1])) < 1e-9 * (1 + Math.abs(p[1])) + 1e-12 })
    })
    if (!pts.length) return
    g.points(pts, { shape: shape, color: o.color === undefined ? 'text' : o.color, r: o.r || (shape === 'x' ? 5 : 4.5), hollow: shape === 'o', label: o.label })
  }

  /** Step response on a plot; o.tEnd, o.color, o.label, o.specs (mark Mp, Tp, T90, Td and the ±d% band), o.d, o.ref (the reference line). */
  function stepPlot(g, G, o) {
    o = o || {}
    G = sys(G)
    var tEnd = o.tEnd || G.horizon()
    var r = G.step(tEnd, o.n || 600)
    var pts = r.t.map(function (t, i) { return [t, r.y[i]] })
    g.path(pts, { color: o.color, label: o.label, width: o.width, dash: o.dash })
    auto(g, { xLabel: 't [s]', xMin: 0, xMax: tEnd })
    var info = G.stepInfo({ tEnd: Math.max(tEnd, G.horizon() * 1.5), d: o.d })
    if (o.ref !== false) g.hline(1, { color: 'muted', label: o.ref === undefined ? undefined : String(o.ref) })
    if (o.specs && finite(info.final)) {
      var f = info.final
      var band = (Math.abs(f) * info.d) / 100
      g.rect(0, f - band, tEnd, 2 * band, { fill: 'muted', stroke: false, opacity: 0.12 })
      if (finite(info.Tp) && info.Mp > 0.05) {
        g.line(info.Tp, f, info.Tp, info.peak, { color: 'brand', width: 1.5, dash: true })
        g.points([[info.Tp, info.peak]], { color: 'brand', r: 4, over: true })
        g.text(info.Tp, info.peak, 'Mp ' + K.fmt(info.Mp, 1) + '%', { dx: 6, dy: -6, color: 'brand' })
      }
      if (finite(info.Td) && info.Td > 0 && info.Td <= tEnd) g.vline(info.Td, { label: 'Td', color: 'muted' })
    }
    return info
  }

  /** Bode plot: views = [magnitude, phase] or one plot (magnitude only). o.w = [ωmin, ωmax], o.color, o.label, o.margins (mark them), o.asymptotes. Returns the margins. */
  function bode(views, G, o) {
    o = o || {}
    G = sys(G)
    var gm = pick(views, 0)
    var gp = pick(views, 1)
    if (!gm) fail('K.bode needs a plot (or [magnitude plot, phase plot])')
    var fr = G.freq({ w: o.w, n: o.n })
    var w0 = fr[0].w
    var w1 = fr[fr.length - 1].w
    var setLog = function (g, yl) {
      g.set({ logX: true })
      auto(g, { xMin: w0, xMax: w1, xLabel: 'ω [rad/s]', yLabel: yl })
    }
    setLog(gm, '|·| [dB]')
    var line = { color: o.color, label: o.label, width: o.width, dash: o.dash }
    gm.path(fr.filter(function (f) { return finite(f.db) }).map(function (f) { return [f.w, f.db] }), line)
    gm.hline(0, { color: 'muted' })
    if (gp) {
      setLog(gp, '∠ [°]')
      gp.path(fr.map(function (f) { return [f.w, f.deg] }), { color: o.color, width: o.width, dash: o.dash })
      // −180° and its relevant multiples
      var lo = Math.min.apply(null, fr.map(function (f) { return f.deg }))
      var hi = Math.max.apply(null, fr.map(function (f) { return f.deg }))
      for (var k = -5; k <= 3; k++) {
        var v = -180 + 360 * k
        if (v >= lo - 20 && v <= hi + 20) gp.hline(v, { color: 'muted' })
      }
      if (free(gp, 'yMin') && free(gp, 'yMax')) {
        var a = Math.floor((lo - 10) / 45) * 45
        var b = Math.ceil((hi + 10) / 45) * 45
        if (b - a < 90) {
          a -= 45
          b += 45
        }
        auto(gp, { yMin: Math.min(a, -180 - 15), yMax: Math.max(b, -180 + 45) })
      }
    }
    if (o.asymptotes) {
      var as = asymptotes(G, fr)
      gm.path(as.map(function (q) { return [q[0], q[1]] }), { color: 'muted', dash: true, width: 1.5, label: o.asymptotes === true ? 'asymptotes' : String(o.asymptotes) })
      if (gp) gp.path(as.map(function (q) { return [q[0], q[2]] }), { color: 'muted', dash: true, width: 1.5 })
    }
    var mg = G.margins()
    if (o.margins) {
      if (mg.wc !== null) {
        gm.vline(mg.wc, { color: 'brand', label: 'ωc' })
        if (gp) {
          gp.vline(mg.wc, { color: 'brand' })
          var phc = G._phase(mg.wc)
          var ref = phc - mg.pm
          gp.arrow(mg.wc, ref, mg.wc, phc, { color: 'brand', width: 2 })
          gp.text(mg.wc, (ref + phc) / 2, 'φm ' + deg(mg.pm), { dx: 6, color: 'brand' })
        }
      }
      if (mg.wpc !== null) {
        var dbp = G.at(mg.wpc).db
        gm.arrow(mg.wpc, dbp, mg.wpc, 0, { color: 3, width: 2 })
        gm.text(mg.wpc, dbp / 2, 'gm ' + K.fmt(mg.gmDb, 1) + ' dB', { dx: 6, color: 3 })
        if (gp) gp.vline(mg.wpc, { color: 3, label: 'ωpc' })
      }
    }
    return mg
  }
  /** Straight-line Bode approximation from the factors: [[ω, dB, deg], ...]. */
  function asymptotes(G, fr) {
    var zs = G.zeros()
    var ps = G.poles()
    var q = 0
    var kb = G.num[0]
    var corner = []
    zs.forEach(function (z) {
      var m = cabs(z)
      if (m < 1e-12) q -= 1
      else {
        kb *= m
        corner.push({ w: m, sgn: 1, rhp: z[0] > 0 })
      }
    })
    ps.forEach(function (p) {
      var m = cabs(p)
      if (m < 1e-12) q += 1
      else {
        kb /= m
        corner.push({ w: m, sgn: -1, rhp: p[0] > 0 })
      }
    })
    // Bode gain: the rest at s = 0, sign from the real factors
    var kBode = G.num[0]
    zs.forEach(function (z) { if (cabs(z) >= 1e-12) kBode *= z[1] === 0 ? -z[0] : cabs(z) })
    ps.forEach(function (p) { if (cabs(p) >= 1e-12) kBode /= p[1] === 0 ? -p[0] : cabs(p) })
    var base = (kBode < 0 ? -180 : 0) - 90 * q
    return fr.map(function (f) {
      var w = f.w
      var db = 20 * Math.log10(Math.abs(kBode)) - 20 * q * Math.log10(w)
      var ph = base
      corner.forEach(function (c) {
        if (w > c.w) {
          db += c.sgn * 20 * Math.log10(w / c.w)
          ph += c.sgn * (c.rhp ? -90 : 90)
        }
      })
      ph -= (w * G.delay * 180) / Math.PI
      return [w, db, ph]
    })
  }

  /** Nyquist plot of L(jω), ω > 0 solid with a direction arrow, ω < 0 dashed; the −1 point marked. o.max caps |L| drawn, o.circle draws the unit circle. Returns { P, Z, N }. */
  function nyquist(g, L, o) {
    o = o || {}
    L = sys(L)
    // from near ω = 0 (where the curve starts on the real axis unless L has an integrator) to where it has shrunk to 0
    var wr = L.wRange()
    var fr = L.freq({ w: o.w || [wr[0] / 100, wr[1] * (L.delay ? 1 : 100)], n: o.n || 900 })
    if (!o.w) {
      var f0 = L.at(0)
      if (finite(f0.mag)) fr.unshift(f0)
    }
    var mags = fr.map(function (f) { return f.mag }).filter(finite).sort(function (a, b) { return a - b })
    var cap = o.max
    if (!finite(cap)) {
      var top = mags[mags.length - 1] || 1
      cap = top < 30 ? top : Math.max(3, mags[Math.floor(mags.length * 0.6)] * 1.5)
    }
    var segs = [[]]
    fr.forEach(function (f) {
      var cur = segs[segs.length - 1]
      if (finite(f.mag) && f.mag <= cap) cur.push([f.re, f.im])
      else if (cur.length) segs.push([])
    })
    var c = o.color
    segs.forEach(function (sg, i) {
      if (sg.length < 2) return
      g.path(sg, { color: c, label: i === 0 ? o.label : undefined, width: o.width })
      g.path(sg.map(function (p) { return [p[0], -p[1]] }), { color: c === undefined ? 'muted' : c, dash: true, width: 1.5, opacity: 0.7 })
    })
    // direction: an arrow halfway along the longest piece (increasing ω)
    var main = segs.reduce(function (a, b) { return b.length > a.length ? b : a }, [])
    if (main.length > 8) {
      // at half the arc length, where the curve is clearly visible
      var cum = [0]
      for (var q = 1; q < main.length; q++) cum.push(cum[q - 1] + Math.hypot(main[q][0] - main[q - 1][0], main[q][1] - main[q - 1][1]))
      var m = 1
      while (m < main.length - 2 && cum[m] < cum[cum.length - 1] / 2) m++
      var m2 = m
      while (m2 < main.length - 1 && cum[m2] < cum[m] + cum[cum.length - 1] * 0.06) m2++
      var p0 = main[m]
      var p1 = main[m2]
      g.arrow(p0[0], p0[1], p1[0], p1[1], { color: c === undefined ? 0 : c, width: 2 })
    }
    if (o.circle) g.curve(function (t) { return [Math.cos(t), Math.sin(t)] }, 0, 2 * Math.PI, { color: 'muted', dash: true, width: 1 })
    g.points([[-1, 0]], { shape: 'x', color: 'brand', r: 6, over: true })
    if (free(g, 'xMin') && free(g, 'yMin')) {
      var xs = [-1.2, 0.2]
      var ys = [-0.5, 0.5]
      segs.forEach(function (sg) {
        sg.forEach(function (p) {
          xs.push(p[0])
          ys.push(p[1], -p[1])
        })
      })
      var x0 = Math.min.apply(null, xs)
      var x1 = Math.max.apply(null, xs)
      var y1 = Math.max.apply(null, ys.map(Math.abs))
      var pad = 0.08 * Math.max(x1 - x0, 2 * y1)
      auto(g, { xMin: x0 - pad, xMax: x1 + pad, yMin: -y1 - pad, yMax: y1 + pad, equal: true })
    }
    auto(g, { xLabel: 'Re', yLabel: 'Im' })
    // Nyquist count from the poles: P open-loop poles in the RHP, Z closed-loop poles in the RHP, N = Z − P clockwise encirclements of −1
    var P = L.poles().filter(function (p) { return p[0] > 1e-9 }).length
    var Z = L.feedback().poles().filter(function (p) { return p[0] > 1e-9 }).length
    return { P: P, Z: Z, N: Z - P }
  }

  /** Root locus of 1 + k·L(s) = 0: branches for k > 0 (o.negative: k < 0), poles ×, zeros ○, closed-loop poles at o.k. */
  function rlocusData(L, o) {
    o = o || {}
    L = sys(L)
    if (L.delay) L = padeOf(L)
    var nn = L.num
    var dd = L.den
    var sgn = o.negative ? -1 : 1
    var ps = L.poles()
    var zs = L.zeros()
    var R = 1
    ps.concat(zs).forEach(function (p) { R = Math.max(R, cabs(p)) })
    var view = o.R || R * 3
    var at = function (k) {
      return roots(padd(dd, pscale(nn, sgn * k)))
    }
    var n = dd.length - 1
    var br = []
    var ks = []
    var prev = ps.slice()
    for (var i = 0; i < n; i++) br.push([prev[i]])
    ks.push(0)
    var kNow = 1e-6 * (Math.abs(dd[dd.length - 1]) + 1) / (Math.abs(nn[0]) + 1e-12)
    var kMax = o.kMax || 1e7 * (1 + Math.abs(dd[dd.length - 1]) / (Math.abs(nn[nn.length - 1]) + 1e-9))
    var factor = 1.15
    var guard = 0
    while (kNow < kMax && guard++ < 1500) {
      var rs = at(kNow)
      // match to the previous roots: greedy nearest
      var used = rs.map(function () { return false })
      var next = []
      var maxMove = 0
      for (var b = 0; b < n; b++) {
        var best = -1
        var bd = Infinity
        for (var j = 0; j < rs.length; j++) {
          if (used[j]) continue
          var dist = Math.hypot(rs[j][0] - prev[b][0], rs[j][1] - prev[b][1])
          if (dist < bd) {
            bd = dist
            best = j
          }
        }
        used[best] = true
        next.push(rs[best])
        maxMove = Math.max(maxMove, bd)
      }
      if (maxMove > 0.04 * view && factor > 1.0005) {
        // too big a jump: smaller gain steps
        kNow /= factor
        factor = 1 + (factor - 1) / 2
        kNow *= factor
        continue
      }
      for (var c = 0; c < n; c++) br[c].push(next[c])
      ks.push(kNow)
      prev = next
      if (maxMove < 0.005 * view) factor = Math.min(1.6, 1 + (factor - 1) * 1.5)
      kNow *= factor
      // done once every branch has reached a zero or left the view
      if (next.every(function (p) {
        return cabs(p) > view * 3 || zs.some(function (z) { return Math.hypot(z[0] - p[0], z[1] - p[1]) < 1e-3 * view })
      })) break
    }
    return { k: ks, branches: br, poles: ps, zeros: zs, R: view }
  }
  function rlocus(g, L, o) {
    o = o || {}
    L = sys(L)
    var d = rlocusData(L, o)
    d.branches.forEach(function (b, i) {
      g.path(b, { color: o.color === undefined ? 0 : o.color, width: o.width || 2, label: i === 0 ? o.label : undefined })
    })
    marks(g, d.poles, 'x', { color: 'text' })
    marks(g, d.zeros, 'o', { color: 'text' })
    if (o.asymptotes) {
      var na = d.poles.length - d.zeros.length
      if (na > 0) {
        var sig = (d.poles.reduce(function (s, p) { return s + p[0] }, 0) - d.zeros.reduce(function (s, z) { return s + z[0] }, 0)) / na
        for (var l = 0; l < na; l++) {
          var th = ((o.negative ? 2 * l : 2 * l + 1) * Math.PI) / na
          g.line(sig, 0, sig + Math.cos(th) * d.R * 4, Math.sin(th) * d.R * 4, { color: 'muted', dash: true, width: 1 })
        }
        g.points([[sig, 0]], { color: 'muted', r: 3 })
      }
    }
    var cl = null
    if (finite(o.k)) {
      var sgn = o.negative ? -1 : 1
      var Lr = L.delay ? padeOf(L) : L
      cl = roots(padd(Lr.den, pscale(Lr.num, sgn * o.k)))
      g.points(cl, { color: 'brand', r: 5, label: o.kLabel === undefined ? 'k = ' + K.fmt(o.k) : o.kLabel })
    }
    if (free(g, 'xMin') && free(g, 'yMin')) {
      var xs = []
      var ys = []
      d.poles.concat(d.zeros, cl || []).forEach(function (p) {
        xs.push(p[0])
        ys.push(Math.abs(p[1]))
      })
      var span = Math.max(1, d.R / 3)
      var x0 = Math.min.apply(null, xs.concat([0])) - span
      var x1 = Math.max.apply(null, xs.concat([0])) + span
      var y1 = Math.max.apply(null, ys.concat([span])) + span
      auto(g, { xMin: x0, xMax: x1, yMin: -y1, yMax: y1, equal: true })
    }
    auto(g, { xLabel: 'Re', yLabel: 'Im' })
    return cl
  }

  /** Pole-zero map: × poles, ○ zeros; o.shade marks the right half plane. */
  function pzmap(g, G, o) {
    o = o || {}
    G = sys(G)
    var ps = G.poles()
    var zs = G.zeros()
    if (o.shade !== false && g.o.xMax !== undefined && g.o.xMax > 0) g.rect(0, g.o.yMin === undefined ? -1e6 : g.o.yMin, g.o.xMax, (g.o.yMax === undefined ? 1e6 : g.o.yMax) - (g.o.yMin === undefined ? -1e6 : g.o.yMin), { fill: 'bad', stroke: false, opacity: 0.07 })
    marks(g, ps, 'x', { color: o.color === undefined ? 'text' : o.color, label: o.label })
    marks(g, zs, 'o', { color: o.color === undefined ? 'text' : o.color })
    auto(g, { xLabel: 'Re', yLabel: 'Im' })
    return { poles: ps, zeros: zs }
  }

  /** A draggable pole (×) or zero (○) in the s-plane; off the real axis it stands for a conjugate pair, drawn as its mirror. Returns [re, im]. */
  function dragRoot(shape) {
    return function (g, name, o) {
      o = o || {}
      var span = (g.o.yMax !== undefined && g.o.yMin !== undefined ? g.o.yMax - g.o.yMin : 4) * 0.03
      var snap = function (x, y) {
        if (o.real) return [x, 0]
        return [x, Math.abs(y) < span ? 0 : Math.abs(y)]
      }
      var p = g.handle(name, { x: o.x, y: o.y || 0, axis: o.real ? 'x' : 'xy', label: o.label, shape: shape, snap: snap, color: o.color })
      var at = [p[0], Math.abs(p[1]) < 1e-12 ? 0 : Math.abs(p[1])]
      if (!g._ctlDragged || g._ctlDraw !== g.list) {
        // reset once per draw (the kit gives the view a new list on every draw)
        g._ctlDragged = []
        g._ctlDraw = g.list
      }
      g._ctlDragged.push({ p: at, shape: shape })
      if (at[1] > 0) g.points([[at[0], -at[1]]], { shape: shape, color: o.color === undefined ? 'brand' : o.color, r: shape === 'x' ? 6 : 5, width: 2.5, opacity: 0.6 })
      return at
    }
  }

  /**
   * The standard feedback loop as a block diagram on a plot without axes: r → [F] → ○ → [C] → [P] → y, with y fed back
   * through [H] to the summing point. o: C, P (block labels), F (prefilter), H (sensor) optional blocks, d (input disturbance), n (sensor noise),
   * show: { r, e, u, y } values as labels, highlight: names of signals or blocks to colour.
   */
  function blocks(g, o) {
    o = o || {}
    var hl = {}
    ;(Array.isArray(o.highlight) ? o.highlight : o.highlight ? [o.highlight] : []).forEach(function (k) { hl[k] = true })
    var col = function (k) { return hl[k] ? 'brand' : 'text' }
    var val = function (k) {
      var v = o.show && o.show[k]
      return v === undefined ? '' : ' = ' + (typeof v === 'number' ? K.fmt(v) : String(v))
    }
    var y0 = 0
    var x = 0
    var bw = 1.6
    var bh = 0.9
    var gap = 1.1
    var block = function (key, label) {
      g.rect(x, y0 - bh / 2, bw, bh, { color: col(key), fill: hl[key] ? 'brand' : undefined, opacity: 0.12, label: label, width: hl[key] ? 2 : 1.5 })
      x += bw
    }
    var wire = function (key, len, name) {
      if (name) len = Math.max(len, 0.17 * (name + val(key)).length + 0.5)
      g.arrow(x, y0, x + len, y0, { color: col(key), width: hl[key] ? 2.5 : 1.5 })
      if (name) g.text(x + len / 2, y0 + 0.22, name + val(key), { anchor: 'middle', color: hl[key] ? 'brand' : undefined })
      x += len
    }
    var sum = function (key) {
      g.circle(x + 0.22, y0, 0.22, { color: col(key), width: 1.5 })
      x += 0.44
    }
    if (o.F) {
      // prefilter on the reference, outside the loop
      wire('r', gap, 'r')
      block('F', o.F)
      wire('rf', gap * 0.8)
    } else wire('r', gap, 'r')
    var sumX = x + 0.22
    sum('sum')
    g.text(sumX - 0.36, y0 - 0.45, '−', { anchor: 'middle' })
    wire('e', gap, 'e')
    block('C', o.C || 'C(s)')
    if (o.d) {
      wire('u', gap * 0.7, 'u')
      var dx = x + 0.22
      sum('d')
      g.arrow(dx, y0 + 1.2, dx, y0 + 0.22, { color: col('d'), width: 1.5 })
      g.text(dx + 0.12, y0 + 1.25, 'd' + val('d'), { color: hl.d ? 'brand' : undefined })
      wire('u2', gap * 0.5)
    } else wire('u', gap, 'u')
    block('P', o.P || 'P(s)')
    var tapX = x + gap * 0.6
    wire('y', gap * 1.4, 'y')
    var xEnd = x
    // feedback path below
    var yb = y0 - 1.5
    g.line(tapX, y0, tapX, yb, { color: col('y'), width: hl.y ? 2.5 : 1.5 })
    g.points([[tapX, y0]], { color: col('y'), r: 3 })
    var xFbEnd = sumX
    if (o.H || o.n) {
      var hx = (tapX + sumX) / 2 + bw / 2
      if (o.n) {
        g.line(tapX, yb, hx + 0.44 + 0.6, yb, { color: col('y'), width: 1.5 })
        var nx = hx + 0.6
        g.circle(nx + 0.22, yb, 0.22, { color: col('n'), width: 1.5 })
        g.arrow(nx + 0.22, yb - 1.1, nx + 0.22, yb - 0.22, { color: col('n'), width: 1.5 })
        g.text(nx + 0.34, yb - 1.1, 'n' + val('n'), { color: hl.n ? 'brand' : undefined })
        g.arrow(nx, yb, o.H ? hx : sumX, yb, { color: col('y'), width: 1.5 })
      } else g.arrow(tapX, yb, hx, yb, { color: col('y'), width: 1.5 })
      if (o.H) {
        g.rect(hx - bw, yb - bh / 2, bw, bh, { color: col('H'), fill: hl.H ? 'brand' : undefined, opacity: 0.12, label: o.H, width: hl.H ? 2 : 1.5 })
        g.line(hx - bw, yb, sumX, yb, { color: col('y'), width: 1.5 })
      }
    } else g.line(tapX, yb, sumX, yb, { color: col('y'), width: hl.y ? 2.5 : 1.5 })
    g.arrow(xFbEnd, yb, sumX, y0 - 0.22, { color: col('y'), width: hl.y ? 2.5 : 1.5 })
    auto(g, { xMin: -0.2, xMax: xEnd + 0.4, yMin: yb - (o.n ? 1.4 : 0.7), yMax: y0 + (o.d ? 1.5 : 0.8), equal: true, axes: false, height: o.d || o.n ? 190 : 150 })
  }

  Object.assign(K, {
    tf: tf,
    zpk: zpk,
    ss: ss,
    pade: pade,
    pid: pid,
    roots: roots,
    step: stepPlot,
    bode: bode,
    nyquist: nyquist,
    rlocus: rlocus,
    rlocusData: rlocusData,
    pzmap: pzmap,
    pole: dragRoot('x'),
    zero: dragRoot('o'),
    blocks: blocks,
    _Sys: Sys
  })
})()
