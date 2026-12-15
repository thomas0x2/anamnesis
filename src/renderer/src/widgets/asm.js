// Anamnesis widget kit, machine level: an x86-64 step-through card (K.asm) and a cache simulator
// (K.cache). Loaded right after kit.js in the sandboxed widget frame. The tutor writes AT&T assembly
// (what gcc -S and objdump print, the notation of CS:APP and most systems courses); a small emulator
// here runs it one instruction at a time, so the learner sees registers, flags, the stack and memory
// change, can step back, set breakpoints, edit the code and rerun it. No real CPU, no network: every
// program is deterministic and instant. See ASM_STEPPER_DOC in src/shared/asmDoc.ts for the API as
// the tutor sees it.
;(function () {
  'use strict'
  var K = window.K
  if (!K) return

  // ---------------------------------------------------------------- integers
  var M64 = (1n << 64n) - 1n
  function mask(n) {
    return (1n << BigInt(n)) - 1n
  }
  function trunc(v, n) {
    return v & mask(n)
  }
  function msb(v, n) {
    return ((v >> BigInt(n - 1)) & 1n) === 1n
  }
  function signed(v, n) {
    v = trunc(v, n)
    return msb(v, n) ? v - (1n << BigInt(n)) : v
  }
  function big(v) {
    if (typeof v === 'bigint') return v
    if (typeof v === 'boolean') return v ? 1n : 0n
    if (typeof v === 'string') {
      var s = v.trim().toLowerCase()
      var neg = s.charAt(0) === '-'
      if (neg) s = s.slice(1)
      var b = /^0x[0-9a-f]+$|^0b[01]+$|^\d+$/.test(s) ? BigInt(s) : BigInt(Math.trunc(Number(s)) || 0)
      return neg ? -b : b
    }
    var n = Number(v)
    return BigInt(isFinite(n) ? Math.trunc(n) : 0)
  }
  function hex(v) {
    return '0x' + trunc(v, 64).toString(16)
  }
  function parity(v) {
    var b = Number(v & 0xffn)
    var c = 0
    while (b) {
      c ^= b & 1
      b >>= 1
    }
    return c === 0
  }

  // ---------------------------------------------------------------- registers
  var REGS = ['rax', 'rbx', 'rcx', 'rdx', 'rsi', 'rdi', 'rbp', 'rsp', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15']
  var ALIAS = {}
  ;[
    ['rax', 'eax', 'ax', 'al', 'ah'],
    ['rbx', 'ebx', 'bx', 'bl', 'bh'],
    ['rcx', 'ecx', 'cx', 'cl', 'ch'],
    ['rdx', 'edx', 'dx', 'dl', 'dh'],
    ['rsi', 'esi', 'si', 'sil'],
    ['rdi', 'edi', 'di', 'dil'],
    ['rbp', 'ebp', 'bp', 'bpl'],
    ['rsp', 'esp', 'sp', 'spl']
  ].forEach(function (a) {
    var r = REGS.indexOf(a[0])
    ALIAS[a[0]] = { r: r, size: 64 }
    ALIAS[a[1]] = { r: r, size: 32 }
    ALIAS[a[2]] = { r: r, size: 16 }
    ALIAS[a[3]] = { r: r, size: 8 }
    if (a[4]) ALIAS[a[4]] = { r: r, size: 8, hi: true }
  })
  for (var ri = 8; ri < 16; ri++) {
    var rn = 'r' + ri
    var rx = REGS.indexOf(rn)
    ALIAS[rn] = { r: rx, size: 64 }
    ALIAS[rn + 'd'] = { r: rx, size: 32 }
    ALIAS[rn + 'w'] = { r: rx, size: 16 }
    ALIAS[rn + 'b'] = { r: rx, size: 8 }
    ALIAS[rn + 'l'] = { r: rx, size: 8 }
  }
  Object.keys(ALIAS).forEach(function (k) {
    ALIAS[k].name = k
  })

  // condition codes: test, and the sentence the learner sees when a jump is or is not taken
  var CC = {
    o: [function (f) { return f.OF }, 'OF=1', 'overflow'],
    no: [function (f) { return !f.OF }, 'OF=0', 'no overflow'],
    b: [function (f) { return f.CF }, 'CF=1', 'unsigned <'],
    ae: [function (f) { return !f.CF }, 'CF=0', 'unsigned ≥'],
    e: [function (f) { return f.ZF }, 'ZF=1', '=='],
    ne: [function (f) { return !f.ZF }, 'ZF=0', '!='],
    be: [function (f) { return f.CF || f.ZF }, 'CF=1 or ZF=1', 'unsigned ≤'],
    a: [function (f) { return !f.CF && !f.ZF }, 'CF=0 and ZF=0', 'unsigned >'],
    s: [function (f) { return f.SF }, 'SF=1', 'negative'],
    ns: [function (f) { return !f.SF }, 'SF=0', 'not negative'],
    p: [function (f) { return f.PF }, 'PF=1', 'parity even'],
    np: [function (f) { return !f.PF }, 'PF=0', 'parity odd'],
    l: [function (f) { return f.SF !== f.OF }, 'SF≠OF', 'signed <'],
    ge: [function (f) { return f.SF === f.OF }, 'SF=OF', 'signed ≥'],
    le: [function (f) { return f.ZF || f.SF !== f.OF }, 'ZF=1 or SF≠OF', 'signed ≤'],
    g: [function (f) { return !f.ZF && f.SF === f.OF }, 'ZF=0 and SF=OF', 'signed >']
  }
  ;[['c', 'b'], ['nae', 'b'], ['nc', 'ae'], ['nb', 'ae'], ['z', 'e'], ['nz', 'ne'], ['na', 'be'], ['nbe', 'a'], ['pe', 'p'], ['po', 'np'], ['nge', 'l'], ['nl', 'ge'], ['ng', 'le'], ['nle', 'g']].forEach(function (p) {
    CC[p[0]] = CC[p[1]]
  })

  var SIZE = { b: 8, w: 16, l: 32, q: 64 }
  var PLAIN = {}
  'mov movabs add sub adc sbb cmp and or xor test lea inc dec neg not imul mul idiv div sal shl sar shr rol ror push pop xchg'.split(' ').forEach(function (k) {
    PLAIN[k] = true
  })
  var BARE = {
    ret: 'ret', retq: 'ret', leave: 'leave', leaveq: 'leave', nop: 'nop', nopw: 'nop', nopl: 'nop', endbr64: 'nop', hlt: 'hlt',
    cltq: 'cltq', cdqe: 'cltq', cqto: 'cqto', cqo: 'cqto', cltd: 'cltd', cdq: 'cltd', cwtl: 'cwtl', cwde: 'cwtl', syscall: 'syscall', rep: 'nop'
  }
  function decode(mn) {
    mn = mn.toLowerCase()
    if (BARE[mn]) return { op: BARE[mn] }
    if (mn === 'jmp' || mn === 'jmpq') return { op: 'jmp' }
    if (mn === 'call' || mn === 'callq') return { op: 'call' }
    if (mn.charAt(0) === 'j' && CC[mn.slice(1)]) return { op: 'jcc', cc: mn.slice(1) }
    if (mn.slice(0, 3) === 'set' && CC[mn.slice(3)]) return { op: 'setcc', cc: mn.slice(3), size: 8 }
    if (mn.slice(0, 4) === 'cmov') {
      var c = mn.slice(4)
      if (CC[c]) return { op: 'cmov', cc: c }
      if (SIZE[c.slice(-1)] && CC[c.slice(0, -1)]) return { op: 'cmov', cc: c.slice(0, -1), size: SIZE[c.slice(-1)] }
    }
    var m = /^mov([zs])([bwl])([wlq])$/.exec(mn)
    if (m && SIZE[m[2]] < SIZE[m[3]]) return { op: m[1] === 'z' ? 'movz' : 'movs', srcSize: SIZE[m[2]], size: SIZE[m[3]] }
    if (mn === 'movzx' || mn === 'movsx' || mn === 'movsxd') return { op: mn.charAt(3) === 'z' ? 'movz' : 'movs' }
    var norm = function (k) {
      return k === 'sal' ? 'shl' : k === 'movabs' ? 'mov' : k
    }
    if (PLAIN[mn]) return { op: norm(mn) }
    if (SIZE[mn.slice(-1)] && PLAIN[mn.slice(0, -1)]) return { op: norm(mn.slice(0, -1)), size: SIZE[mn.slice(-1)] }
    return null
  }

  // ---------------------------------------------------------------- layout of the address space
  var CALLER = 0x401000 // where the first ret goes back to: "the caller"
  var CODE = 0x401100 // instruction i sits at CODE + 4·i (illustrative: real encodings vary in length)
  var DATA = 0x404000
  var HEAP = 0x405000 // memory blocks given without an address
  var STACK_TOP = 0x7fffffffe000
  var STACK_SIZE = 0x10000

  function AsmError(msg, line) {
    var e = new Error((line !== undefined && line !== null ? 'line ' + (line + 1) + ': ' : '') + msg)
    e.asmLine = line
    return e
  }

  function stripComment(s) {
    var q = null
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i)
      if (q) {
        if (ch === '\\') i++
        else if (ch === q) q = null
      } else if (ch === '"' || ch === "'") {
        if (ch === "'" && s.charAt(i + 2) === "'") {
          i += 2
          continue
        }
        q = ch
      } else if (ch === '#' || (ch === '/' && s.charAt(i + 1) === '/') || ch === ';') return [s.slice(0, i), s.slice(i)]
    }
    return [s, '']
  }
  function splitArgs(s) {
    var out = []
    var depth = 0
    var q = null
    var start = 0
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i)
      if (q) {
        if (ch === '\\') i++
        else if (ch === q) q = null
      } else if (ch === '"') q = ch
      else if (ch === '(') depth++
      else if (ch === ')') depth--
      else if (ch === ',' && depth === 0) {
        out.push(s.slice(start, i).trim())
        start = i + 1
      }
    }
    var last = s.slice(start).trim()
    if (last || out.length) out.push(last)
    return out
  }
  function unescape(s) {
    return s.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, function (_, e) {
      if (e.charAt(0) === 'x') return String.fromCharCode(parseInt(e.slice(1), 16))
      if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8))
      return { n: '\n', t: '\t', r: '\r', '0': '\0', '\\': '\\', '"': '"', "'": "'" }[e] || e
    })
  }

  var TYPES = { byte: 1, char: 1, b: 1, i8: 1, u8: 1, word: 2, short: 2, w: 2, i16: 2, u16: 2, long: 8, int: 4, l: 4, i32: 4, u32: 4, float: 4, quad: 8, q: 8, ptr: 8, pointer: 8, 'long long': 8, i64: 8, u64: 8, double: 8 }
  function typeSize(t, fallback) {
    if (typeof t === 'number' && [1, 2, 4, 8].indexOf(t) >= 0) return t
    if (typeof t === 'string' && TYPES[t.toLowerCase()]) return TYPES[t.toLowerCase()]
    return fallback || 8
  }

  /**
   * Assembles AT&T source into instructions and initial memory. Two passes: the first places labels
   * and data, the second evaluates operands (so a jump table can name labels defined later).
   */
  function assemble(src, opts) {
    opts = opts || {}
    var lines = String(src).replace(/\r/g, '').replace(/\t/g, '    ').split('\n')
    var instrs = []
    var syms = {} // name -> { addr: Number, code: index or undefined, size, elem }
    var data = [] // { addr, size, expr, line } or { addr, bytes }
    var dataLabels = []
    var section = 'text'
    var dataAddr = DATA
    var pendingCode = []
    var lastData = null
    function define(name, line) {
      if (syms[name]) throw AsmError('label ' + name + ' is defined twice', line)
      if (section === 'text') {
        syms[name] = { addr: 0, code: -1, line: line }
        pendingCode.push(name)
      } else {
        syms[name] = { addr: dataAddr, line: line, data: true }
        lastData = { name: name, addr: dataAddr, elem: 0 }
        dataLabels.push(lastData)
      }
    }
    function align(n) {
      if (n > 1) dataAddr = Math.ceil(dataAddr / n) * n
    }
    lines.forEach(function (raw, ln) {
      var s = stripComment(raw)[0].trim()
      var m
      while ((m = /^([A-Za-z_.$][\w.$]*)\s*:(?!:)/.exec(s))) {
        define(m[1], ln)
        s = s.slice(m[0].length).trim()
      }
      if (!s) return
      if (s.charAt(0) === '.') {
        var dm = /^(\.[\w.]+)\s*(.*)$/.exec(s)
        var d = dm[1].toLowerCase()
        var rest = dm[2]
        if (d === '.text') section = 'text'
        else if (d === '.data' || d === '.bss' || d === '.rodata') section = 'data'
        else if (d === '.section') section = /^\.text/.test(rest.trim()) ? 'text' : 'data'
        else if (d === '.set' || d === '.equ') {
          var a = splitArgs(rest)
          syms[a[0]] = { addr: 0, expr: a[1], line: ln, constant: true }
        } else if (section === 'data' || /^\.(quad|long|int|word|short|value|byte|zero|skip|space|ascii|asciz|string|comm|lcomm)$/.test(d)) {
          if (section !== 'data' && !/^\.(comm|lcomm)$/.test(d)) section = 'data'
          var sz = { '.quad': 8, '.long': 4, '.int': 4, '.word': 2, '.short': 2, '.value': 2, '.byte': 1 }[d]
          if (sz) {
            align(1)
            splitArgs(rest).forEach(function (x) {
              data.push({ addr: dataAddr, size: sz, expr: x, line: ln })
              dataAddr += sz
            })
            if (lastData && !lastData.elem) lastData.elem = sz
          } else if (d === '.zero' || d === '.skip' || d === '.space') {
            dataAddr += Number(evalConst(splitArgs(rest)[0], ln))
          } else if (d === '.ascii' || d === '.asciz' || d === '.string') {
            var sm = /^"((?:[^"\\]|\\.)*)"/.exec(rest.trim())
            if (!sm) throw AsmError(d + ' needs a quoted string', ln)
            var str = unescape(sm[1]) + (d === '.ascii' ? '' : '\0')
            data.push({ addr: dataAddr, bytes: Array.from(str).map(function (c) { return c.charCodeAt(0) & 0xff }) })
            dataAddr += str.length
            if (lastData && !lastData.elem) lastData.elem = 1
            if (lastData) lastData.text = true
          } else if (d === '.align' || d === '.balign') align(Number(evalConst(splitArgs(rest)[0], ln)))
          else if (d === '.p2align') align(Math.pow(2, Number(evalConst(splitArgs(rest)[0], ln))))
          else if (d === '.comm' || d === '.lcomm') {
            var ca = splitArgs(rest)
            var csz = Number(evalConst(ca[1], ln))
            align(Math.min(16, csz >= 16 ? 16 : 8))
            syms[ca[0]] = { addr: dataAddr, line: ln, data: true }
            dataLabels.push({ name: ca[0], addr: dataAddr, elem: 0 })
            dataAddr += csz
          }
        }
        // .globl, .type, .size, .cfi_*, .file, .ident, .align in text and the like: nothing to do
        return
      }
      if (section !== 'text') throw AsmError('an instruction in a data section: put .text before code', ln)
      var im = /^([A-Za-z][\w.]*)\s*(.*)$/.exec(s)
      if (!im) throw AsmError('cannot read "' + s + '"', ln)
      var mn = im[1]
      var rest2 = im[2]
      // prefixes like "rep ret" or "lock addl": keep the instruction
      if (/^(rep|repz|repe|lock|notrack|bnd)$/i.test(mn) && rest2) {
        var pm = /^([A-Za-z][\w.]*)\s*(.*)$/.exec(rest2)
        mn = pm[1]
        rest2 = pm[2]
      }
      var dec = decode(mn)
      if (!dec) throw AsmError('the stepper does not know the instruction "' + mn + '"', ln)
      var ins = { mn: mn.toLowerCase(), op: dec.op, cc: dec.cc, size: dec.size, srcSize: dec.srcSize, args: splitArgs(rest2), line: ln, text: s, index: instrs.length }
      pendingCode.forEach(function (n) {
        syms[n].code = ins.index
      })
      pendingCode = []
      instrs.push(ins)
    })
    // labels at the very end of the code point past the last instruction
    pendingCode.forEach(function (n) {
      syms[n].code = instrs.length
    })
    instrs.forEach(function (ins, i) {
      ins.addr = CODE + 4 * i
    })
    Object.keys(syms).forEach(function (k) {
      if (syms[k].code !== undefined) syms[k].addr = CODE + 4 * syms[k].code
    })
    // memory blocks the tutor gave: they are symbols too, so the code can name them
    var blocks = []
    var heap = HEAP
    ;(Array.isArray(opts.memory) ? opts.memory : opts.memory ? [opts.memory] : []).forEach(function (b, i) {
      if (!b || typeof b !== 'object') return
      var elem = typeSize(b.type || b.elem, b.type === undefined && typeof b.values === 'string' ? 1 : 4)
      var vals = typeof b.values === 'string' ? Array.from(b.values).map(function (c) { return c.charCodeAt(0) }) : Array.isArray(b.values) ? b.values : []
      var bytes = Number(b.size || b.bytes || 0) || Math.max(vals.length, Number(b.count) || 0) * elem || elem
      var addr = b.addr !== undefined ? Number(big(b.addr)) : (heap = Math.ceil(heap / 16) * 16)
      if (b.addr === undefined) heap += bytes
      var name = String(b.label || b.name || 'mem' + i)
      var block = { name: name, addr: addr, bytes: bytes, elem: elem, values: vals, signed: b.signed !== false, chars: b.type === 'char' || typeof b.values === 'string', given: true }
      blocks.push(block)
      if (/^[A-Za-z_.$][\w.$]*$/.test(name) && !syms[name]) syms[name] = { addr: addr, data: true }
    })
    // constants (.set) once every label is placed
    Object.keys(syms).forEach(function (k) {
      if (syms[k].constant) syms[k].addr = Number(evalExpr(syms[k].expr, syms, syms[k].line))
    })
    var init = []
    data.forEach(function (d) {
      if (d.bytes) init.push({ addr: d.addr, bytes: d.bytes })
      else {
        var v = trunc(evalExpr(d.expr, syms, d.line), d.size * 8)
        var bs = []
        for (var j = 0; j < d.size; j++) bs.push(Number((v >> BigInt(8 * j)) & 0xffn))
        init.push({ addr: d.addr, bytes: bs })
      }
    })
    // the data labels become watchable blocks: from the label to the next one
    dataLabels.sort(function (a, b) {
      return a.addr - b.addr
    })
    dataLabels.forEach(function (l, i) {
      var end = i + 1 < dataLabels.length ? dataLabels[i + 1].addr : dataAddr
      var n = end - l.addr
      if (n <= 0) return
      blocks.push({ name: l.name, addr: l.addr, bytes: n, elem: l.elem || 8, signed: true, chars: !!l.text, fromData: true })
    })
    instrs.forEach(function (ins) {
      ins.ops = ins.args.map(function (a) {
        return operand(a, syms, ins.line)
      })
      check(ins, syms)
    })
    return { instrs: instrs, syms: syms, init: init, blocks: blocks, dataEnd: dataAddr, lines: lines }
  }

  function evalConst(s, line) {
    return evalExpr(s, {}, line)
  }
  function evalExpr(s, syms, line) {
    s = String(s === undefined ? '' : s).replace(/\s+/g, '')
    if (!s) throw AsmError('a value is missing', line)
    var total = 0n
    var re = /([+-]?)([^+-]+)/g
    var m
    var seen = 0
    while ((m = re.exec(s))) {
      seen += m[0].length
      var t = m[2]
      var v
      if (/^(0x[0-9a-f]+|0b[01]+|\d+)$/i.test(t)) v = BigInt(t.toLowerCase())
      else if (/^'(\\.|.)'?$/.test(t)) v = BigInt(unescape(t.replace(/'/g, '')).charCodeAt(0))
      else if (syms[t]) v = BigInt(syms[t].addr)
      else throw AsmError('unknown symbol "' + t + '"', line)
      total += m[1] === '-' ? -v : v
    }
    if (seen !== s.length) throw AsmError('cannot read the value "' + s + '"', line)
    return total
  }

  function reg(name, line) {
    var a = ALIAS[name.replace(/^%/, '').toLowerCase()]
    if (!a) throw AsmError('unknown register ' + name, line)
    return a
  }
  function operand(s, syms, line) {
    var t = s.trim()
    var o = {}
    if (t.charAt(0) === '*') {
      o.indirect = true
      t = t.slice(1).trim()
    }
    if (t.charAt(0) === '$') {
      o.t = 'imm'
      o.v = evalExpr(t.slice(1), syms, line)
      return o
    }
    if (t.charAt(0) === '%') {
      o.t = 'reg'
      o.reg = reg(t, line)
      return o
    }
    var m = /^(.*?)\(([^()]*)\)$/.exec(t)
    o.t = 'mem'
    var disp = m ? m[1].trim() : t
    o.dispText = disp
    if (!m && /^[A-Za-z_.$][\w.$]*$/.test(disp) && !syms[disp]) {
      o.disp = 0n
      o.unknown = true
      return o
    }
    o.disp = disp ? evalExpr(disp, syms, line) : 0n
    if (m) {
      var parts = m[2].split(',').map(function (x) {
        return x.trim()
      })
      if (parts[0]) {
        if (/^%rip$/i.test(parts[0])) {
          o.rip = true
          o.ripRel = /^[-+]?(0x[0-9a-f]+|\d+)?$/i.test(disp.replace(/\s+/g, ''))
        }
        else o.base = reg(parts[0], line)
      }
      if (parts[1]) o.index = reg(parts[1], line)
      o.scale = parts[2] ? Number(parts[2]) : 1
      if ([1, 2, 4, 8].indexOf(o.scale) < 0) throw AsmError('scale must be 1, 2, 4 or 8', line)
      if ((o.base && o.base.size < 32) || (o.index && o.index.size < 32)) throw AsmError('addresses use 64-bit registers, like (%rdi) or (%rdi,%rcx,4)', line)
      if (o.index && o.index.r === 7) throw AsmError('%rsp cannot be an index register', line)
    }
    if (!m && syms[disp] && syms[disp].code !== undefined) o.label = disp
    return o
  }

  // operand checks and sizes, so mistakes show up when the widget opens, not at step 37
  function check(ins, syms) {
    var ops = ins.ops
    var L = ins.line
    var regs = ops.filter(function (o) {
      return o.t === 'reg'
    })
    function need(n, what) {
      if (ops.length !== n && (typeof n !== 'object' || n.indexOf(ops.length) < 0)) throw AsmError(ins.mn + ' takes ' + what, L)
    }
    function sizeFromRegs(list) {
      if (ins.size) return
      var r = list.filter(function (o) {
        return o.t === 'reg'
      })[0]
      if (!r) throw AsmError(ins.mn + ' with no register operand needs a size suffix (b, w, l or q), e.g. ' + ins.mn + 'l', L)
      ins.size = r.reg.size
    }
    function same(list) {
      list.forEach(function (o) {
        if (o.t === 'reg' && o.reg.size !== ins.size) throw AsmError('operand size mismatch in "' + ins.text + '": %' + o.reg.name + ' is ' + o.reg.size + '-bit but the instruction is ' + ins.size + '-bit', L)
      })
    }
    function writable(o) {
      if (o.t === 'imm') throw AsmError('the destination of ' + ins.mn + ' cannot be an immediate', L)
    }
    var op = ins.op
    ops.forEach(function (o) {
      if (o.unknown && op !== 'jmp' && op !== 'jcc' && op !== 'call') throw AsmError('unknown symbol "' + o.dispText + '"', L)
    })
    if (op === 'mov' || op === 'add' || op === 'sub' || op === 'adc' || op === 'sbb' || op === 'cmp' || op === 'and' || op === 'or' || op === 'xor' || op === 'test' || op === 'xchg' || op === 'cmov') {
      need(2, 'two operands (source, destination)')
      sizeFromRegs(ops)
      same(ops)
      if (op !== 'cmp' && op !== 'test') writable(ops[1])
      if (ops[0].t === 'mem' && ops[1].t === 'mem') throw AsmError('x86-64 has no memory-to-memory ' + ins.mn + ': go through a register', L)
      if (op === 'cmov' && ops[1].t !== 'reg') throw AsmError('cmov needs a register destination', L)
    } else if (op === 'movz' || op === 'movs') {
      need(2, 'two operands (source, destination)')
      if (ops[1].t !== 'reg') throw AsmError(ins.mn + ' needs a register destination', L)
      if (!ins.size) ins.size = ops[1].reg.size
      if (!ins.srcSize) {
        if (ops[0].t !== 'reg') throw AsmError(ins.mn + ' from memory needs its sizes in the name, e.g. movzbl or movslq', L)
        ins.srcSize = ops[0].reg.size
      }
      if (ops[1].reg.size !== ins.size) throw AsmError('operand size mismatch in "' + ins.text + '"', L)
      if (ops[0].t === 'reg' && ops[0].reg.size !== ins.srcSize) throw AsmError('operand size mismatch in "' + ins.text + '"', L)
    } else if (op === 'lea') {
      need(2, 'two operands (address, register)')
      if (ops[0].t !== 'mem' || ops[1].t !== 'reg') throw AsmError('lea takes a memory operand and a register, e.g. leaq 8(%rdi,%rsi,4), %rax', L)
      if (!ins.size) ins.size = ops[1].reg.size
      same([ops[1]])
    } else if (op === 'inc' || op === 'dec' || op === 'neg' || op === 'not' || op === 'mul' || op === 'div' || op === 'idiv') {
      need(1, 'one operand')
      sizeFromRegs(ops)
      same(ops)
      if (op !== 'mul' && op !== 'div' && op !== 'idiv') writable(ops[0])
    } else if (op === 'imul') {
      need([1, 2, 3], 'one, two or three operands')
      if (ops.length === 1) sizeFromRegs(ops)
      else {
        if (ops[ops.length - 1].t !== 'reg') throw AsmError('imul with two or three operands needs a register destination', L)
        sizeFromRegs([ops[ops.length - 1]])
      }
      same(ops)
    } else if (op === 'shl' || op === 'shr' || op === 'sar' || op === 'rol' || op === 'ror') {
      need([1, 2], 'a count and a destination')
      var dst = ops[ops.length - 1]
      sizeFromRegs([dst])
      same([dst])
      writable(dst)
      if (ops.length === 2 && ops[0].t === 'reg' && ops[0].reg.name !== 'cl') throw AsmError('a shift count in a register must be %cl', L)
      if (ops.length === 2 && ops[0].t === 'mem') throw AsmError('a shift count is an immediate or %cl', L)
    } else if (op === 'push' || op === 'pop') {
      need(1, 'one operand')
      if (!ins.size) ins.size = 64
      if (ins.size !== 64) throw AsmError('push and pop move 8 bytes here (pushq, popq)', L)
      same(ops)
      if (op === 'pop') writable(ops[0])
    } else if (op === 'setcc') {
      need(1, 'one operand')
      same(ops)
    } else if (op === 'jmp' || op === 'jcc' || op === 'call') {
      need(1, 'one target')
      var o = ops[0]
      if (!o.indirect) {
        if (o.t !== 'mem' || o.base || o.index || o.rip) throw AsmError(ins.mn + ' needs a label, or * for an indirect target (*%rax, *.L4(,%rdi,8))', L)
        var sym = syms[o.dispText]
        if (!sym || sym.code === undefined) {
          if (op === 'call' && /^[A-Za-z_]/.test(o.dispText)) throw AsmError('call ' + o.dispText + ': the stepper only runs code in this snippet (define ' + o.dispText + ' in it, or leave the call out)', L)
          throw AsmError(ins.mn + ' to "' + o.dispText + '": no such label in the code', L)
        }
        o.target = sym.code
      } else if (op === 'jcc') throw AsmError('conditional jumps take a label', L)
    } else if (op === 'ret') {
      need([0, 1], 'no operand')
    } else need(0, 'no operands')
    if (!ins.size) ins.size = 64
    void regs
  }

  // ---------------------------------------------------------------- the machine
  function Fault(msg) {
    var e = new Error(msg)
    e.fault = true
    return e
  }

  function Machine(prog, opts) {
    opts = opts || {}
    this.prog = prog
    this.regs = REGS.map(function () {
      return 0n
    })
    this.F = { CF: false, ZF: false, SF: false, OF: false, PF: false }
    this.mem = new Map()
    this.wsize = new Map() // byte address -> size of the write that last touched it
    this.out = ''
    this.done = null
    this.steps = 0
    this.history = []
    var self = this
    // regions that exist: the stack, the data section, the memory blocks; anything else faults
    this.regions = [{ lo: STACK_TOP - STACK_SIZE, hi: STACK_TOP + 0x100, name: 'stack' }]
    if (prog.dataEnd > DATA) this.regions.push({ lo: DATA, hi: prog.dataEnd, name: 'data' })
    prog.blocks.forEach(function (b) {
      if (b.given) self.regions.push({ lo: b.addr, hi: b.addr + b.bytes, name: b.name })
    })
    ;(opts.mapped || []).forEach(function (r) {
      self.regions.push({ lo: Number(big(r[0])), hi: Number(big(r[1])), name: 'mapped' })
    })
    prog.init.forEach(function (d) {
      d.bytes.forEach(function (b, i) {
        self.mem.set(d.addr + i, b)
      })
    })
    prog.blocks.forEach(function (b) {
      if (!b.given) return
      b.values.forEach(function (v, i) {
        var x = trunc(big(v), b.elem * 8)
        for (var j = 0; j < b.elem; j++) self.mem.set(b.addr + i * b.elem + j, Number((x >> BigInt(8 * j)) & 0xffn))
      })
      // the rest of a block is zero, like static memory
      for (var k = b.values.length * b.elem; k < b.bytes; k++) if (!self.mem.has(b.addr + k)) self.mem.set(b.addr + k, 0)
    })
    var rsp = STACK_TOP
    var given = opts.regs || {}
    Object.keys(given).forEach(function (k) {
      var a = ALIAS[k.replace(/^%/, '').toLowerCase()]
      if (!a) throw AsmError('regs: unknown register ' + k)
      var v = given[k]
      if (typeof v === 'string' && prog.syms[v.trim()]) v = prog.syms[v.trim()].addr
      self.setReg(a, big(v))
    })
    if (given.rsp === undefined) this.regs[7] = BigInt(rsp)
    // stack contents above the return address (arguments 7 and up, or a caller's frame)
    var above = Array.isArray(opts.stack) ? opts.stack : []
    var sp = Number(this.regs[7])
    above.forEach(function (v, i) {
      self.writeRaw(sp + 8 * i, 8, big(v))
    })
    var entry = opts.entry !== undefined ? opts.entry : null
    var entryIndex = 0
    if (entry !== null) {
      var s = prog.syms[String(entry)]
      if (!s || s.code === undefined) throw AsmError('entry: no label ' + entry)
      entryIndex = s.code
    }
    this.ip = entryIndex
    this.returns = opts.ret !== false && entry !== '_start'
    if (this.returns) {
      this.regs[7] = trunc(this.regs[7] - 8n, 64)
      this.writeRaw(Number(this.regs[7]), 8, BigInt(CALLER))
    }
    this.entryRsp = Number(this.regs[7])
    this.wsize.clear()
    if (this.ip >= prog.instrs.length) this.done = { ok: true, msg: 'There is no instruction to run.' }
  }
  var MP = Machine.prototype
  MP.getReg = function (a) {
    var v = this.regs[a.r]
    return a.hi ? (v >> 8n) & 0xffn : trunc(v, a.size)
  }
  MP.setReg = function (a, v) {
    var old = this.regs[a.r]
    if (a.size === 64) this.regs[a.r] = trunc(v, 64)
    else if (a.size === 32) this.regs[a.r] = trunc(v, 32)
    else if (a.hi) this.regs[a.r] = (old & (M64 ^ 0xff00n)) | (trunc(v, 8) << 8n)
    else this.regs[a.r] = (old & (M64 ^ mask(a.size))) | trunc(v, a.size)
  }
  MP.mapped = function (addr, n) {
    for (var i = 0; i < this.regions.length; i++) {
      var r = this.regions[i]
      if (addr >= r.lo && addr + n <= r.hi) return r
    }
    return null
  }
  MP.check = function (addr, n, write) {
    if (addr > Number.MAX_SAFE_INTEGER || !this.mapped(addr, n)) throw Fault('Segmentation fault: ' + (write ? 'write of ' : 'read of ') + n + ' byte' + (n > 1 ? 's' : '') + ' at ' + hex(BigInt(addr)) + ', which is not mapped memory.')
  }
  MP.readRaw = function (addr, n) {
    var v = 0n
    for (var i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(this.mem.get(addr + i) || 0)
    return v
  }
  MP.writeRaw = function (addr, n, v) {
    for (var i = 0; i < n; i++) {
      var a = addr + i
      if (this.log) this.log.mem.push([a, this.mem.has(a) ? this.mem.get(a) : undefined, this.wsize.has(a) ? this.wsize.get(a) : undefined])
      this.mem.set(a, Number((v >> BigInt(8 * i)) & 0xffn))
      this.wsize.set(a, n * 16 + i) // size and offset within that write
    }
  }
  MP.read = function (addr, n) {
    addr = Number(trunc(addr, 64))
    this.check(addr, n, false)
    if (this.log) this.log.acc.push({ addr: addr, n: n, w: false })
    return this.readRaw(addr, n)
  }
  MP.write = function (addr, n, v) {
    addr = Number(trunc(addr, 64))
    this.check(addr, n, true)
    if (this.log) this.log.acc.push({ addr: addr, n: n, w: true })
    this.writeRaw(addr, n, v)
  }
  MP.ea = function (o, ins) {
    var a = o.disp
    // sym(%rip) is the symbol's address (the assembler works out the offset); 0x2f(%rip) is relative
    if (o.rip && o.ripRel) a += BigInt(ins.addr + 4)
    if (o.base) a += this.getReg(o.base)
    if (o.index) a += this.getReg(o.index) * BigInt(o.scale)
    return trunc(a, 64)
  }
  MP.get = function (o, n, ins) {
    if (o.t === 'imm') return trunc(o.v, n)
    if (o.t === 'reg') return this.getReg(o.reg)
    return this.read(this.ea(o, ins), n / 8)
  }
  MP.set = function (o, n, v, ins) {
    if (o.t === 'reg') this.setReg(o.reg, v)
    else this.write(this.ea(o, ins), n / 8, trunc(v, n))
  }
  MP.zs = function (r, n) {
    this.F.ZF = trunc(r, n) === 0n
    this.F.SF = msb(r, n)
    this.F.PF = parity(r)
  }
  MP.push = function (v) {
    var sp = trunc(this.regs[7] - 8n, 64)
    this.write(sp, 8, v)
    this.regs[7] = sp
  }
  MP.pop = function () {
    var v = this.read(this.regs[7], 8)
    this.regs[7] = trunc(this.regs[7] + 8n, 64)
    return v
  }
  MP.indexOf = function (addr, what) {
    var a = Number(trunc(addr, 64))
    if (a === CALLER && this.returns) return -1
    var i = (a - CODE) / 4
    if (Number.isInteger(i) && i >= 0 && i <= this.prog.instrs.length) return i
    throw Fault(what + ' to ' + hex(BigInt(a)) + ', which is not an instruction' + (what === 'ret' ? ': the return address on the stack was overwritten.' : '.'))
  }
  MP.target = function (o, ins) {
    if (!o.indirect) return o.target
    var v = o.t === 'reg' ? this.getReg(o.reg) : o.t === 'imm' ? o.v : this.read(this.ea(o, ins), 8)
    return this.indexOf(v, ins.op === 'call' ? 'call' : 'jump')
  }
  /** Runs one instruction. Returns the record of what changed (for Back and for the explanation). */
  MP.step = function () {
    if (this.done) return null
    var ins = this.prog.instrs[this.ip]
    var rec = { ip: this.ip, regs: this.regs.slice(), F: Object.assign({}, this.F), out: this.out.length, mem: [], acc: [], done: null, note: null }
    this.log = rec
    try {
      this.exec(ins, rec)
    } catch (e) {
      if (!e.fault) e = Fault(String(e && e.message ? e.message : e))
      this.done = { ok: false, msg: e.message }
      rec.done = this.done
    }
    this.log = null
    this.steps++
    this.history.push(rec)
    if (!this.done && this.ip >= this.prog.instrs.length) this.done = { ok: true, msg: 'Ran past the last instruction.' }
    if (this.done && !rec.done) rec.done = this.done
    return rec
  }
  MP.back = function () {
    var rec = this.history.pop()
    if (!rec) return false
    for (var i = rec.mem.length - 1; i >= 0; i--) {
      var m = rec.mem[i]
      if (m[1] === undefined) this.mem.delete(m[0])
      else this.mem.set(m[0], m[1])
      if (m[2] === undefined) this.wsize.delete(m[0])
      else this.wsize.set(m[0], m[2])
    }
    this.regs = rec.regs
    this.F = rec.F
    this.out = this.out.slice(0, rec.out)
    this.ip = rec.ip
    this.done = null
    this.steps--
    return true
  }
  MP.exec = function (ins, rec) {
    var o = ins.ops
    var n = ins.size
    var F = this.F
    var next = this.ip + 1
    var a, b, r, full, sa, sb
    switch (ins.op) {
      case 'mov':
        this.set(o[1], n, this.get(o[0], n, ins), ins)
        break
      case 'movz':
        this.set(o[1], n, this.get(o[0], ins.srcSize, ins), ins)
        break
      case 'movs':
        this.set(o[1], n, trunc(signed(this.get(o[0], ins.srcSize, ins), ins.srcSize), n), ins)
        break
      case 'lea':
        this.set(o[1], n, this.ea(o[0], ins), ins)
        break
      case 'add':
      case 'adc':
        a = this.get(o[1], n, ins)
        b = this.get(o[0], n, ins)
        full = a + b + (ins.op === 'adc' && F.CF ? 1n : 0n)
        r = trunc(full, n)
        F.CF = full > mask(n)
        F.OF = msb(a, n) === msb(b, n) && msb(r, n) !== msb(a, n)
        this.zs(r, n)
        this.set(o[1], n, r, ins)
        rec.flags = true
        break
      case 'sub':
      case 'sbb':
      case 'cmp':
        a = this.get(o[1], n, ins)
        b = this.get(o[0], n, ins)
        var bb = b + (ins.op === 'sbb' && F.CF ? 1n : 0n)
        r = trunc(a - bb, n)
        F.CF = a < bb
        F.OF = msb(a, n) !== msb(b, n) && msb(r, n) !== msb(a, n)
        this.zs(r, n)
        if (ins.op !== 'cmp') this.set(o[1], n, r, ins)
        else rec.cmp = { a: a, b: b, n: n }
        rec.flags = true
        break
      case 'and':
      case 'or':
      case 'xor':
      case 'test':
        a = this.get(o[1], n, ins)
        b = this.get(o[0], n, ins)
        r = ins.op === 'or' ? a | b : ins.op === 'xor' ? a ^ b : a & b
        F.CF = false
        F.OF = false
        this.zs(r, n)
        if (ins.op !== 'test') this.set(o[1], n, r, ins)
        else rec.cmp = { test: true, a: a, b: b, n: n }
        rec.flags = true
        break
      case 'inc':
      case 'dec':
        a = this.get(o[0], n, ins)
        r = trunc(ins.op === 'inc' ? a + 1n : a - 1n, n)
        F.OF = ins.op === 'inc' ? r === 1n << BigInt(n - 1) : a === 1n << BigInt(n - 1)
        this.zs(r, n)
        this.set(o[0], n, r, ins)
        rec.flags = true
        break
      case 'neg':
        a = this.get(o[0], n, ins)
        r = trunc(-a, n)
        F.CF = a !== 0n
        F.OF = a === 1n << BigInt(n - 1)
        this.zs(r, n)
        this.set(o[0], n, r, ins)
        rec.flags = true
        break
      case 'not':
        this.set(o[0], n, trunc(~this.get(o[0], n, ins), n), ins)
        break
      case 'shl':
      case 'shr':
      case 'sar':
      case 'rol':
      case 'ror':
        var dst = o[o.length - 1]
        var c = o.length === 1 ? 1 : Number(trunc(this.get(o[0], 8, ins), 8)) & (n === 64 ? 63 : 31)
        a = this.get(dst, n, ins)
        if (c === 0) break
        var C = BigInt(c)
        if (ins.op === 'shl') {
          r = trunc(a << C, n)
          F.CF = c <= n ? ((a >> BigInt(n - c)) & 1n) === 1n : false
          F.OF = msb(r, n) !== F.CF
        } else if (ins.op === 'shr') {
          r = a >> C
          F.CF = ((a >> BigInt(c - 1)) & 1n) === 1n
          F.OF = msb(a, n)
        } else if (ins.op === 'sar') {
          sa = signed(a, n)
          r = trunc(sa >> C, n)
          F.CF = ((sa >> BigInt(c - 1)) & 1n) === 1n
          F.OF = false
        } else {
          var k = BigInt(c % n)
          r = ins.op === 'rol' ? trunc((a << k) | (a >> (BigInt(n) - k)), n) : trunc((a >> k) | (a << (BigInt(n) - k)), n)
          F.CF = ins.op === 'rol' ? (r & 1n) === 1n : msb(r, n)
          this.set(dst, n, r, ins)
          rec.flags = true
          break
        }
        this.zs(r, n)
        this.set(dst, n, r, ins)
        rec.flags = true
        break
      case 'imul':
      case 'mul':
        if (o.length === 1) {
          a = this.getReg(ALIAS[{ 8: 'al', 16: 'ax', 32: 'eax', 64: 'rax' }[n]])
          b = this.get(o[0], n, ins)
          full = ins.op === 'imul' ? signed(a, n) * signed(b, n) : a * b
          var lo = trunc(full, n)
          var hi = trunc(full >> BigInt(n), n)
          if (n === 8) this.setReg(ALIAS.ax, trunc(full, 16))
          else {
            this.setReg(ALIAS[{ 16: 'ax', 32: 'eax', 64: 'rax' }[n]], lo)
            this.setReg(ALIAS[{ 16: 'dx', 32: 'edx', 64: 'rdx' }[n]], hi)
          }
          F.CF = F.OF = ins.op === 'imul' ? signed(lo, n) !== full : hi !== 0n
        } else {
          if (ins.op === 'mul') throw Fault('mul takes one operand')
          var src = o.length === 3 ? o[1] : o[0]
          var imm = o.length === 3 ? o[0] : o[1]
          a = this.get(src, n, ins)
          b = this.get(imm, n, ins)
          full = signed(a, n) * signed(b, n)
          r = trunc(full, n)
          F.CF = F.OF = signed(r, n) !== full
          this.zs(r, n)
          this.set(o[o.length - 1], n, r, ins)
        }
        rec.flags = true
        break
      case 'idiv':
      case 'div':
        b = this.get(o[0], n, ins)
        var dividend
        if (n === 8) dividend = this.getReg(ALIAS.ax)
        else dividend = (this.getReg(ALIAS[{ 16: 'dx', 32: 'edx', 64: 'rdx' }[n]]) << BigInt(n)) | this.getReg(ALIAS[{ 16: 'ax', 32: 'eax', 64: 'rax' }[n]])
        if (b === 0n) throw Fault('Floating point exception (divide error): division by zero.')
        var q, rm
        if (ins.op === 'idiv') {
          sa = signed(dividend, 2 * n)
          sb = signed(b, n)
          q = sa / sb
          rm = sa % sb
          if (q > (1n << BigInt(n - 1)) - 1n || q < -(1n << BigInt(n - 1))) throw Fault('Floating point exception (divide error): the quotient does not fit in ' + n + ' bits. Did you forget cqto/cltd before idiv?')
        } else {
          q = dividend / b
          rm = dividend % b
          if (q > mask(n)) throw Fault('Floating point exception (divide error): the quotient does not fit in ' + n + ' bits. Is %rdx zero before div?')
        }
        if (n === 8) this.setReg(ALIAS.ax, (trunc(rm, 8) << 8n) | trunc(q, 8))
        else {
          this.setReg(ALIAS[{ 16: 'ax', 32: 'eax', 64: 'rax' }[n]], trunc(q, n))
          this.setReg(ALIAS[{ 16: 'dx', 32: 'edx', 64: 'rdx' }[n]], trunc(rm, n))
        }
        break
      case 'cltq':
        this.regs[0] = trunc(signed(this.regs[0], 32), 64)
        break
      case 'cwtl':
        this.setReg(ALIAS.eax, trunc(signed(this.regs[0], 16), 32))
        break
      case 'cqto':
        this.regs[3] = msb(this.regs[0], 64) ? M64 : 0n
        break
      case 'cltd':
        this.setReg(ALIAS.edx, msb(this.regs[0], 32) ? mask(32) : 0n)
        break
      case 'xchg':
        a = this.get(o[0], n, ins)
        b = this.get(o[1], n, ins)
        this.set(o[0], n, b, ins)
        this.set(o[1], n, a, ins)
        break
      case 'push':
        this.push(trunc(o[0].t === 'imm' ? o[0].v : this.get(o[0], 64, ins), 64))
        break
      case 'pop':
        this.set(o[0], 64, this.pop(), ins)
        break
      case 'leave':
        this.regs[7] = this.regs[6]
        this.regs[6] = this.pop()
        break
      case 'call':
        var t = this.target(o[0], ins)
        this.push(BigInt(ins.addr + 4))
        next = t
        rec.jump = { taken: true, to: t, call: true }
        break
      case 'ret':
        var ra = this.pop()
        var to = this.indexOf(ra, 'ret')
        if (to === -1) {
          this.done = { ok: true, ret: true, msg: 'Returned to the caller.' }
          next = this.ip
        } else next = to
        rec.jump = { taken: true, to: to, ret: true }
        break
      case 'jmp':
        next = this.target(o[0], ins)
        rec.jump = { taken: true, to: next }
        break
      case 'jcc':
        var take = CC[ins.cc][0](F)
        if (take) next = o[0].target
        rec.jump = { taken: take, to: o[0].target, cc: ins.cc }
        break
      case 'cmov':
        var mv = CC[ins.cc][0](F)
        if (mv) this.set(o[1], n, this.get(o[0], n, ins), ins)
        else if (n === 32) this.setReg(o[1].reg, this.getReg(o[1].reg))
        rec.move = { taken: mv, cc: ins.cc }
        break
      case 'setcc':
        this.set(o[0], 8, CC[ins.cc][0](F) ? 1n : 0n, ins)
        rec.move = { taken: CC[ins.cc][0](F), cc: ins.cc }
        break
      case 'nop':
        break
      case 'hlt':
        this.done = { ok: true, msg: 'hlt: the program stopped.' }
        next = this.ip
        break
      case 'syscall':
        var nr = Number(this.regs[0])
        if (nr === 1) {
          var fd = Number(this.regs[5])
          var cnt = Number(trunc(this.regs[3], 32))
          var buf = this.regs[4]
          var txt = ''
          for (var i = 0; i < Math.min(cnt, 4096); i++) txt += String.fromCharCode(Number(this.read(buf + BigInt(i), 1)))
          if (fd === 1 || fd === 2) this.out += txt
          this.regs[0] = BigInt(cnt)
        } else if (nr === 60 || nr === 231) {
          this.done = { ok: true, exit: Number(signed(this.regs[5], 32)), msg: 'exit(' + Number(signed(this.regs[5], 32)) + '): the program ended.' }
          next = this.ip
        } else throw Fault('syscall ' + nr + ' is not simulated here (only write = 1 and exit = 60).')
        break
      default:
        throw Fault('cannot run ' + ins.mn)
    }
    this.ip = next
  }
  MP.callDepth = function () {
    return this.history.reduce(function (d, r) {
      return d + (r.jump && r.jump.call ? 1 : r.jump && r.jump.ret ? -1 : 0)
    }, 0)
  }

  // ---------------------------------------------------------------- cache
  function Cache(cfg) {
    cfg = cfg || {}
    this.S = Math.max(1, Math.floor(Number(cfg.sets || cfg.S || 4)))
    this.E = Math.max(1, Math.floor(Number(cfg.ways || cfg.E || cfg.assoc || 1)))
    this.B = Math.max(1, Math.floor(Number(cfg.block || cfg.B || cfg.blockSize || 16)))
    this.reset()
  }
  Cache.prototype.reset = function () {
    this.sets = []
    for (var i = 0; i < this.S; i++) this.sets.push([])
    this.fa = [] // a fully associative cache of the same size: tells conflict from capacity misses
    this.seen = new Set()
    this.hits = 0
    this.misses = 0
    this.clock = 0
  }
  Cache.prototype.access = function (addr) {
    var blk = Math.floor(addr / this.B)
    var set = blk % this.S
    var tag = Math.floor(blk / this.S)
    var lines = this.sets[set]
    this.clock++
    var line = null
    for (var i = 0; i < lines.length; i++) if (lines[i].tag === tag) line = lines[i]
    var hit = !!line
    var evicted = null
    if (hit) line.used = this.clock
    else {
      if (lines.length >= this.E) {
        var lru = 0
        for (var j = 1; j < lines.length; j++) if (lines[j].used < lines[lru].used) lru = j
        evicted = lines[lru]
        lines.splice(lru, 1)
      }
      lines.push({ tag: tag, blk: blk, used: this.clock, since: this.clock })
    }
    var faHit = this.fa.indexOf(blk) >= 0
    if (faHit) this.fa.splice(this.fa.indexOf(blk), 1)
    this.fa.push(blk)
    if (this.fa.length > this.S * this.E) this.fa.shift()
    var kind = hit ? 'hit' : !this.seen.has(blk) ? 'cold' : faHit ? 'conflict' : 'capacity'
    this.seen.add(blk)
    if (hit) this.hits++
    else this.misses++
    return { addr: addr, blk: blk, set: set, tag: tag, offset: addr % this.B, hit: hit, kind: kind, evicted: evicted }
  }
  Cache.prototype.holds = function (addr) {
    var blk = Math.floor(addr / this.B)
    return this.sets[blk % this.S].some(function (l) {
      return l.blk === blk
    })
  }
  function log2(x) {
    var l = Math.log2(x)
    return Number.isInteger(l) ? l : null
  }

  // ---------------------------------------------------------------- shared UI bits
  function el(tag, cls, parentEl, text) {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined) n.textContent = text
    if (parentEl) parentEl.appendChild(n)
    return n
  }
  function btn(parentEl, label, onClick, cls) {
    var b = el('button', 'k-btn' + (cls ? ' ' + cls : ''), parentEl, label)
    b.type = 'button'
    b.addEventListener('click', onClick)
    return b
  }
  var lastH = 0
  function sendSize() {
    var h = Math.ceil(document.documentElement.getBoundingClientRect().height)
    if (Math.abs(h - lastH) > 1) {
      lastH = h
      try {
        // wide: the stepper and cache tables want more room than a text column; the app widens the frame
        parent.postMessage({ type: 'widget-size', height: h, wide: true }, '*')
      } catch (e) {
        /* detached */
      }
    }
  }
  // the app may widen the frame after the first draw; the layout reflows, so report the new height.
  // Only for a mounted stepper or cache: this file runs in every widget frame, and an unguarded report
  // here marked every widget (a row of cells, a plot) as wide and stretched its card to 1220px.
  window.addEventListener('resize', function () {
    if (!mounted) return
    lastH = 0
    sendSize()
  })
  var mounted = false
  function mount() {
    if (mounted) throw new Error('one K.asm or K.cache per widget, and not together with K.demo')
    mounted = true
    var root = document.getElementById('k-root') || el('div', null, document.body)
    return root
  }
  function keys(onStep, onBack) {
    document.addEventListener('keydown', function (e) {
      if (e.target && /^(TEXTAREA|INPUT)$/.test(e.target.tagName)) return
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault()
        onStep()
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault()
        onBack()
      }
    })
  }
  function sdec(v, n) {
    return signed(v, n || 64).toString().replace('-', '−')
  }

  // ---------------------------------------------------------------- K.asm: the step-through card
  function asm(opts) {
    if (typeof opts === 'string') opts = { code: opts }
    opts = Object.assign({}, opts || {})
    var src = String(opts.code !== undefined ? opts.code : opts.source !== undefined ? opts.source : opts.asm !== undefined ? opts.asm : '')
    src = src.replace(/^\n+/, '').replace(/\s+$/, '')
    var root = mount()
    var prog, m
    function build(code) {
      var p = assemble(code, opts)
      var mm = new Machine(p, opts)
      return [p, mm]
    }
    try {
      var b0 = build(src)
      prog = b0[0]
      m = b0[1]
    } catch (e) {
      K._report(e, 'asm')
      return
    }
    var cache = opts.cache ? new Cache(opts.cache) : null
    var breaks = new Set()
    ;(Array.isArray(opts.breakpoints || opts.breaks) ? opts.breakpoints || opts.breaks : []).forEach(function (b) {
      var s = prog.syms[b]
      if (s && s.code !== undefined) breaks.add(s.code)
      else if (typeof b === 'number' && prog.instrs[b - 1]) breaks.add(b - 1)
    })
    var predict = !!opts.predict
    var hidden = false
    var editing = false
    var limit = Number(opts.maxSteps) > 0 ? Number(opts.maxSteps) : 20000
    var userShow = Array.isArray(opts.show) ? opts.show : null

    var wrap = el('div', 'a-wrap', root)
    var left = el('div', 'a-col a-left', wrap)
    var right = el('div', 'a-col a-right', wrap)
    var cPane = null
    if (opts.c || opts.C) {
      cPane = el('div', 'a-block', left)
      el('div', 'k-view-title', cPane, opts.cTitle || 'C')
      el('pre', 'a-c', cPane, String(opts.c || opts.C).replace(/^\n+/, '').replace(/\s+$/, ''))
    }
    var codeBox = el('div', 'a-block', left)
    el('div', 'k-view-title', codeBox, opts.title || 'Assembly')
    var listing = el('div', 'a-listing', codeBox)
    var editor = el('div', 'a-editor', codeBox)
    editor.style.display = 'none'
    var ta = el('textarea', 'a-textarea', editor)
    ta.spellcheck = false
    var edErr = el('div', 'a-ed-err', editor)
    var regBox = el('div', 'a-block', right)
    var flagBox = el('div', 'a-block', right)
    var stackBox = el('div', 'a-block', right)
    var memBox = el('div', 'a-block', right)
    var cacheBox = el('div', 'a-block', right)
    var controls = el('div', 'k-controls a-controls', root)
    var readout = el('div', 'a-explain', root)
    var outBox = el('pre', 'a-out', root)

    function regsShown() {
      if (userShow) {
        return userShow
          .map(function (n) {
            var a = ALIAS[String(n).replace(/^%/, '').toLowerCase()]
            return a ? a.r : -1
          })
          .filter(function (r, i, arr) {
            return r >= 0 && arr.indexOf(r) === i
          })
      }
      var used = {}
      prog.instrs.forEach(function (ins) {
        ins.ops.forEach(function (o) {
          if (o.reg) used[o.reg.r] = true
          if (o.base) used[o.base.r] = true
          if (o.index) used[o.index.r] = true
        })
        if (/^(push|pop|call|ret|leave)$/.test(ins.op)) used[7] = true
        if (ins.op === 'leave') used[6] = true
        if (ins.op === 'ret' || /^(cltq|cqto|cltd|cwtl|syscall)$/.test(ins.op) || ((ins.op === 'idiv' || ins.op === 'div' || ins.op === 'mul' || ins.op === 'imul') && ins.ops.length === 1)) used[0] = true
        if (/^(cqto|cltd)$/.test(ins.op) || ((ins.op === 'idiv' || ins.op === 'div' || ins.op === 'mul' || ins.op === 'imul') && ins.ops.length === 1)) used[3] = true
      })
      Object.keys(opts.regs || {}).forEach(function (k) {
        var a = ALIAS[k.replace(/^%/, '').toLowerCase()]
        if (a) used[a.r] = true
      })
      return REGS.map(function (_, i) {
        return i
      }).filter(function (i) {
        return used[i]
      })
    }
    var shown = regsShown()

    function blockFor(addr) {
      for (var i = 0; i < prog.blocks.length; i++) {
        var b = prog.blocks[i]
        if (addr >= b.addr && addr < b.addr + b.bytes) return b
      }
      return null
    }
    /** A name for an address: arr[2], msg+3, -8(%rbp), rsp+16. */
    function addrName(addr) {
      var b = blockFor(addr)
      if (b) {
        var off = addr - b.addr
        if (b.elem > 1 || b.bytes > 1) return off % b.elem === 0 ? b.name + '[' + off / b.elem + ']' : b.name + '+' + off
        return b.name
      }
      if (addr >= STACK_TOP - STACK_SIZE && addr < STACK_TOP + 0x100) {
        var rbp = Number(m.regs[6])
        if (rbp >= STACK_TOP - STACK_SIZE && rbp <= STACK_TOP + 0x100 && rbp !== 0) {
          var d = addr - rbp
          return (d === 0 ? '' : String(d).replace('-', '−')) + '(%rbp)'
        }
        var s = addr - Number(m.regs[7])
        return s === 0 ? '(%rsp)' : s + '(%rsp)'
      }
      return hex(BigInt(addr))
    }
    function lineOf(index) {
      if (index < 0) return 'the caller'
      var ins = prog.instrs[index]
      if (!ins) return 'the end'
      var lab = Object.keys(prog.syms).filter(function (k) {
        return prog.syms[k].code === index
      })[0]
      return lab ? lab + ' (line ' + (ins.line + 1) + ')' : 'line ' + (ins.line + 1)
    }
    /** What a 64-bit value is, beyond its digits: a pointer into a block, the stack, the code. */
    function meaning(v) {
      var a = Number(v)
      if (v === BigInt(CALLER) && m.returns) return 'return to caller'
      if (a >= CODE && a <= CODE + 4 * prog.instrs.length && (a - CODE) % 4 === 0) return '→ ' + lineOf((a - CODE) / 4)
      var b = blockFor(a)
      if (b && v > 0xffffn) return '&' + addrName(a)
      if (a >= STACK_TOP - STACK_SIZE && a < STACK_TOP + 0x100) return 'stack address'
      return null
    }

    var prevRegs = null
    var prevF = null
    var lastRec = null
    function changedMem(rec) {
      var s = new Set()
      if (rec) rec.mem.forEach(function (x) {
        s.add(x[0])
      })
      return s
    }

    function renderListing() {
      listing.innerHTML = ''
      var curLine = (!m.done || !m.done.ok) && prog.instrs[m.ip] ? prog.instrs[m.ip].line : -1
      // while the learner predicts, where execution goes next (a jump taken or not) stays hidden too
      if (hidden && lastRec) curLine = prog.instrs[lastRec.ip].line
      var lastLine = lastRec && prog.instrs[lastRec.ip] && !hidden ? prog.instrs[lastRec.ip].line : -1
      var visits = {}
      m.history.forEach(function (r) {
        visits[r.ip] = (visits[r.ip] || 0) + 1
      })
      var byLine = {}
      prog.instrs.forEach(function (ins) {
        byLine[ins.line] = ins
      })
      prog.lines.forEach(function (raw, ln) {
        var trimmed = raw.trim()
        if (/^\.(cfi_\w+|file|ident|type|size|globl|global|p2align|align|loc|LFB\d*|LFE\d*)\b/.test(trimmed)) return
        if (/^\.section\s+\.note/.test(trimmed)) return
        if (!trimmed && (ln === 0 || ln === prog.lines.length - 1)) return
        var ins = byLine[ln]
        var row = el('div', 'a-line', listing)
        if (ins) row.classList.add('ins')
        if (ln === curLine) row.classList.add(m.done && !m.done.ok ? 'fault' : 'cur')
        else if (ln === lastLine) row.classList.add('prev')
        var gut = el('span', 'a-gut', row)
        if (ins) {
          if (breaks.has(ins.index)) gut.classList.add('bp')
          gut.title = 'breakpoint'
          gut.addEventListener('click', function () {
            if (breaks.has(ins.index)) breaks.delete(ins.index)
            else breaks.add(ins.index)
            render()
          })
        }
        el('span', 'a-ln', gut, String(ln + 1))
        el('span', 'a-mark', row, ln === curLine ? '▸' : '')
        var parts = stripComment(raw.replace(/\t/g, '    '))
        var code = el('span', 'a-code', row)
        var lm = /^(\s*)([A-Za-z_.$][\w.$]*:)(.*)$/.exec(parts[0])
        if (lm) {
          code.appendChild(document.createTextNode(lm[1]))
          el('span', 'a-label', code, lm[2])
          code.appendChild(document.createTextNode(lm[3]))
        } else code.textContent = parts[0]
        if (parts[1]) el('span', 'a-comment', row, parts[1])
        if (ins && visits[ins.index] > 1) {
          var vis = el('span', 'a-visits', row, '×' + visits[ins.index])
          vis.title = 'run ' + visits[ins.index] + ' times so far'
        }
      })
    }

    function cell(row, text, cls) {
      return el('span', cls, row, text)
    }
    function renderRegs() {
      regBox.innerHTML = ''
      el('div', 'k-view-title', regBox, 'Registers')
      var t = el('div', 'a-regs', regBox)
      shown.forEach(function (r) {
        var v = m.regs[r]
        var ch = prevRegs && prevRegs[r] !== v
        var row = el('div', 'a-reg' + (ch ? ' ch' : ''), t)
        cell(row, '%' + REGS[r], 'a-rname')
        if (ch && hidden) {
          cell(row, '?', 'a-rval a-q')
          cell(row, '', 'a-rdec')
          return
        }
        cell(row, hex(v), 'a-rval')
        var mean = meaning(v)
        cell(row, mean || (v > 9n && v !== M64 && signed(v, 64) > -1000000000000n ? sdec(v) : v === M64 ? '−1' : ''), 'a-rdec')
      })
      var cur = prog.instrs[m.ip]
      var rip = el('div', 'a-reg a-rip', t)
      cell(rip, '%rip', 'a-rname')
      if (hidden) {
        cell(rip, '?', 'a-rval a-q')
        cell(rip, 'where next?', 'a-rdec')
        return
      }
      cell(rip, m.done && m.done.ret ? hex(BigInt(CALLER)) : hex(BigInt(cur ? cur.addr : CODE + 4 * m.ip)), 'a-rval')
      cell(rip, m.done && m.done.ret ? 'the caller' : cur ? lineOf(m.ip) : '', 'a-rdec')
    }
    function renderFlags() {
      flagBox.innerHTML = ''
      el('div', 'k-view-title', flagBox, 'Condition codes')
      var row = el('div', 'a-flags', flagBox)
      ;[
        ['ZF', 'zero'],
        ['SF', 'sign'],
        ['CF', 'carry'],
        ['OF', 'overflow']
      ].forEach(function (f) {
        var on = m.F[f[0]]
        var ch = prevF && prevF[f[0]] !== on
        // predicting: every flag the instruction sets is a question, not only the ones that changed
        var ask = hidden && lastRec && (lastRec.flags || ch)
        var c = el('span', 'a-flag' + (on && !ask ? ' on' : '') + (ch && !hidden ? ' ch' : '') + (ask ? ' ch' : ''), row)
        el('b', null, c, f[0])
        el('span', null, c, ask ? '?' : on ? '1' : '0')
        c.title = f[1] + ' flag'
      })
    }
    function renderStack() {
      stackBox.innerHTML = ''
      var rsp = Number(m.regs[7])
      var rbp = Number(m.regs[6])
      var top = m.entryRsp + (Array.isArray(opts.stack) ? 8 * opts.stack.length : 0)
      var low = rsp
      m.mem.forEach(function (_, a) {
        if (a >= STACK_TOP - STACK_SIZE && a < low) low = a
      })
      var inStack = function (a) {
        return a >= STACK_TOP - STACK_SIZE && a <= STACK_TOP + 0x100
      }
      if (!inStack(rsp)) {
        stackBox.style.display = 'none'
        return
      }
      var uses = prog.instrs.some(function (ins) {
        return /^(push|pop|call|ret|leave)$/.test(ins.op) || ins.ops.some(function (o) { return (o.base && (o.base.r === 7 || o.base.r === 6)) || (o.reg && o.reg.r === 7) })
      })
      if (!uses && opts.showStack !== true) {
        stackBox.style.display = 'none'
        return
      }
      stackBox.style.display = ''
      el('div', 'k-view-title', stackBox, 'Stack')
      var hint = el('div', 'a-hint', stackBox, 'higher addresses on top; it grows down')
      void hint
      var slotTop = Math.floor(top / 8) * 8
      var slotLow = Math.floor(low / 8) * 8
      var rows = []
      for (var a = slotTop; a >= slotLow; a -= 8) rows.push(a)
      var more = 0
      if (rows.length > 18) {
        // keep the frame around rsp in view
        var keepFrom = rows.length - 18
        more = keepFrom
        rows = rows.slice(keepFrom)
      }
      var t = el('div', 'a-stack', stackBox)
      if (more) el('div', 'a-more', t, '… ' + more + ' more slot' + (more > 1 ? 's' : '') + ' above')
      var chMem = changedMem(lastRec)
      rows.forEach(function (a) {
        var row = el('div', 'a-slot' + (a < rsp ? ' below' : ''), t)
        var marks = el('span', 'a-ptrs', row)
        if (a === rsp) el('span', 'a-ptr rsp', marks, 'rsp ▸')
        if (a === rbp && rbp) el('span', 'a-ptr rbp', marks, 'rbp ▸')
        if (rsp > a && rsp < a + 8) el('span', 'a-ptr rsp', marks, 'rsp ↗')
        var off = inStack(rbp) && rbp ? a - rbp : null
        el('span', 'a-saddr', row, (off !== null ? (off === 0 ? '(%rbp)' : String(off).replace('-', '−') + '(%rbp)') : hex(BigInt(a))))
        row.title = hex(BigInt(a))
        var any = false
        var ch = false
        var split = false
        for (var i = 0; i < 8; i++) {
          if (m.mem.has(a + i)) any = true
          if (chMem.has(a + i)) ch = true
          var ws = m.wsize.get(a + i)
          if (ws !== undefined && ws >> 4 < 8) split = true
        }
        if (ch) row.classList.add('ch')
        var val = el('span', 'a-sval', row)
        if (!any) {
          val.textContent = '—'
          val.classList.add('empty')
          return
        }
        if (ch && hidden) {
          val.textContent = '?'
          return
        }
        if (split) {
          // ints and smaller in this slot: show the two 4-byte halves, high half first
          var hiV = m.readRaw(a + 4, 4)
          var loV = m.readRaw(a, 4)
          el('span', 'a-half', val, (hasAny(a + 4, 4) ? sdec(hiV, 32) : '—'))
          el('span', 'a-half', val, (hasAny(a, 4) ? sdec(loV, 32) : '—'))
          return
        }
        var v = m.readRaw(a, 8)
        val.textContent = hex(v)
        var mean = meaning(v)
        if (mean && mean.charAt(0) === '→') mean = 'return addr ' + mean
        if (mean) el('span', 'a-mean', row, mean)
        else if (v < 1000000n || signed(v, 64) < 0n) el('span', 'a-mean', row, sdec(v))
      })
      function hasAny(a, n) {
        for (var i = 0; i < n; i++) if (m.mem.has(a + i)) return true
        return false
      }
    }
    function renderMem() {
      memBox.innerHTML = ''
      var blocks = prog.blocks.filter(function (b) {
        return opts.watch === undefined || opts.watch === true || (Array.isArray(opts.watch) && opts.watch.indexOf(b.name) >= 0)
      })
      memBox.style.display = blocks.length ? '' : 'none'
      if (!blocks.length) return
      var chMem = changedMem(lastRec)
      var lastAcc = lastRec ? lastRec.acc : []
      blocks.forEach(function (b) {
        var wrapB = el('div', 'k-cells-wrap', memBox)
        var count = Math.floor(b.bytes / b.elem)
        el('div', 'k-cells-title', wrapB, b.name + ' · ' + hex(BigInt(b.addr)) + (count > 1 ? ' · ' + count + ' × ' + b.elem + ' bytes' : ''))
        var row = el('div', 'k-cells', wrapB)
        var shownN = Math.min(count, 32)
        for (var k = 0; k < shownN; k++) {
          var addr = b.addr + k * b.elem
          var c = el('div', 'k-cell', row)
          var changed = false
          var read = false
          for (var j = 0; j < b.elem; j++) if (chMem.has(addr + j)) changed = true
          lastAcc.forEach(function (x) {
            if (!x.w && x.addr < addr + b.elem && x.addr + x.n > addr) read = true
          })
          if (changed) c.classList.add('a-wr')
          else if (read) c.classList.add('a-rd')
          if (cache && cache.holds(addr)) c.classList.add('a-cached')
          var v = m.readRaw(addr, b.elem)
          var txt = b.chars ? (Number(v) === 0 ? '\\0' : Number(v) === 10 ? '\\n' : Number(v) < 32 || Number(v) > 126 ? '·' : "'" + String.fromCharCode(Number(v)) + "'") : b.signed ? sdec(v, b.elem * 8) : v.toString()
          if (b.elem === 8 && !b.chars) {
            var mean = meaning(v)
            if (mean) txt = hex(v)
          }
          el('div', 'k-cell-v', c, changed && hidden ? '?' : txt)
          el('div', 'k-cell-i', c, count > 1 ? String(k) : '')
          c.title = hex(BigInt(addr))
        }
        if (count > shownN) el('div', 'a-more', row, '… ' + (count - shownN) + ' more')
      })
    }
    function renderCache() {
      cacheBox.innerHTML = ''
      if (!cache) {
        cacheBox.style.display = 'none'
        return
      }
      cacheBox.style.display = ''
      var stackToo = !!(opts.cache && opts.cache.stack)
      cache.reset()
      var last = []
      m.history.forEach(function (r, i) {
        r.acc.forEach(function (x) {
          var isStack = x.addr >= STACK_TOP - STACK_SIZE && x.addr < STACK_TOP + 0x100
          if (isStack && !stackToo) return
          var res = cache.access(x.addr)
          if (i === m.history.length - 1) last.push(res)
        })
      })
      cacheView(cacheBox, cache, last, addrName)
    }
    function explain() {
      readout.innerHTML = ''
      if (!lastRec) {
        el('div', 'a-say muted', readout, 'Step ▶ runs the highlighted instruction. ← and → also step; click a line number for a breakpoint.')
        return
      }
      var ins = prog.instrs[lastRec.ip]
      var head = el('div', 'a-say', readout)
      el('code', 'a-ins', head, ins.text)
      if (hidden) {
        el('span', 'a-q-note', head, ' What changed? Predict the values marked ?, then Reveal.')
        return
      }
      var parts = []
      REGS.forEach(function (name, r) {
        if (lastRec.regs[r] !== m.regs[r] && !(lastRec.done && !lastRec.done.ok)) parts.push('%' + name + ' ← ' + hex(m.regs[r]) + (meaning(m.regs[r]) ? ' (' + meaning(m.regs[r]) + ')' : m.regs[r] > 9n ? ' (' + sdec(m.regs[r]) + ')' : ''))
      })
      var writes = {}
      lastRec.acc.forEach(function (x) {
        if (x.w) writes[x.addr] = x
      })
      Object.keys(writes).forEach(function (k) {
        var x = writes[k]
        var v = m.readRaw(x.addr, x.n)
        parts.push(addrName(x.addr) + ' ← ' + (meaning(v) || (x.n === 8 && v > 0xffffn ? hex(v) : sdec(v, x.n * 8))))
      })
      lastRec.acc.forEach(function (x) {
        if (!x.w) parts.push('read ' + addrName(x.addr) + ' (' + x.n + ' byte' + (x.n > 1 ? 's' : '') + ')')
      })
      if (lastRec.cmp && !lastRec.cmp.test) {
        var c = lastRec.cmp
        parts.push('compares ' + sdec(c.a, c.n) + ' with ' + sdec(c.b, c.n) + ' (computes ' + sdec(c.a, c.n) + ' − ' + sdec(c.b, c.n) + ', keeps only the flags)')
      }
      if (lastRec.flags) {
        parts.push('ZF=' + +m.F.ZF + ' SF=' + +m.F.SF + ' CF=' + +m.F.CF + ' OF=' + +m.F.OF)
      }
      var j = lastRec.jump
      if (j && j.cc) parts.push((j.taken ? 'jump taken to ' + lineOf(j.to) : 'not taken, falls through') + ' because ' + (j.taken ? CC[j.cc][1] : 'not ' + CC[j.cc][1]) + ' (' + CC[j.cc][2] + ' after the cmp/test)')
      else if (j && j.call) parts.push('pushed the return address, jumps to ' + lineOf(j.to))
      else if (j && j.ret) parts.push(j.to === -1 ? 'popped the return address: back to the caller' : 'popped the return address: back to ' + lineOf(j.to))
      else if (j) parts.push('jumps to ' + lineOf(j.to))
      if (lastRec.move) parts.push((lastRec.move.taken ? 'condition holds (' : 'condition fails (') + CC[lastRec.move.cc][1] + ')')
      if (!parts.length) parts.push('nothing visible changes')
      el('span', 'a-eff', head, parts.join(' · '))
      if (m.done) {
        var d = el('div', 'a-say ' + (m.done.ok ? 'good' : 'bad'), readout)
        if (m.done.ret) d.textContent = 'Returned to the caller. %rax = ' + sdec(m.regs[0]) + (m.regs[0] > 9n ? ' (' + hex(m.regs[0]) + ')' : '') + ' after ' + m.steps + ' step' + (m.steps > 1 ? 's' : '') + '.'
        else d.textContent = m.done.msg + (m.done.ok ? ' ' + m.steps + ' steps.' : '')
      }
    }
    var stepBtn, backBtn, overBtn, runBtn, resetBtn, editBtn, counter
    function render() {
      if (!editing) renderListing()
      renderRegs()
      renderFlags()
      renderStack()
      renderCache()
      renderMem()
      explain()
      outBox.textContent = m.out
      outBox.style.display = m.out ? '' : 'none'
      stepBtn.textContent = hidden ? 'Reveal' : 'Step ▶'
      stepBtn.disabled = !hidden && !!m.done
      backBtn.disabled = !m.history.length
      if (overBtn) overBtn.disabled = !!m.done || hidden
      runBtn.disabled = !!m.done || hidden
      runBtn.textContent = breaks.size ? 'Run to breakpoint ▶▶' : 'Run ▶▶'
      counter.textContent = 'step ' + m.steps
      requestAnimationFrame(sendSize)
      sendSize()
    }
    function remember() {
      prevRegs = m.regs.slice()
      prevF = Object.assign({}, m.F)
    }
    function step() {
      if (editing) return
      if (hidden) {
        hidden = false
        render()
        return
      }
      if (m.done) return
      remember()
      lastRec = m.step()
      if (predict) hidden = true
      render()
    }
    function back() {
      if (editing || !m.history.length) return
      hidden = false
      m.back()
      lastRec = m.history[m.history.length - 1] || null
      if (lastRec) {
        prevRegs = lastRec.regs
        prevF = lastRec.F
      } else {
        prevRegs = null
        prevF = null
      }
      render()
    }
    function runUntil(stop) {
      if (editing || m.done) return
      hidden = false
      var n = 0
      var rec = null
      var before = null
      var beforeF = null
      do {
        before = m.regs.slice()
        beforeF = Object.assign({}, m.F)
        rec = m.step()
        n++
        if (m.steps >= limit) {
          m.done = { ok: false, msg: 'Stopped after ' + limit + ' steps: is there an endless loop?' }
          break
        }
      } while (!m.done && !stop() && n < limit)
      prevRegs = before
      prevF = beforeF
      lastRec = rec
      render()
    }
    function run() {
      runUntil(function () {
        return breaks.has(m.ip)
      })
    }
    function over() {
      var ins = prog.instrs[m.ip]
      if (!ins || ins.op !== 'call') return step()
      var depth = m.callDepth()
      runUntil(function () {
        return m.callDepth() === depth || breaks.has(m.ip)
      })
    }
    function reset(code) {
      try {
        var b = build(code === undefined ? src : code)
        prog = b[0]
        m = b[1]
      } catch (e) {
        return e
      }
      if (code !== undefined) {
        src = code
        breaks.clear()
      }
      shown = regsShown()
      prevRegs = null
      prevF = null
      lastRec = null
      hidden = false
      render()
      return null
    }
    resetBtn = btn(controls, '↺ Reset', function () {
      reset()
    })
    backBtn = btn(controls, '◀ Back', back)
    stepBtn = btn(controls, 'Step ▶', step, 'a-main')
    if (prog.instrs.some(function (i) { return i.op === 'call' }))
      overBtn = btn(controls, 'Step over call', over)
    runBtn = btn(controls, 'Run ▶▶', run)
    if (opts.editable !== false)
      editBtn = btn(controls, 'Edit code', function () {
        if (!editing) {
          editing = true
          ta.value = src
          ta.rows = Math.min(28, Math.max(6, src.split('\n').length + 1))
          edErr.textContent = ''
          listing.style.display = 'none'
          editor.style.display = ''
          editBtn.textContent = 'Apply and reset'
          ta.focus()
        } else {
          var err = reset(ta.value)
          if (err) {
            edErr.textContent = err.message
            sendSize()
            return
          }
          editing = false
          listing.style.display = ''
          editor.style.display = 'none'
          editBtn.textContent = 'Edit code'
          render()
        }
      })
    counter = el('span', 'a-count', controls)
    keys(step, back)
    // start further along: the tutor can open the card at a label or after n steps
    if (opts.start !== undefined) {
      var target = prog.syms[opts.start]
      if (typeof opts.start === 'number') for (var s = 0; s < opts.start && !m.done; s++) lastRec = m.step()
      else if (target && target.code !== undefined) for (var g = 0; g < limit && !m.done && m.ip !== target.code; g++) lastRec = m.step()
      lastRec = null
    }
    render()
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(sendSize)
    new ResizeObserver(sendSize).observe(document.documentElement)
  }

  /** The cache table: sets as rows, ways as columns, the last access marked hit or miss. */
  function cacheView(box, cache, last, nameOf) {
    var bBits = log2(cache.B)
    var sBits = log2(cache.S)
    el('div', 'k-view-title', box, 'Cache')
    el('div', 'a-hint', box, cache.S + ' set' + (cache.S > 1 ? 's' : '') + ' × ' + cache.E + ' way' + (cache.E > 1 ? 's' : '') + ' × ' + cache.B + '-byte blocks' + (cache.E > 1 ? ', LRU' : cache.S > 1 ? ', direct-mapped' : '') + (bBits !== null && sBits !== null ? ' · address = tag | ' + sBits + ' set bits | ' + bBits + ' offset bits' : ''))
    var t = el('div', 'a-cache', box)
    var lastSets = {}
    last.forEach(function (r) {
      lastSets[r.set] = r
    })
    for (var s = 0; s < cache.S; s++) {
      var row = el('div', 'a-cset' + (lastSets[s] ? (lastSets[s].hit ? ' hit' : ' miss') : ''), t)
      el('span', 'a-cidx', row, 'set ' + s)
      var lines = cache.sets[s].slice().sort(function (a, b) {
        return a.since - b.since
      })
      for (var w = 0; w < cache.E; w++) {
        var l = lines[w]
        var c = el('span', 'a-cline' + (l ? '' : ' empty'), row)
        if (!l) {
          c.textContent = '—'
          continue
        }
        var lo = l.blk * cache.B
        var nm = nameOf ? nameOf(lo) : hex(BigInt(lo))
        var nm2 = nameOf ? nameOf(lo + cache.B - 1) : ''
        if (nm2 && nm2 !== nm && nm2.charAt(0) !== '0') nm += ' … ' + nm2
        el('b', null, c, 'tag 0x' + l.tag.toString(16))
        el('span', null, c, nm)
        if (lastSets[s] && lastSets[s].blk === l.blk) c.classList.add('now')
      }
    }
    var tot = cache.hits + cache.misses
    var st = el('div', 'a-cstats', box)
    st.textContent = 'hits ' + cache.hits + ' · misses ' + cache.misses + (tot ? ' · miss rate ' + Math.round((100 * cache.misses) / tot) + '%' : '')
    last.forEach(function (r) {
      var d = el('div', 'a-cnow ' + (r.hit ? 'good' : 'bad'), box)
      d.textContent = (nameOf ? nameOf(r.addr) + ' at ' : '') + hex(BigInt(r.addr)) + ' → set ' + r.set + ', tag 0x' + r.tag.toString(16) + ', offset ' + r.offset + ': ' + (r.hit ? 'hit' : r.kind + ' miss' + (r.evicted ? ' (evicts tag 0x' + r.evicted.tag.toString(16) + ')' : ''))
    })
  }

  // ---------------------------------------------------------------- K.cache: a loop's accesses through a cache
  function cacheDemo(opts) {
    opts = Object.assign({}, opts || {})
    var root = mount()
    var cache = new Cache(opts)
    // arrays: { a: { dims: [4, 4], elem: 4, addr } }, row-major, placed one after another when no addr
    var arrays = []
    var next = 0
    var specA = opts.arrays || {}
    var names = Array.isArray(specA)
      ? specA.map(function (a, i) {
          return (a && (a.name || a.label)) || 'a' + i
        })
      : Object.keys(specA)
    names.forEach(function (name, i) {
      var a = Array.isArray(specA) ? specA[i] : specA[name]
      a = a || {}
      var dims = Array.isArray(a.dims) ? a.dims.map(Number) : [Number(a.dims || a.length || a.n || 8)]
      var elem = typeSize(a.type || a.elem, 4)
      var count = dims.reduce(function (p, d) {
        return p * d
      }, 1)
      var addr = a.addr !== undefined ? Number(big(a.addr)) : Math.ceil(next / cache.B) * cache.B
      next = Math.max(next, addr + count * elem)
      arrays.push({ name: name, dims: dims, elem: elem, addr: addr, count: count })
    })
    var byName = {}
    arrays.forEach(function (a) {
      byName[a.name] = a
    })
    // the access sequence: loop(touch) calls touch("a", i, j) per element (or touch(address))
    var trace = []
    var touch = function (name) {
      var idx = Array.prototype.slice.call(arguments, 1)
      var w = false
      if (idx.length && (idx[idx.length - 1] === 'w' || idx[idx.length - 1] === 'write')) {
        idx.pop()
        w = true
      }
      if (typeof name === 'number' || typeof name === 'bigint') {
        trace.push({ addr: Number(name), w: w })
        return
      }
      var a = byName[name]
      if (!a) throw new Error('touch: no array "' + name + '" (arrays: ' + Object.keys(byName).join(', ') + ')')
      if (idx.length === 1 && Array.isArray(idx[0])) idx = idx[0]
      var flat = 0
      for (var d = 0; d < a.dims.length; d++) {
        var x = Number(idx[d] || 0)
        if (x < 0 || x >= a.dims[d]) throw new Error('touch: ' + name + ' index ' + x + ' is out of bounds (size ' + a.dims[d] + ')')
        flat = flat * a.dims[d] + x
      }
      trace.push({ addr: a.addr + flat * a.elem, w: w, a: a, flat: flat })
      if (trace.length > 100000) throw new Error('touch: more than 100000 accesses')
    }
    try {
      var loop = opts.loop || opts.trace || opts.accesses
      if (typeof loop === 'function') loop(touch)
      else if (Array.isArray(loop))
        loop.forEach(function (x) {
          if (Array.isArray(x)) touch.apply(null, x)
          else touch(x)
        })
      if (!trace.length) throw new Error('K.cache needs loop(touch) that calls touch("a", i, j) for each access')
    } catch (e) {
      K._report(e, 'cache')
      return
    }
    function nameOf(addr) {
      for (var i = 0; i < arrays.length; i++) {
        var a = arrays[i]
        if (addr >= a.addr && addr < a.addr + a.count * a.elem) {
          var flat = Math.floor((addr - a.addr) / a.elem)
          var idx = []
          for (var d = a.dims.length - 1; d >= 0; d--) {
            idx.unshift(flat % a.dims[d])
            flat = Math.floor(flat / a.dims[d])
          }
          return a.name + idx.map(function (x) { return '[' + x + ']' }).join('')
        }
      }
      return hex(BigInt(addr))
    }
    var pos = 0 // accesses done
    var results = []
    var playing = false
    var wrap = el('div', 'a-cache-demo', root)
    var gridsBox = el('div', 'a-grids', wrap)
    var tableBox = el('div', 'a-block', wrap)
    var controls = el('div', 'k-controls a-controls', root)
    var readout = el('div', 'a-explain', root)
    function simulate() {
      cache.reset()
      results = []
      for (var i = 0; i < pos; i++) results.push(cache.access(trace[i].addr))
    }
    function render() {
      simulate()
      gridsBox.innerHTML = ''
      var status = {}
      results.forEach(function (r, i) {
        status[trace[i].addr] = r.hit ? 'hit' : 'miss'
      })
      var cur = pos > 0 ? trace[pos - 1] : null
      arrays.forEach(function (a) {
        var box = el('div', 'a-block', gridsBox)
        var acc = 0
        var miss = 0
        results.forEach(function (r, i) {
          if (trace[i].a === a) {
            acc++
            if (!r.hit) miss++
          }
        })
        el('div', 'k-view-title', box, a.name + (a.dims.length > 1 ? '[' + a.dims.join('][') + ']' : '[' + a.dims[0] + ']') + (acc ? ' · ' + miss + '/' + acc + ' misses' : ''))
        var cols = a.dims.length > 1 ? a.dims[a.dims.length - 1] : Math.min(a.count, 16)
        var g = el('div', 'a-grid', box)
        g.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(22px, 34px))'
        for (var k = 0; k < Math.min(a.count, 1024); k++) {
          var addr = a.addr + k * a.elem
          var c = el('div', 'a-gcell', g)
          var st = status[addr]
          if (st) c.classList.add(st)
          if (cache.holds(addr)) c.classList.add('cached')
          if (cur && cur.addr === addr) c.classList.add('now')
          // block boundaries: a thicker left edge where a new cache block starts
          if (addr % cache.B === 0 && k % cols !== 0) c.classList.add('bstart')
          c.title = nameOf(addr) + ' · ' + hex(BigInt(addr)) + ' · set ' + (Math.floor(addr / cache.B) % cache.S)
        }
      })
      el('div', 'a-legend', gridsBox, 'green: last access hit · red: last access missed · outlined: in the cache now · thick edge: a new cache block starts')
      tableBox.innerHTML = ''
      var last = results.length ? [results[results.length - 1]] : []
      cacheView(tableBox, cache, last, nameOf)
      readout.innerHTML = ''
      var say = el('div', 'a-say', readout)
      if (!pos) say.textContent = 'Step ▶ makes the next access; Play runs the loop.'
      else {
        var r = results[pos - 1]
        say.textContent = 'access ' + pos + ' of ' + trace.length + ': ' + (trace[pos - 1].w ? 'write ' : 'read ') + nameOf(r.addr) + ' → ' + (r.hit ? 'hit' : r.kind + ' miss')
        say.className = 'a-say ' + (r.hit ? 'good' : 'bad')
      }
      stepB.disabled = pos >= trace.length
      backB.disabled = pos <= 0
      playB.textContent = playing ? '❚❚ Pause' : '▶ Play'
      requestAnimationFrame(sendSize)
      sendSize()
    }
    var speed = Number(opts.speed) > 0 ? Number(opts.speed) : 8
    var timer = null
    function stop() {
      playing = false
      if (timer) clearInterval(timer)
      timer = null
    }
    btn(controls, '↺ Reset', function () {
      stop()
      pos = 0
      render()
    })
    var backB = btn(controls, '◀ Back', function () {
      stop()
      if (pos > 0) pos--
      render()
    })
    var stepB = btn(controls, 'Step ▶', function () {
      stop()
      if (pos < trace.length) pos++
      render()
    }, 'a-main')
    var playB = btn(controls, '▶ Play', function () {
      if (playing) {
        stop()
        render()
        return
      }
      if (pos >= trace.length) pos = 0
      playing = true
      timer = setInterval(function () {
        if (pos >= trace.length) {
          stop()
          render()
          return
        }
        pos++
        render()
      }, 1000 / speed)
      render()
    })
    btn(controls, 'To the end ▶▶', function () {
      stop()
      pos = trace.length
      render()
    })
    keys(
      function () {
        stop()
        if (pos < trace.length) pos++
        render()
      },
      function () {
        stop()
        if (pos > 0) pos--
        render()
      }
    )
    if (opts.start === 'end') pos = trace.length
    render()
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(sendSize)
    new ResizeObserver(sendSize).observe(document.documentElement)
  }

  K.asm = asm
  K.cache = cacheDemo
  K.x86 = { assemble: assemble, Machine: Machine, Cache: Cache, hex: hex, signed: signed }
})()
