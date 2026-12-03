import { describe, expect, it } from 'vitest'
import { handoutTasks, labTitle, parseLabReadme, withHandouts, type LabFound } from '../../src/shared/handout'
import type { FolderFile } from '../../src/shared/types'

const NOW = new Date('2026-12-03T12:00:00Z')

const LAB_README = `*****************
The Widget Lab
Directions to Students
*****************

Your goal is to change your copy of widget.c so that all tests pass.

Files:
Makefile    - builds the tests
widget.c    - The file you will be modifying and handing in
widget.h    - Header file
runtests.c  - The test driver
`

const DEMO_README = `# Demo: building a library

main.c calls two functions. First compile helper.c with gcc -c, then link it.
`

function labEntry(rel: string, lab: Partial<LabFound> = {}): FolderFile {
  return {
    path: `/course/${rel}`,
    rel,
    name: rel.split('/').pop() ?? rel,
    size: 0,
    mtimeMs: 1,
    lab: { readme: LAB_README, file: { name: 'widget.c', text: '/* puzzle 1: ... */\nint puzzle1(int x) { return 0; }' }, title: 'The Widget Lab', sources: ['runtests.c', 'widget.c', 'widget.h'], ...lab }
  }
}
const pdf = (rel: string): FolderFile => ({ path: `/course/${rel}`, rel, name: rel.split('/').pop() ?? rel, size: 10, mtimeMs: 1 })

describe('labs handed out as a folder', () => {
  it('reads a lab README: the file to hand in and the title; demos are not labs', () => {
    expect(parseLabReadme(LAB_README)).toEqual({ file: 'widget.c', title: 'The Widget Lab' })
    expect(parseLabReadme('# Allocator\n\nalloc.{c,h}\n  Your package. alloc.c is the file that you\n  will be handing in, and the only file you should modify.\n\ndriver.c\n  The driver')?.file).toBe('alloc.c')
    expect(parseLabReadme(DEMO_README)).toBeNull()
    expect(labTitle('widgetlab-handout', { title: null })).toBe('Widgetlab')
    expect(labTitle('x', { title: 'The Widget Lab' })).toBe('Widget Lab')
  })

  it('makes a problem set of a lab no assignment PDF describes, once per content', () => {
    const files = [pdf('Handouts/week6/assignment4.pdf'), labEntry('Handouts/week6/widgetlab-handout'), pdf('Handouts/week12/assignment10.pdf'), labEntry('Handouts/week12/widgetlab-handout')]
    const texts: Record<string, string> = { '/course/Handouts/week6/assignment4.pdf': 'Assembly exercises', '/course/Handouts/week12/assignment10.pdf': 'Caches' }
    const tasks = handoutTasks(files, { online: [] }, [], (p) => texts[p] ?? '', [], NOW)
    expect(tasks).toHaveLength(1)
    expect(tasks[0].title).toBe('Widget Lab')
    expect(tasks[0].platform).toBe('Handout')
    expect(tasks[0].handout?.file).toBe('widget.c')
    expect(tasks[0].statement).toContain('puzzle1')
    expect(tasks[0].statement).toContain('Directions to Students')
    // known by folder or content: nothing new
    const prep = withHandouts({ online: [] } as never, tasks)
    expect(handoutTasks(files, prep, [], (p) => texts[p] ?? '', [], NOW)).toHaveLength(0)
  })

  it('leaves a lab to the PDF next to it that describes it, and waits for unread PDFs', () => {
    const files = [pdf('week5/assignment3.pdf'), labEntry('week5/widgetlab-handout')]
    expect(handoutTasks(files, { online: [] }, [], () => 'Copy widgetlab-handout.tar and start', [], NOW)).toHaveLength(0)
    expect(handoutTasks(files, { online: [] }, [], () => 'You only hand in widget.c', [], NOW)).toHaveLength(0)
    expect(handoutTasks(files, { online: [] }, [], () => null, [], NOW)).toHaveLength(0)
    expect(handoutTasks(files, { online: [] }, ['/course/week5/widgetlab-handout'], () => '', [], NOW)).toHaveLength(0)
    expect(handoutTasks(files, { online: [] }, [], () => 'Unrelated', [], NOW)).toHaveLength(1)
  })
})
