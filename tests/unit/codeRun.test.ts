// Running code: the pure helpers (languages, flags, the ELF-to-Mach-O assembly shim, what the tutor reads),
// run blocks in cards, the tool and prompt, and real runs through the sandboxed runner where toolchains exist.
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { agentTools, buildAgentSystemPrompt } from '../../src/shared/agentTools'
import { allowedFlags, codeEnvLine, needsLinux, describeRun, elfAsmToMachO, runLanguage, runsNote, type CodeEnv, type CodeRunEvent, type CodeRunResult } from '../../src/shared/codeRun'
import { normalizeBlock } from '../../src/shared/normalize'
import { blockSchema } from '../../src/shared/schema'
import { CodeRunner, seatbeltProfile, cleanAsmListing } from '../../src/node/codeRunner'
import { containerScript, definesStart, splitAtMarker } from '../../src/node/linuxContainer'
import { writeFileSync } from 'node:fs'
import { course, emptyLearner, graph, NOW } from './helpers'

const has = (cmd: string, args: string[] = ['--version']): boolean => {
  try {
    execFileSync(cmd, args, { stdio: 'ignore', timeout: 10000 })
    return true
  } catch {
    return false
  }
}

describe('languages and flags', () => {
  it('maps what models write to a runnable language', () => {
    expect(runLanguage('Python')).toBe('python')
    expect(runLanguage('py')).toBe('python')
    expect(runLanguage('C')).toBe('c')
    expect(runLanguage('C++')).toBe('cpp')
    expect(runLanguage('x86-64')).toBe('asm')
    expect(runLanguage('assembly')).toBe('asm')
    expect(runLanguage('rust')).toBeNull()
    expect(runLanguage(undefined)).toBeNull()
  })

  it('lets through optimisation, warnings, sanitizers and libm, nothing that names files or plugins', () => {
    const f = allowedFlags(['-O2', '-std=c11', '-Wall', '-DN=10', '-fsanitize=address,undefined', '-lm', '-o/etc/passwd', '-I/Users/x', '-fplugin=evil.so', '-Xlinker', '-B/tmp', '@file'])
    expect(f.ok).toEqual(['-O2', '-std=c11', '-Wall', '-DN=10', '-fsanitize=address,undefined', '-lm'])
    expect(f.refused).toEqual(['-o/etc/passwd', '-I/Users/x', '-fplugin=evil.so', '-Xlinker', '-B/tmp', '@file'])
    expect(allowedFlags('nope')).toEqual({ ok: [], refused: [] })
  })
})

describe('assembly for macOS', () => {
  const src = [
    '\t.section .rodata',
    'fmt: .string "sum is %ld\\n"  # sum in a comment stays',
    '\t.text',
    '\t.globl main',
    '\t.type main, @function',
    'main:',
    '\tpushq %rbp',
    '\tmovq $40, %rdi',
    '\tmovq $2, %rsi',
    '\tcall sum',
    '\tmovq %rax, %rsi',
    '\tleaq fmt(%rip), %rdi',
    '\txorl %eax, %eax',
    '\tcall printf@PLT',
    '\tjmp .Ldone',
    '.Ldone:',
    '\tpopq %rbp',
    '\tret',
    '\t.size main, .-main',
    '\t.globl sum',
    'sum: leaq (%rdi,%rsi), %rax',
    '\tret',
    '\t.section .note.GNU-stack,"",@progbits'
  ].join('\n')
  const out = elfAsmToMachO(src)

  it('adds underscores to globals and outside calls, maps or drops ELF-only directives', () => {
    expect(out).toContain('.globl _main')
    expect(out).toMatch(/^_main:/m)
    expect(out).toContain('call _sum')
    expect(out).toMatch(/^_sum: leaq/m)
    expect(out).toContain('call _printf')
    expect(out).not.toMatch(/@PLT|\.type|\.size|GNU-stack/)
    expect(out).toContain('.section __TEXT,__const')
    expect(out).toContain('jmp .Ldone')
    expect(out).toContain('# sum in a comment stays')
  })

  it.runIf(has('clang'))('assembles for x86-64 macOS', () => {
    const dir = execFileSync('mktemp', ['-d']).toString().trim()
    writeFileSync(`${dir}/m.s`, out)
    execFileSync('clang', ['-target', 'x86_64-apple-macos13', '-c', `${dir}/m.s`, '-o', `${dir}/m.o`])
    const nm = execFileSync(has('llvm-nm') ? 'llvm-nm' : 'nm', [`${dir}/m.o`]).toString()
    expect(nm).toMatch(/T _main/)
    expect(nm).toMatch(/T _sum/)
    expect(nm).toMatch(/U _printf/)
  })
})

describe('sandbox profile', () => {
  it('denies network, writes outside the temp folder, the home folder and forking for programs', () => {
    const p = seatbeltProfile({ writable: ['/private/var/folders/x/T/anamnesis-run-1'], home: '/Users/me', readAllow: ['/Users/me/.pyenv/versions/3.12', '/opt/homebrew'], fork: false })
    expect(p).toContain('(deny network*)')
    expect(p).toContain('(deny file-write*)')
    expect(p).toContain('(allow file-write* (subpath "/private/var/folders/x/T/anamnesis-run-1")')
    expect(p).toContain('(deny file-read-data (subpath "/Users/me"))')
    expect(p).toContain('(allow file-read-data (subpath "/Users/me/.pyenv/versions/3.12"))')
    expect(p).not.toContain('/opt/homebrew')
    expect(p).toContain('(deny process-fork)')
    // the allow comes after the deny: in Seatbelt the last matching rule wins
    expect(p.indexOf('(allow file-read-data')).toBeGreaterThan(p.indexOf('(deny file-read-data'))
    expect(seatbeltProfile({ writable: ['/t'], home: '/Users/me', readAllow: [], fork: true })).not.toContain('process-fork')
    expect(seatbeltProfile({ writable: ['/t/a"b'], home: '/h', readAllow: [], fork: true })).toContain('"/t/a\\"b"')
  })

  it('cleans compiler listings', () => {
    expect(cleanAsmListing('\t.file\t"main.c"\n\t.text\nsum:\n\t.cfi_startproc\n\tret\n\t.ident\t"clang"\n\t.section\t".note.GNU-stack","",@progbits')).toBe('\t.text\nsum:\n\tret')
  })
})

describe('run blocks and the tutor', () => {
  it('normalizes run blocks from the shapes models write', () => {
    expect(normalizeBlock({ type: 'run', run: { language: 'Python', source: '```python\nprint(1)\n```', title: 'One', autoRun: true } })).toEqual({
      type: 'run',
      run: { language: 'python', source: 'print(1)\n', title: 'One', caption: null, stdin: null, harness: null, flags: null, emitAsm: false, autoRun: true, linux: false }
    })
    const flat = normalizeBlock({ type: 'run', language: 'c', source: 'int main(){}', md: 'Try -O2' })
    expect(flat?.run?.language).toBe('c')
    expect(flat?.run?.caption).toBe('Try -O2')
    expect(normalizeBlock({ type: 'run', run: { language: 'asm', source: 'ret', harness: 'int main(){}' } })?.run?.harness).toBe('int main(){}')
    expect(normalizeBlock({ type: 'run', run: { language: 'python', source: 'x', harness: 'no' } })?.run?.harness).toBeNull()
    // unknown languages stay readable as plain code
    expect(normalizeBlock({ type: 'run', run: { language: 'rust', source: 'fn main(){}' } })).toEqual({ type: 'code', code: { language: 'rust', source: 'fn main(){}' } })
    expect(normalizeBlock({ type: 'run', run: { language: 'python', source: '  ' } })).toBeNull()
  })

  it('offers run blocks in the schema and run_code only when code can run', () => {
    const props = (blockSchema as { properties: Record<string, unknown> }).properties
    expect(JSON.stringify(props.type)).toContain('"run"')
    expect(props.run).toBeTruthy()
    expect(agentTools({ cheatsheet: false }).some((t) => t.name === 'run_code')).toBe(false)
    expect(agentTools({ cheatsheet: false, runCode: true }).some((t) => t.name === 'run_code')).toBe(true)
  })

  const env: CodeEnv = {
    platform: 'darwin',
    arch: 'arm64',
    sandbox: 'the macOS sandbox',
    toolchains: [
      { language: 'python', available: true, version: 'Python 3.12.4', hint: null },
      { language: 'c', available: true, version: 'Apple clang version 17.0.0', hint: null },
      { language: 'cpp', available: true, version: 'Apple clang version 17.0.0', hint: null },
      { language: 'asm', available: false, version: null, hint: 'needs Rosetta' }
    ],
    pythonPackages: ['numpy 2.1'],
    eigen: false,
    linux: { native: false, docker: true, running: true, version: '29.0', image: 'anamnesis-linux:ubuntu24.04', hint: null }
  }

  it('tells the tutor what this computer runs', () => {
    const line = codeEnvLine(env)!
    expect(line).toContain('macOS arm64')
    expect(line).toContain('Python (Python 3.12.4)')
    expect(line).toContain('numpy 2.1')
    expect(line).toContain('Eigen is not installed')
    expect(line).toContain('Missing: x86-64 assembly')
    expect(line).toContain('Linux x86-64 container')
    const noDocker = codeEnvLine({ ...env, linux: { ...env.linux, running: false, hint: 'start Docker Desktop' } })!
    expect(noDocker).toContain('cannot run now: start Docker Desktop')
    const none = codeEnvLine({ ...env, toolchains: env.toolchains.map((t) => ({ ...t, available: false })) })!
    expect(none).toMatch(/do not use run blocks/)
  })

  it('puts the running-code section in the agent prompt only when code can run', () => {
    const ctx = { mode: 'open' as const, goalConceptId: null, scope: [] }
    const on = buildAgentSystemPrompt(course, graph, emptyLearner(), { ...ctx, code: codeEnvLine(env) }, NOW)
    expect(on).toContain('# Running code (run blocks and run_code)')
    expect(on).toContain('Python packages: numpy 2.1')
    const off = buildAgentSystemPrompt(course, graph, emptyLearner(), ctx, NOW)
    expect(off).not.toContain('# Running code')
    expect(off).toContain('never as run blocks')
  })

  it('describes runs and learner runs for the tutor', () => {
    const base: CodeRunResult = { runId: 'r', ok: true, stage: 'done', exitCode: 0, signal: null, stopped: null, ms: 120, compileOutput: '', stdout: '42\n', stderr: '', images: 1, truncated: false, sandbox: 'x' }
    expect(describeRun(base)).toBe('Exit code 0, 0.12 s.\nstdout:\n42\n\n1 figure(s) shown.')
    expect(describeRun({ ...base, stage: 'compile', ok: false, compileOutput: "main.c:1: error: use of undeclared identifier 'x'", stdout: '', images: 0 })).toMatch(/^Compilation failed[\s\S]*undeclared/)
    expect(describeRun({ ...base, stopped: 'time', ok: false, ms: 10000 })).toMatch(/time limit/)
    expect(describeRun({ ...base, stage: 'unavailable', error: 'Install Python 3.' })).toBe('Could not run: Install Python 3.')
    expect(runsNote(0, [])).toMatch(/did not run/)
    const n = runsNote(3, [{ title: 'Sum', language: 'python', edited: true, source: 'print(2)', summary: 'Exit code 0' }])
    expect(n).toContain('3 times, after changing it')
    expect(n).toContain('print(2)')
  })
})

describe('the runner (real processes)', () => {
  const runner = new CodeRunner()
  const go = async (req: Partial<Parameters<CodeRunner['run']>[0]>): Promise<{ r: CodeRunResult; events: CodeRunEvent[] }> => {
    const events: CodeRunEvent[] = []
    const r = await runner.run({ runId: `t${Math.random()}`, language: 'python', source: '', ...req }, (e) => events.push(e))
    return { r, events }
  }

  it.runIf(has('python3'))('streams python output and stops at the time limit', async () => {
    const { r, events } = await go({ language: 'python', source: 'import sys\nprint("a")\nprint("b", file=sys.stderr)\nprint(input())', stdin: 'typed\n' })
    expect(r.ok).toBe(true)
    expect(r.stdout).toBe('a\ntyped\n')
    expect(r.stderr).toBe('b\n')
    expect(events.some((e) => e.type === 'out' && e.stream === 'stdout')).toBe(true)
    const slow = await go({ language: 'python', source: 'while True: pass', timeoutSec: 1 })
    expect(slow.r.stopped).toBe('time')
    expect(slow.r.ok).toBe(false)
    const tb = await go({ language: 'python', source: 'def f():\n    return 1/0\nf()' })
    expect(tb.r.exitCode).toBe(1)
    expect(tb.r.stderr).toContain('ZeroDivisionError')
    expect(tb.r.stderr).not.toContain('runner.py')
  }, 30000)

  it.runIf(has('python3') && has('python3', ['-c', 'import matplotlib']))('shows matplotlib figures as images', async () => {
    const { r, events } = await go({ language: 'python', source: 'import matplotlib.pyplot as plt\nplt.plot([1,2,3]); plt.show()\nplt.plot([3,1])\n' })
    expect(r.ok).toBe(true)
    expect(r.images).toBe(2)
    expect(events.filter((e) => e.type === 'image').every((e) => e.type === 'image' && e.dataUrl.startsWith('data:image/png;base64,'))).toBe(true)
  }, 60000)

  it.runIf(has('clang') || has('gcc'))('compiles and runs C, reports compiler errors, emits assembly', async () => {
    const ok = await go({ language: 'c', source: '#include <stdio.h>\nint main(void){ for (int i = 0; i < 3; i++) printf("%d\\n", i * i); return 3; }' })
    expect(ok.r.stdout).toBe('0\n1\n4\n')
    expect(ok.r.exitCode).toBe(3)
    expect(ok.events[0]).toMatchObject({ type: 'phase', phase: 'compiling' })
    const bad = await go({ language: 'c', source: 'int main(void){ return x; }' })
    expect(bad.r.stage).toBe('compile')
    expect(bad.r.compileOutput).toMatch(/x/)
    const asm = await go({ language: 'c', source: 'long sq(long x){ return x * x; }', emitAsm: true })
    expect(asm.r.stdout).toMatch(/imul/)
  }, 60000)

  it.runIf(process.platform === 'linux' && process.arch === 'x64' && has('clang'))('links course-style assembly with a C harness', async () => {
    const { r } = await go({
      language: 'asm',
      source: '\t.text\n\t.globl sum\n\t.type sum, @function\nsum:\n\tleaq (%rdi,%rsi), %rax\n\tret\n',
      harness: '#include <stdio.h>\nlong sum(long, long);\nint main(void){ printf("%ld\\n", sum(40, 2)); return 0; }'
    })
    expect(r.stdout).toBe('42\n')
    expect(r.compileOutput).toBe('')
  }, 60000)

  it('refuses unknown languages and empty code', async () => {
    expect((await go({ language: 'rust' as never, source: 'x' })).r.stage).toBe('unavailable')
    expect((await go({ language: 'python', source: '   ' })).r.error).toMatch(/no code/)
  })
})

describe('Linux-only code goes to a Linux x86-64 container', () => {
  it('recognises code that needs Linux', () => {
    expect(needsLinux('asm', '\t.globl _start\n_start:\n\tmovq $60, %rax\n\tsyscall\n')).toBe(true)
    expect(needsLinux('asm', 'f:\n\tmovl $1, %eax\n\tint $0x80\n')).toBe(true)
    expect(needsLinux('asm', '\t.globl sum\nsum:\n\tleaq (%rdi,%rsi), %rax\n\tret # not a syscall\n')).toBe(false)
    expect(needsLinux('c', '#include <sys/syscall.h>\nint main(){}')).toBe(true)
    expect(needsLinux('c', '#include <unistd.h>\nint main(){ return syscall(SYS_getpid) > 0; }')).toBe(true)
    expect(needsLinux('c', '#include <stdio.h>\nint main(){ puts("hi"); }')).toBe(false)
    expect(needsLinux('python', 'import os')).toBe(false)
    expect(definesStart('_start:\n')).toBe(true)
    expect(definesStart('# _start: in a comment\nmain:\n')).toBe(false)
  })

  it('splits streamed output at markers, holding back a marker cut in two', () => {
    expect(splitAtMarker('abc__ANAMNESIS_RUN__\nrest', '__ANAMNESIS_RUN__')).toEqual({ before: 'abc', found: true, after: '\nrest' })
    expect(splitAtMarker('warning\n__ANAM', '__ANAMNESIS_RUN__')).toEqual({ before: 'warning\n', found: false, after: '__ANAM' })
    expect(splitAtMarker('plain text', '__ANAMNESIS_RUN__')).toEqual({ before: 'plain text', found: false, after: '' })
  })

  it('writes the files into the container as text and runs the program under timeout', () => {
    const job = { language: 'asm' as const, source: "_start:\n\tsyscall # it's\n", harness: null, flags: ['-O2', '-lpthread'], emitAsm: false, stdin: null, timeoutSec: 7, linebuf: '/* lb */' }
    const sh = containerScript(job)
    expect(sh).toContain(`echo '${Buffer.from(job.source).toString('base64')}' | base64 -d > prog.s`)
    expect(sh).toContain('gcc -nostdlib -static')
    expect(sh).not.toContain('linebuf.c')
    expect(sh).toContain('timeout -s KILL 7 ./prog')
    const c = containerScript({ ...job, language: 'c', source: 'int main(){}' })
    expect(c).toContain("gcc -std=c17 -g -O0 -fno-omit-frame-pointer -Wall -Wextra '-O2' main.c linebuf.c -o prog -lm '-lpthread'")
    expect(containerScript({ ...job, language: 'c', source: 'int f(){}', emitAsm: true })).not.toContain('./prog')
  })

  const dockerUp = has('docker', ['version', '--format', '{{.Server.Version}}'])
  it.runIf(dockerUp && process.env.ANAMNESIS_DOCKER_TESTS === '1')(
    'runs raw Linux syscalls in the container (set ANAMNESIS_DOCKER_TESTS=1; builds the image once)',
    async () => {
      process.env.ANAMNESIS_LINUX_VIA_DOCKER = '1'
      try {
        const r = await new CodeRunner().run(
          {
            runId: 'docker-test',
            language: 'asm',
            source: '\t.globl _start\n\t.text\n_start:\n\tmovq $1, %rax\n\tmovq $1, %rdi\n\tleaq msg(%rip), %rsi\n\tmovq $3, %rdx\n\tsyscall\n\tmovq $60, %rax\n\tmovq $7, %rdi\n\tsyscall\n\t.data\nmsg: .ascii "hi\\n"\n'
          },
          () => {}
        )
        expect(r.where).toBe('linux-container')
        expect(r.stdout).toBe('hi\n')
        expect(r.exitCode).toBe(7)
        const slow = await new CodeRunner().run({ runId: 'docker-slow', language: 'c', source: 'int main(void){ for(;;); }', target: 'linux', timeoutSec: 1 }, () => {})
        expect(slow.stopped).toBe('time')
      } finally {
        delete process.env.ANAMNESIS_LINUX_VIA_DOCKER
      }
    },
    20 * 60_000
  )
})
