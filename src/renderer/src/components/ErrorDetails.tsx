// "Details" and "Copy details" on an error from a model provider: the HTTP status, the provider's error
// type, code and message, its request id and raw response (or a CLI's stderr), for debugging or a bug report.
import { useState, type ReactElement } from 'react'
import { Icon } from './Icon'

export function ErrorDetails({ detail }: { detail: string | null | undefined }): ReactElement | null {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
  if (!detail) return null
  const copy = (): void => {
    void (navigator.clipboard?.writeText(detail) ?? Promise.reject(new Error('no clipboard'))).then(
      () => setCopied('yes'),
      () => setCopied('failed')
    )
    setTimeout(() => setCopied(null), 1500)
  }
  return (
    <div className="error-details">
      <div className="row error-details-actions">
        <button className="btn sm ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <Icon name="list" size={14} /> {open ? 'Hide details' : 'Details'}
        </button>
        <button className="btn sm ghost" onClick={copy} title="Copy the full error to the clipboard">
          <Icon name={copied === 'yes' ? 'check' : 'copy'} size={14} /> {copied === 'yes' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy details'}
        </button>
      </div>
      {open && <pre className="error-details-text">{detail}</pre>}
    </div>
  )
}
