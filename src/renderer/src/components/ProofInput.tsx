// Proof card: a proof laid out step by step. The learner puts shuffled steps in order, fills blanks, picks the reason
// for a step from a bank, or writes a step themselves (typed or dictated). After a wrong attempt the parts that are off
// are marked with the step's nudge; once the card is final the right blanks, reasons and the model's notes show.
import { appendDictation } from '@shared/liveStt'
import { emptyProofAnswer, markProof, proofComplete, reasonBank, type ProofAnswer, type ProofMarks } from '@shared/proof'
import type { ProofStep } from '@shared/types'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { Icon } from './Icon'
import { BlankPreview, type InputProps } from './Interactions'
import { Markdown } from './Markdown'
import { VoiceButton } from './Voice'

const TASK_LABEL: Record<string, string> = { fill: 'Complete', why: 'Justify', write: 'Your step' }

export function ProofInput({ it, disabled, final, onChange, onSubmit, initial, marks }: InputProps & { marks?: ProofMarks | null }): ReactElement | null {
  const p = it.proof
  const init = (initial as ProofAnswer | undefined)?.kind === 'proof' ? (initial as ProofAnswer) : null
  const [a, setA] = useState<ProofAnswer>(() => (p ? { ...emptyProofAnswer(p), ...(init ?? {}) } : { kind: 'proof', order: [], fills: {}, whys: {}, writes: {} }))
  const [dragI, setDragI] = useState<number | null>(null)
  const [overI, setOverI] = useState<number | null>(null)
  const [picking, setPicking] = useState<string | null>(null)
  const bank = useMemo(() => (p ? reasonBank(p) : []), [p])
  useEffect(() => onChange(p && proofComplete(p, a) ? a : null), [a]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!p) return null

  // final: marks from the saved answer (a reopened card has no draft); otherwise the last attempt's marks
  const m: ProofMarks | null = final ? markProof(p, a, a.written ?? {}) : (marks ?? null)
  const byId = new Map(p.steps.map((s) => [s.id, s]))
  const ref = p.steps.map((s) => s.id)
  const order = a.order.filter((id) => byId.has(id))
  const move = (from: number, to: number): void => {
    if (disabled || to < 0 || to >= order.length || from === to) return
    setA((x) => {
      const n = x.order.slice()
      const [v] = n.splice(from, 1)
      n.splice(to, 0, v)
      return { ...x, order: n }
    })
  }
  const setFill = (sid: string, bid: string, v: string): void => setA((x) => ({ ...x, fills: { ...x.fills, [sid]: { ...(x.fills[sid] ?? {}), [bid]: v } } }))
  const setWrite = (sid: string, fn: (cur: string) => string): void => setA((x) => ({ ...x, writes: { ...x.writes, [sid]: fn(x.writes[sid] ?? '') } }))

  const stepBody = (s: ProofStep): ReactElement => {
    const mk = m?.steps[s.id]
    if (s.task === 'fill') {
      const parts = s.md.split(/\[\[([^\]]+)\]\]/g)
      return (
        <div className="proof-stmt fill-template">
          {parts.map((t, i) => {
            if (i % 2 === 0) return <Markdown key={i} text={t} inline />
            const bid = t.trim()
            const b = s.blanks?.find((x) => x.id === bid)
            const val = a.fills[s.id]?.[bid] ?? ''
            const ok = mk?.fill?.[bid]
            // before the card is final, only a blank left unchanged since the check keeps its mark
            const shown = ok === undefined ? null : final || (m?.at?.fills[s.id]?.[bid] ?? '') === val ? ok : null
            const len = Math.max(4, ...(b?.accepted ?? []).map((x) => x.length))
            return (
              <span key={i} style={{ whiteSpace: 'nowrap' }}>
                <input
                  className={`blank ${shown === true ? 'correct' : shown === false ? 'wrong' : ''}`}
                  style={{ width: `${Math.min(28, len + 3)}ch` }}
                  value={val}
                  disabled={disabled}
                  aria-label={`step ${ref.indexOf(s.id) + 1}, blank ${bid}`}
                  spellCheck={false}
                  onChange={(e) => setFill(s.id, bid, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      onSubmit?.()
                    }
                  }}
                />
                {!final && <BlankPreview value={val} />}
                {final && ok === false && b && <span className="tiny" style={{ color: 'var(--good)', marginRight: 4 }}>{b.accepted[0]}</span>}
              </span>
            )
          })}
        </div>
      )
    }
    if (s.task === 'write') {
      const text = a.writes[s.id] ?? ''
      if (final)
        return (
          <div className="proof-write-done">
            <div className="proof-mine">
              <span className="tiny muted">You wrote </span>
              {text.trim() ? <Markdown text={text} /> : <span className="muted">nothing</span>}
            </div>
            <div className="proof-ref">
              <span className="tiny muted">Reference </span>
              <Markdown text={s.md} />
            </div>
          </div>
        )
      return <WriteBox value={text} disabled={disabled} onText={(fn) => setWrite(s.id, fn)} onSubmit={onSubmit} />
    }
    return (
      <div className="proof-stmt">
        <Markdown text={s.md} />
      </div>
    )
  }

  const whyRow = (s: ProofStep): ReactElement | null => {
    const mk = m?.steps[s.id]
    if (s.task === 'why') {
      const picked = a.whys[s.id] ?? ''
      const ok = mk?.why
      const shown = ok === undefined ? null : final || (m?.at?.whys[s.id] ?? '') === picked ? ok : null
      return (
        <div className="proof-why">
          <span className="proof-because">because</span>
          <button
            className={`proof-reason-slot ${picked ? 'filled' : ''} ${shown === true ? 'correct' : shown === false ? 'wrong' : ''}`}
            disabled={disabled}
            onClick={() => setPicking((x) => (x === s.id ? null : s.id))}
            aria-expanded={picking === s.id}
          >
            {picked ? <Markdown text={picked} inline /> : <span className="muted">pick the reason…</span>}
          </button>
          {final && ok === false && s.why && (
            <div className="proof-key small">
              <Icon name="check" size={13} /> <Markdown text={s.why} inline />
            </div>
          )}
          {picking === s.id && !disabled && (
            <div className="proof-bank" role="listbox">
              {bank.map((r) => (
                <button
                  key={r}
                  role="option"
                  aria-selected={picked === r}
                  className={`proof-bank-item ${picked === r ? 'selected' : ''}`}
                  onClick={() => {
                    setA((x) => ({ ...x, whys: { ...x.whys, [s.id]: r } }))
                    setPicking(null)
                  }}
                >
                  <Markdown text={r} inline />
                </button>
              ))}
            </div>
          )}
        </div>
      )
    }
    if (!s.why || (s.task === 'write' && !final)) return null
    return (
      <div className="proof-why">
        <span className="proof-because">because</span>
        <span className="proof-reason">
          <Markdown text={s.why} inline />
        </span>
      </div>
    )
  }

  const stepNote = (s: ProofStep): ReactElement | null => {
    const mk = m?.steps[s.id]
    const same = (x: string | undefined, y: string | undefined): boolean => final || (x ?? '') === (y ?? '')
    const wrong =
      Object.entries(mk?.fill ?? {}).some(([bid, ok]) => !ok && same(m?.at?.fills[s.id]?.[bid], a.fills[s.id]?.[bid])) ||
      (mk?.why === false && same(m?.at?.whys[s.id], a.whys[s.id])) ||
      (!!mk?.write && mk.write.score < 0.8)
    const stale = !final && s.task === 'write' && (m?.at?.writes[s.id] ?? '') !== (a.writes[s.id] ?? '')
    if (stale) return null
    const notes = [mk?.write?.feedback, !final && wrong ? s.nudge : null].filter((x): x is string => !!x)
    if (!notes.length) return null
    return (
      <div className={`proof-note ${mk?.write && mk.write.score >= 0.8 ? 'good' : ''}`}>
        <Icon name={mk?.write && mk.write.score >= 0.8 ? 'check' : 'spark'} size={14} />
        <div>
          {notes.map((n, i) => (
            <Markdown key={i} text={n} />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="proof">
      <div className="proof-claim">
        <span className="proof-label">To show</span>
        <Markdown text={p.claim} />
      </div>
      {p.given && (
        <div className="proof-given">
          <span className="proof-label">Given</span>
          <Markdown text={p.given} />
        </div>
      )}
      {p.arrange && !final && <div className="tiny muted proof-tip">Put the steps in order: drag them, or use the arrows. Each step may only use what comes before it.</div>}
      <ol className="proof-steps">
        {order.map((id, i) => {
          const s = byId.get(id)!
          const posMark = p.arrange && final ? ref[i] === id : null
          return (
            <li
              key={id}
              className={`proof-step task-${s.task} ${dragI === i ? 'dragging' : ''} ${overI === i && dragI !== i ? 'over' : ''} ${posMark === true ? 'correct' : posMark === false ? 'wrong' : ''}`}
              draggable={p.arrange && !disabled}
              onDragStart={(e) => {
                setDragI(i)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (!p.arrange) return
                e.preventDefault()
                setOverI(i)
              }}
              onDragEnd={() => {
                setDragI(null)
                setOverI(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (dragI !== null) move(dragI, i)
                setDragI(null)
                setOverI(null)
              }}
            >
              <span className="proof-n">{p.arrange && !disabled ? <Icon name="grip" size={14} /> : null}{i + 1}</span>
              <div className="proof-body">
                {s.task !== 'shown' && <span className="proof-task">{TASK_LABEL[s.task]}</span>}
                {stepBody(s)}
                {whyRow(s)}
                {stepNote(s)}
              </div>
              {p.arrange && !disabled && (
                <span className="proof-move">
                  <button className="btn icon sm ghost" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label="move up">
                    <Icon name="chev-up" size={15} />
                  </button>
                  <button className="btn icon sm ghost" onClick={() => move(i, i + 1)} disabled={i === order.length - 1} aria-label="move down">
                    <Icon name="chev-down" size={15} />
                  </button>
                </span>
              )}
              {posMark !== null && <Icon name={posMark ? 'check' : 'x'} size={15} style={{ color: posMark ? 'var(--good)' : 'var(--bad)' }} />}
            </li>
          )
        })}
      </ol>
      <div className="proof-qed muted">∎</div>
    </div>
  )
}

/** A step the learner writes: typed (Markdown with $…$ math, previewed) or dictated. */
function WriteBox({ value, disabled, onText, onSubmit }: { value: string; disabled: boolean; onText: (fn: (cur: string) => string) => void; onSubmit?: () => void }): ReactElement {
  const [live, setLive] = useState<string | null>(null)
  return (
    <div className="proof-write">
      <textarea
        className={`textarea ${live !== null ? 'live-dictation' : ''}`}
        rows={2}
        value={live !== null ? appendDictation(value, live) : value}
        readOnly={live !== null}
        disabled={disabled}
        placeholder={live !== null ? 'Listening…' : 'State this step and why it holds. Math in $…$, or say it.'}
        onChange={(e) => onText(() => e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            onSubmit?.()
          }
        }}
      />
      {!disabled && (
        <div className="free-voice">
          <VoiceButton idleLabel={value.trim() ? 'Add more by voice' : 'Say it'} onLive={setLive} onText={(t) => onText((cur) => appendDictation(cur, t))} />
        </div>
      )}
      {/[$\\]/.test(value) && live === null && (
        <div className="proof-preview small">
          <Markdown text={value} />
        </div>
      )}
    </div>
  )
}
