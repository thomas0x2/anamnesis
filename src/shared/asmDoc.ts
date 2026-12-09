// The tutor's documentation of the machine-level widgets (src/renderer/src/widgets/asm.js): K.asm,
// an x86-64 step-through card, and K.cache, a cache simulator. Only courses about machine-level code
// get it (systems programming, computer architecture, assembly), so other courses pay no prompt tokens.
import type { Course } from './types'

export const ASM_WIDGET_DOC = String.raw`# Machine-level widgets (widget blocks: K.asm and K.cache)
Two ready-made widgets for code at the machine level. Each is the whole widget: widget.code is one call to K.asm or K.cache, never mixed with K.demo.
K.asm steps through x86-64 assembly in AT&T syntax (gcc -S and objdump notation, as in CS:APP) on a simulated CPU: the learner presses Step (or →) and sees the instruction run, the registers, condition codes, the stack and memory change (changes in vermilion) and one line saying what happened and why ("jump taken because SF≠OF (signed <)", "compares 3 with 5"). They can step Back, Run to a breakpoint (click a line number), Step over a call, and Edit the code and rerun it. Faults are shown, not thrown: a null dereference, a smashed return address, division by zero. The stepper is exact for what it runs but is not a real machine: code addresses are illustrative (instruction i at 0x401100 + 4·i), the stack starts at 0x7fffffffdff8 with a return address to "the caller", there are no library calls (a call must go to a label in the snippet) and no floating point (SSE). Use run blocks (when offered) for real programs and output.
K.asm({
  code: "...",  // AT&T assembly; labels, comments and gcc directives are fine; .data/.rodata with .quad/.long/.word/.byte/.string/.zero for globals, jump tables (.quad .L3) and strings
  regs: { rdi: 5, rsi: "a" },  // initial registers; a name stands for its address (a memory block or data label); unset ones are 0
  memory: [{ label: "a", type: "int", values: [3, 1, 4] }],  // blocks the code can use by name (movl a(,%rcx,4), %eax) or through regs; type char, short, int, long (8 bytes, as in C) or a size 1/2/4/8; values a list, or a string for chars; optional addr, count; shown as cells
  c: "C source",  // optional: shown above the assembly, for "which C matches this?" and compiler-output reading
  entry: "label",  // where to start (default: the first instruction); "_start" programs end with syscall exit (60), write (1) prints
  stack: [7, 8],  // optional 8-byte values above the return address (arguments 7 and up)
  show: ["rax", "rdi"],  // registers to list (default: the ones the code uses, plus rax when it returns)
  breakpoints: [".L3"], start: ".L3" or a step count,  // optional: open with breakpoints, or already run up to a label
  predict: true,  // after each Step the changed values show "?" until the learner presses Reveal: they predict every step
  cache: { sets: 4, ways: 1, block: 16 },  // optional: run the code's memory accesses (not the stack) through a cache and show it
  title: "sum loop", editable: true
})
K.cache visualizes a loop's memory accesses through a cache (row-major arrays, LRU, write-allocate): array cells turn green on a hit and red on a miss, the cache table shows each set's lines with their tags and contents, every access says set, tag, offset and the kind of miss (cold, conflict, capacity), with hit and miss counts per array. Step, Back, Play, To the end.
K.cache({
  sets: 4, ways: 1, block: 16,  // block size in bytes; sets × ways × block = cache size
  arrays: { a: { dims: [4, 8], type: "int" }, b: { dims: [8, 4], type: "int", addr: 128 } },  // placed one after another from address 0 unless addr is given
  loop(touch) { for (let i = 0; i < 4; i++) for (let j = 0; j < 8; j++) touch("a", i, j) }  // touch(name, ...indices) per access, add "w" as the last argument for a write; touch(address) also works
})
Use K.asm when the point is what machine code does: instruction semantics (mov sizes and zero extension, lea as arithmetic, shifts, imul/idiv with cqto), condition codes and jumps (signed vs unsigned compares, loops, cmov), procedures (call/ret, push/pop, stack frames with %rbp, callee- vs caller-saved registers, the argument registers %rdi %rsi %rdx %rcx %r8 %r9), arrays, structs and pointer arithmetic (addressing modes), switch statements with jump tables, buffer overflows (overwrite the return address and watch ret fault), and reverse-engineering compiled code (show the C next to it, or ask which C it was). Keep snippets to one function or loop, under ~25 instructions, with a short comment on the lines that matter. Use K.cache for locality, stride, loop order (row- vs column-wise), blocking, and conflict misses between arrays whose addresses map to the same sets; match the course's cache parameters when an exercise gives them.
Let the learner do the predicting: before showing the stepper, ask (numeric or free) what a register holds after the code, or whether a jump is taken; then show K.asm to check, or use predict: true to make every step a prediction. For cache questions ask for the miss rate first, then show K.cache. Never show a K.asm or K.cache widget on a card whose answer it gives away.`

const MACHINE_LEVEL = /assembl|x86|machine[- ]?(level|code|program)|instruction set|\bISA\b|\bregisters?\b|calling convention|stack frame|\bcache|memory hierarch|systems? programming|computer (architecture|systems|organi[sz]ation)|rechnerarchitektur|systemprogrammierung|maschinen/i

/** Whether a course is about machine-level code, so the tutor should know K.asm and K.cache. */
export function machineLevelCourse(course: Pick<Course, 'title' | 'short' | 'exam' | 'chapters' | 'concepts'>): boolean {
  const text = [course.title, course.short, course.exam?.format, course.exam?.codeLanguage, ...(course.chapters ?? []).map((c) => c.title), ...(course.concepts ?? []).map((c) => c.title)].filter(Boolean).join('\n')
  return MACHINE_LEVEL.test(text)
}
