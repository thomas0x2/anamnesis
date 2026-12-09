// Linux x86-64 for code that needs it (raw Linux system calls, its own _start, Linux-only headers) on a computer
// that is not Linux x86-64, such as a Mac: one throwaway Docker container per run, like the course's own Docker
// setup (Ubuntu 24.04 LTS on x86-64). The container gets no network, a read-only system, no privileges, an
// unprivileged user, memory/process/file limits, and no folder of the computer: the source files go in as text.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { DEFAULT_LINUX_IMAGE, LINUX_DOCKERFILE, RUN_LIMITS, type CodeRunEvent, type CodeRunResult, type LinuxEnv, type RunLanguage, type StopReason } from '../shared/codeRun'

export const CONTAINER_SANDBOX = 'a Linux x86-64 container (Docker): no network, read-only system, no privileges, time, memory and output limits'

const RUN_MARK = '__ANAMNESIS_RUN__'
const EXIT_MARK = '__ANAMNESIS_EXIT__'
const FAIL_MARK = '__ANAMNESIS_COMPILE_FAILED__'

function exec(cmd: string, args: string[], env: NodeJS.ProcessEnv, timeout = 8000, input?: string): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = execFile(cmd, args, { env, timeout, maxBuffer: 4 << 20 }, (e, out, err) => resolve({ ok: !e, out: String(out ?? ''), err: String(err ?? '') }))
    if (input !== undefined) {
      p.stdin?.on('error', () => {})
      p.stdin?.end(input)
    }
  })
}

/** The docker command: on PATH, or where Docker Desktop, OrbStack, Rancher Desktop or Homebrew put it. */
export function findDocker(path: string): string | null {
  const h = homedir()
  const dirs = [
    ...path.split(delimiter),
    '/usr/local/bin',
    '/opt/homebrew/bin',
    join(h, '.docker', 'bin'),
    '/Applications/Docker.app/Contents/Resources/bin',
    join(h, '.orbstack', 'bin'),
    join(h, '.rd', 'bin'),
    '/usr/bin'
  ]
  for (const d of dirs) {
    if (!d) continue
    const p = join(d, 'docker')
    if (existsSync(p)) return p
  }
  return null
}

export async function linuxStatus(docker: string | null, env: NodeJS.ProcessEnv, image: string, native: boolean): Promise<LinuxEnv> {
  if (native) return { native: true, docker: !!docker, running: false, version: null, image, hint: null }
  if (!docker)
    return {
      native: false,
      docker: false,
      running: false,
      version: null,
      image,
      hint: 'Install Docker Desktop (docker.com) or OrbStack and start it; the course uses Docker for Linux on Macs too.'
    }
  const v = await exec(docker, ['version', '--format', '{{.Server.Version}}'], env, 8000)
  const version = v.out.trim() || null
  if (!v.ok || !version) return { native: false, docker: true, running: false, version: null, image, hint: 'Docker is installed but not running: start Docker Desktop (or OrbStack / Colima), then run again.' }
  return { native: false, docker: true, running: true, version, image, hint: null }
}

const building = new Map<string, Promise<{ ok: boolean; error?: string }>>()

/** Make sure the image is there: the app's own image is built once from its Dockerfile, another one is pulled. */
export function ensureImage(docker: string, env: NodeJS.ProcessEnv, image: string, note: (text: string) => void): Promise<{ ok: boolean; error?: string }> {
  const going = building.get(image)
  if (going) return going
  const p = (async () => {
    const has = await exec(docker, ['image', 'inspect', '--format', '{{.Architecture}}', image], env, 15000)
    if (has.ok) return { ok: true }
    if (image === DEFAULT_LINUX_IMAGE) {
      note('Setting up the Linux environment (Ubuntu 24.04 with gcc). This happens once and can take a few minutes…\n')
      const b = await exec(docker, ['build', '--platform', 'linux/amd64', '-t', image, '-'], env, 20 * 60_000, LINUX_DOCKERFILE)
      if (!b.ok) return { ok: false, error: `Could not build the Linux environment: ${(b.err || b.out).trim().split('\n').slice(-6).join('\n')}` }
      note('Linux environment ready.\n')
      return { ok: true }
    }
    note(`Downloading the image ${image} (once)…\n`)
    const pull = await exec(docker, ['pull', '--platform', 'linux/amd64', image], env, 20 * 60_000)
    return pull.ok ? { ok: true } : { ok: false, error: `Could not get the image ${image}: ${(pull.err || pull.out).trim().split('\n').slice(-4).join('\n')}` }
  })().finally(() => building.delete(image))
  building.set(image, p)
  return p
}

export function definesStart(source: string): boolean {
  const code = source
    .split('\n')
    .map((l) => l.replace(/#.*$/, ''))
    .join('\n')
  return /(^|\s)_start\s*:/m.test(code)
}

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')
const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

export interface ContainerJob {
  language: RunLanguage
  source: string
  harness: string | null
  flags: string[]
  emitAsm: boolean
  stdin: string | null
  timeoutSec: number
  linebuf: string
}

/** The shell script the container runs: write the files, compile, run under `timeout`, report how it ended. */
export function containerScript(job: ContainerJob): string {
  const cpp = job.language === 'cpp'
  const files: [string, string][] = []
  const lines = ['set -u', 'mkdir -p /tmp/b && cd /tmp/b || exit 97']
  let compile: string
  const flags = job.flags.map(q).join(' ')
  const libs = job.flags.filter((f) => /^-l/.test(f)).map(q).join(' ')
  const plain = job.flags.filter((f) => !/^-l/.test(f)).map(q).join(' ')
  if (job.language === 'asm') {
    files.push(['prog.s', job.source])
    if (definesStart(job.source)) compile = `gcc -nostdlib -static -g -Wa,--noexecstack ${plain} prog.s -o prog`
    else {
      if (job.harness?.trim()) files.push(['harness.c', job.harness])
      files.push(['linebuf.c', job.linebuf])
      compile = `gcc -g -no-pie -Wa,--noexecstack ${plain} prog.s ${job.harness?.trim() ? 'harness.c ' : ''}linebuf.c -o prog -lm ${libs}`
    }
  } else {
    const name = cpp ? 'main.cpp' : 'main.c'
    files.push([name, job.source])
    const cc = cpp ? 'g++ -std=c++20' : 'gcc -std=c17'
    if (job.emitAsm) compile = `${cc} -O1 -S -o - -fno-asynchronous-unwind-tables -fno-exceptions -fcf-protection=none ${flags} ${name}`
    else {
      files.push([cpp ? 'linebuf.cpp' : 'linebuf.c', job.linebuf])
      compile = `${cc} -g -O0 -fno-omit-frame-pointer -Wall -Wextra ${plain} ${name} ${cpp ? 'linebuf.cpp' : 'linebuf.c'} -o prog -lm ${libs}`
    }
  }
  for (const [name, text] of files) lines.push(`echo ${q(b64(text))} | base64 -d > ${name}`)
  if (job.emitAsm && job.language !== 'asm') {
    lines.push(`${compile} 2>compile.log; rc=$?`, 'cat compile.log >&2', `[ $rc -ne 0 ] && { echo "${FAIL_MARK} $rc" >&2; exit 0; }`, `echo "${EXIT_MARK} 0 0" >&2`)
  } else {
    lines.push(
      `${compile} 1>&2; rc=$?`,
      `[ $rc -ne 0 ] && { echo "${FAIL_MARK} $rc" >&2; exit 0; }`,
      `echo "${RUN_MARK}" >&2`,
      't0=$(date +%s%N)',
      `timeout -s KILL ${job.timeoutSec} ./prog; rc=$?`,
      't1=$(date +%s%N)',
      `echo "${EXIT_MARK} $rc $(( (t1 - t0) / 1000000 ))" >&2`
    )
  }
  return lines.join('\n')
}

/** Text that may hold a marker, streamed: what can be shown now, and what to keep until more arrives. */
export function splitAtMarker(buf: string, mark: string): { before: string; found: boolean; after: string } {
  const i = buf.indexOf(mark)
  if (i >= 0) return { before: buf.slice(0, i), found: true, after: buf.slice(i + mark.length) }
  // keep a tail that could be the start of the marker
  for (let k = Math.min(mark.length - 1, buf.length); k > 0; k--) if (mark.startsWith(buf.slice(buf.length - k))) return { before: buf.slice(0, buf.length - k), found: false, after: buf.slice(buf.length - k) }
  return { before: buf, found: false, after: '' }
}

export interface ContainerRun {
  stop(reason: StopReason): void
  done: Promise<CodeRunResult>
}

/** Run one job in a fresh container; output streams through onEvent. */
export function runInContainer(o: {
  docker: string
  env: NodeJS.ProcessEnv
  image: string
  runId: string
  job: ContainerJob
  base: CodeRunResult
  onEvent: (e: CodeRunEvent) => void
}): ContainerRun {
  const t0 = Date.now()
  const res: CodeRunResult = { ...o.base, sandbox: CONTAINER_SANDBOX, where: 'linux-container', stage: 'compile' }
  const name = `anamnesis-${o.runId.replace(/[^\w.-]/g, '').slice(0, 40)}-${Date.now().toString(36)}`
  let stopReason: StopReason | null = null
  let child: ChildProcess | null = null
  const kill = (): void => {
    void exec(o.docker, ['kill', name], o.env, 10_000)
    try {
      child?.kill('SIGKILL')
    } catch {
      /* gone */
    }
  }
  const emit = (stream: 'stdout' | 'stderr' | 'compile', text: string): void => {
    if (text) o.onEvent({ runId: o.runId, type: 'out', stream, text })
  }
  const done = new Promise<CodeRunResult>((resolve) => {
    const args = [
      'run',
      '--rm',
      '-i',
      '--name',
      name,
      '--platform',
      'linux/amd64',
      '--network',
      'none',
      '--memory',
      `${RUN_LIMITS.memoryMb}m`,
      '--memory-swap',
      `${RUN_LIMITS.memoryMb}m`,
      '--pids-limit',
      '128',
      '--cpus',
      '2',
      '--read-only',
      '--tmpfs',
      `/tmp:rw,exec,nosuid,size=${RUN_LIMITS.fileMb * 4}m`,
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '65534:65534',
      '--ulimit',
      'core=0',
      '--ulimit',
      'nofile=256:256',
      '--ulimit',
      `fsize=${RUN_LIMITS.fileMb * 1024 * 1024}`,
      '-e',
      'LANG=C.UTF-8',
      '-e',
      'HOME=/tmp',
      '-w',
      '/tmp',
      o.image,
      'sh',
      '-c',
      containerScript(o.job)
    ]
    o.onEvent({ runId: o.runId, type: 'phase', phase: 'compiling' })
    child = spawn(o.docker, args, { env: o.env, stdio: ['pipe', 'pipe', 'pipe'] })
    let phase: 'compile' | 'run' | 'end' = 'compile'
    let errBuf = ''
    let exitInfo: { rc: number; ms: number } | null = null
    let compileFailed: number | null = null
    let bytes = 0
    const out = (stream: 'stdout' | 'stderr', text: string): void => {
      if (!text) return
      bytes += Buffer.byteLength(text)
      if (bytes > RUN_LIMITS.outputBytes) {
        res.truncated = true
        stopReason ??= 'output'
        kill()
        return
      }
      if (stream === 'stdout') res.stdout += text
      else res.stderr += text
      emit(stream, text)
    }
    const dec = { out: new TextDecoder(), err: new TextDecoder() }
    child.stdout!.on('data', (b: Buffer) => {
      const t = dec.out.decode(b, { stream: true })
      if (o.job.emitAsm) res.stdout += t
      else if (phase === 'run' || phase === 'end') out('stdout', t)
    })
    const onErr = (t: string): void => {
      errBuf += t
      for (;;) {
        if (phase === 'compile') {
          const fail = errBuf.indexOf(FAIL_MARK)
          const s = splitAtMarker(errBuf, RUN_MARK)
          const exitAt = errBuf.indexOf(EXIT_MARK)
          if (fail >= 0) {
            const m = new RegExp(`${FAIL_MARK} (\\d+)`).exec(errBuf.slice(fail))
            res.compileOutput += errBuf.slice(0, fail)
            emit('compile', errBuf.slice(0, fail))
            compileFailed = m ? Number(m[1]) : 1
            errBuf = ''
            phase = 'end'
            return
          }
          if (exitAt >= 0 && o.job.emitAsm) {
            res.compileOutput += errBuf.slice(0, exitAt)
            emit('compile', errBuf.slice(0, exitAt))
            exitInfo = { rc: 0, ms: 0 }
            errBuf = ''
            phase = 'end'
            return
          }
          if (s.found) {
            res.compileOutput += s.before
            emit('compile', s.before)
            errBuf = s.after.replace(/^\n/, '')
            phase = 'run'
            res.stage = 'run'
            o.onEvent({ runId: o.runId, type: 'phase', phase: 'running' })
            continue
          }
          // compiler messages stream as they come, except a possible marker start
          const keep = Math.min(errBuf.length, Math.max(RUN_MARK.length, FAIL_MARK.length, EXIT_MARK.length) + 4)
          const shown = errBuf.slice(0, errBuf.length - keep)
          if (shown && !/__ANAM/.test(shown)) {
            res.compileOutput += shown
            emit('compile', shown)
            errBuf = errBuf.slice(shown.length)
          }
          return
        }
        if (phase === 'run') {
          const s = splitAtMarker(errBuf, EXIT_MARK)
          out('stderr', s.before)
          if (!s.found) {
            errBuf = s.after
            return
          }
          const m = /^ (\d+) (\d+)/.exec(s.after)
          if (!m) {
            errBuf = EXIT_MARK + s.after
            return
          }
          exitInfo = { rc: Number(m[1]), ms: Number(m[2]) }
          errBuf = ''
          phase = 'end'
          return
        }
        return
      }
    }
    child.stderr!.on('data', (b: Buffer) => onErr(dec.err.decode(b, { stream: true })))
    child.stdin!.on('error', () => {})
    if (o.job.stdin) child.stdin!.write(String(o.job.stdin).slice(0, RUN_LIMITS.maxStdinChars))
    child.stdin!.end()
    // compile and container start get their own time on top of the program's limit
    const timer = setTimeout(() => {
      stopReason ??= 'time'
      kill()
    }, (o.job.timeoutSec + 90) * 1000)
    child.on('error', (e) => {
      res.error = String(e.message)
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (phase === 'compile' && errBuf && !errBuf.includes('__ANAM')) {
        res.compileOutput += errBuf
        emit('compile', errBuf)
      } else if (phase === 'run' && errBuf && !errBuf.startsWith(EXIT_MARK)) out('stderr', errBuf)
      res.ms = Date.now() - t0
      if (compileFailed !== null) {
        res.stage = 'compile'
        res.exitCode = compileFailed
        res.stopped = stopReason
      } else if (o.job.emitAsm && exitInfo) {
        res.stage = 'done'
        res.ok = true
        res.exitCode = 0
        emit('stdout', res.stdout)
      } else if (exitInfo) {
        res.stage = 'done'
        res.ms = exitInfo.ms || res.ms
        if (exitInfo.rc === 137 || exitInfo.rc === 124) {
          res.signal = 'SIGKILL'
          res.stopped = stopReason ?? (exitInfo.ms >= o.job.timeoutSec * 1000 - 200 ? 'time' : 'memory')
        } else if (exitInfo.rc > 128) res.signal = signalName(exitInfo.rc - 128)
        else res.exitCode = exitInfo.rc
        res.stopped ??= stopReason
        res.ok = res.exitCode === 0 && !res.stopped
      } else {
        // the container ended without reporting: stopped, killed, or docker failed
        res.stopped = stopReason
        res.stage = phase === 'compile' ? 'compile' : 'done'
        if (!stopReason) {
          const tail = (res.compileOutput + errBuf).trim().split('\n').slice(-4).join('\n')
          res.error = code === 125 || code === 126 || code === 127 ? `Docker could not start the container: ${tail}` : (res.error ?? `The container stopped (${signal ?? `exit ${code}`}).`)
          if (code === 125) res.stage = 'unavailable'
        }
      }
      resolve(res)
    })
  })
  return {
    stop: (reason) => {
      stopReason ??= reason
      kill()
    },
    done
  }
}

const SIGNALS: Record<number, string> = { 4: 'SIGILL', 5: 'SIGTRAP', 6: 'SIGABRT', 7: 'SIGBUS', 8: 'SIGFPE', 9: 'SIGKILL', 11: 'SIGSEGV', 13: 'SIGPIPE', 15: 'SIGTERM' }
const signalName = (n: number): string => SIGNALS[n] ?? `signal ${n}`

/** Assembly listing without the directives that only matter to the linker and debugger. */
export function cleanAsmListing(s: string): string {
  return s
    .split('\n')
    .filter((l) => !/^\s*\.(file|ident|addrsig|addrsig_sym|build_version|subsections_via_symbols|section\s+(\.note|"\.note|__DWARF)|cfi_\w+|loh)\b/.test(l))
    .join('\n')
}
