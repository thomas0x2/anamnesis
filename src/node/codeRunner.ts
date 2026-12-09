// Runs tutor- and learner-written programs (Python, C, C++, x86-64 assembly) on this computer and streams their
// output. Every run gets a fresh temp folder and its own process group, with:
//   - a wall-clock limit (and a CPU limit), a resident-memory limit, an output limit and a file-size limit;
//   - no network and no writes outside its temp folder, no reading the user's home folder, no new processes:
//     macOS sandbox-exec (Seatbelt) profile; on Linux a user + network namespace (unshare) where allowed;
//   - a minimal environment (HOME and TMPDIR point into the temp folder).
// Toolchains are found once (login-shell PATH, Homebrew, python.org) and never trigger Apple's
// "install the command line tools" dialog: /usr/bin shims are only used when the tools are installed.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { arch, homedir, platform, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { buildEnv } from './claudeCli'
import { cleanAsmListing, definesStart, ensureImage, findDocker, linuxStatus, runInContainer, type ContainerRun } from './linuxContainer'
import {
  allowedFlags,
  DEFAULT_LINUX_IMAGE,
  elfAsmToMachO,
  needsLinux,
  RUN_LIMITS,
  type CodeEnv,
  type CodeRunEvent,
  type CodeRunRequest,
  type CodeRunResult,
  type LinuxEnv,
  type RunLanguage,
  type StopReason,
  type Toolchain
} from '../shared/codeRun'

interface Detected {
  env: CodeEnv
  path: string
  python: string | null
  /** python's user base (pip --user), kept reachable though HOME moves */
  pythonUserBase: string | null
  cc: string | null
  cxx: string | null
  /** macOS SDK when the compiler is called directly instead of through xcrun */
  sdk: string | null
  /** run x86-64 code: native or under Rosetta */
  x64: boolean
  eigenDir: string | null
  sandbox: 'seatbelt' | 'unshare' | 'none'
  /** folders under the home folder the program may read (python installs, site-packages) */
  readAllow: string[]
  /** the docker command, for code that needs Linux on a computer that is not Linux x86-64 */
  docker: string | null
  /** the environment docker runs with (the user's own, so its context and credentials work) */
  dockerEnv: NodeJS.ProcessEnv
}

interface Running {
  child: ChildProcess | null
  stop(reason: StopReason): void
}

export interface RunOptions {
  /** Docker image for code that needs Linux; null: the app's own (DEFAULT_LINUX_IMAGE) */
  linuxImage?: string | null
}

// ANAMNESIS_LINUX_VIA_DOCKER=1 sends Linux code through Docker even on Linux x86-64 (tests)
const linuxNative = (): boolean => platform() === 'linux' && arch() === 'x64' && process.env.ANAMNESIS_LINUX_VIA_DOCKER !== '1'

const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
const isMac = platform() === 'darwin'

function run(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeout?: number } = {}): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: opts.timeout ?? 8000, env: opts.env, maxBuffer: 1 << 20 }, (e, out, err) => resolve({ ok: !e, out: String(out ?? ''), err: String(err ?? '') }))
  })
}

const real = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** Seatbelt profile: everything allowed except network, writes outside the temp folder, the home folder's contents and (for programs) forking. */
export function seatbeltProfile(o: { writable: string[]; home: string; readAllow: string[]; fork: boolean }): string {
  const q = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    `(allow file-write* ${o.writable.map((w) => `(subpath ${q(w)})`).join(' ')} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/tty") (regex #"^/dev/fd/"))`,
    `(deny file-read-data (subpath ${q(o.home)}))`
  ]
  const allow = [...o.writable, ...o.readAllow].filter((p) => p.startsWith(o.home))
  if (allow.length) lines.push(`(allow file-read-data ${allow.map((p) => `(subpath ${q(p)})`).join(' ')})`)
  if (!o.fork) lines.push('(deny process-fork)')
  return lines.join('\n')
}

const PY_PROBE = String.raw`
import sys, json, site, os, importlib.util as u
pk = []
for n in ("numpy", "scipy", "matplotlib", "sympy"):
    if u.find_spec(n) is not None:
        try:
            from importlib.metadata import version
            pk.append(n + " " + ".".join(version(n).split(".")[:2]))
        except Exception:
            pk.append(n)
paths = [sys.prefix, sys.base_prefix, sys.exec_prefix, os.path.dirname(os.path.realpath(sys.executable))]
try: paths += site.getsitepackages()
except Exception: pass
ub = None
try:
    ub = site.getuserbase(); paths.append(site.getusersitepackages())
except Exception: pass
print(json.dumps({"version": sys.version.split()[0], "pkgs": pk, "paths": paths, "userbase": ub}))
`

// line-buffered stdout even into a pipe, so C output streams live (linked into every C, C++ and assembly program)
const LINEBUF = '#include <stdio.h>\n__attribute__((constructor)) static void anamnesis_linebuf(void) { setvbuf(stdout, NULL, _IOLBF, 0); }\n'

const MPL_RC = `backend: module://anam_mpl
figure.figsize: 6.4, 3.8
figure.dpi: 110
figure.facecolor: 0b0b0b
savefig.facecolor: 0b0b0b
axes.facecolor: 0b0b0b
axes.edgecolor: 4a4a46
axes.labelcolor: c9c9c5
axes.titlecolor: ececea
axes.grid: True
axes.spines.top: False
axes.spines.right: False
axes.prop_cycle: cycler('color', ['8fb3e0', 'e6c56f', 'd98fb8', '8fd1a8', 'e5603b', '8a8a85'])
grid.color: 222220
grid.linewidth: 0.6
text.color: ececea
xtick.color: 8a8a85
ytick.color: 8a8a85
legend.frameon: False
legend.labelcolor: c9c9c5
font.family: sans-serif
font.sans-serif: IBM Plex Sans, Helvetica Neue, Helvetica, Arial, DejaVu Sans
lines.linewidth: 1.6
image.cmap: viridis
`

const PY_RT = String.raw`import os, sys
_n = [0]
def flush(max_figs=${RUN_LIMITS.maxImages}):
    pm = sys.modules.get("matplotlib.pyplot")
    if pm is None:
        return
    try:
        sys.stdout.flush()
    except Exception:
        pass
    for num in pm.get_fignums():
        if _n[0] >= max_figs:
            break
        _n[0] += 1
        name = "fig%d.png" % _n[0]
        try:
            pm.figure(num).savefig(name, bbox_inches="tight")
            os.write(3, (name + "\n").encode())
        except Exception as e:
            print("(could not show figure: %s)" % e, file=sys.stderr)
    pm.close("all")
`

const PY_BACKEND = `from matplotlib.backends.backend_agg import FigureCanvasAgg as FigureCanvas
from matplotlib.backend_bases import FigureManagerBase as FigureManager
import anam_rt
def show(*args, **kwargs):
    anam_rt.flush()
`

const PY_RUNNER = String.raw`import sys, atexit, traceback
import anam_rt
atexit.register(anam_rt.flush)
sys.argv = ["main.py"]
sys.path[0] = ""
with open("main.py", encoding="utf-8") as f:
    src = f.read()
try:
    code = compile(src, "main.py", "exec")
except SyntaxError:
    traceback.print_exc(limit=0)
    sys.exit(1)
g = {"__name__": "__main__", "__file__": "main.py", "__builtins__": __builtins__}
try:
    exec(code, g)
except SystemExit:
    anam_rt.flush()
    raise
except BaseException:
    t, v, tb = sys.exc_info()
    traceback.print_exception(t, v, tb.tb_next)
    anam_rt.flush()
    sys.exit(1)
# matplotlib closes its figures in its own exit handler, before ours: show what is left now
anam_rt.flush()
`

export { cleanAsmListing }

export class CodeRunner {
  private detected: Promise<Detected> | null = null
  private runs = new Map<string, Running>()

  async env(force = false, opts: RunOptions = {}): Promise<CodeEnv> {
    const d = await this.detect(force)
    // Docker may have been started or stopped since: ask it each time
    return { ...d.env, linux: await linuxStatus(d.docker, d.dockerEnv, imageOf(opts), linuxNative()) }
  }

  private detect(force = false): Promise<Detected> {
    if (!this.detected || force) this.detected = detect().catch((e) => fallbackDetected(String(e)))
    return this.detected
  }

  stop(runId: string): void {
    this.runs.get(runId)?.stop('stopped')
  }

  stopAll(): void {
    for (const r of this.runs.values()) r.stop('stopped')
  }

  async run(req: CodeRunRequest, onEvent: (e: CodeRunEvent) => void, opts: RunOptions = {}): Promise<CodeRunResult> {
    const t0 = Date.now()
    const d = await this.detect()
    const res: CodeRunResult = {
      runId: req.runId,
      ok: false,
      stage: 'unavailable',
      error: null,
      exitCode: null,
      signal: null,
      stopped: null,
      ms: 0,
      compileOutput: '',
      stdout: '',
      stderr: '',
      images: 0,
      truncated: false,
      sandbox: d.env.sandbox
    }
    const refuse = (error: string): CodeRunResult => ({ ...res, error, ms: Date.now() - t0 })
    const tc = d.env.toolchains.find((t) => t.language === req.language)
    if (!tc) return refuse(`Unknown language "${String(req.language)}".`)
    const source = String(req.source ?? '')
    if (!source.trim()) return refuse('There is no code to run.')
    if (source.length > RUN_LIMITS.maxSourceChars) return refuse('The code is too long to run here.')
    if (this.runs.has(req.runId)) return refuse('This run is already going.')
    // code that needs Linux (or assembly this computer cannot run) goes to a Linux x86-64 container
    const compiled = req.language !== 'python'
    const wantsLinux = compiled && req.target !== 'host' && (req.target === 'linux' || needsLinux(req.language, source) || (req.language === 'asm' && !tc.available))
    if (wantsLinux && !linuxNative()) return this.runLinux(req, source, d, res, onEvent, opts)
    if (!tc.available) return refuse(`${tc.hint ?? 'This language is not installed on this computer.'}`)
    if (d.sandbox === 'none' && isMac) return refuse('The macOS sandbox (sandbox-exec) is not available, so the app does not run code.')

    const flags = allowedFlags(req.flags)
    const timeoutSec = Math.min(RUN_LIMITS.maxTimeoutSec, Math.max(1, Number(req.timeoutSec) || RUN_LIMITS.defaultTimeoutSec))
    const dir = real(await mkdtemp(join(tmpdir(), 'anamnesis-run-')))
    let stopReason: StopReason | null = null
    let current: ChildProcess | null = null
    const handle: Running = {
      child: null,
      stop: (reason) => {
        stopReason ??= reason
        killGroup(current)
      }
    }
    this.runs.set(req.runId, handle)
    const emit = (stream: 'stdout' | 'stderr' | 'compile', text: string): void => onEvent({ runId: req.runId, type: 'out', stream, text })
    try {
      if (flags.refused.length) emit('compile', `(ignored flags: ${flags.refused.join(' ')})\n`)
      const env = this.childEnv(d, dir)
      const x64 = isMac && arch() === 'arm64' && req.language === 'asm' ? ['-arch', 'x86_64'] : []
      const sdk = d.sdk ? ['-isysroot', d.sdk] : []
      let cmd: string[]
      if (req.language === 'python') {
        await writeFile(join(dir, 'main.py'), source)
        await writeFile(join(dir, 'anam_rt.py'), PY_RT)
        await writeFile(join(dir, 'anam_mpl.py'), PY_BACKEND)
        await writeFile(join(dir, 'matplotlibrc'), MPL_RC)
        await writeFile(join(dir, 'runner.py'), PY_RUNNER)
        cmd = [d.python!, '-u', '-B', 'runner.py']
      } else {
        const cpp = req.language === 'cpp'
        const compiler = cpp ? d.cxx! : d.cc!
        const files: string[] = []
        const ownStart = req.language === 'asm' && !isMac && definesStart(source)
        if (req.language === 'asm') {
          await writeFile(join(dir, 'prog.s'), isMac ? elfAsmToMachO(source) : source)
          files.push('prog.s')
          if (req.harness?.trim() && !ownStart) {
            await writeFile(join(dir, 'harness.c'), req.harness)
            files.push('harness.c')
          }
        } else {
          const name = cpp ? 'main.cpp' : 'main.c'
          await writeFile(join(dir, name), source)
          files.push(name)
        }
        const std = cpp ? ['-std=c++20'] : req.language === 'c' ? ['-std=c17'] : []
        const eigen = cpp && d.eigenDir ? ['-I', d.eigenDir] : []
        if (req.emitAsm && req.language !== 'asm') {
          const asmArch = isMac && arch() === 'arm64' ? ['-arch', 'x86_64'] : []
          const args = [...asmArch, ...sdk, ...std, '-O1', ...flags.ok, ...eigen, '-S', '-o', '-', '-fno-asynchronous-unwind-tables', '-fno-exceptions', ...files]
          onEvent({ runId: req.runId, type: 'phase', phase: 'compiling' })
          const c = await this.exec(d, dir, env, [compiler, ...args], { compile: true, timeoutSec: RUN_LIMITS.compileTimeoutSec, onOut: () => {}, setChild: (ch) => (current = ch) })
          if (stopReason) return { ...res, stage: 'compile', stopped: stopReason, ms: Date.now() - t0 }
          if (c.code !== 0) {
            emit('compile', c.stderr)
            return { ...res, stage: 'compile', compileOutput: c.stderr, exitCode: c.code, ms: Date.now() - t0 }
          }
          const listing = cleanAsmListing(c.stdout)
          if (c.stderr.trim()) emit('compile', c.stderr)
          emit('stdout', listing)
          return { ...res, ok: true, stage: 'done', exitCode: 0, compileOutput: c.stderr, stdout: listing, ms: Date.now() - t0 }
        }
        if (!ownStart) {
          await writeFile(join(dir, cpp ? 'linebuf.cpp' : 'linebuf.c'), LINEBUF)
          files.push(cpp ? 'linebuf.cpp' : 'linebuf.c')
        }
        const warn = req.language === 'asm' ? (isMac ? [] : ['-Wa,--noexecstack']) : ['-Wall', '-Wextra']
        const args = ownStart
          ? ['-nostdlib', '-static', '-g', ...warn, ...files, '-o', 'prog']
          : [...x64, ...sdk, ...std, '-g', '-O0', '-fno-omit-frame-pointer', ...warn, ...flags.ok.filter((f) => !/^-l/.test(f)), ...eigen, ...files, '-o', 'prog', '-lm', ...flags.ok.filter((f) => /^-l(?!m$)/.test(f))]
        onEvent({ runId: req.runId, type: 'phase', phase: 'compiling' })
        const c = await this.exec(d, dir, env, [compiler, ...args], {
          compile: true,
          timeoutSec: RUN_LIMITS.compileTimeoutSec,
          onOut: (_s, t) => emit('compile', t),
          setChild: (ch) => (current = ch)
        })
        res.compileOutput = (c.stdout + c.stderr).slice(0, 20000)
        if (stopReason || c.code !== 0 || c.timedOut) {
          return { ...res, stage: 'compile', exitCode: c.code, stopped: stopReason ?? (c.timedOut ? 'time' : null), ms: Date.now() - t0 }
        }
        cmd = [join(dir, 'prog')]
      }
      onEvent({ runId: req.runId, type: 'phase', phase: 'running' })
      res.stage = 'run'
      let bytes = 0
      const r = await this.exec(d, dir, env, cmd, {
        compile: false,
        timeoutSec,
        stdin: req.stdin ?? null,
        figures: req.language === 'python',
        onOut: (stream, text) => {
          bytes += Buffer.byteLength(text)
          if (bytes > RUN_LIMITS.outputBytes) {
            res.truncated = true
            handle.stop('output')
            return
          }
          if (stream === 'stdout') res.stdout += text
          else res.stderr += text
          emit(stream, text)
        },
        onFigure: async (name) => {
          if (res.images >= RUN_LIMITS.maxImages || !/^fig\d+\.png$/.test(name)) return
          try {
            const buf = await readFile(join(dir, name))
            if (buf.length > RUN_LIMITS.maxImageBytes) return
            res.images++
            onEvent({ runId: req.runId, type: 'image', dataUrl: `data:image/png;base64,${buf.toString('base64')}` })
          } catch {
            /* the program removed it */
          }
        },
        onMemory: () => handle.stop('memory'),
        setChild: (ch) => (current = ch)
      })
      res.stage = 'done'
      res.exitCode = r.code
      res.signal = r.signal
      res.stopped = stopReason ?? (r.timedOut ? 'time' : null)
      res.ok = r.code === 0 && !res.stopped
      res.ms = Date.now() - t0
      return res
    } catch (e) {
      return { ...res, error: String((e as Error)?.message ?? e), ms: Date.now() - t0 }
    } finally {
      this.runs.delete(req.runId)
      void rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  /** Linux x86-64 in a throwaway Docker container (see linuxContainer.ts). */
  private async runLinux(req: CodeRunRequest, source: string, d: Detected, base: CodeRunResult, onEvent: (e: CodeRunEvent) => void, opts: RunOptions): Promise<CodeRunResult> {
    const t0 = Date.now()
    const image = imageOf(opts)
    const why = needsLinux(req.language, source) ? 'This code needs Linux (Linux system calls or headers)' : req.target === 'linux' ? 'This code is set to run on Linux' : 'Assembly needs an x86-64 Linux here'
    const status: LinuxEnv = await linuxStatus(d.docker, d.dockerEnv, image, false)
    if (!status.running) return { ...base, error: `${why}, which runs in Docker on this computer. ${status.hint ?? ''}`.trim(), ms: Date.now() - t0 }
    const flags = allowedFlags(req.flags)
    const timeoutSec = Math.min(RUN_LIMITS.maxTimeoutSec, Math.max(1, Number(req.timeoutSec) || RUN_LIMITS.defaultTimeoutSec))
    let job: ContainerRun | null = null
    let stopped: StopReason | null = null
    this.runs.set(req.runId, {
      child: null,
      stop: (reason) => {
        stopped ??= reason
        job?.stop(reason)
      }
    })
    try {
      const note = (text: string): void => onEvent({ runId: req.runId, type: 'out', stream: 'compile', text })
      if (flags.refused.length) note(`(ignored flags: ${flags.refused.join(' ')})\n`)
      onEvent({ runId: req.runId, type: 'phase', phase: 'compiling' })
      const img = await ensureImage(d.docker!, d.dockerEnv, image, note)
      if (!img.ok) return { ...base, error: img.error ?? 'The Linux environment is not available.', ms: Date.now() - t0 }
      if (stopped) return { ...base, stage: 'compile', stopped, ms: Date.now() - t0 }
      job = runInContainer({
        docker: d.docker!,
        env: d.dockerEnv,
        image,
        runId: req.runId,
        job: {
          language: req.language,
          source,
          harness: req.harness ?? null,
          flags: flags.ok,
          emitAsm: !!req.emitAsm && req.language !== 'asm',
          stdin: req.stdin ?? null,
          timeoutSec,
          linebuf: LINEBUF
        },
        base,
        onEvent: (e) => onEvent(e.type === 'out' && e.stream === 'stdout' && req.emitAsm ? { ...e, text: cleanAsmListing(e.text) } : e)
      })
      if (stopped) job.stop(stopped)
      const r = await job.done
      if (req.emitAsm && r.ok) r.stdout = cleanAsmListing(r.stdout)
      return r
    } finally {
      this.runs.delete(req.runId)
    }
  }

  private childEnv(d: Detected, dir: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      PATH: d.path,
      HOME: dir,
      TMPDIR: dir,
      TMP: dir,
      TEMP: dir,
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      PYTHONUNBUFFERED: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONIOENCODING: 'utf-8',
      MPLBACKEND: 'module://anam_mpl',
      MPLCONFIGDIR: join(dir, '.mpl'),
      MATPLOTLIBRC: join(dir, 'matplotlibrc'),
      OMP_NUM_THREADS: '4',
      ASAN_OPTIONS: 'detect_leaks=0:symbolize=1',
      TERM: 'dumb'
    }
    if (d.pythonUserBase) env.PYTHONUSERBASE = d.pythonUserBase
    if (d.sdk) env.SDKROOT = d.sdk
    return env
  }

  /** One process (compiler or program) in its own group, limited and sandboxed; resolves when it exits. */
  private exec(
    d: Detected,
    dir: string,
    env: NodeJS.ProcessEnv,
    cmd: string[],
    o: {
      compile: boolean
      timeoutSec: number
      stdin?: string | null
      figures?: boolean
      onOut: (stream: 'stdout' | 'stderr', text: string) => void
      onFigure?: (name: string) => Promise<void>
      onMemory?: () => void
      setChild: (c: ChildProcess | null) => void
    }
  ): Promise<{ code: number | null; signal: string | null; timedOut: boolean; stdout: string; stderr: string }> {
    const limits = [`ulimit -c 0`, `ulimit -t ${o.timeoutSec + 2}`, `ulimit -f ${RUN_LIMITS.fileMb * 2048}`, `ulimit -n 256`].map((l) => `${l} 2>/dev/null`).join('; ')
    const home = real(homedir())
    let sandbox: string[] = []
    if (d.sandbox === 'seatbelt') {
      // compilers also keep caches in the per-user temp area (xcrun, module caches)
      const writable = o.compile ? [dir, real(dirname(real(tmpdir())))] : [dir]
      sandbox = [SANDBOX_EXEC, '-p', seatbeltProfile({ writable, home, readAllow: d.readAllow, fork: o.compile })]
    } else if (d.sandbox === 'unshare') sandbox = ['unshare', '-r', '-n']
    const argv = ['-c', `${limits}; exec "$@"`, 'sh', ...sandbox, ...cmd]
    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false
      const child = spawn('/bin/sh', argv, { cwd: dir, env, detached: true, stdio: o.figures ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'] })
      o.setChild(child)
      const dec = { out: new TextDecoder(), err: new TextDecoder() }
      child.stdout!.on('data', (b: Buffer) => {
        const t = dec.out.decode(b, { stream: true })
        if (o.compile) stdout += t
        o.onOut('stdout', t)
      })
      child.stderr!.on('data', (b: Buffer) => {
        const t = dec.err.decode(b, { stream: true })
        if (o.compile) stderr += t
        o.onOut('stderr', t)
      })
      const figs: Promise<void>[] = []
      if (o.figures && child.stdio[3]) {
        let buf = ''
        ;(child.stdio[3] as NodeJS.ReadableStream).on('data', (b: Buffer) => {
          buf += b.toString('utf8')
          let nl: number
          while ((nl = buf.indexOf('\n')) >= 0) {
            const name = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (name && o.onFigure) figs.push(o.onFigure(name))
          }
        })
      }
      child.stdin!.on('error', () => {})
      if (o.stdin) child.stdin!.write(String(o.stdin).slice(0, RUN_LIMITS.maxStdinChars))
      child.stdin!.end()
      const timer = setTimeout(() => {
        timedOut = true
        killGroup(child)
      }, o.timeoutSec * 1000)
      const mem = o.onMemory ? setInterval(() => void rssMb(child.pid).then((mb) => mb !== null && mb > RUN_LIMITS.memoryMb && o.onMemory!()), 300) : null
      const finish = (code: number | null, signal: string | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (mem) clearInterval(mem)
        killGroup(child) // anything it left behind
        o.setChild(null)
        const rest = dec.out.decode() + dec.err.decode()
        if (rest) o.onOut('stdout', rest)
        void Promise.all(figs).then(() => resolve({ code, signal, timedOut, stdout, stderr }))
      }
      child.on('error', (e) => {
        o.onOut('stderr', `${String(e.message)}\n`)
        finish(null, null)
      })
      child.on('close', (code, signal) => finish(code, signal))
    })
  }
}

const imageOf = (opts: RunOptions): string => opts.linuxImage?.trim() || DEFAULT_LINUX_IMAGE

function killGroup(c: ChildProcess | null): void {
  if (!c?.pid) return
  try {
    process.kill(-c.pid, 'SIGKILL')
  } catch {
    try {
      c.kill('SIGKILL')
    } catch {
      /* gone */
    }
  }
}

async function rssMb(pid: number | undefined): Promise<number | null> {
  if (!pid) return null
  if (platform() === 'linux') {
    try {
      const m = /VmRSS:\s+(\d+)\s+kB/.exec(await readFile(`/proc/${pid}/status`, 'utf8'))
      return m ? Number(m[1]) / 1024 : null
    } catch {
      return null
    }
  }
  const r = await run('/bin/ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 2000 })
  const kb = Number(r.out.trim())
  return r.ok && Number.isFinite(kb) ? kb / 1024 : null
}

function fallbackDetected(error: string): Detected {
  const toolchains: Toolchain[] = (['python', 'c', 'cpp', 'asm'] as RunLanguage[]).map((language) => ({ language, available: false, version: null, hint: `Could not look for compilers: ${error}` }))
  return {
    env: { platform: platform(), arch: arch(), sandbox: 'none', toolchains, pythonPackages: [], eigen: false, linux: { native: false, docker: false, running: false, version: null, image: DEFAULT_LINUX_IMAGE, hint: error } },
    path: process.env.PATH ?? '',
    python: null,
    pythonUserBase: null,
    cc: null,
    cxx: null,
    sdk: null,
    x64: false,
    eigenDir: null,
    sandbox: 'none',
    readAllow: [],
    docker: null,
    dockerEnv: process.env
  }
}

function findOnPath(path: string, names: string[], skip: (p: string) => boolean): string | null {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    for (const n of names) {
      const p = join(dir, n)
      if (existsSync(p) && !skip(p)) return p
    }
  }
  return null
}

async function detect(): Promise<Detected> {
  const os = platform()
  const cpu = arch()
  if (os === 'win32') {
    const hint = 'Running code is not supported on Windows yet.'
    const d = fallbackDetected(hint)
    d.env.toolchains.forEach((t) => (t.hint = hint))
    return d
  }
  const base = await buildEnv(null)
  const extra = isMac ? ['/opt/homebrew/bin', '/usr/local/bin', '/Library/Frameworks/Python.framework/Versions/Current/bin', '/opt/homebrew/opt/llvm/bin'] : ['/usr/local/bin', '/usr/bin']
  const path = [...new Set([...(base.PATH ?? '').split(delimiter), ...extra, '/usr/bin', '/bin'])].filter(Boolean).join(delimiter)
  const home = real(homedir())

  // Apple's /usr/bin/{clang,python3} are shims that open an installer dialog when the command line tools are missing
  const clt = isMac ? (await run('/usr/bin/xcode-select', ['-p'], { timeout: 4000 })).ok : true
  const shim = (p: string): boolean => isMac && !clt && /^\/usr\/bin\//.test(p)
  const noWindowsStore = (p: string): boolean => shim(p) || /WindowsApps/.test(p)

  // sandbox
  let sandbox: Detected['sandbox'] = 'none'
  let sandboxNote = 'no isolation available'
  if (isMac && existsSync(SANDBOX_EXEC)) {
    const t = await run(SANDBOX_EXEC, ['-p', seatbeltProfile({ writable: [real(tmpdir())], home, readAllow: [], fork: false }), '/usr/bin/true'], { timeout: 5000 })
    if (t.ok) {
      sandbox = 'seatbelt'
      sandboxNote = 'the macOS sandbox (no network, no writes outside a temp folder, no reading your home folder) plus time, memory and output limits'
    } else sandboxNote = `the macOS sandbox failed its self-test: ${t.err.trim().slice(0, 200)}`
  } else if (os === 'linux') {
    const t = await run('unshare', ['-r', '-n', '/bin/true'], { timeout: 4000 })
    if (t.ok) {
      sandbox = 'unshare'
      sandboxNote = 'a network-less user namespace plus time, memory and output limits (no file-system restriction)'
    } else sandboxNote = 'time, memory and output limits only (no network isolation available)'
  }

  // python
  let python = findOnPath(path, ['python3'], noWindowsStore)
  let pyVersion: string | null = null
  let pkgs: string[] = []
  let readAllow: string[] = []
  let userBase: string | null = null
  if (python) {
    const r = await run(python, ['-c', PY_PROBE], { timeout: 15000 })
    try {
      const j = JSON.parse(r.out.trim().split('\n').pop() ?? '') as { version: string; pkgs: string[]; paths: string[]; userbase: string | null }
      pyVersion = j.version
      pkgs = j.pkgs
      userBase = j.userbase
      readAllow = [...new Set(j.paths.filter(Boolean).map(real))]
    } catch {
      python = null
    }
  }

  // C / C++
  let cc: string | null = null
  let cxx: string | null = null
  let sdk: string | null = null
  if (isMac && clt) {
    const [a, b, s] = await Promise.all([run('/usr/bin/xcrun', ['--find', 'clang']), run('/usr/bin/xcrun', ['--find', 'clang++']), run('/usr/bin/xcrun', ['--show-sdk-path'])])
    if (a.ok && b.ok && s.ok) {
      cc = a.out.trim()
      cxx = b.out.trim()
      sdk = s.out.trim()
    }
  }
  cc ??= findOnPath(path, ['clang', 'cc', 'gcc'], shim)
  cxx ??= findOnPath(path, ['clang++', 'c++', 'g++'], shim)
  if (isMac && cc && !sdk) {
    const s = await run('/usr/bin/xcrun', ['--show-sdk-path'])
    if (s.ok) sdk = s.out.trim()
  }
  const ccVersion = cc ? firstLine((await run(cc, ['--version'])).out) : null
  const cxxVersion = cxx ? firstLine((await run(cxx, ['--version'])).out) : null
  const rosetta = isMac && cpu === 'arm64' ? existsSync('/Library/Apple/usr/libexec/oah/libRosettaRuntime') : false
  const x64 = cpu === 'x64' || rosetta
  const docker = findDocker(path)
  const eigenDir = ['/opt/homebrew/include/eigen3', '/usr/local/include/eigen3', '/usr/include/eigen3'].find((p) => existsSync(join(p, 'Eigen', 'Dense'))) ?? null

  const ccHint = isMac ? 'Install Apple\'s command line tools: run "xcode-select --install" in Terminal.' : 'Install a C compiler (clang or gcc).'
  const toolchains: Toolchain[] = [
    {
      language: 'python',
      available: !!python,
      version: pyVersion ? `Python ${pyVersion}` : null,
      hint: python ? null : isMac ? 'Install Python 3 (for example "brew install python" or python.org).' : 'Install Python 3.'
    },
    { language: 'c', available: !!cc, version: ccVersion, hint: cc ? null : ccHint },
    { language: 'cpp', available: !!cxx, version: cxxVersion, hint: cxx ? null : ccHint },
    {
      language: 'asm',
      available: !!cc && x64,
      version: cc && x64 ? `x86-64${isMac && cpu === 'arm64' ? ' via Rosetta' : ''}` : null,
      hint: !cc ? ccHint : x64 ? null : isMac ? 'x86-64 programs need Rosetta: run "softwareupdate --install-rosetta" in Terminal.' : 'x86-64 assembly needs an x86-64 computer.'
    }
  ]
  return {
    env: {
      platform: os,
      arch: cpu,
      sandbox: sandboxNote,
      toolchains,
      pythonPackages: pkgs,
      eigen: !!eigenDir,
      linux: { native: os === 'linux' && cpu === 'x64', docker: !!docker, running: false, version: null, image: DEFAULT_LINUX_IMAGE, hint: null }
    },
    path,
    python,
    pythonUserBase: userBase,
    cc,
    cxx,
    sdk,
    x64,
    eigenDir,
    sandbox,
    readAllow: readAllow.filter((p) => p !== home && p.startsWith(home)),
    docker,
    dockerEnv: { ...base, PATH: path }
  }
}

const firstLine = (s: string): string | null => {
  const l = s.split('\n')[0]?.trim()
  if (!l) return null
  const m = /(Apple clang version [\d.]+|clang version [\d.]+|gcc[^\n]*?([\d]+\.[\d.]+))/.exec(l)
  return (m ? m[0] : l).replace(/^Ubuntu /, '').slice(0, 60)
}

