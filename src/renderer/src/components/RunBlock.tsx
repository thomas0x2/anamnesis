// A run block: code the tutor wrote that the learner can edit and run on their own computer, with the output
// streaming in live (stdout, stderr, compiler messages, matplotlib figures). The runner is src/node/codeRunner.ts.
import { describeRun, RUN_LANGUAGE_LABEL, type CodeRunEvent, type CodeRunResult } from '@shared/codeRun'
import type { RunSpec } from '@shared/types'
import { uid } from '@shared/util'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { useApp } from '../engine/app'
import { useStore } from '../engine/store'
import { CODE_RUN_EVENT, type CodeRunDetail } from '../widgets/events'
import { Icon } from './Icon'
import { Markdown } from './Markdown'

type Chunk = { kind: 'stdout' | 'stderr' | 'compile'; text: string } | { kind: 'image'; src: string }
type Phase = 'idle' | 'compiling' | 'running'

const SHOWN_CHARS = 120_000

function append(chunks: Chunk[], e: CodeRunEvent): Chunk[] {
  if (e.type === 'image') return [...chunks, { kind: 'image', src: e.dataUrl }]
  if (e.type !== 'out' || !e.text) return chunks
  const shown = chunks.reduce((n, c) => n + (c.kind === 'image' ? 0 : c.text.length), 0)
  if (shown >= SHOWN_CHARS) return chunks
  const text = e.text.slice(0, SHOWN_CHARS - shown)
  const last = chunks[chunks.length - 1]
  if (last && last.kind === e.stream) return [...chunks.slice(0, -1), { kind: last.kind, text: last.text + text }]
  return [...chunks, { kind: e.stream, text }]
}

function statusText(r: CodeRunResult): string {
  const s = `${(r.ms / 1000).toFixed(r.ms < 10_000 ? 2 : 1)} s`
  if (r.stage === 'unavailable') return r.error ?? 'Could not run'
  if (r.stage === 'compile') return r.stopped === 'stopped' ? 'Stopped' : r.stopped === 'time' ? 'Compiler took too long' : 'Did not compile'
  if (r.stopped === 'time') return `Stopped at the time limit · ${s}`
  if (r.stopped === 'memory') return 'Stopped: used too much memory'
  if (r.stopped === 'output') return 'Stopped: too much output'
  if (r.stopped === 'stopped') return `Stopped · ${s}`
  if (r.signal) return `Crashed (${r.signal}) · ${s}`
  return `Exit ${r.exitCode ?? '?'} · ${s}`
}

const where = (r: CodeRunResult | null): string => (r?.where === 'linux-container' ? ' · Linux (Docker)' : '')

export function RunBlock({ spec, caption }: { spec: RunSpec; caption?: string | null }): ReactElement {
  const app = useApp()
  const enabled = useStore(app.settings, (s) => s.learning.runCode !== false)
  const canRun = !!app.backend.codeRun && enabled
  const [source, setSource] = useState(spec.source)
  const [stdin, setStdin] = useState(spec.stdin ?? '')
  const [showInput, setShowInput] = useState(!!spec.stdin)
  const [chunks, setChunks] = useState<Chunk[]>([])
  const [phase, setPhase] = useState<Phase>('idle')
  const [result, setResult] = useState<CodeRunResult | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const current = useRef<string | null>(null)
  const mounted = useRef(true)
  const autoRan = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (current.current) void app.backend.codeStop?.(current.current)
    }
  }, [app])

  useEffect(() => {
    if (phase === 'idle') return
    const t0 = Date.now()
    const t = setInterval(() => setElapsed(Date.now() - t0), 100)
    return () => clearInterval(t)
  }, [phase])

  const run = async (): Promise<void> => {
    if (!app.backend.codeRun || current.current) return
    const runId = uid('run_')
    current.current = runId
    setChunks([])
    setResult(null)
    setElapsed(0)
    setPhase(spec.language === 'python' ? 'running' : 'compiling')
    const r = await app.backend.codeRun(
      { runId, language: spec.language, source, stdin: showInput ? stdin : spec.stdin ?? null, harness: spec.harness ?? null, flags: spec.flags ?? null, emitAsm: spec.emitAsm ?? null, target: spec.linux ? 'linux' : null },
      (e) => {
        if (!mounted.current || current.current !== runId) return
        if (e.type === 'phase') setPhase(e.phase)
        else setChunks((c) => append(c, e))
      }
    ).catch((e: unknown): CodeRunResult => ({ runId, ok: false, stage: 'unavailable', error: String((e as Error)?.message ?? e), exitCode: null, signal: null, stopped: null, ms: 0, compileOutput: '', stdout: '', stderr: '', images: 0, truncated: false, sandbox: '' }))
    current.current = null
    const edited = source !== spec.source
    window.dispatchEvent(
      new CustomEvent<CodeRunDetail>(CODE_RUN_EVENT, {
        detail: { title: spec.title ?? null, language: spec.language, edited, source: edited ? source.slice(0, 4000) : null, summary: describeRun(r, 1200) }
      })
    )
    if (!mounted.current) return
    setPhase('idle')
    setResult(r)
  }

  const stop = (): void => {
    if (current.current) void app.backend.codeStop?.(current.current)
  }

  useEffect(() => {
    if (spec.autoRun && canRun && !autoRan.current) {
      autoRan.current = true
      void run()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canRun])

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      if (phase === 'idle') void run()
      return
    }
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      const ta = e.currentTarget
      const indent = spec.language === 'python' ? '    ' : spec.language === 'asm' ? '\t' : '  '
      const { selectionStart: a, selectionEnd: b } = ta
      const next = source.slice(0, a) + indent + source.slice(b)
      setSource(next)
      requestAnimationFrame(() => ta.setSelectionRange(a + indent.length, a + indent.length))
    }
    // keep the card's own shortcuts (answer, continue) out of the editor
    e.stopPropagation()
  }

  const lines = source.split('\n').length
  const busy = phase !== 'idle'
  const label = spec.emitAsm ? `${RUN_LANGUAGE_LABEL[spec.language]} → x86-64 assembly` : RUN_LANGUAGE_LABEL[spec.language]
  return (
    <div className="demo run-block">
      <div className="demo-head">
        <Icon name="play" size={15} style={{ color: 'var(--accent-text)' }} />
        <span className="demo-name">{spec.title || 'Run it'}</span>
        <span className="run-lang">{label}</span>
      </div>
      {caption && (
        <div className="small" style={{ color: 'var(--text-2)', marginBottom: 8 }}>
          <Markdown text={caption} inline />
        </div>
      )}
      <div className="run-editor">
        <div className="run-gutter" aria-hidden>
          {Array.from({ length: lines }, (_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <textarea
          className="run-code"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          onKeyDown={onKey}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={lines}
          wrap="off"
          readOnly={!canRun}
          aria-label="code"
        />
      </div>
      {spec.harness && (
        <details className="run-harness">
          <summary className="small">C harness (main)</summary>
          <pre className="code-block">{spec.harness}</pre>
        </details>
      )}
      {showInput && canRun && (
        <label className="run-stdin">
          <span className="small">Input (stdin)</span>
          <textarea value={stdin} onChange={(e) => setStdin(e.target.value)} onKeyDown={(e) => e.stopPropagation()} rows={Math.min(6, Math.max(2, stdin.split('\n').length))} spellCheck={false} />
        </label>
      )}
      {canRun ? (
        <div className="run-bar">
          {busy ? (
            <button className="btn sm" onClick={stop}>
              <Icon name="stop" size={13} /> Stop
            </button>
          ) : (
            <button className="btn sm primary run-go" onClick={() => void run()} title="Run (⌘↩ / Ctrl+Enter)">
              <span className="run-point" /> {result ? 'Run again' : 'Run'}
            </button>
          )}
          {source !== spec.source && !busy && (
            <button className="btn sm ghost" onClick={() => setSource(spec.source)}>
              Reset
            </button>
          )}
          {!showInput && !busy && (
            <button className="btn sm ghost" onClick={() => setShowInput(true)}>
              Input
            </button>
          )}
          <span className={`run-status ${result && !result.ok ? 'bad' : ''} ${result?.stage === 'unavailable' ? 'long' : ''}`} title={result?.sandbox ? `Isolated with ${result.sandbox}` : undefined}>
            {busy ? `${phase === 'compiling' ? 'Compiling' : 'Running'}… ${(elapsed / 1000).toFixed(1)} s` : result ? `${statusText(result)}${result.stage !== 'unavailable' ? where(result) : ''}` : spec.linux ? 'Runs in Linux (Docker), sandboxed' : 'Runs on this computer, sandboxed'}
          </span>
        </div>
      ) : (
        <div className="run-bar">
          <span className="run-status">{!app.backend.codeRun ? 'Running code works in the desktop app.' : 'Running code is off (Settings → Learning).'}</span>
        </div>
      )}
      {(chunks.length > 0 || busy) && (
        <div className="run-output" aria-live="polite">
          {chunks.map((c, i) =>
            c.kind === 'image' ? <img key={i} src={c.src} alt={`figure ${i + 1}`} /> : (
              <pre key={i} className={`run-${c.kind}`}>
                {c.text}
              </pre>
            )
          )}
          {busy && <span className="run-caret" />}
        </div>
      )}
      {result && !busy && result.ok && !chunks.length && <div className="run-output empty small">No output.</div>}
      {result && !busy && result.error && result.stage !== 'unavailable' && <div className="run-output small run-error">{result.error}</div>}
    </div>
  )
}
