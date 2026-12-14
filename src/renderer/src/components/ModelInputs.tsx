// Debug mode: what the model got as input on each call, split into sections with token estimates next to what
// the provider reported, plus which sections cost the most over all logged calls (Settings → Debug).
import { aggregate, GROUP_LABEL, type InputGroup, type InputSection, type ModelInputRecord, type ModelInputSummary } from '@shared/modelInputs'
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import { useApp } from '../engine/app'
import { Icon } from './Icon'
import { Modal } from './Modal'

const GROUP_ORDER: InputGroup[] = ['system', 'tools', 'history', 'prompt', 'schema', 'files']
const PROVIDER: Record<string, string> = { claude: 'Claude', gemini: 'Gemini', openai: 'OpenAI' }

export const fmtTokens = (n: number): string => (n >= 10_000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)))

function when(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function what(r: ModelInputSummary): string {
  return r.type === 'agent' ? 'Tutor' : r.kind === 'map' ? 'Course map' : r.kind === 'grade' || r.kind === 'work' ? 'Grading' : r.kind === 'step' ? 'Tutor step' : r.kind ?? 'Call'
}

function Bar({ share }: { share: number }): ReactElement {
  return (
    <span className="mi-bar" aria-hidden>
      <span style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }} />
    </span>
  )
}

/** The base the shares are taken of: what the provider reported, or the estimate when it reported nothing. */
const baseOf = (r: Pick<ModelInputSummary, 'promptTokens' | 'estTokens'>): number => Math.max(r.promptTokens ?? 0, r.estTokens, 1)

function SectionRow({ s, base, open, onToggle, text }: { s: Omit<InputSection, 'text'>; base: number; open: boolean; onToggle: () => void; text: string | null }): ReactElement {
  return (
    <>
      <button className={`mi-row ${open ? 'open' : ''}`} onClick={onToggle} title="Show what was sent">
        <span className="mi-label">
          {s.label}
          {s.count && s.count > 1 ? <span className="muted"> ×{s.count}</span> : null}
        </span>
        <Bar share={s.tokens / base} />
        <span className="mi-num">
          {s.tokens ? `${s.rough ? '≈' : ''}${fmtTokens(s.tokens)}` : s.rough ? '?' : '0'}
        </span>
        <span className="mi-pct muted">{s.tokens ? `${((s.tokens / base) * 100).toFixed(1)}%` : ''}</span>
      </button>
      {open && <pre className="mi-text">{text === null ? 'Loading…' : text || '(empty)'}</pre>}
    </>
  )
}

function Detail({ sum }: { sum: ModelInputSummary }): ReactElement {
  const app = useApp()
  const [full, setFull] = useState<ModelInputRecord | null>(null)
  const [open, setOpen] = useState<Set<number>>(new Set())
  useEffect(() => {
    setFull(null)
    setOpen(new Set())
    void app.backend.modelInput?.(sum.id).then(setFull)
  }, [app, sum.id])
  const base = baseOf(sum)
  const indexed = sum.sections.map((s, i) => ({ s, i }))
  const gap = (sum.promptTokens ?? 0) - sum.estTokens
  return (
    <div className="mi-detail">
      <div className="mi-head">
        <div>
          <b>{what(sum)}</b> · {PROVIDER[sum.provider] ?? sum.provider}
          {sum.via === 'cli' ? ' (CLI)' : ''} · {sum.model ?? 'default model'} · {when(sum.at)}
          {!sum.ok && <span className="bad"> · failed</span>}
        </div>
        <div className="mi-stats">
          <span>
            Reported input <b>{sum.promptTokens == null ? '–' : fmtTokens(sum.promptTokens)}</b>
          </span>
          <span>
            cached <b>{sum.cachedTokens == null ? '–' : fmtTokens(sum.cachedTokens)}</b>
          </span>
          {sum.cacheWriteTokens ? (
            <span>
              written to cache <b>{fmtTokens(sum.cacheWriteTokens)}</b>
            </span>
          ) : null}
          <span>
            output <b>{sum.outputTokens == null ? '–' : fmtTokens(sum.outputTokens)}</b>
          </span>
          <span>
            estimated from sections <b>{fmtTokens(sum.estTokens)}</b>
          </span>
        </div>
        {sum.note && <div className="tiny muted">{sum.note}</div>}
      </div>
      {GROUP_ORDER.map((g) => {
        const rows = indexed.filter((x) => x.s.group === g)
        if (!rows.length) return null
        const total = rows.reduce((a, x) => a + x.s.tokens, 0)
        return (
          <div key={g} className="mi-group">
            <div className="mi-group-head">
              <span>{GROUP_LABEL[g]}</span>
              <span className="mi-num">{fmtTokens(total)}</span>
              <span className="mi-pct">{((total / base) * 100).toFixed(1)}%</span>
            </div>
            {rows
              .slice()
              .sort((a, b) => (g === 'system' ? a.i - b.i : b.s.tokens - a.s.tokens))
              .map(({ s, i }) => (
                <SectionRow
                  key={i}
                  s={s}
                  base={base}
                  open={open.has(i)}
                  text={full ? (full.sections[i]?.text ?? '') : null}
                  onToggle={() =>
                    setOpen((o) => {
                      const n = new Set(o)
                      if (n.has(i)) n.delete(i)
                      else n.add(i)
                      return n
                    })
                  }
                />
              ))}
          </div>
        )
      })}
      {sum.promptTokens != null && Math.abs(gap) > Math.max(50, sum.estTokens * 0.03) && (
        <div className="mi-group">
          <div className="mi-group-head">
            <span>{gap > 0 ? (sum.via === 'cli' ? 'Not visible to the app (CLI prompt, tools, earlier turns)' : 'Not attributed (reasoning data, formatting, estimate error)') : 'Estimate above the reported count'}</span>
            <span className="mi-num">{gap > 0 ? fmtTokens(gap) : `−${fmtTokens(-gap)}`}</span>
            <span className="mi-pct">{gap > 0 ? `${((gap / base) * 100).toFixed(1)}%` : ''}</span>
          </div>
        </div>
      )}
    </div>
  )
}

function Totals({ list }: { list: ModelInputSummary[] }): ReactElement {
  const rows = useMemo(() => aggregate(list).slice(0, 12), [list])
  const reported = list.reduce((a, r) => a + (r.promptTokens ?? 0), 0)
  const cached = list.reduce((a, r) => a + (r.cachedTokens ?? 0), 0)
  const est = list.reduce((a, r) => a + r.estTokens, 0)
  const base = Math.max(reported, est, 1)
  return (
    <div className="mi-detail">
      <div className="mi-head">
        <div>
          <b>All {list.length} logged calls</b>
        </div>
        <div className="mi-stats">
          <span>
            Reported input <b>{fmtTokens(reported)}</b>
          </span>
          <span>
            cached <b>{fmtTokens(cached)}</b>
            {reported ? ` (${((cached / reported) * 100).toFixed(0)}%)` : ''}
          </span>
          <span>
            estimated <b>{fmtTokens(est)}</b>
          </span>
        </div>
        <div className="tiny muted">The sections that cost the most input over these calls (a section sent on every call counts every time). Pick a call on the left to see exactly what it sent.</div>
      </div>
      <div className="mi-group">
        {rows.map((r) => (
          <div key={`${r.group}:${r.label}`} className="mi-row static">
            <span className="mi-label">
              <span className="muted">{GROUP_LABEL[r.group]} · </span>
              {r.label}
              <span className="muted"> ×{r.calls}</span>
            </span>
            <Bar share={r.tokens / base} />
            <span className="mi-num">{fmtTokens(r.tokens)}</span>
            <span className="mi-pct muted">{((r.tokens / base) * 100).toFixed(1)}%</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ModelInputsModal({ onClose }: { onClose: () => void }): ReactElement {
  const app = useApp()
  const [list, setList] = useState<ModelInputSummary[] | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const load = useCallback(() => {
    void app.backend.modelInputs?.(300).then(setList, () => setList([]))
  }, [app])
  useEffect(load, [load])
  const picked = list?.find((r) => r.id === sel) ?? null
  const supported = !!app.backend.modelInputs
  return (
    <Modal onClose={onClose} width={1200} label="Model inputs">
      <div className="row between" style={{ marginBottom: 12 }}>
        <h2>Model inputs</h2>
        <span className="row" style={{ gap: 6 }}>
          <button className="btn sm ghost" onClick={load} title="Load new calls">
            <Icon name="refresh" size={15} /> Refresh
          </button>
          <button
            className="btn sm ghost"
            onClick={() => {
              void app.backend.clearModelInputs?.().then(() => {
                setSel(null)
                load()
              })
            }}
          >
            <Icon name="trash" size={15} /> Clear log
          </button>
          <button className="btn icon sm ghost" onClick={onClose} title="Close (Esc)">
            <Icon name="x" size={16} />
          </button>
        </span>
      </div>
      {!supported ? (
        <p className="small muted">The browser demo makes no model calls. Use the desktop app or the dev server.</p>
      ) : list === null ? (
        <p className="small muted">Loading…</p>
      ) : !list.length ? (
        <p className="small muted">No calls logged yet. With “Log model inputs” on, use the tutor or map a material, then refresh.</p>
      ) : (
        <div className="mi-layout">
          <div className="mi-list">
            <button className={`mi-item ${sel === null ? 'on' : ''}`} onClick={() => setSel(null)}>
              <span>Overview</span>
              <span className="tiny muted">biggest sections</span>
            </button>
            {list.map((r) => (
              <button key={r.id} className={`mi-item ${sel === r.id ? 'on' : ''}`} onClick={() => setSel(r.id)}>
                <span className="row between">
                  <span>
                    {what(r)}
                    {!r.ok && <span className="bad"> ✕</span>}
                  </span>
                  <b>{fmtTokens(r.promptTokens ?? r.estTokens)}</b>
                </span>
                <span className="tiny muted row between">
                  <span>
                    {when(r.at)} · {PROVIDER[r.provider] ?? r.provider}
                  </span>
                  <span>{r.cachedTokens ? `${fmtTokens(r.cachedTokens)} cached` : r.promptTokens == null ? 'estimated' : ''}</span>
                </span>
              </button>
            ))}
          </div>
          {picked ? <Detail sum={picked} /> : <Totals list={list} />}
        </div>
      )}
    </Modal>
  )
}
