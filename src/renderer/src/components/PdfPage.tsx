// One page of the lecture notes, rendered with pdf.js onto a canvas; and the side drawer that peeks at a page.
import { isNotebookFile } from '@shared/notebook'
import { clamp } from '@shared/util'
import type { RenderTask } from 'pdfjs-dist'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useApp } from '../engine/app'
import { useStore } from '../engine/store'
import { Icon } from './Icon'
import { Markdown } from './Markdown'

const DARK_PAGE = { background: '#111111', foreground: '#e6e6e6' }

export function PdfPage({ page, width, scale, dark = false }: { page: number; width?: number; scale?: number; dark?: boolean }): ReactElement {
  const app = useApp()
  const st = useStore(app.script.status, (s) => s.state)
  const ref = useRef<HTMLCanvasElement>(null)
  const [err, setErr] = useState<string | null>(null)
  const at = st === 'ready' ? app.script.locate(page) : null
  const notebook = !!at && isNotebookFile(at.material.fileName)

  useEffect(() => {
    const canvas = ref.current
    if (!at || !canvas || notebook) return
    let cancelled = false
    let task: RenderTask | null = null
    setErr(null)
    void (async () => {
      try {
        const doc = await app.script.doc(at.material)
        if (cancelled) return
        const p = await doc.getPage(clamp(Math.round(at.local), 1, doc.numPages))
        if (cancelled) return
        const base = p.getViewport({ scale: 1 })
        const s = scale ?? (width ? width / base.width : 1.3)
        const vp = p.getViewport({ scale: s })
        const dpr = window.devicePixelRatio || 1
        canvas.width = Math.floor(vp.width * dpr)
        canvas.height = Math.floor(vp.height * dpr)
        canvas.style.width = `${Math.floor(vp.width)}px`
        canvas.style.height = `${Math.floor(vp.height)}px`
        task = p.render({
          canvas,
          viewport: vp,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          ...(dark ? { pageColors: DARK_PAGE } : {})
        })
        await task?.promise
      } catch (e) {
        const msg = String((e as Error)?.message ?? e)
        if (!cancelled && !/cancel/i.test(msg)) setErr(msg)
      }
    })()
    return () => {
      cancelled = true
      task?.cancel()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, page, width, scale, dark, st, at?.material.id, at?.local])

  if (!at) return <div className="empty">{st === 'ready' ? 'This page is not in the course materials.' : 'The course materials are not loaded.'}</div>
  // a Jupyter notebook has no pages to draw: its section is shown as text (Markdown and code cells)
  if (notebook)
    return (
      <div className="notebook-page" style={{ width: width ?? 'auto', maxWidth: '100%' }} aria-label={`${at.material.title}, section ${at.local}`}>
        <Markdown text={app.script.pageText(page) || '(empty section)'} />
      </div>
    )
  return (
    <div>
      <canvas ref={ref} className="pdf-page" aria-label={`${at.material.title}, page ${at.local}`} />
      {err && <div className="tex-error">Could not render this page: {err}</div>}
    </div>
  )
}

/** Drawer on the right that shows the page a tutor card points to, without leaving the session. */
export function ScriptPeek(): ReactElement | null {
  const app = useApp()
  const peek = useStore(app.ui, (u) => u.scriptPeek)
  const status = useStore(app.script.status)
  const [page, setPage] = useState(peek?.page ?? 1)
  const [dark, setDark] = useState(true)
  const stage = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(560)

  const close = (): void => app.ui.set((u) => ({ ...u, scriptPeek: null }))

  useEffect(() => {
    if (peek) setPage(peek.page)
  }, [peek])

  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.max(280, el.clientWidth - 36)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [peek])

  useEffect(() => {
    if (!peek) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (e.key === 'ArrowRight') setPage((p) => app.script.step(p, 1))
      if (e.key === 'ArrowLeft') setPage((p) => app.script.step(p, -1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!peek) return null
  const at = status.state === 'ready' ? app.script.locate(page) : null
  return (
    <div className="peek" role="dialog" aria-label="Course materials">
      <div className="peek-head">
        <Icon name="book" size={16} style={{ color: 'var(--accent-text)' }} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="small" style={{ fontWeight: 600 }}>
            {peek.label ? `${peek.label} · ` : ''}
            {app.script.label(page)}
          </div>
          <div className="tiny muted">{at ? `${at.material.title} · PDF page ${at.local} of ${at.material.numPages}` : '…'}</div>
        </div>
        <button className="btn icon sm ghost" onClick={() => setPage((p) => app.script.step(p, -1))} title="Previous page (←)">
          <Icon name="chev-right" size={15} style={{ transform: 'rotate(180deg)' }} />
        </button>
        <button className="btn icon sm ghost" onClick={() => setPage((p) => app.script.step(p, 1))} title="Next page (→)">
          <Icon name="chev-right" size={15} />
        </button>
        <button className={`btn sm ghost ${dark ? 'speak on' : ''}`} onClick={() => setDark((d) => !d)} title="Dark pages">
          <Icon name="eye" size={15} />
        </button>
        <button
          className="btn sm"
          onClick={() => {
            close()
            app.go({ name: 'script', page })
          }}
        >
          Open in reader
        </button>
        <button className="btn icon sm ghost" onClick={close} title="Close (Esc)">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="pdf-stage" ref={stage}>
        <PdfPage page={page} width={w} dark={dark} />
      </div>
    </div>
  )
}
