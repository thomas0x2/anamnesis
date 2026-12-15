// Anamnesis widget kit: the one set of components the tutor builds interactive demos from.
// It runs inside the sandboxed widget frame (no network, no access to the app) and gives every
// generated demo the same look as the rest of the app: Ma tokens, IBM Plex, hairline controls,
// the same plot axes as the built-in charts. The tutor's code calls K.demo({...}); see
// WIDGET_KIT_DOC in src/shared/prompts.ts for the API as the tutor sees it.
;(function () {
  'use strict'
  var NS = 'http://www.w3.org/2000/svg'
  var PALETTE = ['#8fb3e0', '#e6c56f', '#d98fb8', '#8fd1a8']
  var NAMED = {
    brand: '#3d8bff',
    text: '#ececea',
    muted: '#8a8a85',
    faint: '#5c5c58',
    good: '#9fd8b0',
    warn: '#e4c08a',
    bad: '#ec9a8f',
    blue: PALETTE[0],
    yellow: PALETTE[1],
    pink: PALETTE[2],
    green: PALETTE[3]
  }
  var M = { top: 10, right: 14, bottom: 28, left: 46 }

  function post(msg) {
    try {
      parent.postMessage(msg, '*')
    } catch (e) {
      /* detached */
    }
  }
  var reported = {}
  function report(e, phase) {
    var msg = String((e && (e.message || e)) || 'unknown error')
    if (reported[msg]) return
    reported[msg] = true
    // the tutor gets this back with the card result and fixes the code; say where it failed
    post({ type: 'widget-error', message: ((phase ? 'in ' + phase + ': ' : '') + msg).slice(0, 300) })
    var root = document.getElementById('k-root')
    if (root && !root.querySelector('.k-error')) {
      var d = el('div', 'k-error')
      d.textContent = 'This demo could not be drawn. The tutor has been told and will fix it if it shows it again.'
      el('div', 'k-error-detail', d).textContent = msg
      root.appendChild(d)
    }
  }
  window.addEventListener('error', function (e) {
    report(e.error || e.message)
  })
  window.addEventListener('unhandledrejection', function (e) {
    report(e.reason)
  })

  function el(tag, cls, parentEl) {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (parentEl) parentEl.appendChild(n)
    return n
  }
  function sv(tag, attrs, parentEl) {
    var n = document.createElementNS(NS, tag)
    for (var k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k])
    if (parentEl) parentEl.appendChild(n)
    return n
  }
  function color(c, i) {
    if (typeof c === 'number') return PALETTE[((c % 4) + 4) % 4]
    if (typeof c === 'string' && c) return NAMED[c] || c
    return PALETTE[(i || 0) % 4]
  }
  function finite(v) {
    return typeof v === 'number' && isFinite(v)
  }
  // Tutor code is generated on the fly, so the kit takes the shapes it is likely to get, not only the
  // documented one: an array, any iterable, an array-like, a plain object (its values) or one item.
  function list(x) {
    if (Array.isArray(x)) return x
    if (x === null || x === undefined) return []
    if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' || typeof x === 'bigint') return [x]
    if (typeof x === 'object' || typeof x === 'function') {
      if (typeof x[Symbol.iterator] === 'function') return Array.from(x)
      if (typeof x.length === 'number') return Array.from(x)
      if (typeof x === 'object')
        return Object.keys(x).map(function (k) {
          return x[k]
        })
    }
    return [x]
  }
  /** Points as [[x, y], ...]: also takes { x, y } objects, [xs, ys] column pairs and { x: [...], y: [...] }. */
  function points(pts) {
    if (pts && !Array.isArray(pts) && Array.isArray(pts.x) && Array.isArray(pts.y)) pts = [pts.x, pts.y]
    var a = list(pts)
    if (a.length === 2 && Array.isArray(a[0]) && Array.isArray(a[1]) && a[0].length === a[1].length && a[0].length !== 2)
      a = a[0].map(function (x, i) {
        return [x, a[1][i]]
      })
    return a
      .map(function (p) {
        if (Array.isArray(p)) return [Number(p[0]), Number(p[1])]
        if (p && typeof p === 'object') return [Number(p.x), Number(p.y)]
        return null
      })
      .filter(function (p) {
        return p !== null
      })
  }

  // ---------------------------------------------------------------- numbers
  function fmt(v, digits) {
    if (typeof v !== 'number') return String(v)
    if (!isFinite(v)) return isNaN(v) ? 'NaN' : v > 0 ? '∞' : '−∞'
    if (digits !== undefined) return v.toFixed(digits).replace('-', '−')
    if (v === 0) return '0'
    var a = Math.abs(v)
    if (a >= 1e5 || a < 1e-3) {
      var e = Math.floor(Math.log10(a))
      var mant = (a / Math.pow(10, e)).toFixed(2)
      if (Number(mant) >= 10) {
        e += 1
        mant = (a / Math.pow(10, e)).toFixed(2)
      }
      return (v < 0 ? '−' : '') + mant.replace(/\.?0+$/, '') + 'e' + e
    }
    var d = a >= 100 ? 1 : a >= 10 ? 2 : 3
    return v.toFixed(d).replace(/\.?0+$/, '').replace('-', '−')
  }
  function niceTicks(lo, hi, count) {
    var span = hi - lo
    if (!(span > 0) || !isFinite(span)) return [lo]
    var raw = span / count
    var mag = Math.pow(10, Math.floor(Math.log10(raw)))
    var err = raw / mag
    var step = (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1) * mag
    var out = []
    for (var k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) out.push(Number((k * step).toPrecision(12)))
    return out
  }
  function logTicks(lo, hi) {
    var a = Math.floor(Math.log10(lo))
    var b = Math.ceil(Math.log10(hi))
    var every = Math.max(1, Math.ceil((b - a) / 7))
    var out = []
    for (var e = a; e <= b; e += every) {
      var v = Number('1e' + e)
      if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v)
    }
    return out.length >= 2 ? out : [lo, hi]
  }
  function autoRange(vals, log) {
    var v = vals.filter(function (x) {
      return finite(x) && (!log || x > 0)
    })
    v.sort(function (a, b) {
      return a - b
    })
    if (!v.length) return log ? [1e-3, 1] : [-1, 1]
    var lo = v[0]
    var hi = v[v.length - 1]
    if (v.length > 30) {
      var lo2 = v[Math.round(0.01 * (v.length - 1))]
      var hi2 = v[Math.round(0.99 * (v.length - 1))]
      var inner = log ? Math.log10(hi2 / lo2) : hi2 - lo2
      var outer = log ? Math.log10(hi / lo) : hi - lo
      if (inner > 0 && outer > 12 * inner) {
        lo = lo2
        hi = hi2
      }
    }
    if (log) return hi / lo < 10 ? [lo / 4.8, hi * 4.8] : [lo / 1.6, hi * 1.6]
    if (hi - lo < 1e-12) {
      var d = Math.abs(lo) * 0.1 || 1
      return [lo - d, hi + d]
    }
    var pad = (hi - lo) * 0.07
    return [lo - pad, hi + pad]
  }
  function linspace(a, b, n) {
    n = Math.max(2, Math.round(n || 100))
    var out = []
    for (var i = 0; i < n; i++) out.push(a + ((b - a) * i) / (n - 1))
    return out
  }
  function range(a, b, step) {
    if (b === undefined) {
      b = a
      a = 0
    }
    step = step || 1
    var out = []
    for (var x = a; step > 0 ? x < b : x > b; x += step) out.push(x)
    return out
  }
  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v))
  }
  /** RK4 for y' = f(t, y) with y a number or an array; returns { t: [...], y: [...] }. */
  function ode(f, y0, t0, t1, n) {
    n = Math.max(1, Math.round(n || 400))
    var h = (t1 - t0) / n
    var vec = Array.isArray(y0)
    var add = function (a, b, s) {
      if (!vec) return a + s * b
      return a.map(function (ai, i) {
        return ai + s * b[i]
      })
    }
    var y = vec ? y0.slice() : y0
    var ts = [t0]
    var ys = [y]
    for (var i = 0; i < n; i++) {
      var t = t0 + i * h
      var k1 = f(t, y)
      var k2 = f(t + h / 2, add(y, k1, h / 2))
      var k3 = f(t + h / 2, add(y, k2, h / 2))
      var k4 = f(t + h, add(y, k3, h))
      if (vec)
        y = y.map(function (yi, j) {
          return yi + (h / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j])
        })
      else y = y + (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4)
      ts.push(t + h)
      ys.push(y)
    }
    return { t: ts, y: ys }
  }
  /** Seeded random numbers (mulberry32): the same demo looks the same every time. */
  function rand(seed) {
    var a = (seed === undefined ? 1 : seed) >>> 0
    var r = function () {
      a = (a + 0x6d2b79f5) >>> 0
      var t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    r.normal = function () {
      var u = Math.max(1e-12, r())
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r())
    }
    return r
  }

  // ---------------------------------------------------------------- params (controls)
  function slider(o) {
    o = o || {}
    var min = finite(o.min) ? o.min : 0
    var max = finite(o.max) ? o.max : 1
    return { kind: 'slider', label: o.label, min: min, max: max, step: o.step || (max - min) / 100, value: finite(o.value) ? clamp(o.value, min, max) : min, fmt: o.fmt, log: !!o.log }
  }
  function choice(o) {
    o = o || {}
    var raw = o.options
    // { value: label } written as a plain object
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && typeof raw[Symbol.iterator] !== 'function' && typeof raw.length !== 'number')
      raw = Object.keys(raw).map(function (k) {
        return { value: k, label: String(raw[k]) }
      })
    var opts = list(raw).map(function (x) {
      if (x && typeof x === 'object' && !Array.isArray(x) && 'value' in x) return x
      if (Array.isArray(x)) return { value: x, label: x.join(' ') }
      if (x && typeof x === 'object') return { value: x, label: x.label !== undefined ? String(x.label) : JSON.stringify(x) }
      return { value: x, label: String(x) }
    })
    return { kind: 'choice', label: o.label, options: opts, value: o.value !== undefined ? o.value : opts.length ? opts[0].value : null }
  }
  function toggle(o) {
    o = o || {}
    return { kind: 'toggle', label: o.label || '', value: !!o.value }
  }
  function button(o) {
    o = o || {}
    return { kind: 'button', label: o.label || 'Go', onClick: o.onClick }
  }

  // ---------------------------------------------------------------- views
  /** A 2-D plot in data coordinates: axes, grid and legend like the app's charts. */
  function Plot(opts) {
    this.o = opts || {}
    this.node = el('div', 'k-view k-plot')
    if (this.o.title) el('div', 'k-view-title', this.node).textContent = this.o.title
    this.legendEl = el('div', 'k-legend', this.node)
    this.svg = sv('svg', { class: 'k-svg' }, this.node)
    this.list = []
    this.handles = []
    this.id = 'k' + Math.random().toString(36).slice(2, 8)
  }
  var P = Plot.prototype
  P._push = function (kind, data, o) {
    o = o || {}
    var item = { kind: kind, data: data, o: o, i: this.list.length }
    this.list.push(item)
    return this
  }
  P.set = function (o) {
    for (var k in o) this.o[k] = o[k]
    return this
  }
  P.fn = function (f, o) {
    o = o || {}
    var self = this
    return this._push('fn', f, o, self)
  }
  P.curve = function (g, t0, t1, o) {
    o = o || {}
    var n = o.n || 400
    var pts = []
    for (var i = 0; i <= n; i++) {
      var t = t0 + ((t1 - t0) * i) / n
      pts.push(g(t))
    }
    return this._push('path', points(pts), o)
  }
  P.path = function (pts, o) {
    return this._push('path', points(pts), o)
  }
  P.points = function (pts, o) {
    return this._push('points', points(pts), o)
  }
  P.stems = function (pts, o) {
    return this._push('stems', points(pts), o)
  }
  P.bars = function (pts, o) {
    return this._push('bars', points(pts), o)
  }
  P.line = function (x1, y1, x2, y2, o) {
    return this._push('segment', [x1, y1, x2, y2], o)
  }
  P.arrow = function (x1, y1, x2, y2, o) {
    o = Object.assign({}, o || {}, { head: true })
    return this._push('segment', [x1, y1, x2, y2], o)
  }
  P.vline = function (x, o) {
    return this._push('vline', x, o)
  }
  P.hline = function (y, o) {
    return this._push('hline', y, o)
  }
  P.area = function (f, a, b, o) {
    return this._push('area', { f: f, a: a, b: b }, o)
  }
  P.rect = function (x, y, w, h, o) {
    return this._push('rect', [x, y, w, h], o)
  }
  P.circle = function (x, y, r, o) {
    return this._push('circle', [x, y, r], o)
  }
  P.text = function (x, y, s, o) {
    return this._push('text', [x, y, String(s)], o)
  }
  P.field = function (F, o) {
    return this._push('field', F, o)
  }
  P.heat = function (F, o) {
    return this._push('heat', F, o)
  }
  P.level = function (F, levels, o) {
    return this._push('level', { F: F, levels: list(levels) }, o)
  }
  /** A draggable point; its position lives in the demo state under `name` and survives redraws. */
  P.handle = function (name, o) {
    o = o || {}
    var st = this._state
    var cur = st[name]
    if (!Array.isArray(cur)) cur = st[name] = [finite(o.x) ? o.x : 0, finite(o.y) ? o.y : 0]
    this.handles.push({ name: name, o: o })
    this._push('handle', name, o)
    return cur
  }

  P._render = function (width) {
    var o = this.o
    var self = this
    var svg = this.svg
    while (svg.firstChild) svg.removeChild(svg.firstChild)
    var height = clamp(o.height || 260, 120, 640)
    var axes = o.axes !== false
    var m = axes ? M : { top: 6, right: 6, bottom: 6, left: 6 }
    var logX = !!o.logX
    var logY = !!o.logY
    var w = Math.max(80, width - m.left - m.right)
    var h = Math.max(60, height - m.top - m.bottom)
    svg.setAttribute('width', width)
    svg.setAttribute('height', height)
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)

    // x range first (functions are sampled over it), then y from everything drawn
    var x0 = o.xMin
    var x1 = o.xMax
    var xs = []
    var ys = []
    var collect = function (x, y) {
      xs.push(x)
      ys.push(y)
    }
    this.list.forEach(function (it) {
      var d = it.data
      if (it.kind === 'path' || it.kind === 'points' || it.kind === 'stems' || it.kind === 'bars')
        d.forEach(function (p) {
          collect(p[0], p[1])
          if (it.kind !== 'path' && it.kind !== 'points') ys.push(0)
        })
      else if (it.kind === 'segment') {
        collect(d[0], d[1])
        collect(d[2], d[3])
      } else if (it.kind === 'rect') {
        collect(d[0], d[1])
        collect(d[0] + d[2], d[1] + d[3])
      } else if (it.kind === 'circle') {
        collect(d[0] - d[2], d[1] - d[2])
        collect(d[0] + d[2], d[1] + d[2])
      } else if (it.kind === 'handle') {
        var hp = self._state[d]
        collect(hp[0], hp[1])
      } else if (it.kind === 'text') collect(d[0], d[1])
    })
    if (!finite(x0) || !finite(x1)) {
      var xr = autoRange(xs, logX)
      if (!finite(x0)) x0 = xr[0]
      if (!finite(x1)) x1 = xr[1]
    }
    if (logX && x0 <= 0) x0 = Math.max(1e-12, x1 / 1e6)
    var tx = function (v) {
      return logX ? Math.log10(v) : v
    }
    var X0 = tx(x0)
    var X1 = tx(x1)
    var samples = Math.max(200, Math.min(1200, Math.round(w * 1.5)))
    var sampled = {}
    this.list.forEach(function (it) {
      if (it.kind !== 'fn' && it.kind !== 'area') return
      var f = it.kind === 'fn' ? it.data : it.data.f
      var a = it.kind === 'area' ? it.data.a : x0
      var b = it.kind === 'area' ? it.data.b : x1
      var pts = []
      for (var i = 0; i <= samples; i++) {
        var t = tx(a) + ((tx(b) - tx(a)) * i) / samples
        var x = logX ? Math.pow(10, t) : t
        var y
        try {
          y = f(x)
        } catch (e) {
          // a pole is fine (NaN); a mistake in the code is not
          if (e instanceof ReferenceError || e instanceof TypeError || e instanceof SyntaxError) throw e
          y = NaN
        }
        pts.push([x, y])
        if (it.kind === 'fn') ys.push(y)
        else {
          ys.push(y)
          ys.push(0)
        }
      }
      sampled[it.i] = pts
    })
    var y0 = o.yMin
    var y1 = o.yMax
    if (!finite(y0) || !finite(y1)) {
      var yr = autoRange(ys, logY)
      if (!finite(y0)) y0 = yr[0]
      if (!finite(y1)) y1 = yr[1]
    }
    if (logY && y0 <= 0) y0 = Math.max(1e-16, y1 / 1e12)
    if (o.equal && !logX && !logY) {
      var ux = w / (x1 - x0)
      var uy = h / (y1 - y0)
      if (ux > uy) {
        var needX = w / uy - (x1 - x0)
        x0 -= needX / 2
        x1 += needX / 2
      } else {
        var needY = h / ux - (y1 - y0)
        y0 -= needY / 2
        y1 += needY / 2
      }
      X0 = tx(x0)
      X1 = tx(x1)
    }
    var ty = function (v) {
      return logY ? Math.log10(v) : v
    }
    var Y0 = ty(y0)
    var Y1 = ty(y1)
    var X = function (v) {
      return m.left + ((tx(v) - X0) / (X1 - X0)) * w
    }
    var Y = function (v) {
      return m.top + h - ((ty(v) - Y0) / (Y1 - Y0)) * h
    }
    var IX = function (px) {
      var t = X0 + ((px - m.left) / w) * (X1 - X0)
      return logX ? Math.pow(10, t) : t
    }
    var IY = function (py) {
      var t = Y0 + ((m.top + h - py) / h) * (Y1 - Y0)
      return logY ? Math.pow(10, t) : t
    }
    this.scale = { x: X, y: Y, ix: IX, iy: IY, xMin: x0, xMax: x1, yMin: y0, yMax: y1 }

    var defs = sv('defs', {}, svg)
    var clip = sv('clipPath', { id: this.id }, defs)
    sv('rect', { x: m.left, y: m.top, width: w, height: h }, clip)

    if (axes) {
      var xt = logX ? logTicks(x0, x1) : niceTicks(x0, x1, Math.max(3, Math.round(w / 90)))
      var yt = logY ? logTicks(y0, y1) : niceTicks(y0, y1, Math.max(3, Math.round(h / 55)))
      var grid = sv('g', { class: 'k-grid' }, svg)
      xt.forEach(function (t) {
        var px = X(t)
        if (px < m.left - 0.5 || px > m.left + w + 0.5) return
        sv('line', { x1: px, x2: px, y1: m.top, y2: m.top + h }, grid)
        sv('text', { x: px, y: m.top + h + 17, 'text-anchor': 'middle', class: 'k-tick' }, svg).textContent = fmt(t)
      })
      yt.forEach(function (t) {
        var py = Y(t)
        if (py < m.top - 0.5 || py > m.top + h + 0.5) return
        sv('line', { x1: m.left, x2: m.left + w, y1: py, y2: py }, grid)
        sv('text', { x: m.left - 7, y: py + 4, 'text-anchor': 'end', class: 'k-tick' }, svg).textContent = fmt(t)
      })
      if (!logY && y0 < 0 && y1 > 0) sv('line', { x1: m.left, x2: m.left + w, y1: Y(0), y2: Y(0), class: 'k-base' }, svg)
      if (!logX && x0 < 0 && x1 > 0) sv('line', { x1: X(0), x2: X(0), y1: m.top, y2: m.top + h, class: 'k-base' }, svg)
      sv('line', { x1: m.left, x2: m.left + w, y1: m.top + h, y2: m.top + h, class: 'k-base' }, svg)
      if (o.xLabel) sv('text', { x: m.left + w, y: m.top + h - 6, 'text-anchor': 'end', class: 'k-axis-label' }, svg).textContent = o.xLabel
      if (o.yLabel) sv('text', { x: m.left + 6, y: m.top + 12, class: 'k-axis-label' }, svg).textContent = o.yLabel
    }

    var plotG = sv('g', { 'clip-path': 'url(#' + this.id + ')' }, svg)
    var topG = sv('g', {}, svg)
    var lim = h * 4
    var pathD = function (pts) {
      var d = ''
      var pen = false
      for (var i = 0; i < pts.length; i++) {
        var x = pts[i][0]
        var y = pts[i][1]
        if (!finite(x) || !finite(y) || (logY && y <= 0) || (logX && x <= 0)) {
          pen = false
          continue
        }
        var px = X(x)
        var py = Y(y)
        if (py < m.top - lim || py > m.top + h + lim) {
          pen = false
          continue
        }
        d += (pen ? 'L' : 'M') + px.toFixed(1) + ',' + py.toFixed(1)
        pen = true
      }
      return d
    }
    var legend = []
    var series = 0
    var stroke = function (it) {
      var c = color(it.o.color, series)
      return c
    }
    var lineAttrs = function (it, c) {
      return { fill: 'none', stroke: c, 'stroke-width': it.o.width || 2, 'stroke-dasharray': it.o.dash ? '6 5' : null, opacity: it.o.opacity, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }
    }
    var heads = []
    var dots = [] // [x, y, r] in px: arrows that start or end on a dot stop at its outline
    this.list.forEach(function (it) {
      var d = it.data
      var o2 = it.o
      var auto = o2.color === undefined
      var c = stroke(it)
      var g = o2.over ? topG : plotG
      switch (it.kind) {
        case 'fn':
        case 'path':
          sv('path', Object.assign({ d: pathD(it.kind === 'fn' ? sampled[it.i] : d) }, lineAttrs(it, c)), g)
          break
        case 'area': {
          var pts = sampled[it.i].filter(function (p) {
            return finite(p[1])
          })
          if (pts.length) {
            var base = logY ? y0 : 0
            var dd = 'M' + X(pts[0][0]) + ',' + Y(base)
            pts.forEach(function (p) {
              dd += 'L' + X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)
            })
            dd += 'L' + X(pts[pts.length - 1][0]) + ',' + Y(base) + 'Z'
            sv('path', { d: dd, fill: c, opacity: o2.opacity !== undefined ? o2.opacity : 0.22, stroke: 'none' }, g)
          }
          break
        }
        case 'points':
          d.forEach(function (p) {
            if (!(finite(p[0]) && finite(p[1]) && (!logY || p[1] > 0))) return
            dots.push([X(p[0]), Y(p[1]), (o2.r || (o2.shape === 'x' ? 4.5 : 3.5)) + (o2.shape === 'o' ? 1 : 0.75)])
            if (o2.shape === 'x') crossPx(g, X(p[0]), Y(p[1]), o2.r || 4.5, c, o2.width || 2, o2.opacity)
            else sv('circle', { cx: X(p[0]), cy: Y(p[1]), r: o2.r || 3.5, fill: o2.hollow || o2.shape === 'o' ? '#0b0b0b' : c, stroke: c, 'stroke-width': o2.shape === 'o' ? 2 : 1.5, opacity: o2.opacity }, g)
          })
          break
        case 'stems':
          d.forEach(function (p) {
            if (!finite(p[0]) || !finite(p[1])) return
            sv('line', { x1: X(p[0]), x2: X(p[0]), y1: Y(logY ? y0 : 0), y2: Y(p[1]), stroke: c, 'stroke-width': o2.width || 1.5, opacity: o2.opacity }, g)
            sv('circle', { cx: X(p[0]), cy: Y(p[1]), r: o2.r || 3, fill: c }, g)
            dots.push([X(p[0]), Y(p[1]), o2.r || 3])
          })
          break
        case 'bars': {
          var bw = o2.barWidth || (d.length > 1 ? Math.abs(d[1][0] - d[0][0]) * 0.8 : (x1 - x0) * 0.05)
          d.forEach(function (p) {
            if (!finite(p[0]) || !finite(p[1])) return
            var ya = Y(logY ? y0 : 0)
            var yb = Y(p[1])
            sv('rect', { x: X(p[0] - bw / 2), y: Math.min(ya, yb), width: Math.max(1, X(p[0] + bw / 2) - X(p[0] - bw / 2)), height: Math.abs(ya - yb), fill: c, opacity: o2.opacity !== undefined ? o2.opacity : 0.85 }, g)
          })
          break
        }
        case 'segment':
          if (o2.head) heads.push({ d: d, c: c, w: o2.width || 2, o: o2, g: g })
          else sv('line', Object.assign({ x1: X(d[0]), y1: Y(d[1]), x2: X(d[2]), y2: Y(d[3]) }, lineAttrs(it, c)), g)
          break
        case 'vline':
          sv('line', Object.assign({ x1: X(d), x2: X(d), y1: m.top, y2: m.top + h }, lineAttrs(it, o2.color === undefined ? NAMED.muted : c), { 'stroke-width': o2.width || 1, 'stroke-dasharray': o2.dash === false ? null : '4 4' }), g)
          if (o2.label) sv('text', { x: X(d) + 4, y: m.top + 12, class: 'k-note', fill: o2.color === undefined ? NAMED.muted : c }, g).textContent = o2.label
          break
        case 'hline':
          sv('line', Object.assign({ x1: m.left, x2: m.left + w, y1: Y(d), y2: Y(d) }, lineAttrs(it, o2.color === undefined ? NAMED.muted : c), { 'stroke-width': o2.width || 1, 'stroke-dasharray': o2.dash === false ? null : '4 4' }), g)
          if (o2.label) sv('text', { x: m.left + w - 4, y: Y(d) - 5, 'text-anchor': 'end', class: 'k-note', fill: o2.color === undefined ? NAMED.muted : c }, g).textContent = o2.label
          break
        case 'rect': {
          var rx = Math.min(X(d[0]), X(d[0] + d[2]))
          var ry = Math.min(Y(d[1]), Y(d[1] + d[3]))
          sv('rect', { x: rx, y: ry, width: Math.abs(X(d[0] + d[2]) - X(d[0])), height: Math.abs(Y(d[1] + d[3]) - Y(d[1])), fill: o2.fill ? color(o2.fill) : 'none', 'fill-opacity': o2.fill ? (o2.opacity !== undefined ? o2.opacity : 0.25) : null, stroke: o2.stroke === false ? 'none' : c, 'stroke-width': o2.width || 1.5, rx: o2.radius || 0 }, g)
          if (o2.label) sv('text', { x: rx + Math.abs(X(d[0] + d[2]) - X(d[0])) / 2, y: ry + Math.abs(Y(d[1] + d[3]) - Y(d[1])) / 2 + 4, 'text-anchor': 'middle', class: 'k-label' }, g).textContent = o2.label
          break
        }
        case 'circle': {
          var rpx = Math.abs(X(d[0] + d[2]) - X(d[0]))
          var rpy = Math.abs(Y(d[1] + d[2]) - Y(d[1]))
          sv('ellipse', { cx: X(d[0]), cy: Y(d[1]), rx: rpx, ry: rpy, fill: o2.fill ? color(o2.fill) : 'none', 'fill-opacity': o2.fill ? (o2.opacity !== undefined ? o2.opacity : 0.25) : null, stroke: o2.stroke === false ? 'none' : c, 'stroke-width': o2.width || 1.5, 'stroke-dasharray': o2.dash ? '6 5' : null }, g)
          break
        }
        case 'text':
          sv(
            'text',
            {
              x: X(d[0]) + (o2.dx || 0),
              y: Y(d[1]) + (o2.dy || 0),
              'text-anchor': o2.anchor || 'start',
              class: 'k-label',
              fill: o2.color !== undefined ? c : null,
              'font-size': o2.size || null
            },
            o2.under ? plotG : topG
          ).textContent = d[2]
          auto = false
          break
        case 'field': {
          var n = o2.n || 15
          var cells = []
          var maxL = 0
          for (var i = 0; i < n; i++)
            for (var j = 0; j < n; j++) {
              var fx = x0 + ((i + 0.5) * (x1 - x0)) / n
              var fy = y0 + ((j + 0.5) * (y1 - y0)) / n
              var v = d(fx, fy)
              var L = Math.hypot(v[0], v[1])
              if (finite(L)) {
                cells.push([fx, fy, v[0], v[1], L])
                if (L > maxL) maxL = L
              }
            }
          var cell = Math.min(w, h) / n
          cells.forEach(function (q) {
            if (!(q[4] > 0)) return
            var len = cell * 0.42 * (o2.normalize === false ? q[4] / maxL : 1)
            var px = X(q[0])
            var py = Y(q[1])
            var ux2 = (q[2] / q[4]) * ((w / (x1 - x0)) / (h / (y1 - y0)))
            var uy2 = q[3] / q[4]
            var nn = Math.hypot(ux2, uy2)
            ux2 /= nn
            uy2 /= nn
            arrowPx(g, px - (ux2 * len) / 2, py + (uy2 * len) / 2, px + (ux2 * len) / 2, py - (uy2 * len) / 2, o2.color === undefined ? NAMED.muted : c, 1.2, 4)
          })
          auto = false
          break
        }
        case 'heat': {
          var nh = o2.n || 48
          var vals = []
          var lo = Infinity
          var hi = -Infinity
          for (var a = 0; a < nh; a++)
            for (var b = 0; b < nh; b++) {
              var hx = x0 + ((a + 0.5) * (x1 - x0)) / nh
              var hy = y0 + ((b + 0.5) * (y1 - y0)) / nh
              var hv = d(hx, hy)
              vals.push([a, b, hv])
              if (finite(hv)) {
                lo = Math.min(lo, hv)
                hi = Math.max(hi, hv)
              }
            }
          if (finite(o2.min)) lo = o2.min
          if (finite(o2.max)) hi = o2.max
          var cw = w / nh
          var ch = h / nh
          var diverging = o2.diverging !== undefined ? o2.diverging : lo < 0 && hi > 0
          vals.forEach(function (q) {
            if (!finite(q[2])) return
            var fill
            var op
            if (diverging) {
              var s = Math.max(Math.abs(lo), Math.abs(hi)) || 1
              var tt = clamp(q[2] / s, -1, 1)
              fill = tt >= 0 ? NAMED.brand : PALETTE[0]
              op = Math.abs(tt) * 0.85
            } else {
              fill = o2.color !== undefined ? c : PALETTE[0]
              op = hi > lo ? clamp((q[2] - lo) / (hi - lo), 0, 1) * 0.9 : 0.5
            }
            sv('rect', { x: m.left + q[0] * cw, y: m.top + h - (q[1] + 1) * ch, width: cw + 0.6, height: ch + 0.6, fill: fill, 'fill-opacity': op.toFixed(3) }, g)
          })
          auto = false
          break
        }
        case 'level': {
          var nl = o2.n || 64
          var grid2 = []
          for (var gi = 0; gi <= nl; gi++) {
            var row = []
            for (var gj = 0; gj <= nl; gj++) row.push(d.F(x0 + ((x1 - x0) * gi) / nl, y0 + ((y1 - y0) * gj) / nl))
            grid2.push(row)
          }
          d.levels.forEach(function (lv, li) {
            var segs = marching(grid2, nl, lv)
            var dd2 = ''
            segs.forEach(function (sg) {
              var ax = X(x0 + ((x1 - x0) * sg[0]) / nl)
              var ay = Y(y0 + ((y1 - y0) * sg[1]) / nl)
              var bx = X(x0 + ((x1 - x0) * sg[2]) / nl)
              var by = Y(y0 + ((y1 - y0) * sg[3]) / nl)
              dd2 += 'M' + ax.toFixed(1) + ',' + ay.toFixed(1) + 'L' + bx.toFixed(1) + ',' + by.toFixed(1)
            })
            sv('path', { d: dd2, fill: 'none', stroke: o2.color !== undefined ? c : color(li), 'stroke-width': o2.width || 1.5, 'stroke-dasharray': o2.dash ? '6 5' : null }, g)
          })
          if (o2.color === undefined) series += d.levels.length - 1
          break
        }
        case 'handle':
          auto = false
          break
      }
      if (o2.label && ['fn', 'path', 'points', 'stems', 'bars', 'area', 'level', 'segment'].indexOf(it.kind) >= 0) legend.push({ label: o2.label, c: c, dash: !!o2.dash, dot: it.kind === 'points' || it.kind === 'stems' })
      if (auto && ['fn', 'path', 'points', 'stems', 'bars', 'area', 'level'].indexOf(it.kind) >= 0) series++
    })
    this.handles.forEach(function (hd) {
      var p = self._state[hd.name]
      dots.push([X(p[0]), Y(p[1]), (hd.o.r || (hd.o.shape === 'o' ? 5.5 : 6)) + (hd.o.shape === 'x' ? 0 : 1.25)])
    })
    heads.forEach(function (a) {
      var e = [X(a.d[0]), Y(a.d[1]), X(a.d[2]), Y(a.d[3])]
      if (a.o.trim !== false) e = trimToDots(e, dots)
      if (e) arrowPx(a.g, e[0], e[1], e[2], e[3], a.c, a.w, 9, a.o.dash)
    })

    // handles: drawn on top, dragged with the pointer
    this.handles.forEach(function (hd) {
      var p = self._state[hd.name]
      var c = color(hd.o.color === undefined ? 'brand' : hd.o.color)
      var g = sv('g', { class: 'k-handle' }, topG)
      sv('circle', { cx: X(p[0]), cy: Y(p[1]), r: 13, fill: 'transparent' }, g)
      if (hd.o.shape === 'x') crossPx(g, X(p[0]), Y(p[1]), hd.o.r || 6, c, 3)
      else if (hd.o.shape === 'o') sv('circle', { cx: X(p[0]), cy: Y(p[1]), r: hd.o.r || 5.5, fill: '#0b0b0b', stroke: c, 'stroke-width': 2.5 }, g)
      else sv('circle', { cx: X(p[0]), cy: Y(p[1]), r: hd.o.r || 6, fill: c, stroke: '#0b0b0b', 'stroke-width': 2 }, g)
      if (hd.o.label) sv('text', { x: X(p[0]) + 10, y: Y(p[1]) - 9, class: 'k-label' }, g).textContent = hd.o.label
      g.addEventListener('pointerdown', function (e) {
        e.preventDefault()
        self._drag = hd
        try {
          svg.setPointerCapture(e.pointerId)
        } catch (err) {
          /* fine */
        }
      })
    })
    if (!this._bound) {
      this._bound = true
      svg.addEventListener('pointermove', function (e) {
        var hd = self._drag
        if (!hd) return
        var r = svg.getBoundingClientRect()
        var s = self.scale
        var nx = s.ix(clamp(e.clientX - r.left, m.left, m.left + w))
        var ny = s.iy(clamp(e.clientY - r.top, m.top, m.top + h))
        var p = self._state[hd.name]
        var ax = hd.o.axis || 'xy'
        var q = [ax.indexOf('x') >= 0 ? nx : p[0], ax.indexOf('y') >= 0 ? ny : p[1]]
        if (typeof hd.o.snap === 'function') q = hd.o.snap(q[0], q[1]) || q
        if (finite(hd.o.step))
          q = q.map(function (v) {
            return Math.round(v / hd.o.step) * hd.o.step
          })
        self._state[hd.name] = [q[0], q[1]]
        self._redraw()
      })
      var end = function () {
        self._drag = null
      }
      svg.addEventListener('pointerup', end)
      svg.addEventListener('pointercancel', end)
    }

    this.legendEl.innerHTML = ''
    this.legendEl.style.display = legend.length ? '' : 'none'
    legend.forEach(function (l) {
      var item = el('span', 'k-legend-item', self.legendEl)
      var key = el('span', 'k-legend-key' + (l.dash ? ' dashed' : '') + (l.dot ? ' dot' : ''), item)
      key.style.background = l.dash ? 'none' : l.c
      key.style.borderColor = l.c
      el('span', null, item).textContent = l.label
    })
  }

  /** An × marker of half-size r px (poles). */
  function crossPx(g, x, y, r, c, width, opacity) {
    sv('path', { d: 'M' + (x - r) + ',' + (y - r) + 'L' + (x + r) + ',' + (y + r) + 'M' + (x - r) + ',' + (y + r) + 'L' + (x + r) + ',' + (y - r), stroke: c, 'stroke-width': width, 'stroke-linecap': 'round', fill: 'none', opacity: opacity }, g)
  }
  /**
   * An arrow [ax, ay, bx, by] (px) whose start or tip lies on a dot [x, y, r] is cut back to that dot's
   * outline (plus a small gap), so the head is not hidden under the dot it points at. Null when nothing
   * is left (both ends on the same dot).
   */
  function trimToDots(e, dots, gap) {
    gap = gap === undefined ? 2 : gap
    var len = Math.hypot(e[2] - e[0], e[3] - e[1])
    if (!(len > 1) || !dots.length) return e
    var ux = (e[2] - e[0]) / len
    var uy = (e[3] - e[1]) / len
    // how far along the line, from point (x, y) in direction (dx, dy), until it leaves every dot it starts in
    var out = function (x, y, dx, dy) {
      var t = 0
      dots.forEach(function (q) {
        var R = q[2] + gap
        var cx = x - q[0]
        var cy = y - q[1]
        var c = cx * cx + cy * cy - R * R
        if (c >= 0) return
        var b = cx * dx + cy * dy
        t = Math.max(t, -b + Math.sqrt(b * b - c))
      })
      return t
    }
    var t0 = out(e[0], e[1], ux, uy)
    var t1 = len - out(e[2], e[3], -ux, -uy)
    if (t1 - t0 < 4) return t0 === 0 && t1 === len ? e : null
    return [e[0] + ux * t0, e[1] + uy * t0, e[0] + ux * t1, e[1] + uy * t1, t0 / len, t1 / len]
  }
  function arrowPx(g, ax, ay, bx, by, c, width, head, dash) {
    var len = Math.hypot(bx - ax, by - ay)
    if (!(len > 1)) return
    var ux = (bx - ax) / len
    var uy = (by - ay) / len
    var hh = Math.min(head, len * 0.45)
    sv('line', { x1: ax, y1: ay, x2: bx - hh * 0.6 * ux, y2: by - hh * 0.6 * uy, stroke: c, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-dasharray': dash ? '6 5' : null }, g)
    var p2 = bx - hh * ux + hh * 0.45 * uy + ',' + (by - hh * uy - hh * 0.45 * ux)
    var p3 = bx - hh * ux - hh * 0.45 * uy + ',' + (by - hh * uy + hh * 0.45 * ux)
    sv('polygon', { points: bx + ',' + by + ' ' + p2 + ' ' + p3, fill: c }, g)
  }

  // level lines by marching squares on a (n+1)x(n+1) grid, in grid coordinates
  function marching(G, n, lv) {
    var out = []
    var lerp = function (a, b) {
      var d = b - a
      return d === 0 ? 0.5 : (lv - a) / d
    }
    for (var i = 0; i < n; i++)
      for (var j = 0; j < n; j++) {
        var a = G[i][j]
        var b = G[i + 1][j]
        var c = G[i + 1][j + 1]
        var d = G[i][j + 1]
        if (!(finite(a) && finite(b) && finite(c) && finite(d))) continue
        var pts = []
        if (a < lv !== b < lv) pts.push([i + lerp(a, b), j])
        if (b < lv !== c < lv) pts.push([i + 1, j + lerp(b, c)])
        if (c < lv !== d < lv) pts.push([i + 1 - lerp(c, d), j + 1])
        if (d < lv !== a < lv) pts.push([i, j + 1 - lerp(d, a)])
        if (pts.length === 2) out.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]])
        else if (pts.length === 4) {
          out.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]])
          out.push([pts[2][0], pts[2][1], pts[3][0], pts[3][1]])
        }
      }
    return out
  }

  /** A free panel for non-plot pictures: rows of cells (memory, arrays, registers), bits, tags, html. */
  function Panel(opts) {
    this.o = opts || {}
    this.node = el('div', 'k-view k-panel')
    if (this.o.title) el('div', 'k-view-title', this.node).textContent = this.o.title
    this.body = el('div', 'k-panel-body', this.node)
    if (this.o.height) this.body.style.minHeight = this.o.height + 'px'
  }
  Panel.prototype._clear = function () {
    this.body.innerHTML = ''
  }
  Panel.prototype.cells = function (values, o) {
    o = o || {}
    var wrap = el('div', 'k-cells-wrap', this.body)
    if (o.title) el('div', 'k-cells-title', wrap).textContent = o.title
    var row = el('div', 'k-cells', wrap)
    var hl = o.highlight === undefined || o.highlight === null ? {} : typeof o.highlight === 'number' ? [o.highlight] : o.highlight
    if (hl && typeof hl === 'object' && !Array.isArray(hl) && typeof hl[Symbol.iterator] === 'function') hl = Array.from(hl)
    var labels = o.labels
    // a string is its characters (a C string in memory); a plain object is its values, labelled by its keys
    if (typeof values === 'string') values = Array.from(values)
    else if (values && typeof values === 'object' && !Array.isArray(values) && typeof values[Symbol.iterator] !== 'function' && typeof values.length !== 'number') {
      if (labels === undefined) labels = Object.keys(values)
      values = list(values)
    } else values = list(values)
    if (labels !== undefined && labels !== null && typeof labels !== 'function') labels = list(labels)
    values.forEach(function (v, i) {
      var c = el('div', 'k-cell', row)
      var tone = Array.isArray(hl) ? (hl.indexOf(i) >= 0 ? 'brand' : null) : hl && typeof hl === 'object' ? hl[i] : null
      if (tone) {
        c.classList.add('on')
        c.style.borderColor = color(tone)
        c.style.color = color(tone)
      }
      if (o.width) c.style.minWidth = o.width + 'px'
      el('div', 'k-cell-v', c).textContent = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
      var lab = labels ? (typeof labels === 'function' ? labels(i) : labels[i]) : o.index ? (typeof o.index === 'function' ? o.index(i) : i) : null
      if (lab !== null && lab !== undefined) el('div', 'k-cell-i', c).textContent = String(lab)
    })
    return this
  }
  Panel.prototype.bits = function (value, width, o) {
    o = o || {}
    width = width || 8
    var bits = []
    var num = Math.trunc(Number(value))
    var v = typeof value === 'bigint' ? value : BigInt(isFinite(num) ? num : 0)
    if (v < 0n) v = (1n << BigInt(width)) + v
    for (var i = width - 1; i >= 0; i--) bits.push(Number((v >> BigInt(i)) & 1n))
    var groups = o.groups ? list(o.groups).map(Number) : null
    var hl = {}
    if (groups) {
      var at = 0
      groups.forEach(function (gsz, gi) {
        for (var k = 0; k < gsz; k++) hl[at + k] = gi
        at += gsz
      })
    }
    var wrap = el('div', 'k-cells-wrap', this.body)
    if (o.title) el('div', 'k-cells-title', wrap).textContent = o.title
    var row = el('div', 'k-cells k-bits', wrap)
    bits.forEach(function (b, i) {
      var c = el('div', 'k-cell' + (b ? ' one' : ''), row)
      if (groups) c.style.borderBottom = '2px solid ' + color(hl[i])
      if (groups && i > 0 && hl[i] !== hl[i - 1]) c.style.marginLeft = '8px'
      el('div', 'k-cell-v', c).textContent = String(b)
      if (o.index !== false) el('div', 'k-cell-i', c).textContent = String(width - 1 - i)
    })
    if (o.labels && groups) {
      var lr = el('div', 'k-tags', wrap)
      list(o.labels).forEach(function (l, gi) {
        var t = el('span', 'k-tag', lr)
        t.style.borderColor = color(gi)
        t.textContent = l
      })
    }
    return this
  }
  Panel.prototype.tags = function (items) {
    var row = el('div', 'k-tags', this.body)
    list(items).forEach(function (t, i) {
      var o = t && typeof t === 'object' ? t : { label: t }
      var s = el('span', 'k-tag', row)
      if (o.color !== undefined) {
        s.style.borderColor = color(o.color, i)
        s.style.color = color(o.color, i)
      }
      s.textContent = o.label === undefined ? '' : String(o.label)
    })
    return this
  }
  Panel.prototype.html = function (s) {
    var d = el('div', 'k-html', this.body)
    d.innerHTML = s
    return d
  }
  Panel.prototype.text = function (s) {
    el('div', 'k-text', this.body).textContent = s === undefined || s === null ? '' : String(s)
    return this
  }
  // ---------------------------------------------------------------- 3-D
  /**
   * A 3-D view: a box with axes in data coordinates (z up), projected with mild perspective. The learner
   * drags it to turn it (double-click resets). Shapes are cut into small pieces and drawn back to front,
   * which is enough for surfaces, planes, curves, vectors and point clouds of the size a demo uses.
   */
  var RAMP = ['#4a5bb0', '#2a9690', '#7cc46a', '#f5dc62']
  var BG = [11, 11, 11]
  function rgb(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex))
    if (!m) return [200, 200, 200]
    var n = parseInt(m[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  function mix(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
  }
  function css(c) {
    return 'rgb(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ')'
  }
  function ramp(t) {
    t = clamp(finite(t) ? t : 0, 0, 1) * (RAMP.length - 1)
    var i = Math.min(RAMP.length - 2, Math.floor(t))
    return mix(rgb(RAMP[i]), rgb(RAMP[i + 1]), t - i)
  }
  /** One point as [x, y, z]: also takes { x, y, z }; a missing z is 0. */
  function p3(p) {
    if (Array.isArray(p)) return [Number(p[0]), Number(p[1]), p.length > 2 ? Number(p[2]) : 0]
    if (p && typeof p === 'object') return [Number(p.x), Number(p.y), p.z !== undefined ? Number(p.z) : 0]
    return null
  }
  /** Points as [[x, y, z], ...]: also takes { x, y, z } objects, [xs, ys, zs] columns and { x: [...], y: [...], z: [...] }. */
  function points3(pts) {
    if (pts && !Array.isArray(pts) && Array.isArray(pts.x) && Array.isArray(pts.y)) pts = [pts.x, pts.y, pts.z || pts.x.map(function () { return 0 })]
    var a = list(pts)
    if (a.length === 3 && Array.isArray(a[0]) && Array.isArray(a[1]) && Array.isArray(a[2]) && a[0].length === a[1].length && a[0].length === a[2].length && a[0].length !== 3)
      a = a[0].map(function (x, i) {
        return [x, a[1][i], a[2][i]]
      })
    else if (a.length && typeof a[0] === 'number') a = [a]
    return a.map(p3).filter(function (p) {
      return p !== null
    })
  }
  function sub3(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  }
  function cross3(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  }
  function dot3(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  }
  function norm3(a) {
    var l = Math.hypot(a[0], a[1], a[2])
    return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]
  }
  function call3(f, a, b) {
    try {
      return f(a, b)
    } catch (e) {
      // a pole is fine (NaN); a mistake in the code is not
      if (e instanceof ReferenceError || e instanceof TypeError || e instanceof SyntaxError) throw e
      return NaN
    }
  }

  function Space(opts) {
    this.o = opts || {}
    this.node = el('div', 'k-view k-space')
    if (this.o.title) el('div', 'k-view-title', this.node).textContent = this.o.title
    this.legendEl = el('div', 'k-legend', this.node)
    this.svg = sv('svg', { class: 'k-svg k-svg3' }, this.node)
    this.list = []
    this.handles = []
    this.cam = this._home()
    this.id = 'k' + Math.random().toString(36).slice(2, 8)
  }
  var S3 = Space.prototype
  S3._home = function () {
    return { yaw: finite(this.o.yaw) ? this.o.yaw : -55, pitch: finite(this.o.pitch) ? clamp(this.o.pitch, -89, 89) : 22 }
  }
  S3._push = P._push
  S3.set = P.set
  S3.points = function (pts, o) {
    return this._push('points', points3(pts), o)
  }
  S3.path = function (pts, o) {
    return this._push('path', points3(pts), o)
  }
  S3.curve = function (g, t0, t1, o) {
    o = o || {}
    var n = clamp(Math.round(o.n || 240), 2, 2000)
    var pts = []
    for (var i = 0; i <= n; i++) pts.push(g(t0 + ((t1 - t0) * i) / n))
    return this._push('path', points3(pts), o)
  }
  // line(a, b) with a, b = [x, y, z]; also line(x1, y1, z1, x2, y2, z2)
  function twoPoints(args) {
    if (typeof args[0] === 'number' && args.length >= 6) return { a: [args[0], args[1], args[2]], b: [args[3], args[4], args[5]], o: args[6] }
    return { a: p3(args[0]) || [0, 0, 0], b: p3(args[1]) || [0, 0, 0], o: args[2] }
  }
  S3.line = function () {
    var t = twoPoints(arguments)
    return this._push('segment', [t.a, t.b], t.o)
  }
  S3.arrow = function () {
    var t = twoPoints(arguments)
    return this._push('segment', [t.a, t.b], Object.assign({}, t.o || {}, { head: true }))
  }
  S3.vector = function (v, o) {
    o = o || {}
    var from = p3(o.from) || [0, 0, 0]
    v = p3(v) || [0, 0, 0]
    return this._push('segment', [from, [from[0] + v[0], from[1] + v[1], from[2] + v[2]]], Object.assign({}, o, { head: true }))
  }
  S3.surface = function (f, o) {
    return this._push('surface', f, o)
  }
  S3.param = function (F, u0, u1, v0, v1, o) {
    return this._push('param', { F: F, u: [u0, u1], v: [v0, v1] }, o)
  }
  // plane(normal, d, o): normal · (x, y, z) = d; or plane({ normal, point }) / plane({ normal, d })
  S3.plane = function (n, d, o) {
    if (n && typeof n === 'object' && !Array.isArray(n) && n.normal) {
      o = d
      var nn = p3(n.normal)
      d = n.point ? dot3(nn, p3(n.point)) : Number(n.d || 0)
      n = nn
    } else n = p3(n)
    if (d && typeof d === 'object' && !Array.isArray(d)) {
      o = d
      d = 0
    } else if (Array.isArray(d)) d = dot3(n, p3(d))
    return this._push('plane', { n: n || [0, 0, 1], d: Number(d) || 0 }, o)
  }
  S3.text = function (p, s, o) {
    if (typeof p === 'number') {
      var a = arguments
      return this._push('text', [[a[0], a[1], a[2]], String(a[3])], a[4])
    }
    return this._push('text', [p3(p) || [0, 0, 0], String(s)], o)
  }

  S3._render = function (width) {
    this._w = width
    var o = this.o
    var self = this
    var svg = this.svg
    while (svg.firstChild) svg.removeChild(svg.firstChild)
    var height = clamp(o.height || 360, 160, 720)
    svg.setAttribute('width', width)
    svg.setAttribute('height', height)
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)

    // ranges: x and y from everything drawn (surfaces over their domain), then z from the sampled surfaces
    var cs = [[], [], []]
    var add = function (p) {
      cs[0].push(p[0])
      cs[1].push(p[1])
      cs[2].push(p[2])
    }
    this.list.forEach(function (it) {
      var d = it.data
      if (it.kind === 'points' || it.kind === 'path') d.forEach(add)
      else if (it.kind === 'segment') d.forEach(add)
      else if (it.kind === 'text') add(d[0])
      else if (it.kind === 'surface') {
        var dx = list(it.o.x)
        var dy = list(it.o.y)
        if (dx.length === 2) cs[0].push(Number(dx[0]), Number(dx[1]))
        if (dy.length === 2) cs[1].push(Number(dy[0]), Number(dy[1]))
      }
    })
    var rng = function (k, vals) {
      var lo = o[k + 'Min']
      var hi = o[k + 'Max']
      if (!finite(lo) || !finite(hi)) {
        var r = vals.filter(finite).length ? autoRange(vals, false) : [-1, 1]
        if (!finite(lo)) lo = r[0]
        if (!finite(hi)) hi = r[1]
      }
      if (!(hi > lo)) hi = lo + 1
      return [lo, hi]
    }
    var xr = rng('x', cs[0])
    var yr = rng('y', cs[1])
    // sample surfaces and parametric surfaces now that x and y are known
    var meshes = {}
    this.list.forEach(function (it) {
      var n = clamp(Math.round(it.o.n || 26), 4, 70)
      var grid = []
      if (it.kind === 'surface') {
        var dx = list(it.o.x).length === 2 ? list(it.o.x).map(Number) : xr
        var dy = list(it.o.y).length === 2 ? list(it.o.y).map(Number) : yr
        for (var i = 0; i <= n; i++) {
          var row = []
          for (var j = 0; j <= n; j++) {
            var x = dx[0] + ((dx[1] - dx[0]) * i) / n
            var y = dy[0] + ((dy[1] - dy[0]) * j) / n
            var z = Number(call3(it.data, x, y))
            row.push([x, y, z])
            if (finite(z)) cs[2].push(z)
          }
          grid.push(row)
        }
      } else if (it.kind === 'param') {
        var u = it.data.u
        var v = it.data.v
        for (var a = 0; a <= n; a++) {
          var r2 = []
          for (var b = 0; b <= n; b++) {
            var q = p3(call3(it.data.F, u[0] + ((u[1] - u[0]) * a) / n, v[0] + ((v[1] - v[0]) * b) / n)) || [NaN, NaN, NaN]
            r2.push(q)
            if (q.every(finite)) {
              add(q)
            }
          }
          grid.push(r2)
        }
      } else return
      meshes[it.i] = { grid: grid, n: n }
    })
    // a parametric surface can reach past the x and y range found so far
    if (!finite(o.xMin) || !finite(o.xMax)) xr = rng('x', cs[0])
    if (!finite(o.yMin) || !finite(o.yMax)) yr = rng('y', cs[1])
    var zr = rng('z', cs[2])
    var R = [xr, yr, zr]
    var half = R.map(function (r) {
      return (r[1] - r[0]) / 2
    })
    if (o.equal) {
      var hm = Math.max(half[0], half[1], half[2])
      half = [hm, hm, hm]
    }
    var mid = R.map(function (r) {
      return (r[0] + r[1]) / 2
    })
    // normalized box coordinates: the box is [-1, 1]^3 (smaller along an axis when equal)
    var N = function (p) {
      return [(p[0] - mid[0]) / half[0], (p[1] - mid[1]) / half[1], (p[2] - mid[2]) / half[2]]
    }
    var B = R.map(function (r, k) {
      return (r[1] - mid[k]) / half[k]
    })

    var yaw = this.cam.yaw * (Math.PI / 180)
    var pitch = this.cam.pitch * (Math.PI / 180)
    var cy = Math.cos(yaw)
    var sy = Math.sin(yaw)
    var ce = Math.cos(pitch)
    var se = Math.sin(pitch)
    var D = 7
    var radius = Math.hypot(B[0], B[1], B[2])
    var scale = (Math.min(width - 90, height - 40) / 2 / (radius * 0.86)) * ((D - radius * 0.7) / D)
    var ox = width / 2
    var oy = height / 2 + 4
    // camera space: right, up, toward the viewer
    var cam = function (n) {
      var x1 = n[0] * cy - n[1] * sy
      var y1 = n[0] * sy + n[1] * cy
      return [x1, y1 * se + n[2] * ce, -y1 * ce + n[2] * se]
    }
    var proj = function (n) {
      var c = cam(n)
      var f = D / (D - c[2])
      return [ox + scale * f * c[0], oy - scale * f * c[1], c[2], f]
    }
    var P3 = function (p) {
      return proj(N(p))
    }
    var ok = function (q) {
      return finite(q[0]) && finite(q[1])
    }

    // the box: the three faces behind the data get a grid, the edges in front get the ticks
    var axes = o.axes !== false
    var back = [cam([1, 0, 0])[2] > 0 ? -B[0] : B[0], cam([0, 1, 0])[2] > 0 ? -B[1] : B[1], cam([0, 0, 1])[2] > 0 ? -B[2] : B[2]]
    var front = [-back[0], -back[1], -back[2]]
    var gridG = sv('g', { class: 'k-grid' }, svg)
    var seg2 = function (a, b, cls, g) {
      var pa = proj(a)
      var pb = proj(b)
      sv('line', { x1: pa[0].toFixed(1), y1: pa[1].toFixed(1), x2: pb[0].toFixed(1), y2: pb[1].toFixed(1), class: cls }, g)
    }
    var ticks = R.map(function (r) {
      return niceTicks(r[0], r[1], 4).filter(function (t) {
        return t >= r[0] - 1e-9 && t <= r[1] + 1e-9
      })
    })
    var nt = function (k, t) {
      return (t - mid[k]) / half[k]
    }
    if (axes) {
      // grid lines on each back face, for the two axes in that face
      ;[0, 1, 2].forEach(function (k) {
        var others = [0, 1, 2].filter(function (j) {
          return j !== k
        })
        others.forEach(function (j, idx) {
          var l = others[1 - idx]
          ticks[j].forEach(function (t) {
            var a = [0, 0, 0]
            var b = [0, 0, 0]
            a[k] = b[k] = back[k]
            a[j] = b[j] = nt(j, t)
            a[l] = -B[l]
            b[l] = B[l]
            seg2(a, b, null, gridG)
          })
        })
        // the face's outline
        var c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (s) {
          var p = [0, 0, 0]
          p[k] = back[k]
          p[others[0]] = s[0] * B[others[0]]
          p[others[1]] = s[1] * B[others[1]]
          return p
        })
        for (var e = 0; e < 4; e++) seg2(c[e], c[(e + 1) % 4], 'k-base', svg)
      })
      // ticks: x along the floor edge in front, y along the other floor edge in front, z up a side edge
      var cen = proj([0, back[2], 0])
      var placed = []
      // a label pushed out from the middle of the floor; skipped when it would sit on one already placed
      var label = function (at, text, cls, push) {
        var p = proj(at)
        var dx = p[0] - cen[0]
        var dy = p[1] - cen[1]
        var l = Math.hypot(dx, dy) || 1
        var tx = p[0] + (dx / l) * push
        var ty = p[1] + (dy / l) * push + 4
        var anchor = Math.abs(dx / l) < 0.35 ? 'middle' : dx > 0 ? 'start' : 'end'
        var tw = String(text).length * 6.4 + 4
        var left = anchor === 'start' ? tx : anchor === 'end' ? tx - tw : tx - tw / 2
        var box = [left, ty - 11, left + tw, ty + 3]
        if (placed.some(function (b) { return box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3] })) return
        placed.push(box)
        sv('text', { x: tx.toFixed(1), y: ty.toFixed(1), 'text-anchor': anchor, class: cls }, svg).textContent = text
      }
      var names = [o.xLabel || 'x', o.yLabel || 'y', o.zLabel || 'z']
      var edgeAt = function (k, v) {
        var p = [0, 0, 0]
        p[k] = v
        if (k === 0) {
          p[1] = front[1]
          p[2] = back[2]
        } else if (k === 1) {
          p[0] = front[0]
          p[2] = back[2]
        } else {
          // the vertical edge that sits at the side of the picture
          var c1 = proj([front[0], back[1], 0])
          var c2 = proj([back[0], front[1], 0])
          if (Math.abs(c1[0] - ox) >= Math.abs(c2[0] - ox)) {
            p[0] = front[0]
            p[1] = back[1]
          } else {
            p[0] = back[0]
            p[1] = front[1]
          }
        }
        return p
      }
      ;[0, 1, 2].forEach(function (k) {
        label(edgeAt(k, 0), names[k], 'k-axis-label', 34)
      })
      ;[0, 1, 2].forEach(function (k) {
        ticks[k].forEach(function (t) {
          label(edgeAt(k, nt(k, t)), fmt(t), 'k-tick', 12)
        })
      })
    }

    // the data, cut into pieces and painted far to near
    var items = []
    var legend = []
    var series = 0
    var lit = norm3([-0.35, 0.55, 0.75])
    var hairline = function (a, b, c, wdt, o2, pieces, tag) {
      // a line cut into pieces so it sorts correctly against surfaces
      for (var s = 0; s < pieces; s++) {
        var p = [a[0] + ((b[0] - a[0]) * s) / pieces, a[1] + ((b[1] - a[1]) * s) / pieces, a[2] + ((b[2] - a[2]) * s) / pieces]
        var q = [a[0] + ((b[0] - a[0]) * (s + 1)) / pieces, a[1] + ((b[1] - a[1]) * (s + 1)) / pieces, a[2] + ((b[2] - a[2]) * (s + 1)) / pieces]
        var pp = proj(p)
        var pq = proj(q)
        if (ok(pp) && ok(pq)) items.push({ t: 'seg', z: (pp[2] + pq[2]) / 2, a: pp, b: pq, c: c, w: wdt, o: o2, arrow: tag })
      }
    }
    var face = function (ns, fillRgb, o2, edge) {
      var ps = ns.map(proj)
      if (!ps.every(ok)) return
      var z = 0
      ps.forEach(function (q) {
        z += q[2]
      })
      // shade by how squarely the face looks at the light
      var cn = norm3(cross3(sub3(cam(ns[2]), cam(ns[0])), sub3(cam(ns[ns.length - 1]), cam(ns[1]))))
      var shade = 0.42 + 0.58 * Math.abs(dot3(cn, lit))
      items.push({ t: 'face', z: z / ps.length, ps: ps, fill: css(mix(BG, fillRgb, shade)), o: o2, edge: edge })
    }
    this.list.forEach(function (it) {
      var d = it.data
      var o2 = it.o || {}
      var auto = o2.color === undefined
      var c = color(o2.color, series)
      var op = o2.opacity
      switch (it.kind) {
        case 'points':
          d.forEach(function (p) {
            var q = P3(p)
            if (ok(q)) items.push({ t: 'dot', z: q[2] + 0.03, a: q, c: c, r: (o2.r || 3.5) * q[3], o: o2 })
          })
          break
        case 'path':
          for (var i = 1; i < d.length; i++) {
            var a = P3(d[i - 1])
            var b = P3(d[i])
            if (ok(a) && ok(b)) items.push({ t: 'seg', z: (a[2] + b[2]) / 2, a: a, b: b, c: c, w: o2.width || 2, o: o2 })
          }
          break
        case 'segment': {
          var na = N(d[0])
          var nb = N(d[1])
          var tag = o2.head && o2.trim !== false ? {} : undefined
          hairline(na, nb, c, o2.width || 2, o2, 10, tag)
          if (o2.head) {
            var pa = proj(na)
            var pb = proj(nb)
            if (ok(pa) && ok(pb)) items.push({ t: 'head', z: pb[2] + 0.02, a: pa, b: pb, c: c, w: o2.width || 2, arrow: tag })
          }
          break
        }
        case 'surface':
        case 'param': {
          var m = meshes[it.i]
          var g = m.grid
          var lo = Infinity
          var hi = -Infinity
          g.forEach(function (row) {
            row.forEach(function (q) {
              if (finite(q[2])) {
                lo = Math.min(lo, q[2])
                hi = Math.max(hi, q[2])
              }
            })
          })
          var byZ = o2.colorBy === 'z' || o2.colorBy === 'height' || (o2.colorBy === undefined && it.kind === 'surface' && auto)
          var base = rgb(c)
          var inside = function (q) {
            return q.every(finite) && q[2] >= zr[0] - 1e-9 && q[2] <= zr[1] + 1e-9
          }
          for (var a2 = 0; a2 < m.n; a2++)
            for (var b2 = 0; b2 < m.n; b2++) {
              var qs = [g[a2][b2], g[a2 + 1][b2], g[a2 + 1][b2 + 1], g[a2][b2 + 1]]
              if (!qs.every(inside)) continue
              var zm = (qs[0][2] + qs[1][2] + qs[2][2] + qs[3][2]) / 4
              face(qs.map(N), byZ ? ramp(hi > lo ? (zm - lo) / (hi - lo) : 0.5) : base, o2, o2.wire !== false)
            }
          break
        }
        case 'plane': {
          // the plane cut to the box: where it crosses the box's edges, in order around it
          var nrm = d.n
          var corners = []
          for (var ci = 0; ci < 8; ci++) corners.push([R[0][ci & 1], R[1][(ci >> 1) & 1], R[2][(ci >> 2) & 1]])
          var cuts = []
          for (var e1 = 0; e1 < 8; e1++)
            for (var e2 = e1 + 1; e2 < 8; e2++) {
              var diff = e1 ^ e2
              if (diff !== 1 && diff !== 2 && diff !== 4) continue
              var s1 = dot3(nrm, corners[e1]) - d.d
              var s2 = dot3(nrm, corners[e2]) - d.d
              if ((s1 < 0) === (s2 < 0) && s1 !== 0) continue
              var tt = s1 === s2 ? 0 : s1 / (s1 - s2)
              var pt = [0, 1, 2].map(function (k) {
                return corners[e1][k] + (corners[e2][k] - corners[e1][k]) * tt
              })
              if (!cuts.some(function (q) { return Math.hypot(q[0] - pt[0], q[1] - pt[1], q[2] - pt[2]) < 1e-9 * (1 + Math.abs(pt[0]) + Math.abs(pt[1]) + Math.abs(pt[2])) })) cuts.push(pt)
            }
          if (cuts.length < 3) break
          var ncuts = cuts.map(N)
          var ctr = [0, 0, 0]
          ncuts.forEach(function (q) {
            ctr = [ctr[0] + q[0] / ncuts.length, ctr[1] + q[1] / ncuts.length, ctr[2] + q[2] / ncuts.length]
          })
          var nn = norm3([nrm[0] * half[0], nrm[1] * half[1], nrm[2] * half[2]])
          var u0 = norm3(sub3(ncuts[0], ctr))
          var v0 = cross3(nn, u0)
          ncuts.sort(function (p, q) {
            return Math.atan2(dot3(sub3(p, ctr), v0), dot3(sub3(p, ctr), u0)) - Math.atan2(dot3(sub3(q, ctr), v0), dot3(sub3(q, ctr), u0))
          })
          var pc = rgb(c)
          var k5 = 6
          for (var f = 0; f < ncuts.length; f++) {
            var A = ctr
            var Bv = ncuts[f]
            var Cv = ncuts[(f + 1) % ncuts.length]
            var at = function (i2, j2) {
              var s = i2 / k5
              var t2 = j2 / k5
              return [A[0] + (Bv[0] - A[0]) * s + (Cv[0] - A[0]) * t2, A[1] + (Bv[1] - A[1]) * s + (Cv[1] - A[1]) * t2, A[2] + (Bv[2] - A[2]) * s + (Cv[2] - A[2]) * t2]
            }
            for (var i3 = 0; i3 < k5; i3++)
              for (var j3 = 0; i3 + j3 < k5; j3++) {
                face([at(i3, j3), at(i3 + 1, j3), at(i3, j3 + 1)], pc, { opacity: op !== undefined ? op : 0.32, plane: true }, false)
                if (i3 + j3 < k5 - 1) face([at(i3 + 1, j3), at(i3 + 1, j3 + 1), at(i3, j3 + 1)], pc, { opacity: op !== undefined ? op : 0.32, plane: true }, false)
              }
            hairline(Bv, Cv, c, 1.2, { opacity: 0.8 }, 8)
          }
          break
        }
        case 'text': {
          var tq = P3(d[0])
          if (ok(tq)) items.push({ t: 'text', z: Infinity, a: tq, s: d[1], c: o2.color !== undefined ? c : null, o: o2 })
          auto = false
          break
        }
      }
      if (o2.label && it.kind !== 'text') legend.push({ label: o2.label, c: c, dash: !!o2.dash, dot: it.kind === 'points' })
      if (auto && it.kind !== 'text') series++
    })
    // arrows that start or end on a dot stop at its outline, shaft and head alike
    var dots3 = []
    items.forEach(function (q) {
      if (q.t === 'dot') dots3.push([q.a[0], q.a[1], Math.max(1, q.r) + 0.6])
    })
    if (dots3.length)
      items.forEach(function (q) {
        if (q.t !== 'head' || !q.arrow) return
        var e = trimToDots([q.a[0], q.a[1], q.b[0], q.b[1]], dots3)
        q.cut = e ? [e[4] === undefined ? 0 : e[4], e[5] === undefined ? 1 : e[5]] : [1, 0]
        q.arrow.cut = q.cut
        q.arrow.line = [q.a[0], q.a[1], q.b[0], q.b[1]]
        if (e) {
          q.a = [e[0], e[1], q.a[2]]
          q.b = [e[2], e[3], q.b[2]]
        } else q.gone = true
      })
    items = items.filter(function (q) {
      if (q.gone) return false
      if (q.t !== 'seg' || !q.arrow || !q.arrow.cut) return true
      var L = q.arrow.line
      var dx = L[2] - L[0]
      var dy = L[3] - L[1]
      var l2 = dx * dx + dy * dy
      if (!(l2 > 0)) return true
      var at = function (p) {
        return ((p[0] - L[0]) * dx + (p[1] - L[1]) * dy) / l2
      }
      var ta = at(q.a)
      var tb = at(q.b)
      var lo = Math.max(Math.min(ta, tb), q.arrow.cut[0])
      var hi = Math.min(Math.max(ta, tb), q.arrow.cut[1])
      if (hi - lo <= 1e-6) return false
      var pt = function (t) {
        return [L[0] + dx * t, L[1] + dy * t]
      }
      var s0 = ta <= tb ? lo : hi
      var s1 = ta <= tb ? hi : lo
      var A = pt(s0)
      var B = pt(s1)
      q.a = [A[0], A[1], q.a[2]]
      q.b = [B[0], B[1], q.b[2]]
      return true
    })
    items.sort(function (a, b) {
      return a.z - b.z
    })
    // far things a little dimmer, so a cloud of points reads as depth
    var fade = function (z) {
      return clamp(0.55 + 0.45 * ((z + radius) / (2 * radius)), 0.4, 1)
    }
    var dataG = sv('g', {}, svg)
    items.forEach(function (q) {
      var o2 = q.o || {}
      if (q.t === 'seg')
        sv('line', { x1: q.a[0].toFixed(1), y1: q.a[1].toFixed(1), x2: q.b[0].toFixed(1), y2: q.b[1].toFixed(1), stroke: q.c, 'stroke-width': q.w, 'stroke-linecap': 'round', 'stroke-dasharray': o2.dash ? '5 5' : null, opacity: o2.opacity !== undefined ? o2.opacity : null }, dataG)
      else if (q.t === 'head') arrowPx(dataG, q.a[0], q.a[1], q.b[0], q.b[1], q.c, 0.01, 7 + q.w * 1.5)
      else if (q.t === 'dot') sv('circle', { cx: q.a[0].toFixed(1), cy: q.a[1].toFixed(1), r: Math.max(1, q.r).toFixed(2), fill: o2.hollow ? '#0b0b0b' : q.c, stroke: q.c, 'stroke-width': 1.2, opacity: (o2.opacity !== undefined ? o2.opacity : 1) * fade(q.z) }, dataG)
      else if (q.t === 'face')
        sv(
          'polygon',
          {
            points: q.ps
              .map(function (p) {
                return p[0].toFixed(1) + ',' + p[1].toFixed(1)
              })
              .join(' '),
            fill: q.fill,
            'fill-opacity': o2.opacity !== undefined ? o2.opacity : o2.plane ? 0.32 : 0.92,
            stroke: q.edge ? '#0b0b0b' : 'none',
            'stroke-width': q.edge ? 0.6 : null,
            'stroke-opacity': q.edge ? 0.55 : null,
            'shape-rendering': o2.plane ? 'crispEdges' : null
          },
          dataG
        )
      else if (q.t === 'text') sv('text', { x: (q.a[0] + (o2.dx || 0) + 6).toFixed(1), y: (q.a[1] + (o2.dy || 0) - 6).toFixed(1), 'text-anchor': o2.anchor || 'start', class: 'k-label', fill: q.c, 'font-size': o2.size || null }, dataG).textContent = q.s
    })
    if (o.hint !== false) sv('text', { x: width - 4, y: height - 4, 'text-anchor': 'end', class: 'k-hint' }, svg).textContent = 'drag to turn'

    // turning: drag rotates the camera (it is not part of the demo state, so draw does not run again)
    if (!this._bound) {
      this._bound = true
      var drag = null
      svg.addEventListener('pointerdown', function (e) {
        e.preventDefault()
        drag = { x: e.clientX, y: e.clientY, yaw: self.cam.yaw, pitch: self.cam.pitch }
        self._spun = true
        try {
          svg.setPointerCapture(e.pointerId)
        } catch (err) {
          /* fine */
        }
      })
      svg.addEventListener('pointermove', function (e) {
        if (!drag) return
        self.cam.yaw = drag.yaw - (e.clientX - drag.x) * 0.5
        self.cam.pitch = clamp(drag.pitch + (e.clientY - drag.y) * 0.5, -89, 89)
        self._turn()
      })
      var end = function () {
        drag = null
      }
      svg.addEventListener('pointerup', end)
      svg.addEventListener('pointercancel', end)
      svg.addEventListener('dblclick', function () {
        self.cam = self._home()
        self._turn()
      })
      if (o.spin) {
        var lastT = null
        var spin = function (ts) {
          if (self._spun) return
          if (lastT !== null) {
            self.cam.yaw += ((ts - lastT) / 1000) * (typeof o.spin === 'number' ? o.spin : 12)
            self._turn()
          }
          lastT = ts
          requestAnimationFrame(spin)
        }
        requestAnimationFrame(spin)
      }
    }

    this.legendEl.innerHTML = ''
    this.legendEl.style.display = legend.length ? '' : 'none'
    legend.forEach(function (l) {
      var item = el('span', 'k-legend-item', self.legendEl)
      var key = el('span', 'k-legend-key' + (l.dash ? ' dashed' : '') + (l.dot ? ' dot' : ''), item)
      key.style.background = l.dash ? 'none' : l.c
      key.style.borderColor = l.c
      el('span', null, item).textContent = l.label
    })
  }
  // redraw this view alone at the last width, once per frame
  S3._turn = function () {
    var self = this
    if (this._turning) return
    this._turning = true
    requestAnimationFrame(function () {
      self._turning = false
      try {
        self._render(self._w || 600)
      } catch (e) {
        report(e, 'draw')
      }
    })
  }

  // A demo with one view hands draw that view, a demo with several an array. Generated code mixes the
  // two up (draw(p, [g]) with one view, g.cells(...) with several), so a single view also behaves as a
  // one-element array ([g] = g, g[0], for...of) and the array forwards view methods to its first view
  // that has them (see viewArg).
  ;[Plot.prototype, Panel.prototype, Space.prototype].forEach(function (proto) {
    proto[Symbol.iterator] = function () {
      var done = false
      var self = this
      return {
        next: function () {
          if (done) return { done: true, value: undefined }
          done = true
          return { done: false, value: self }
        }
      }
    }
    Object.defineProperty(proto, '0', {
      get: function () {
        return this
      }
    })
    Object.defineProperty(proto, 'length', { value: 1 })
  })
  function viewArg(views, named) {
    named = named || {}
    if (views.length === 1) {
      var only = views[0]
      Object.keys(named).forEach(function (k) {
        if (!(k in only)) only[k] = named[k]
      })
      return only
    }
    var arr = views.slice()
    Object.keys(named).forEach(function (k) {
      if (!(k in arr)) arr[k] = named[k]
    })
    var names = {}
    ;[Plot.prototype, Panel.prototype, Space.prototype].forEach(function (proto) {
      Object.keys(proto).forEach(function (k) {
        if (k.charAt(0) !== '_' && typeof proto[k] === 'function' && !(k in arr)) names[k] = true
      })
    })
    Object.keys(names).forEach(function (k) {
      arr[k] = function () {
        for (var i = 0; i < views.length; i++) if (typeof views[i][k] === 'function') return views[i][k].apply(views[i], arguments)
      }
    })
    return arr
  }

  // Generated draw code often asks for views the spec never made: draw(p, [mem, info]) with one view,
  // draw(p, { mem }) or g.mem.cells(...) for a view it only named in its head, g[1] past the end. Reading
  // draw's own source tells which views it expects, so the kit can name the ones that exist and add the
  // missing ones before the first draw instead of failing with "reading 'cells' of undefined".
  function viewMethods(kind) {
    var out = {}
    Object.keys(kind === 'panel' ? Panel.prototype : kind === 'space' ? Space.prototype : Plot.prototype).forEach(function (k) {
      if (k.charAt(0) !== '_') out[k] = true
    })
    return out
  }
  function splitTop(s) {
    var parts = []
    var depth = 0
    var start = 0
    var quote = null
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i)
      if (quote) {
        if (c === '\\') i++
        else if (c === quote) quote = null
      } else if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') depth--
      else if (c === ',' && depth === 0) {
        parts.push(s.slice(start, i))
        start = i + 1
      }
    }
    parts.push(s.slice(start))
    return parts
      .map(function (x) {
        return x.trim()
      })
      .filter(function (x) {
        return x.length
      })
  }
  function stripDefault(s) {
    var d = 0
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i)
      if (c === '(' || c === '[' || c === '{') d++
      else if (c === ')' || c === ']' || c === '}') d--
      else if (c === '=' && d === 0 && s.charAt(i + 1) !== '>') return s.slice(0, i).trim()
    }
    return s.trim()
  }
  var IDENT = /^[A-Za-z_$][\w$]*$/
  function drawShape(fn) {
    var src
    try {
      src = Function.prototype.toString.call(fn)
    } catch (e) {
      return null
    }
    var open = src.indexOf('(')
    var arrow = src.indexOf('=>')
    if (open < 0 || (arrow >= 0 && arrow < open)) return null
    var depth = 0
    var close = -1
    for (var i = open; i < src.length; i++) {
      var c = src.charAt(i)
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) {
        close = i
        break
      }
    }
    if (close < 0) return null
    var params = splitTop(src.slice(open + 1, close))
    if (params.length < 2) return null
    var g = stripDefault(params[1])
    var body = src.slice(close + 1)
    var shape = { src: body, array: null, object: null, name: null }
    var first = g.charAt(0)
    if (first === '[' || first === '{') {
      var inner = splitTop(g.slice(1, -1))
      if (first === '[') {
        shape.array = inner.map(function (x) {
          x = stripDefault(x)
          return IDENT.test(x) ? x : x.indexOf('...') === 0 ? null : '_'
        })
      } else {
        shape.object = []
        inner.forEach(function (x) {
          x = stripDefault(x)
          if (x.indexOf('...') === 0) return
          var colon = x.indexOf(':')
          var key = (colon >= 0 ? x.slice(0, colon) : x).trim().replace(/^["']|["']$/g, '')
          var alias = colon >= 0 ? x.slice(colon + 1).trim() : key
          if (IDENT.test(key)) shape.object.push({ key: key, alias: IDENT.test(alias) ? alias : null })
        })
      }
    } else if (IDENT.test(g)) shape.name = g
    return shape
  }
  function escRe(s) {
    return s.replace(/[$.]/g, '\\$&')
  }
  /** The kind of view the code draws into through `name` (panel, plot or null when it cannot tell). */
  function kindUsed(src, name) {
    if (!name) return null
    var re = new RegExp('(?:^|[^\\w$.])' + escRe(name) + '\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\(', 'g')
    return kindOfMethods(src, re)
  }
  var PANEL_ONLY = null
  var PLOT_ONLY = null
  var SPACE_ONLY = null
  function kindOfMethods(src, re) {
    if (!PANEL_ONLY) {
      var pa = viewMethods('panel')
      var pl = viewMethods('plot')
      var sp = viewMethods('space')
      PANEL_ONLY = {}
      PLOT_ONLY = {}
      SPACE_ONLY = {}
      Object.keys(pa).forEach(function (k) {
        if (!pl[k] && !sp[k]) PANEL_ONLY[k] = true
      })
      Object.keys(pl).forEach(function (k) {
        if (!pa[k]) PLOT_ONLY[k] = true
      })
      Object.keys(sp).forEach(function (k) {
        if (!pa[k] && !pl[k]) SPACE_ONLY[k] = true
      })
    }
    var m
    var kind = null
    while ((m = re.exec(src))) {
      if (PANEL_ONLY[m[1]]) return 'panel'
      if (SPACE_ONLY[m[1]]) kind = 'space'
      if (PLOT_ONLY[m[1]] && !kind) kind = 'plot'
    }
    return kind
  }
  function kindOf(v) {
    return v instanceof Panel ? 'panel' : v instanceof Space ? 'space' : 'plot'
  }
  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
  }
  /**
   * Adds views draw expects but the spec did not make, and returns the names draw uses for them.
   * declared: names given in the spec ({ mem: K.panel() } or K.panel({ name })), by view index.
   */
  function fitViews(fn, views, declared, make) {
    var named = {}
    declared.forEach(function (n, i) {
      if (n) named[n] = views[i]
    })
    var shape = typeof fn === 'function' ? drawShape(fn) : null
    if (!shape) return named
    var src = shape.src
    var lastKind = views.length ? kindOf(views[views.length - 1]) : 'plot'
    // draw(p, [a, b, c]) with fewer views
    if (shape.array) {
      shape.array.forEach(function (n, i) {
        if (i < views.length || n === null) return
        make((n !== '_' && kindUsed(src, n)) || lastKind)
      })
    }
    // g[2].cells(...) past the end
    if (shape.name) {
      var reIdx = new RegExp('(?:^|[^\\w$.])' + escRe(shape.name) + '\\s*\\[\\s*(\\d+)\\s*\\]', 'g')
      var mi
      var maxIdx = -1
      while ((mi = reIdx.exec(src))) maxIdx = Math.max(maxIdx, Number(mi[1]))
      for (var j = views.length; j <= Math.min(maxIdx, 7); j++) {
        var reK = new RegExp('(?:^|[^\\w$.])' + escRe(shape.name) + '\\s*\\[\\s*' + j + '\\s*\\]\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\(', 'g')
        make(kindOfMethods(src, reK) || lastKind)
      }
    }
    // names: draw(p, { mem, info }) or g.mem.cells(...)
    var wanted = []
    if (shape.object)
      shape.object.forEach(function (e) {
        wanted.push({ key: e.key, kind: kindUsed(src, e.alias) })
      })
    if (shape.name) {
      var reName = new RegExp('(?:^|[^\\w$.])' + escRe(shape.name) + '\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*(?=[.\\[])', 'g')
      var mn
      var seen = {}
      while ((mn = reName.exec(src))) {
        var key = mn[1]
        if (seen[key]) continue
        seen[key] = true
        wanted.push({ key: key, kind: kindUsed(src, shape.name + '.' + key) })
      }
    }
    var reserved = {}
    ;['length', 'constructor', 'prototype', 'o', 'node', 'body', 'svg', 'list', 'handles', 'id', 'legendEl', 'cam'].forEach(function (k) {
      reserved[k] = true
    })
    Object.keys(viewMethods('panel')).concat(Object.keys(viewMethods('plot')), Object.keys(viewMethods('space'))).forEach(function (k) {
      reserved[k] = true
    })
    Object.getOwnPropertyNames(Array.prototype).forEach(function (k) {
      reserved[k] = true
    })
    var claimed = []
    Object.keys(named).forEach(function (k) {
      claimed.push(named[k])
    })
    var fits = function (v, kind) {
      return !kind || kind === kindOf(v)
    }
    wanted.forEach(function (w) {
      if (reserved[w.key] || named[w.key]) return
      // g.mem.x(...) where mem is not a view: only take it when it is used like one
      if (!shape.object && !w.kind) return
      var k = norm(w.key)
      var pick = null
      views.forEach(function (v) {
        var t = norm(v.o && (v.o.name || v.o.id || v.o.title))
        if (!pick && t && claimed.indexOf(v) < 0 && fits(v, w.kind) && (t === k || t.indexOf(k) >= 0 || k.indexOf(t) >= 0)) pick = v
      })
      if (!pick)
        views.forEach(function (v) {
          if (!pick && claimed.indexOf(v) < 0 && fits(v, w.kind)) pick = v
        })
      if (!pick) pick = make(w.kind || (/3d|space|surface|scene/i.test(w.key) ? 'space' : /plot|graph|chart|axes/i.test(w.key) ? 'plot' : 'panel'))
      claimed.push(pick)
      named[w.key] = pick
    })
    return named
  }

  function plot(o) {
    return { kind: 'plot', o: o || {} }
  }
  function panel(o) {
    return { kind: 'panel', o: o || {} }
  }
  function space(o) {
    return { kind: 'space', o: o || {} }
  }
  function isView(v) {
    return v instanceof Plot || v instanceof Panel || v instanceof Space
  }

  // ---------------------------------------------------------------- the demo
  var mounted = false
  function demo(spec) {
    if (mounted) throw new Error('K.demo can be called once per widget')
    mounted = true
    spec = spec || {}
    var root = document.getElementById('k-root') || el('div', null, document.body)
    var state = {}
    var params = spec.params || {}
    var viewSpecs = spec.views || (spec.view ? [spec.view] : spec.plot ? [plot(spec.plot)] : spec.space ? [space(spec.space)] : spec.panel ? [panel(spec.panel)] : [plot({})])
    var declared = []
    if (viewSpecs && typeof viewSpecs === 'object' && !Array.isArray(viewSpecs) && !viewSpecs.kind && !isView(viewSpecs) && typeof viewSpecs[Symbol.iterator] !== 'function') {
      // views: { mem: K.panel(), plot: K.plot() }: keep the names for draw
      declared = Object.keys(viewSpecs)
      viewSpecs = declared.map(function (k) {
        return viewSpecs[k]
      })
    } else viewSpecs = Array.isArray(viewSpecs) ? viewSpecs : viewSpecs && (viewSpecs.kind || isView(viewSpecs)) ? [viewSpecs] : list(viewSpecs)
    if (!viewSpecs.length) viewSpecs = [plot({})]
    var viewsEl = el('div', 'k-views', root)
    var makeView = function (v) {
      if (isView(v)) v = { kind: kindOf(v), o: v.o }
      var view = v && v.kind === 'panel' ? new Panel(v.o) : v && v.kind === 'space' ? new Space(v.o) : new Plot(v && v.kind === 'plot' ? v.o : v)
      view._state = state
      view._redraw = schedule
      viewsEl.appendChild(view.node)
      return view
    }
    var views = viewSpecs.map(makeView)
    views.forEach(function (v, i) {
      if (!declared[i] && v.o && typeof v.o.name === 'string' && IDENT.test(v.o.name)) declared[i] = v.o.name
    })
    var namedViews = {}
    try {
      namedViews = fitViews(spec.draw, views, declared, function (kind) {
        var v = makeView({ kind: kind, o: {} })
        views.push(v)
        return v
      })
    } catch (e) {
      namedViews = {}
    }
    var grid = spec.layout === 'grid' && views.length > 2
    if (views.length > 1) viewsEl.className = 'k-views k-views-' + (grid ? 'grid' : spec.layout === 'column' ? 'col' : 'row')
    var controls = el('div', 'k-controls', root)
    var readout = el('div', 'k-readout', root)

    // time: a play button that advances state.t
    var play = spec.play || spec.animate
    var playing = false
    var playBtn = null
    var tSlider = null
    if (play) {
      play = Object.assign({ from: 0, to: 10, speed: 1, loop: true, label: 't' }, play === true ? {} : play)
      state.t = play.from
      playing = !!play.autoplay
      playBtn = el('button', 'k-btn k-play', controls)
      playBtn.type = 'button'
      var tl = el('label', 'k-ctl', controls)
      el('span', 'k-ctl-label', tl).textContent = play.label
      tSlider = el('input', null, tl)
      tSlider.type = 'range'
      tSlider.min = play.from
      tSlider.max = play.to
      tSlider.step = (play.to - play.from) / 500
      tSlider.value = state.t
      var tv = el('span', 'k-val', tl)
      var syncT = function () {
        tSlider.value = state.t
        tv.textContent = fmt(state.t)
        playBtn.textContent = playing ? '❚❚ Pause' : '▶ Play'
      }
      tSlider.addEventListener('input', function () {
        state.t = Number(tSlider.value)
        playing = false
        syncT()
        schedule()
      })
      playBtn.addEventListener('click', function () {
        if (!playing && state.t >= play.to) state.t = play.from
        playing = !playing
        syncT()
        last = null
        if (playing) requestAnimationFrame(tick)
      })
      syncT()
      var last = null
      var tick = function (ts) {
        if (!playing) return
        if (last !== null) {
          state.t += ((ts - last) / 1000) * play.speed
          if (state.t > play.to) {
            if (play.loop) state.t = play.from + ((state.t - play.from) % (play.to - play.from))
            else {
              state.t = play.to
              playing = false
            }
          }
        }
        last = ts
        syncT()
        draw()
        if (playing) requestAnimationFrame(tick)
      }
      if (playing) requestAnimationFrame(tick)
    }

    Object.keys(params).forEach(function (key) {
      var p = params[key]
      if (p === null || typeof p !== 'object' || !p.kind) {
        state[key] = p
        return
      }
      var label = p.label !== undefined ? p.label : key
      if (p.kind === 'slider') {
        state[key] = p.value
        var l = el('label', 'k-ctl', controls)
        el('span', 'k-ctl-label', l).textContent = label
        var inp = el('input', null, l)
        inp.type = 'range'
        var v = el('span', 'k-val', l)
        var toUi = function (x) {
          return p.log ? Math.log10(x) : x
        }
        var fromUi = function (u) {
          return p.log ? Math.pow(10, u) : u
        }
        inp.min = toUi(p.min)
        inp.max = toUi(p.max)
        inp.step = p.log ? (toUi(p.max) - toUi(p.min)) / 200 : p.step
        inp.value = toUi(p.value)
        var show = function () {
          v.textContent = p.fmt ? p.fmt(state[key]) : fmt(state[key])
        }
        show()
        inp.addEventListener('input', function () {
          var x = fromUi(Number(inp.value))
          if (!p.log && p.step) x = Number((Math.round((x - p.min) / p.step) * p.step + p.min).toPrecision(12))
          state[key] = x
          show()
          schedule()
        })
      } else if (p.kind === 'choice') {
        if (!Array.isArray(p.options)) p = choice(p)
        state[key] = p.value
        var wrap = el('span', 'k-ctl', controls)
        if (label) el('span', 'k-ctl-label', wrap).textContent = label
        var seg = el('span', 'k-seg', wrap)
        p.options.forEach(function (opt) {
          var b = el('button', state[key] === opt.value ? 'on' : '', seg)
          b.type = 'button'
          b.textContent = opt.label !== undefined ? opt.label : String(opt.value)
          b.addEventListener('click', function () {
            state[key] = opt.value
            Array.prototype.forEach.call(seg.children, function (c) {
              c.classList.remove('on')
            })
            b.classList.add('on')
            schedule()
          })
        })
      } else if (p.kind === 'toggle') {
        state[key] = p.value
        var tlab = el('label', 'k-ctl k-check', controls)
        var cb = el('input', null, tlab)
        cb.type = 'checkbox'
        cb.checked = p.value
        el('span', 'k-ctl-label', tlab).textContent = label
        cb.addEventListener('change', function () {
          state[key] = cb.checked
          schedule()
        })
      } else if (p.kind === 'button') {
        var bt = el('button', 'k-btn', controls)
        bt.type = 'button'
        bt.textContent = label
        bt.addEventListener('click', function () {
          if (typeof p.onClick === 'function') p.onClick(state)
          schedule()
        })
      }
    })
    if (!controls.children.length) controls.style.display = 'none'

    var out = function (label, value) {
      var item = el('span', 'k-out', readout)
      if (value === undefined) {
        item.textContent = String(label)
        return
      }
      el('span', null, item).textContent = label + ' '
      el('b', null, item).textContent = typeof value === 'number' ? fmt(value) : String(value)
    }
    out.note = function (s, tone) {
      var n = el('div', 'k-note-line', readout)
      if (tone) n.style.color = color(tone)
      n.textContent = s
    }
    out.table = function (headers, rows) {
      var t = el('table', 'k-table', readout)
      // Line the header up with the body: a header one or more cells short is missing the corner
      // above the row labels, so the gap goes in front; short body rows are filled at the end.
      var hs = list(headers).map(function (hh) {
        return hh === null || hh === undefined ? '' : String(hh)
      })
      while (hs.length && !hs[hs.length - 1].trim()) hs.pop()
      var rs = list(rows).map(list)
      var width = rs.reduce(function (m, r) {
        return Math.max(m, r.length)
      }, hs.length)
      if (hs.length && hs.length < width) hs = new Array(width - hs.length).fill('').concat(hs)
      if (hs.length) {
        var hr = el('tr', null, el('thead', null, t))
        hs.forEach(function (hh) {
          el('th', null, hr).textContent = hh
        })
      }
      var tb = el('tbody', null, t)
      rs.forEach(function (r) {
        var tr = el('tr', null, tb)
        r.concat(new Array(Math.max(0, width - r.length)).fill('')).forEach(function (c) {
          el('td', null, tr).textContent = typeof c === 'number' ? fmt(c) : c && typeof c === 'object' ? JSON.stringify(c) : String(c)
        })
      })
    }

    if (typeof spec.setup === 'function') {
      try {
        spec.setup(state)
      } catch (e) {
        report(e, 'setup')
      }
    }

    var pending = false
    function schedule() {
      if (pending) return
      pending = true
      requestAnimationFrame(function () {
        pending = false
        draw()
      })
    }
    var drawnOnce = false
    function draw() {
      views.forEach(function (v) {
        if (v instanceof Panel) v._clear()
        else {
          v.list = []
          v.handles = []
        }
      })
      readout.innerHTML = ''
      try {
        if (typeof spec.draw === 'function') {
          try {
            spec.draw(state, viewArg(views, namedViews), out)
          } catch (e) {
            e._kPhase = 'draw'
            throw e
          }
        }
        var width = viewsEl.clientWidth || document.documentElement.clientWidth || 600
        var each = grid ? (width - 16) / 2 : views.length > 1 && spec.layout !== 'column' ? (width - 16 * (views.length - 1)) / views.length : width
        views.forEach(function (v) {
          if (!(v instanceof Panel)) v._render(Math.max(160, Math.floor(each)))
        })
        viewsEl.style.display = ''
      } catch (e) {
        // a failed first draw leaves only the error; a later failure keeps the last good picture
        if (!drawnOnce) viewsEl.style.display = 'none'
        report(e, e && e._kPhase)
      }
      if (viewsEl.style.display !== 'none') drawnOnce = true
      readout.style.display = readout.children.length ? '' : 'none'
      sendSize()
    }
    var lastW = 0
    new ResizeObserver(function () {
      var w = viewsEl.clientWidth
      if (Math.abs(w - lastW) > 1) {
        lastW = w
        schedule()
      }
    }).observe(viewsEl)
    draw()
  }

  // ---------------------------------------------------------------- neuron models (K.neuro)
  // Units throughout: mV, ms, mM, °C. Hodgkin-Huxley in the modern convention (rest near -65 mV,
  // currents in µA/cm²); the leaky integrate-and-fire takes R in MΩ and I in nA, so R·I is in mV.
  var neuro = (function () {
    function num(v, d) {
      return finite(v) ? v : d
    }
    /** The injected current as a function of t: a number, a function, or nothing (0). */
    function inputFn(I) {
      if (typeof I === 'function') return I
      var c = num(I, 0)
      return function () {
        return c
      }
    }
    /** x / (1 - exp(-x / k)) without the 0/0 at x = 0. */
    function vtrap(x, k) {
      var u = x / k
      return Math.abs(u) < 1e-6 ? k * (1 + u / 2) : x / (1 - Math.exp(-u))
    }
    /** Times of upward crossings of `th` in a sampled trace (linear interpolation). */
    function spikes(t, v, th) {
      th = num(th, 0)
      var out = []
      for (var i = 1; i < v.length; i++)
        if (v[i - 1] < th && v[i] >= th) out.push(t[i - 1] + ((th - v[i - 1]) / (v[i] - v[i - 1] || 1)) * (t[i] - t[i - 1]))
      return out
    }
    /** Adds what every simulation result shares: trace(key) as [[t, value]], spikes, rate (Hz), isi. */
    function finish(res, t0, t1) {
      res.trace = function (key, scale) {
        var ys = res[key || 'v']
        var s = num(scale, 1)
        if (!ys) throw new Error('trace("' + key + '"): this result has ' + Object.keys(res).filter(function (k) { return Array.isArray(res[k]) }).join(', '))
        return res.t.map(function (t, i) {
          return [t, ys[i] * s]
        })
      }
      res.isi = res.spikes.slice(1).map(function (s, i) {
        return s - res.spikes[i]
      })
      res.rate = t1 > t0 ? (res.spikes.length * 1000) / (t1 - t0) : 0
      return res
    }
    function samples(t0, t1, dt, maxN) {
      var n = Math.max(1, Math.ceil((t1 - t0) / dt))
      if (n > maxN) n = maxN // keep a slider drag fast
      return { n: n, h: (t1 - t0) / n }
    }

    /** Leaky integrate-and-fire: τ dv/dt = -(v - vRest) + R·I(t); at vTh a spike, then vReset for tRef. */
    function lif(o) {
      o = o || {}
      var tau = num(o.tau, 10), R = num(o.R, 10), vRest = num(o.vRest, -65), vTh = o.vTh === null || o.vTh === Infinity ? Infinity : num(o.vTh, -50)
      var vReset = num(o.vReset, vRest), tRef = num(o.tRef, 2), peak = o.vPeak === null ? null : num(o.vPeak, 20)
      var t0 = num(o.t0, 0), t1 = num(o.t1, 100), I = inputFn(o.I)
      var s = samples(t0, t1, num(o.dt, 0.05), 40000)
      var v = num(o.v0, vRest), ref = 0
      var ts = [t0], vs = [v], Is = [I(t0)], sp = []
      for (var i = 1; i <= s.n; i++) {
        var t = t0 + i * s.h
        var cur = I(t - s.h / 2)
        if (ref > 0) {
          ref -= s.h
          v = vReset
        } else {
          var vInf = vRest + R * cur
          v = vInf + (v - vInf) * Math.exp(-s.h / tau) // exact for a current held over the step
        }
        var spiked = v >= vTh
        if (spiked) {
          sp.push(t)
          ref = tRef
        }
        ts.push(t)
        vs.push(spiked && peak !== null ? Math.max(peak, vTh) : v)
        Is.push(cur)
        if (spiked) v = vReset
      }
      return finish({ t: ts, v: vs, I: Is, spikes: sp }, t0, t1)
    }
    /** Firing rate (Hz) of the noise-free LIF for a constant current I (0 below rheobase). */
    function lifRate(I, o) {
      o = o || {}
      var tau = num(o.tau, 10), R = num(o.R, 10), vRest = num(o.vRest, -65), vTh = num(o.vTh, -50), vReset = num(o.vReset, vRest), tRef = num(o.tRef, 2)
      var vInf = vRest + R * I
      if (vInf <= vTh) return 0
      return 1000 / (tRef + tau * Math.log((vInf - vReset) / (vInf - vTh)))
    }

    /** Hodgkin-Huxley rate constants (1/ms) at V (mV), with steady states and time constants. */
    function rates(V, o) {
      var phi = Math.pow(3, (num(o && o.temp, 6.3) - 6.3) / 10)
      var am = 0.1 * vtrap(V + 40, 10), bm = 4 * Math.exp(-(V + 65) / 18)
      var ah = 0.07 * Math.exp(-(V + 65) / 20), bh = 1 / (1 + Math.exp(-(V + 35) / 10))
      var an = 0.01 * vtrap(V + 55, 10), bn = 0.125 * Math.exp(-(V + 65) / 80)
      am *= phi; bm *= phi; ah *= phi; bh *= phi; an *= phi; bn *= phi
      return {
        am: am, bm: bm, ah: ah, bh: bh, an: an, bn: bn,
        mInf: am / (am + bm), hInf: ah / (ah + bh), nInf: an / (an + bn),
        tauM: 1 / (am + bm), tauH: 1 / (ah + bh), tauN: 1 / (an + bn)
      }
    }
    var HH = { C: 1, gNa: 120, gK: 36, gL: 0.3, ENa: 50, EK: -77, EL: -54.387 }
    /** Hodgkin-Huxley squid axon, RK4. Returns t, v, m, h, n, INa, IK, IL, I, spikes (0 mV crossings). */
    function hh(o) {
      o = o || {}
      var P = {}
      Object.keys(HH).forEach(function (k) {
        P[k] = num(o[k], HH[k])
      })
      var block = o.block || {}
      var gNa = block.Na ? 0 : P.gNa, gK = block.K ? 0 : P.gK
      var t0 = num(o.t0, 0), t1 = num(o.t1, 50), I = inputFn(o.I), temp = { temp: num(o.temp, 6.3) }
      var s = samples(t0, t1, num(o.dt, 0.01), 60000)
      var V0 = num(o.v0, -65), r0 = rates(V0, temp)
      var y = [V0, num(o.m0, r0.mInf), num(o.h0, r0.hInf), num(o.n0, r0.nInf)]
      function f(t, y) {
        var r = rates(y[0], temp)
        var iNa = gNa * y[1] * y[1] * y[1] * y[2] * (y[0] - P.ENa)
        var iK = gK * y[3] * y[3] * y[3] * y[3] * (y[0] - P.EK)
        var iL = P.gL * (y[0] - P.EL)
        return [(I(t) - iNa - iK - iL) / P.C, r.am * (1 - y[1]) - r.bm * y[1], r.ah * (1 - y[2]) - r.bh * y[2], r.an * (1 - y[3]) - r.bn * y[3]]
      }
      var keep = Math.max(1, Math.round(s.n / 4000)) // at most ~4000 samples to draw
      var out = { t: [], v: [], m: [], h: [], n: [], INa: [], IK: [], IL: [], I: [] }
      function push(t, y) {
        out.t.push(t)
        out.v.push(y[0])
        out.m.push(y[1])
        out.h.push(y[2])
        out.n.push(y[3])
        out.INa.push(gNa * Math.pow(y[1], 3) * y[2] * (y[0] - P.ENa))
        out.IK.push(gK * Math.pow(y[3], 4) * (y[0] - P.EK))
        out.IL.push(P.gL * (y[0] - P.EL))
        out.I.push(I(t))
      }
      push(t0, y)
      var sp = [], h = s.h
      for (var i = 0; i < s.n; i++) {
        var t = t0 + i * h
        var k1 = f(t, y)
        var k2 = f(t + h / 2, y.map(function (yi, j) { return yi + (h / 2) * k1[j] }))
        var k3 = f(t + h / 2, y.map(function (yi, j) { return yi + (h / 2) * k2[j] }))
        var k4 = f(t + h, y.map(function (yi, j) { return yi + h * k3[j] }))
        var prev = y[0]
        y = y.map(function (yi, j) {
          return yi + (h / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j])
        })
        if (!finite(y[0])) throw new Error('K.neuro.hh blew up at t = ' + fmt(t + h) + ' ms: lower the current or dt')
        if (prev < 0 && y[0] >= 0) sp.push(t + (-prev / (y[0] - prev)) * h)
        if ((i + 1) % keep === 0 || i === s.n - 1) push(t + h, y)
      }
      out.spikes = sp
      out.params = P
      return finish(out, t0, t1)
    }

    /** FitzHugh-Nagumo: dv/dt = v - v³/3 - w + I, dw/dt = ε(v + a - b·w). Phase-plane helpers included. */
    function fhn(o) {
      o = o || {}
      var a = num(o.a, 0.7), b = num(o.b, 0.8), eps = num(o.eps, 0.08), I = inputFn(o.I)
      var t0 = num(o.t0, 0), t1 = num(o.t1, 200)
      var field = function (v, w, t) {
        return [v - (v * v * v) / 3 - w + I(t === undefined ? t0 : t), eps * (v + a - b * w)]
      }
      var sol = ode(function (t, y) {
        return field(y[0], y[1], t)
      }, [num(o.v0, -1.2), num(o.w0, -0.6)], t0, t1, Math.min(20000, Math.max(200, Math.round(num(o.n, (t1 - t0) * 10)))))
      var res = {
        t: sol.t,
        v: sol.y.map(function (y) { return y[0] }),
        w: sol.y.map(function (y) { return y[1] }),
        field: function (v, w) { return field(v, w) }, // for g.field (at the current I(t0))
        vNull: function (v) { return v - (v * v * v) / 3 + I(t0) }, // w on the v-nullcline
        wNull: function (v) { return (v + a) / b }, // w on the w-nullcline
        orbit: function () { return sol.y.map(function (y) { return [y[0], y[1]] }) }
      }
      res.spikes = spikes(res.t, res.v, num(o.threshold, 1))
      return finish(res, t0, t1)
    }

    /** Firing rate (Hz) against current: [[I, rate], ...] for "lif" or "hh", counted after a transient. */
    function fI(model, currents, o) {
      o = o || {}
      var t1 = num(o.t1, model === 'hh' ? 300 : 500), skip = num(o.skip, t1 * 0.2)
      return list(currents).map(function (c) {
        var sim = model === 'hh' ? hh(Object.assign({}, o, { I: c, t1: t1, dt: num(o.dt, 0.025) })) : lif(Object.assign({}, o, { I: c, t1: t1 }))
        var k = sim.spikes.filter(function (s) { return s >= skip }).length
        return [c, (k * 1000) / (t1 - skip)]
      })
    }

    var RF = 8.314462618 / 96485.33212 // R/F in V/K
    /** Nernst potential (mV) of an ion with valence z: (RT/zF) ln(out/in). T in °C (default 37). */
    function nernst(cOut, cIn, z, T) {
      z = num(z, 1)
      return ((1000 * RF * (num(T, 37) + 273.15)) / z) * Math.log(cOut / cIn)
    }
    var IONS = {
      K: { out: 5, in: 140, z: 1, p: 1 },
      Na: { out: 145, in: 12, z: 1, p: 0.04 },
      Cl: { out: 110, in: 10, z: -1, p: 0.45 },
      Ca: { out: 2, in: 0.0001, z: 2, p: 0 }
    }
    /** Goldman-Hodgkin-Katz resting potential (mV) for monovalent ions: { K: { p, out, in }, Na: {...}, Cl: {...} }. */
    function ghk(ions, T) {
      ions = ions || IONS
      var top = 0, bot = 0
      Object.keys(ions).forEach(function (k) {
        var d = Object.assign({}, IONS[k] || {}, ions[k])
        var p = num(d.p, 0), z = num(d.z, k === 'Cl' ? -1 : 1)
        if (!p) return
        if (Math.abs(z) !== 1) throw new Error('K.neuro.ghk: only monovalent ions (z = ±1); ' + k + ' has z = ' + z)
        if (z > 0) {
          top += p * d.out
          bot += p * d.in
        } else {
          top += p * d.in
          bot += p * d.out
        }
      })
      return 1000 * RF * (num(T, 37) + 273.15) * Math.log(top / bot)
    }

    /** Input currents: a step, a pulse train, white-ish noise (seeded, held over dt), sums. */
    function step(amp, on, off) {
      on = num(on, 0)
      off = num(off, Infinity)
      return function (t) {
        return t >= on && t < off ? amp : 0
      }
    }
    function pulses(o) {
      o = o || {}
      var amp = num(o.amp, 10), start = num(o.start, 5), width = num(o.width, 1), every = num(o.every, 10), n = num(o.n, Infinity)
      return function (t) {
        var k = Math.floor((t - start) / every)
        return t >= start && k < n && t - start - k * every < width ? amp : 0
      }
    }
    function noise(o) {
      o = o || {}
      var mean = num(o.mean, 0), sigma = num(o.sigma, 1), dt = num(o.dt, 0.5), seed = num(o.seed, 1)
      var cache = {}
      return function (t) {
        var k = Math.floor(t / dt)
        if (!(k in cache)) {
          var r = rand(seed * 1000003 + k)
          cache[k] = mean + sigma * r.normal()
        }
        return cache[k]
      }
    }
    function sum() {
      var fs = Array.prototype.slice.call(arguments).map(inputFn)
      return function (t) {
        return fs.reduce(function (s, f) { return s + f(t) }, 0)
      }
    }

    return { lif: lif, lifRate: lifRate, hh: hh, rates: rates, fhn: fhn, fI: fI, nernst: nernst, ghk: ghk, ions: IONS, spikes: spikes, step: step, pulses: pulses, noise: noise, sum: sum }
  })()

  window.K = {
    demo: demo,
    slider: slider,
    choice: choice,
    toggle: toggle,
    button: button,
    plot: plot,
    panel: panel,
    space: space,
    fmt: fmt,
    linspace: linspace,
    range: range,
    clamp: clamp,
    ode: ode,
    rand: rand,
    neuro: neuro,
    color: color,
    colors: PALETTE.slice(),
    _report: report
  }

  // How wide the widget needs to be, or 0 when it should fill the card. Plots and 3-D views stretch to
  // whatever width they get, so a widget with one fills the card; a widget of only cells, controls and
  // readouts (a row of score boxes and a slider) gets its natural width, so the card holds no empty box.
  function fitWidth() {
    var root = document.getElementById('k-root')
    if (!root || !root.children.length) return 0
    if (root.querySelector('svg.k-svg, canvas, iframe, video, .a-wrap')) return 0
    var prev = root.style.width
    root.style.width = 'max-content'
    var w = Math.ceil(root.getBoundingClientRect().width)
    root.style.width = prev
    return w > 0 ? w + 2 : 0
  }
  // keep the frame as tall as its content: after every draw, and on any later change in size
  var lastH = 0
  var lastFit = -1
  function sendSize() {
    var hgt = Math.ceil(document.documentElement.getBoundingClientRect().height)
    var fit = fitWidth()
    if (Math.abs(hgt - lastH) > 1 || Math.abs(fit - lastFit) > 1) {
      lastH = hgt
      lastFit = fit
      post({ type: 'widget-size', height: hgt, fit: fit })
    }
  }
  window.K._fitWidth = fitWidth
  new ResizeObserver(sendSize).observe(document.documentElement)
  window.addEventListener('load', sendSize)
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(sendSize)
})()
