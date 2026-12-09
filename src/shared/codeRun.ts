// Running code on the learner's computer: what the tutor and the run blocks ask for, what comes back, and the
// pure helpers (flag whitelist, ELF-to-Mach-O assembly shim, text for the tutor). The runner itself is
// src/node/codeRunner.ts (separate process, temp folder, time/memory/output limits, no network, macOS sandbox).

export const RUN_LANGUAGES = ['python', 'c', 'cpp', 'asm'] as const
export type RunLanguage = (typeof RUN_LANGUAGES)[number]

export const RUN_LANGUAGE_LABEL: Record<RunLanguage, string> = { python: 'Python', c: 'C', cpp: 'C++', asm: 'x86-64 assembly' }

/** Map what a model or a course writes ("py", "C++", "x86", "gas"…) to a runnable language, or null. */
export function runLanguage(x: unknown): RunLanguage | null {
  const s = String(x ?? '').trim().toLowerCase()
  if (!s) return null
  if (/^(py|python|python3|numpy|ipython)$/.test(s)) return 'python'
  if (/^(c|c99|c11|c17|gcc|clang)$/.test(s)) return 'c'
  if (/^(c\+\+|cpp|cxx|cc|eigen|c\+\+\d\d)$/.test(s)) return 'cpp'
  if (/^(asm|assembly|x86|x86-64|x86_64|x64|gas|att|s|nasm-att)$/.test(s)) return 'asm'
  return null
}

export interface CodeRunRequest {
  /** id the events carry; also used to stop the run */
  runId: string
  language: RunLanguage
  source: string
  /** for asm: an optional C file linked with it (a main that calls the assembly function) */
  harness?: string | null
  stdin?: string | null
  /** extra compiler flags, whitelisted (see allowedFlags) */
  flags?: string[] | null
  /** c/cpp: compile to x86-64 assembly and show it instead of running */
  emitAsm?: boolean | null
  /** wall-clock limit for the program, seconds (clamped to RUN_LIMITS) */
  timeoutSec?: number | null
  /** where to run: this computer, or Linux x86-64 (a Docker container when this computer is not that); null: decide from the code */
  target?: 'host' | 'linux' | null
}

export const RUN_LIMITS = {
  defaultTimeoutSec: 10,
  maxTimeoutSec: 30,
  compileTimeoutSec: 30,
  /** resident memory of the program */
  memoryMb: 1024,
  /** stdout + stderr the app keeps; the program is stopped beyond it */
  outputBytes: 256 * 1024,
  /** largest file the program may write in its temp folder */
  fileMb: 64,
  maxSourceChars: 60_000,
  maxStdinChars: 100_000,
  maxImages: 8,
  maxImageBytes: 3 * 1024 * 1024
}

export type CodeRunEvent =
  | { runId: string; type: 'phase'; phase: 'compiling' | 'running' }
  | { runId: string; type: 'out'; stream: 'stdout' | 'stderr' | 'compile'; text: string }
  | { runId: string; type: 'image'; dataUrl: string }

export type StopReason = 'time' | 'memory' | 'output' | 'stopped'

export interface CodeRunResult {
  runId: string
  ok: boolean
  /** how far it got */
  stage: 'unavailable' | 'compile' | 'run' | 'done'
  /** set when the toolchain is missing or the request was refused */
  error?: string | null
  exitCode: number | null
  signal: string | null
  /** why the app stopped the program */
  stopped: StopReason | null
  ms: number
  compileOutput: string
  stdout: string
  stderr: string
  images: number
  /** the output went past what the app keeps */
  truncated: boolean
  /** how the program was isolated, e.g. "macOS sandbox" or "limits only" */
  sandbox: string
  /** where it ran: this computer or a Linux container */
  where?: 'host' | 'linux-container'
}

export interface Toolchain {
  language: RunLanguage
  available: boolean
  /** e.g. "Python 3.12.4 (numpy 2.1, matplotlib 3.9)" or "Apple clang 17" */
  version: string | null
  /** why it is missing and how to get it */
  hint: string | null
}

export interface CodeEnv {
  platform: string
  arch: string
  /** how runs are isolated on this computer */
  sandbox: string
  toolchains: Toolchain[]
  /** python packages found (numpy, scipy, matplotlib, sympy) */
  pythonPackages: string[]
  eigen: boolean
  /** Linux x86-64 for code that needs it (Linux system calls, _start), through Docker when this computer is not Linux x86-64 */
  linux: LinuxEnv
}

export interface LinuxEnv {
  /** this computer is Linux x86-64 itself: no container needed */
  native: boolean
  /** the docker command was found */
  docker: boolean
  /** the Docker engine answers */
  running: boolean
  version: string | null
  /** the image Linux code runs in */
  image: string
  /** what to do when it cannot run */
  hint: string | null
}

/** The image the app builds when none is set: the course setup (Ubuntu 24.04 LTS on x86-64) with gcc and binutils. */
export const DEFAULT_LINUX_IMAGE = 'anamnesis-linux:ubuntu24.04'
export const LINUX_DOCKERFILE = `FROM --platform=linux/amd64 ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gcc g++ libc6-dev binutils make gdb coreutils && rm -rf /var/lib/apt/lists/*
`

/** Code that only runs on Linux: Linux system calls, its own _start, Linux-only headers. */
export function needsLinux(language: RunLanguage, source: string): boolean {
  const s = source.replace(/\r/g, '')
  if (language === 'asm') {
    const code = s
      .split('\n')
      .map((l) => l.replace(/#.*$/, ''))
      .join('\n')
    return /\bsyscall\b|\bint\s+\$0x80\b|(^|\s)_start\s*:|\.globa?l\s+_start\b/m.test(code)
  }
  if (language === 'c' || language === 'cpp')
    return /#\s*include\s*<(linux\/|sys\/(syscall|epoll|inotify|signalfd|eventfd|timerfd|prctl|sysinfo)\.h|asm\/|malloc\.h|features\.h)/.test(s) || /\bsyscall\s*\(\s*(SYS_|__NR_)/.test(s)
  return false
}

// ------------------------------------------------------------ flags

const FLAG_RE = /^-(O[0-3sz]?|g|std=[\w+]+|D[A-Za-z_]\w*(=[\w.+-]*)?|W[\w=-]*|w|fsanitize=[\w,-]+|fno-[\w-]+|fwrapv|march=native|m(avx2?|sse[\d.]*|fma)|l(m|pthread))$/

/** Compiler flags the tutor may add: optimisation, standard, warnings, defines, sanitizers, libm. Never paths or plugins. */
export function allowedFlags(flags: unknown): { ok: string[]; refused: string[] } {
  const ok: string[] = []
  const refused: string[] = []
  for (const f of Array.isArray(flags) ? flags.slice(0, 16) : []) {
    const s = String(f).trim()
    if (!s) continue
    ;(FLAG_RE.test(s) ? ok : refused).push(s)
  }
  return { ok, refused }
}

// ------------------------------------------------------------ assembly on macOS

/**
 * Course assembly is written for Linux (ELF, AT&T syntax). macOS (Mach-O) wants a leading underscore on
 * global symbols and knows no .type/.size/@PLT/.section .rodata. This shim makes typical course code assemble
 * there: it renames the file's global symbols, prefixes calls and jumps to outside functions (printf, malloc…),
 * and drops or maps ELF-only directives. Linux syscalls still do not work on macOS.
 */
export function elfAsmToMachO(src: string): string {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const defined = new Set<string>()
  const globals = new Set<string>()
  for (const l of lines) {
    const code = stripComment(l)
    for (const m of code.matchAll(/(?:^|;)\s*([A-Za-z_.$][\w.$]*)\s*:/g)) defined.add(m[1])
    const g = /^\s*\.(?:globl|global)\s+(.+)$/.exec(code)
    if (g) for (const n of g[1].split(',')) if (n.trim()) globals.add(n.trim())
  }
  const rename = new Map<string, string>()
  for (const g of globals) if (!g.startsWith('_') && !g.startsWith('.')) rename.set(g, `_${g}`)
  const sub = (s: string): string => {
    let out = s
    for (const [from, to] of rename) out = out.replace(new RegExp(`(?<![\\w.$])${escapeRe(from)}(?![\\w$])`, 'g'), to)
    return out
  }
  const out: string[] = []
  for (const l of lines) {
    const code = stripComment(l)
    const t = code.trim()
    if (/^\.(type|size|ident)\b/.test(t)) continue
    if (/^\.section\s+\.note\b/.test(t)) continue
    if (/^\.section\s+\.rodata\b/.test(t)) {
      out.push('\t.section __TEXT,__const')
      continue
    }
    if (/^\.section\s+\.(text|data)\b/.test(t)) {
      out.push(`\t.${/\.text/.test(t) ? 'text' : 'data'}`)
      continue
    }
    if (/^\.section\s+\.bss\b/.test(t) || /^\.bss\b/.test(t)) {
      out.push('\t.data')
      continue
    }
    let line = l.replace(/@PLT\b/g, '').replace(/@GOTPCREL\b/g, '@GOTPCREL')
    // calls and jumps to functions the file does not define go to the C library: _printf, _malloc…
    line = line.replace(/^(\s*(?:call|jmp)q?\s+)([A-Za-z][\w]*)(\s*(?:#.*)?)$/, (m, pre: string, name: string, post: string) =>
      defined.has(name) || rename.has(name) ? m : `${pre}_${name}${post}`
    )
    const body = stripComment(line)
    out.push(sub(body) + line.slice(body.length))
  }
  return out.join('\n')
}

function stripComment(l: string): string {
  // '#' starts a comment in AT&T syntax outside strings; good enough for course code
  let inStr = false
  for (let i = 0; i < l.length; i++) {
    const c = l[i]
    if (c === '"' && l[i - 1] !== '\\') inStr = !inStr
    else if (c === '#' && !inStr) return l.slice(0, i)
  }
  return l
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ------------------------------------------------------------ text for the tutor

const tail = (s: string, n: number): string => (s.length > n ? `…${s.slice(s.length - n)}` : s)

/** One run, as the tutor reads it (run_code result and learner runs reported with a card). */
export function describeRun(r: CodeRunResult, max = 3000): string {
  if (r.stage === 'unavailable') return `Could not run: ${r.error ?? 'unavailable'}`
  const parts: string[] = []
  if (r.stage === 'compile') parts.push(`Compilation failed (${(r.ms / 1000).toFixed(2)} s).`)
  else if (r.stopped === 'time') parts.push(`Stopped after the time limit (${(r.ms / 1000).toFixed(1)} s).`)
  else if (r.stopped === 'memory') parts.push(`Stopped: used more than ${RUN_LIMITS.memoryMb} MB of memory.`)
  else if (r.stopped === 'output') parts.push('Stopped: too much output.')
  else if (r.stopped === 'stopped') parts.push('Stopped by the learner.')
  else parts.push(`Exit code ${r.exitCode ?? '?'}${r.signal ? ` (signal ${r.signal})` : ''}, ${(r.ms / 1000).toFixed(2)} s.`)
  if (r.compileOutput.trim()) parts.push(`Compiler:\n${tail(r.compileOutput.trim(), max)}`)
  if (r.stdout) parts.push(`stdout:\n${tail(r.stdout, max)}`)
  if (r.stderr.trim()) parts.push(`stderr:\n${tail(r.stderr, Math.round(max / 2))}`)
  if (!r.stdout && !r.stderr.trim() && r.stage === 'done') parts.push('(no output)')
  if (r.images) parts.push(`${r.images} figure(s) shown.`)
  if (r.truncated) parts.push('(output truncated)')
  return parts.join('\n')
}

/** A learner run of a run block, reported with the card's result. */
export interface LearnerRun {
  title: string | null
  language: string
  /** the learner changed the code before this run */
  edited: boolean
  /** the code as run, when edited */
  source: string | null
  summary: string
}

/** What the learner did with the run blocks on a card, for the tutor. */
export function runsNote(count: number, runs: LearnerRun[]): string {
  if (!count || !runs.length) return 'The learner did not run the code on this card.'
  const last = runs[runs.length - 1]
  const parts = [`The learner ran the code on this card ${count === 1 ? 'once' : `${count} times`}${runs.some((r) => r.edited) ? ', after changing it' : ''}.`]
  if (last.edited && last.source) parts.push(`Their last version${last.title ? ` of "${last.title}"` : ''}:\n${last.source}`)
  parts.push(`Last run: ${last.summary}`)
  return parts.join('\n')
}

/** What the tutor is told about this computer (system prompt). */
export function codeEnvLine(env: CodeEnv | null): string | null {
  if (!env) return null
  const have = env.toolchains.filter((t) => t.available)
  const missing = env.toolchains.filter((t) => !t.available)
  if (!have.length) return `No language for code blocks is installed on this computer (${missing.map((t) => RUN_LANGUAGE_LABEL[t.language]).join(', ')} missing), so do not use run blocks or run_code.`
  const mac = env.platform === 'darwin'
  const out = [
    `This computer: ${mac ? 'macOS' : env.platform} ${env.arch}; runs are isolated with ${env.sandbox}. Available: ${have.map((t) => `${RUN_LANGUAGE_LABEL[t.language]}${t.version ? ` (${t.version})` : ''}`).join('; ')}.`
  ]
  if (have.some((t) => t.language === 'python')) out.push(`Python packages: ${env.pythonPackages.length ? env.pythonPackages.join(', ') : 'none of numpy, scipy, matplotlib, sympy'}.`)
  if (have.some((t) => t.language === 'cpp')) out.push(env.eigen ? 'Eigen is installed (#include <Eigen/Dense>).' : 'Eigen is not installed.')
  const lx = env.linux
  if (lx.native) out.push('This computer is Linux x86-64: Linux system calls and _start work directly.')
  else if (lx.docker && lx.running) out.push('Code that needs Linux (Linux syscalls, _start without libc, Linux-only headers) runs automatically in a Linux x86-64 container (Ubuntu 24.04, gcc) through Docker; set run.linux true to force it.')
  else out.push(`Code that needs Linux (Linux syscalls, _start, Linux-only headers) cannot run now: ${lx.hint ?? 'Docker is not available'}. Prefer libc calls or a C harness, or tell the learner how to enable it.`)
  if (missing.length) out.push(`Missing: ${missing.map((t) => RUN_LANGUAGE_LABEL[t.language]).join(', ')}; do not use them.`)
  if (mac && have.some((t) => t.language === 'asm'))
    out.push(
      'Assembly runs as x86-64 Mach-O' +
        (env.arch === 'arm64' ? ' under Rosetta' : '') +
        ': write it as in the course (Linux AT&T syntax); the app adds the leading underscores macOS needs and drops ELF-only directives.' +
        (env.linux.running ? ' Assembly with Linux syscalls or its own _start goes to the Linux container instead.' : ' Linux syscalls (syscall, int $0x80) do not work here: call C library functions (printf, exit) or return from a function a C harness calls.')
    )
  return out.join(' ')
}

export const CODE_RUN_DOC = String.raw`# Running code (run blocks and run_code)
The app can run short programs on the learner's own computer, isolated (separate process in a temp folder, no network, no access to their files, time and memory limits), and stream the output live. Languages: python (numpy, matplotlib figures appear as images), c, cpp (C++20), asm (x86-64 AT&T assembly, optionally linked with a C harness that holds main).
- A run block (type "run") puts an editable snippet with Run, Stop and Reset on a card: run.language, run.source, optional run.title (2-4 words), run.caption (what to try, one sentence), run.stdin (input text), run.harness (asm only: a C file with main that calls the assembly function), run.flags (e.g. ["-O2"], ["-fsanitize=address"], ["-lm"]), run.emitAsm (c/cpp: show the x86-64 assembly the compiler makes instead of running), run.autoRun (run once when the card opens), run.linux (true: run in Linux x86-64 even if it would run here; Linux-only code goes there automatically). The learner can change the code and rerun it; the card result tells you what they ran and what came out.
- Use run blocks when seeing a program behave teaches the idea: floating-point effects, cost growth with n, convergence orders, pointer and memory layout, integer overflow, what the compiler makes of a loop, undefined behaviour under a sanitizer. Keep snippets short (under ~40 lines), printing a few labelled values. Let the learner predict first: in a predict question show the code as a plain code block, then reveal with a run block on the next card. Never put a run block on a question whose answer the run gives away.
- run_code runs a program for you alone (the learner does not see it): check a snippet before you show it, check a claim about output, or run the learner's code from platform_page. Its result is the exit code and output.`
