// The x86-64 emulator behind K.asm (src/renderer/src/widgets/asm.js): instruction semantics, flags,
// the stack, faults and Back. Runs the widget file in plain Node with a stand-in window.K.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

type Rec = { jump?: { taken: boolean } } | null
type Machine = {
  regs: bigint[]
  F: Record<string, boolean>
  done: { ok: boolean; msg: string; ret?: boolean } | null
  ip: number
  steps: number
  out: string
  step(): Rec
  back(): boolean
  readRaw(a: number, n: number): bigint
}
type X86 = {
  assemble(src: string, opts?: object): { instrs: unknown[]; syms: Record<string, { addr: number }> }
  Machine: new (prog: unknown, opts?: object) => Machine
  Cache: new (cfg: object) => { access(a: number): { hit: boolean; kind: string; set: number; tag: number }; hits: number; misses: number }
}

const src = readFileSync(resolve('src/renderer/src/widgets/asm.js'), 'utf8')
const win: { K: { x86?: X86; _report?: unknown } } = { K: {} }
new Function('window', src)(win)
const x86 = win.K.x86!

const R = { rax: 0, rbx: 1, rcx: 2, rdx: 3, rsi: 4, rdi: 5, rbp: 6, rsp: 7 } as const
function run(code: string, opts: object = {}, max = 10000): Machine {
  const m = new x86.Machine(x86.assemble(code, opts), opts)
  for (let i = 0; i < max && !m.done; i++) m.step()
  return m
}
const s64 = (v: bigint): bigint => (v >= 1n << 63n ? v - (1n << 64n) : v)

describe('x86-64 stepper core', () => {
  it('runs a function with arguments and returns to the caller', () => {
    const m = run(
      `
      sum:
        leaq (%rdi,%rsi,2), %rax   # rax = a + 2b
        addq $3, %rax
        ret`,
      { regs: { rdi: 5, rsi: 7 } }
    )
    expect(m.done?.ret).toBe(true)
    expect(m.regs[R.rax]).toBe(22n)
  })

  it('zero-extends 32-bit writes and keeps the upper bits on 8/16-bit writes', () => {
    const m = run(`
      movq $-1, %rax
      movl $5, %eax
      movq $-1, %rbx
      movb $0, %bl
      movq $-1, %rcx
      movw $0x1234, %cx
      movq $0, %rdx
      movb $0x7f, %dh
    `)
    expect(m.regs[R.rax]).toBe(5n)
    expect(m.regs[R.rbx]).toBe(0xffffffffffffff00n)
    expect(m.regs[R.rcx]).toBe(0xffffffffffff1234n)
    expect(m.regs[R.rdx]).toBe(0x7f00n)
  })

  it('sets the condition codes like the hardware (CS:APP examples)', () => {
    const m = new x86.Machine(x86.assemble(`
      movb $0x7f, %al
      addb $1, %al      # signed overflow, no carry
      movb $0xff, %bl
      addb $1, %bl      # carry and zero, no overflow
      movl $3, %ecx
      cmpl $5, %ecx     # 3 - 5: negative, borrow
    `))
    m.step()
    m.step()
    expect([m.F.OF, m.F.CF, m.F.SF, m.F.ZF]).toEqual([true, false, true, false])
    m.step()
    m.step()
    expect([m.F.OF, m.F.CF, m.F.ZF]).toEqual([false, true, true])
    m.step()
    m.step()
    expect([m.F.SF, m.F.CF, m.F.ZF, m.F.OF]).toEqual([true, true, false, false])
  })

  it('takes signed and unsigned jumps by the flags', () => {
    const code = (j: string): string => `
      movq $-1, %rax
      cmpq $1, %rax
      ${j} .Lyes
      movq $0, %rbx
      ret
    .Lyes:
      movq $1, %rbx
      ret`
    expect(run(code('jl')).regs[R.rbx]).toBe(1n) // -1 < 1 signed
    expect(run(code('jb')).regs[R.rbx]).toBe(0n) // 0xff..ff is not below 1 unsigned
    expect(run(code('ja')).regs[R.rbx]).toBe(1n)
    expect(run(code('jge')).regs[R.rbx]).toBe(0n)
  })

  it('runs a loop over an array in memory', () => {
    const m = run(
      `
      # long sum(long *a, long n)
      sum:
        movl $0, %eax
        movl $0, %ecx
      .L3:
        cmpq %rsi, %rcx
        jge .L2
        addq (%rdi,%rcx,8), %rax
        addq $1, %rcx
        jmp .L3
      .L2:
        ret`,
      { regs: { rdi: 'a', rsi: 4 }, memory: [{ label: 'a', type: 'quad', values: [3, -1, 10, 7] }] }
    )
    expect(m.regs[R.rax]).toBe(19n)
  })

  it('builds stack frames with call, push, leave and ret', () => {
    const m = run(`
      main:
        pushq %rbp
        movq %rsp, %rbp
        subq $16, %rsp
        movl $6, -4(%rbp)
        movl -4(%rbp), %edi
        call square
        leave
        ret
      square:
        movl %edi, %eax
        imull %edi, %eax
        ret
    `)
    expect(m.done?.ret).toBe(true)
    expect(m.regs[R.rax]).toBe(36n)
    expect(m.regs[R.rsp]).toBe(0x7fffffffe000n) // the caller's rsp after ret
  })

  it('reads data sections, rip-relative addresses and jump tables', () => {
    const m = run(
      `
        .section .rodata
      .L4:
        .quad .L1
        .quad .L2
        .quad .L1
        .text
      sw:
        movq %rdi, %rax
        jmp *.L4(,%rax,8)
      .L1:
        movl $100, %eax
        ret
      .L2:
        leaq msg(%rip), %rax
        movsbl (%rax), %eax
        ret
        .data
      msg:
        .string "Hi"`,
      { regs: { rdi: 1 } }
    )
    expect(m.regs[R.rax]).toBe(BigInt('H'.charCodeAt(0)))
  })

  it('divides with cqto/idiv and multiplies into rdx:rax', () => {
    const m = run(`
      movq $-7, %rax
      cqto
      movq $2, %rcx
      idivq %rcx
      movq %rax, %rsi
      movq %rdx, %rdi
      movq $0x100000000, %rax
      movq $0x100000000, %rcx
      mulq %rcx
    `)
    expect(s64(m.regs[R.rsi])).toBe(-3n)
    expect(s64(m.regs[R.rdi])).toBe(-1n)
    expect(m.regs[R.rdx]).toBe(1n)
    expect(m.regs[R.rax]).toBe(0n)
  })

  it('shifts: sar keeps the sign, shr fills zeros, %cl counts', () => {
    const m = run(`
      movq $-16, %rax
      sarq $2, %rax
      movq $-16, %rbx
      shrq $60, %rbx
      movb $3, %cl
      movl $1, %edx
      sall %cl, %edx
      movzbl %cl, %esi
      movslq %eax, %rdi
    `)
    expect(s64(m.regs[R.rax])).toBe(-4n)
    expect(m.regs[R.rbx]).toBe(15n)
    expect(m.regs[R.rdx]).toBe(8n)
    expect(m.regs[R.rsi]).toBe(3n)
    expect(s64(m.regs[R.rdi])).toBe(-4n)
  })

  it('faults on a null dereference, a smashed return address and division by zero', () => {
    expect(run('movq $0, %rax\nmovq (%rax), %rbx').done?.msg).toMatch(/Segmentation fault/)
    expect(run('movq $0x41414141, (%rsp)\nret').done?.msg).toMatch(/return address/)
    expect(run('movl $0, %ecx\nmovl $1, %eax\ncltd\nidivl %ecx').done?.msg).toMatch(/division by zero/)
  })

  it('steps back exactly', () => {
    const m = new x86.Machine(x86.assemble('pushq $7\nmovq $3, %rax\naddq %rax, (%rsp)\npopq %rbx'))
    for (let i = 0; i < 4; i++) m.step()
    expect(m.regs[R.rbx]).toBe(10n)
    const sp = m.regs[R.rsp]
    m.back()
    m.back()
    expect(m.readRaw(Number(sp) - 8, 8)).toBe(7n)
    expect(m.regs[R.rbx]).toBe(0n)
    expect(m.ip).toBe(2)
  })

  it('prints with write and ends with exit', () => {
    const m = run(
      `
      _start:
        movl $1, %eax
        movl $1, %edi
        leaq msg(%rip), %rsi
        movl $3, %edx
        syscall
        movl $60, %eax
        movl $2, %edi
        syscall
        .data
      msg: .ascii "ok\\n"`,
      { entry: '_start' }
    )
    expect(m.out).toBe('ok\n')
    expect(m.done?.msg).toMatch(/exit\(2\)/)
  })

  it('explains mistakes in the code when it opens', () => {
    expect(() => x86.assemble('movl %rax, %ebx')).toThrow(/size mismatch/)
    expect(() => x86.assemble('mov $1, (%rax)')).toThrow(/size suffix/)
    expect(() => x86.assemble('movq (%rax), (%rbx)')).toThrow(/memory-to-memory/)
    expect(() => x86.assemble('call printf')).toThrow(/only runs code in this snippet/)
    expect(() => x86.assemble('jne .Lnope')).toThrow(/no such label/)
    expect(() => x86.assemble('frobq %rax')).toThrow(/line 1: .*frobq/)
  })

  it('accepts gcc -S output with its directives', () => {
    const m = run(
      `	.file	"t.c"
	.text
	.globl	f
	.type	f, @function
f:
.LFB0:
	.cfi_startproc
	endbr64
	leal	(%rdi,%rdi,2), %eax
	sall	$2, %eax
	ret
	.cfi_endproc
.LFE0:
	.size	f, .-f
	.ident	"GCC: (Ubuntu 13.2.0) 13.2.0"
	.section	.note.GNU-stack,"",@progbits`,
      { regs: { rdi: 5 } }
    )
    expect(m.regs[R.rax]).toBe(60n)
  })
})

describe('cache simulator', () => {
  it('counts hits, cold and conflict misses', () => {
    const c = new x86.Cache({ sets: 2, ways: 1, block: 16 })
    expect(c.access(0).kind).toBe('cold')
    expect(c.access(4).hit).toBe(true)
    expect(c.access(32).kind).toBe('cold') // same set 0, evicts block 0
    const again = c.access(0)
    expect(again.kind).toBe('conflict') // a fully associative cache of 2 lines would have kept it
    expect([c.hits, c.misses]).toEqual([1, 3])
  })
})

describe('tutor prompt', () => {
  it('teaches K.asm and K.cache only in machine-level courses', async () => {
    const { buildAgentSystemPrompt } = await import('../../src/shared/agentTools')
    const { machineLevelCourse } = await import('../../src/shared/asmDoc')
    const { course, emptyLearner, graph, NOW } = await import('./helpers')
    const ctx = { mode: 'open' as const, goalConceptId: null, scope: [] }
    expect(machineLevelCourse(course)).toBe(false)
    expect(buildAgentSystemPrompt(course, graph, emptyLearner(), ctx, NOW)).not.toContain('K.asm')
    const spca = { ...course, id: 'spca', builtin: false, title: 'Systems Programming and Computer Architecture', short: 'SPCA' }
    expect(machineLevelCourse(spca)).toBe(true)
    expect(buildAgentSystemPrompt(spca, graph, emptyLearner(), ctx, NOW)).toContain('# Machine-level widgets (widget blocks: K.asm and K.cache)')
  })
})
