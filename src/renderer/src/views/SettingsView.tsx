// Settings: the tutor (Claude Code CLI), the lecture notes, voice, scheduling and your data.
import type { ApiKeyStatus, AppInfo, KeyProvider, LlmTestResult, Provider, Settings, TaskModel } from '@shared/types'
import { clampEffort, EFFORTS, GEMINI_DEFAULT_MODEL, geminiHasXhigh, MODEL_SUGGESTIONS, OPENAI_DEFAULT_MODEL, PROVIDERS, TASKS } from '@shared/models'
import { formatUsd, normalizeUsage, usageSummary, type UsageDay, type UsageSummary } from '@shared/usage'
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Icon } from '../components/Icon'
import { ModelInputsModal } from '../components/ModelInputs'
import { useApp } from '../engine/app'
import { useStore } from '../engine/store'
import { pct } from '../lib/format'
import { speak, transcriber, voices } from '../voice/voice'
import { GEMINI_STT, LOCAL_STT_FALLBACK } from '@shared/stt'
import { GEMINI_LIVE_MODEL, GEMINI_LIVE_STT, OPENAI_LIVE_MODEL, OPENAI_LIVE_STT, liveProvider } from '@shared/liveStt'
import { RUN_LANGUAGE_LABEL, type CodeEnv } from '@shared/codeRun'
import { BREAK_PRESETS, IDLE_GRACE_MIN, normalizeBreakSettings } from '@shared/studyTime'

export const STT_MODELS: { id: string; label: string }[] = [
  { id: 'onnx-community/whisper-tiny.en', label: 'Tiny, English only (fastest, ~40 MB)' },
  { id: 'onnx-community/whisper-base.en', label: 'Base, English only (~80 MB)' },
  { id: 'onnx-community/whisper-base', label: 'Base, English and German (~80 MB)' },
  { id: 'onnx-community/whisper-small', label: 'Small, English and German (best local, ~250 MB)' },
  { id: GEMINI_STT, label: 'Gemini, in the cloud (best for terms and math)' },
  { id: GEMINI_LIVE_STT, label: 'Gemini Live: text appears as you speak' },
  { id: OPENAI_LIVE_STT, label: 'OpenAI live: text appears as you speak' }
]


function LinuxImageInput({ value, onSave }: { value: string; onSave: (v: string) => void }): ReactElement {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  return (
    <input
      className="input"
      aria-label="Linux image"
      placeholder="anamnesis-linux:ubuntu24.04 (default)"
      value={v}
      spellCheck={false}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onSave(v)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      style={{ width: 280 }}
    />
  )
}

/** Which languages this computer can run, and how to get the missing ones. */
function CodeEnvStatus({ on }: { on: boolean }): ReactElement | null {
  const app = useApp()
  const [env, setEnv] = useState<CodeEnv | null>(null)
  const [busy, setBusy] = useState(false)
  const load = (refresh: boolean): void => {
    if (!app.backend.codeEnv) return
    setBusy(true)
    void app.backend
      .codeEnv(refresh)
      .then(setEnv)
      .catch(() => setEnv(null))
      .finally(() => setBusy(false))
  }
  useEffect(() => {
    if (on) load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on])
  if (!on) return null
  if (!app.backend.codeEnv) return <div className="code-env">Running code works in the desktop app.</div>
  return (
    <div className="code-env">
      {!env ? (
        <div>{busy ? 'Looking for Python and compilers…' : 'Could not check this computer.'}</div>
      ) : (
        <>
          {env.toolchains.map((t) => (
            <div key={t.language} className={t.available ? 'ok' : 'missing'}>
              <span className="lang">{RUN_LANGUAGE_LABEL[t.language]}</span> {t.available ? (t.version ?? 'found') : t.hint}
              {t.language === 'python' && t.available && env.pythonPackages.length > 0 && <span> · {env.pythonPackages.join(', ')}</span>}
              {t.language === 'cpp' && t.available && <span> · {env.eigen ? 'Eigen' : 'no Eigen (brew install eigen)'}</span>}
            </div>
          ))}
          <div className={env.linux.native || env.linux.running ? 'ok' : 'missing'}>
            <span className="lang">Linux (Docker)</span>{' '}
            {env.linux.native
              ? 'not needed: this computer runs Linux x86-64'
              : env.linux.running
                ? `Docker ${env.linux.version ?? ''} · Linux-only code (system calls, _start) runs in ${env.linux.image}`
                : env.linux.hint}
          </div>
          <div className="sandbox">Isolation: {env.sandbox}.</div>
        </>
      )}
      <button className="btn sm ghost" disabled={busy} onClick={() => load(true)}>
        Check again
      </button>
    </div>
  )
}

function Row({ name, desc, children }: { name: string; desc?: ReactNode; children: ReactNode }): ReactElement {
  return (
    <div className="setting">
      <div>
        <div className="name">{name}</div>
        {desc && <div className="desc">{desc}</div>}
      </div>
      <div className="control">{children}</div>
    </div>
  )
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }): ReactElement {
  return <button className={`toggle ${on ? 'on' : ''}`} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />
}

/** A text input that saves when it loses focus or on Enter. */
function TextSetting({ value, placeholder, onSave, width = 240, list, label }: { value: string; placeholder?: string; onSave: (v: string) => void; width?: number; list?: string; label?: string }): ReactElement {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  return (
    <input
      className="input"
      style={{ width }}
      value={v}
      placeholder={placeholder}
      list={list}
      aria-label={label}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onSave(v.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

const CONSOLE_KEYS = 'https://console.anthropic.com/settings/keys'
const CONSOLE_BILLING = 'https://console.anthropic.com/settings/billing'
const AISTUDIO_KEYS = 'https://aistudio.google.com/apikey'
const OPENAI_KEYS = 'https://platform.openai.com/api-keys'
const OPENAI_BILLING = 'https://platform.openai.com/settings/organization/billing'

type Save = (p: Parameters<ReturnType<typeof useApp>['saveSettings']>[0]) => void

function ExtLink({ url, children }: { url: string; children: ReactNode }): ReactElement {
  const app = useApp()
  return (
    <a href={url} onClick={(e) => (e.preventDefault(), void app.backend.openExternal(url))}>
      {children}
    </a>
  )
}

const KEY_INFO: Record<KeyProvider, { label: string; placeholder: string; prefix: string; env: string }> = {
  anthropic: { label: 'Anthropic API key', placeholder: 'sk-ant-…', prefix: 'sk-ant-', env: 'ANTHROPIC_API_KEY' },
  google: { label: 'Google AI API key', placeholder: 'AIza…', prefix: '', env: 'GEMINI_API_KEY' },
  openai: { label: 'OpenAI API key', placeholder: 'sk-…', prefix: 'sk-…', env: 'OPENAI_API_KEY' }
}

/** An API key, saved encrypted by the desktop app; the renderer only ever sees its last characters. */
function KeyField({ provider, onSaved }: { provider: KeyProvider; onSaved?: () => void }): ReactElement {
  const app = useApp()
  const info = KEY_INFO[provider]
  const [key, setKey] = useState<ApiKeyStatus | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void app.backend.apiKeyStatus?.(provider).then(setKey)
  }, [app, provider])
  if (!app.backend.apiKeyStatus) {
    return (
      <span className="small muted">
        The browser version reads <code>{info.env}</code> from the dev server’s environment.
      </span>
    )
  }
  const store = async (k: string | null): Promise<void> => {
    if (!app.backend.setApiKey) return
    setBusy(true)
    try {
      const st = await app.backend.setApiKey(provider, k)
      setKey(st)
      if (!st.error) setDraft('')
      if (!st.error && k) onSaved?.()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack" style={{ gap: 6, alignItems: 'flex-end' }}>
      {key?.saved ? (
        <span className="row" style={{ gap: 8 }}>
          <span className="small mono">
            {info.prefix}
            {key.hint}
          </span>
          <button className="btn sm ghost" disabled={busy} onClick={() => void store(null)} aria-label={`Remove the ${info.label}`}>
            Remove
          </button>
        </span>
      ) : (
        <span className="row" style={{ gap: 6 }}>
          <input
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            style={{ width: 220 }}
            placeholder={info.placeholder}
            aria-label={info.label}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && draft.trim() && void store(draft)}
          />
          <button className="btn sm" disabled={busy || !draft.trim()} onClick={() => void store(draft)} aria-label={`Save the ${info.label}`}>
            Save
          </button>
        </span>
      )}
      {key?.error && <span className="tiny" style={{ color: 'var(--bad)' }}>{key.error}</span>}
      {key && !key.saved && !key.canStore && <span className="tiny" style={{ color: 'var(--bad)' }}>No encrypted storage on this system.</span>}
    </div>
  )
}

/** Claude: subscription or API credits, and the Anthropic key. */
function ClaudeAccountRows({ s, save }: { s: Settings; save: Save }): ReactElement {
  return (
    <>
      <Row
        name="Claude account"
        desc={
          s.cli.auth === 'api-key'
            ? 'Claude calls are billed to your Anthropic API key (pay as you go with API credits), not your Claude plan.'
            : 'Claude calls count toward your Claude plan’s usage limits. Switch to API credits if you keep running out.'
        }
      >
        <span className="seg">
          <button className={s.cli.auth !== 'api-key' ? 'on' : ''} onClick={() => save({ cli: { auth: 'subscription' } })}>
            Claude subscription
          </button>
          <button className={s.cli.auth === 'api-key' ? 'on' : ''} onClick={() => save({ cli: { auth: 'api-key' } })}>
            API credits
          </button>
        </span>
      </Row>
      {s.cli.auth === 'api-key' && (
        <Row
          name="Anthropic API key"
          desc={
            <>
              Create one in the <ExtLink url={CONSOLE_KEYS}>Anthropic Console</ExtLink> and add credits under <ExtLink url={CONSOLE_BILLING}>Billing</ExtLink>. Stored encrypted with your system keychain, only on this computer.
            </>
          }
        >
          <KeyField provider="anthropic" onSaved={() => s.cli.auth !== 'api-key' && save({ cli: { auth: 'api-key' } })} />
        </Row>
      )}
    </>
  )
}

/** Provider, model and effort for one kind of work. */
function TaskRow({ task, s, save, listed }: { task: (typeof TASKS)[number]; s: Settings; save: Save; listed: Partial<Record<Provider, string[]>> }): ReactElement {
  const t = s.tasks[task.id]
  const set = (patch: Partial<TaskModel>): void => save({ tasks: { [task.id]: { ...t, ...patch } } })
  const suggestions = [...new Set([...MODEL_SUGGESTIONS[t.provider].map((m) => m.id), ...(listed[t.provider] ?? [])])]
  const labels = new Map(MODEL_SUGGESTIONS[t.provider].map((m) => [m.id, m.label]))
  // on Gemini, Extra is offered only for models with an xhigh thinking level
  const efforts = t.provider === 'gemini' && !geminiHasXhigh(t.model || GEMINI_DEFAULT_MODEL) ? EFFORTS.gemini.filter((e) => e.id !== 'xhigh') : EFFORTS[t.provider]
  const shownEffort = t.effort === 'auto' ? 'auto' : clampEffort(t.provider, t.effort, t.model)
  return (
    <Row name={task.label} desc={task.desc}>
      <div className="stack task-model" style={{ gap: 6, alignItems: 'flex-end' }}>
        <span className="seg" role="group" aria-label={`${task.label}: provider`}>
          {PROVIDERS.map((p) => (
            <button key={p.id} className={t.provider === p.id ? 'on' : ''} onClick={() => t.provider !== p.id && set({ provider: p.id, model: '', effort: t.effort === 'auto' ? 'auto' : clampEffort(p.id, t.effort) })}>
              {p.label}
            </button>
          ))}
        </span>
        <span className="row" style={{ gap: 6 }}>
          <TextSetting
            value={t.model}
            width={210}
            placeholder={t.provider === 'gemini' ? (s.gemini.access === 'cli' ? 'Gemini CLI default (auto)' : `${GEMINI_DEFAULT_MODEL} (default)`) : t.provider === 'openai' ? `${OPENAI_DEFAULT_MODEL} (default)` : 'Claude Code default'}
            onSave={(v) => set({ model: v })}
            list={`models-${task.id}`}
            label={`${task.label}: model`}
          />
          <datalist id={`models-${task.id}`}>
            {suggestions.map((m) => (
              <option key={m} value={m}>
                {labels.get(m) ?? m}
              </option>
            ))}
          </datalist>
        </span>
        <span className="seg" role="group" aria-label={`${task.label}: effort`}>
          <button className={t.effort === 'auto' ? 'on' : ''} onClick={() => set({ effort: 'auto' })} title="What the app asks for per call">
            Auto
          </button>
          {efforts.map((e) => (
            <button key={e.id} className={shownEffort === e.id ? 'on' : ''} onClick={() => set({ effort: e.id })}>
              {e.label}
            </button>
          ))}
        </span>
      </div>
    </Row>
  )
}

/** Models per task, and the accounts they run on. */
function ModelRows({ s, save }: { s: Settings; save: Save }): ReactElement {
  const app = useApp()
  const usesGemini = TASKS.some((t) => s.tasks[t.id].provider === 'gemini')
  const usesClaude = TASKS.some((t) => s.tasks[t.id].provider === 'claude')
  const usesOpenAI = TASKS.some((t) => s.tasks[t.id].provider === 'openai')
  const [geminiModels, setGeminiModels] = useState<string[]>([])
  const [openaiModels, setOpenaiModels] = useState<string[]>([])
  const [keyTick, setKeyTick] = useState(0)
  useEffect(() => {
    if (usesGemini) void app.backend.listModels?.('gemini').then(setGeminiModels).catch(() => {})
  }, [app, usesGemini, keyTick, s.gemini.access])
  useEffect(() => {
    if (usesOpenAI) void app.backend.listModels?.('openai').then(setOpenaiModels).catch(() => {})
  }, [app, usesOpenAI, keyTick])
  return (
    <>
      {TASKS.map((t) => (
        <TaskRow key={t.id} task={t} s={s} save={save} listed={{ gemini: geminiModels, openai: openaiModels }} />
      ))}
      {usesClaude && <ClaudeAccountRows s={s} save={save} />}
      {usesGemini && <GeminiAccountRows s={s} save={save} onKey={() => setKeyTick((n) => n + 1)} />}
      {usesOpenAI && (
        <Row
          name="OpenAI API key"
          desc={
            <>
              Create one in the <ExtLink url={OPENAI_KEYS}>OpenAI dashboard</ExtLink> and add credits under <ExtLink url={OPENAI_BILLING}>Billing</ExtLink>. Pay as you go; the Cost row shows what the calls cost at list prices. Stored encrypted with your system keychain, only on this computer.
            </>
          }
        >
          <KeyField provider="openai" onSaved={() => setKeyTick((n) => n + 1)} />
        </Row>
      )}
    </>
  )
}

/** Gemini: the Gemini CLI signed in with Google (the plan's quota), or a Google AI API key. */
function GeminiAccountRows({ s, save, onKey }: { s: Settings; save: Save; onKey: () => void }): ReactElement {
  const cli = s.gemini.access === 'cli'
  return (
    <>
      <Row
        name="Gemini account"
        desc={
          cli
            ? 'Gemini runs through the Gemini CLI. Google sign-in there now works only on company plans (Gemini Code Assist Standard or Enterprise); personal Google accounts, including Google AI Pro, need an API key.'
            : 'Gemini calls are billed to your Google AI API key (pay as you go).'
        }
      >
        <span className="seg">
          <button className={!cli ? 'on' : ''} onClick={() => save({ gemini: { access: 'api-key' } })}>
            API key
          </button>
          <button className={cli ? 'on' : ''} onClick={() => save({ gemini: { access: 'cli' } })}>
            Gemini CLI (company plans)
          </button>
        </span>
      </Row>
      {cli ? (
        <Row name="Gemini CLI location" desc="Leave empty to find it on your PATH or in the usual install places.">
          <TextSetting value={s.gemini.path ?? ''} placeholder="gemini (automatic)" onSave={(v) => save({ gemini: { path: v || null } })} label="Gemini CLI location" />
        </Row>
      ) : (
        <Row
          name="Google AI API key"
          desc={
            <>
              Create one in <ExtLink url={AISTUDIO_KEYS}>Google AI Studio</ExtLink> and turn on billing there for higher limits. Stored encrypted with your system keychain, only on this computer.
            </>
          }
        >
          <KeyField provider="google" onSaved={onKey} />
        </Row>
      )}
    </>
  )
}

const KIND_LABEL: Record<string, string> = { tutor: 'tutor', map: 'course maps', grading: 'grading', other: 'other' }

function costLine(d: UsageDay, auth: Settings['cli']['auth']): string {
  const main = auth === 'api-key' ? d.api : d.api + d.subscription
  const parts = Object.entries(d.byKind)
    .filter(([, x]) => (x ?? 0) >= 0.005)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .map(([k, x]) => `${KIND_LABEL[k] ?? k} ${formatUsd(x ?? 0)}`)
  return `${formatUsd(main)}${parts.length ? ` (${parts.join(', ')})` : ''}`
}

/** What the calls cost, as Claude Code reports it. */
function UsageRow({ auth }: { auth: Settings['cli']['auth'] }): ReactElement {
  const app = useApp()
  const [u, setU] = useState<UsageSummary | null>(null)
  useEffect(() => {
    void app.backend.readJson('usage').then((raw) => setU(usageSummary(normalizeUsage(raw), new Date())))
  }, [app])
  const sub = u ? u.month.subscription : 0
  return (
    <Row
      name="Cost"
      desc={
        auth === 'api-key'
          ? 'Claude calls billed to your API key, as Claude Code reports it (the Console shows the exact amount). OpenAI calls are added at list prices; Gemini usage is in Google AI Studio.'
          : 'What the Claude calls would cost on API credits (your plan covers them), as Claude Code reports it. OpenAI calls are added at list prices; Gemini usage is in Google AI Studio.'
      }
    >
      {u ? (
        <div className="stack small" style={{ gap: 2, textAlign: 'right' }}>
          <span>Today {costLine(u.today, auth)}</span>
          <span>This month {costLine(u.month, auth)}</span>
          {auth === 'api-key' && sub > 0 && <span className="tiny muted">plus {formatUsd(sub)} on the subscription this month</span>}
        </div>
      ) : (
        <span className="small muted">…</span>
      )}
    </Row>
  )
}

export function CliTest({ compact = false }: { compact?: boolean }): ReactElement {
  const app = useApp()
  const [test, setTest] = useState<LlmTestResult | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (): Promise<void> => {
    setBusy(true)
    setTest(null)
    try {
      setTest(await app.backend.testLlm())
    } catch (e) {
      setTest({ ok: false, message: String(e), path: null, version: null })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div>
      <button className={`btn ${compact ? '' : 'sm'}`} onClick={() => void run()} disabled={busy}>
        <Icon name={busy ? 'clock' : 'zap'} size={15} /> {busy ? 'Testing… (a few seconds)' : 'Test the connection'}
      </button>
      {test && (
        <div className={`test-result ${test.ok ? 'ok' : 'fail'}`}>
          <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
            <Icon name={test.ok ? 'check' : 'alert'} size={16} style={{ color: test.ok ? 'var(--good)' : 'var(--bad)', flex: 'none', marginTop: 2 }} />
            <div>
              {test.message}
              {test.path && <div className="tiny muted">{test.path}</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function SettingsView(): ReactElement {
  const app = useApp()
  const s = useStore(app.settings, (x) => x)
  const script = useStore(app.script.status, (x) => x)
  const stt = useStore(transcriber.status, (x) => x)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [voiceList, setVoiceList] = useState(() => voices())
  const [confirmReset, setConfirmReset] = useState(false)
  const [inputsOpen, setInputsOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const save = (patch: Parameters<typeof app.saveSettings>[0]): void => void app.saveSettings(patch)
  const isDemo = app.backend.kind === 'demo'
  const sttGemini = s.voice.sttModel === GEMINI_STT
  const sttLive = liveProvider(s.voice.sttModel)
  const sttCloud = sttGemini || !!sttLive
  const [googleKey, setGoogleKey] = useState<boolean | null>(null)
  const [openaiKey, setOpenaiKey] = useState<boolean | null>(null)
  useEffect(() => {
    if (sttGemini || sttLive === 'gemini') void app.backend.apiKeyStatus?.('google').then((k) => setGoogleKey(k.saved)).catch(() => setGoogleKey(null))
    if (sttLive === 'openai') void app.backend.apiKeyStatus?.('openai').then((k) => setOpenaiKey(k.saved)).catch(() => setOpenaiKey(null))
  }, [sttGemini, sttLive]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void app.backend
      .info()
      .then(setInfo)
      .catch(() => {})
    if (typeof speechSynthesis === 'undefined') return
    const f = (): void => setVoiceList(voices())
    speechSynthesis.addEventListener('voiceschanged', f)
    return () => speechSynthesis.removeEventListener('voiceschanged', f)
  }, [app])

  const exportData = (): void => {
    const blob = new Blob([app.exportData()], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `anamnesis-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  const importData = async (f: File): Promise<void> => {
    const ok = app.importData(await f.text())
    app.toast({ kind: ok ? 'info' : 'error', text: ok ? 'Imported: your learner model was replaced.' : 'That file is not an Anamnesis export.' })
  }
  const english = voiceList.filter((v) => /^(en|de)/i.test(v.lang))

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <div className="sub">Everything is stored on this computer.</div>
        </div>
      </div>

      <div className="settings">
        <div className="panel">
          <div className="panel-title">
            <h3>Tutor</h3>
            <span className="hint">Claude (through Claude Code) or Gemini (through the Gemini API), chosen per task</span>
          </div>
          <Row name="Tutor" desc="The demo tutor is a scripted stand-in for trying the interface without a model.">
            <span className="seg">
              <button className={s.provider === 'claude-cli' ? 'on' : ''} disabled={isDemo} onClick={() => save({ provider: 'claude-cli' })}>
                Claude or Gemini
              </button>
              <button className={s.provider === 'demo' ? 'on' : ''} onClick={() => save({ provider: 'demo' })}>
                Demo tutor
              </button>
            </span>
          </Row>
          {s.provider === 'claude-cli' && <ModelRows s={s} save={save} />}
          <Row name="Connection" desc="Runs a tiny request on the tutor’s provider and model.">
            <CliTest />
          </Row>
          <Row name="Claude Code path" desc="Leave empty to find claude on your PATH and in the usual install locations.">
            <TextSetting value={s.cli.path ?? ''} placeholder="auto-detect" onSave={(v) => save({ cli: { path: v || null } })} />
          </Row>
          <Row name="Claude fallback model" desc="Used automatically when the chosen Claude model is overloaded. Optional.">
            <TextSetting value={s.cli.fallbackModel ?? ''} placeholder="none" onSave={(v) => save({ cli: { fallbackModel: v || null } })} />
          </Row>
          {s.provider === 'claude-cli' && <UsageRow auth={s.cli.auth} />}
          <Row name="Time limit per step" desc="A step that takes longer is stopped and can be retried.">
            <span className="row" style={{ gap: 6 }}>
              <input className="input" type="number" min={60} max={900} step={30} style={{ width: 90 }} value={s.cli.timeoutSec} onChange={(e) => save({ cli: { timeoutSec: Math.max(60, Math.min(900, Number(e.target.value) || 240)) } })} />
              <span className="small muted">seconds</span>
            </span>
          </Row>
        </div>

        <div className="panel">
          <div className="panel-title">
            <h3>Course materials</h3>
            <span className="hint">{app.course.builtin ? app.course.script.fileName : app.course.short}</span>
          </div>
          {!app.course.builtin && (
            <Row name="Materials" desc="Scripts, slides and problem sets of this course. Each new PDF extends the course map.">
              <button className="btn sm" onClick={() => app.go({ name: 'materials' })}>
                <Icon name="book" size={15} /> Open materials
              </button>
            </Row>
          )}
          {app.course.builtin && <Row
            name="Script PDF"
            desc={
              script.state === 'ready'
                ? `${script.numPages} pages indexed.${s.script.path ? ` ${s.script.path}` : ''}`
                : script.state === 'indexing'
                  ? `Reading pages… ${pct(script.progress)}`
                  : script.state === 'error'
                    ? script.message
                    : 'Not chosen yet. The tutor still works, but cannot quote or open the script.'
            }
          >
            {app.backend.kind === 'electron' && (
              <button className="btn sm" onClick={() => void app.chooseScript()}>
                <Icon name="book" size={15} /> {s.script.path ? 'Change' : 'Choose PDF'}
              </button>
            )}
            {script.state === 'ready' && (
              <button className="btn sm ghost" onClick={() => void app.reindexScript()}>
                <Icon name="refresh" size={15} /> Re-read
              </button>
            )}
          </Row>}
          <Row name="Ground steps in the script" desc="Send the pages of the concept being taught along with each step, so explanations use the script’s definitions and numbering.">
            <Toggle on={s.script.sendPages} onChange={(v) => save({ script: { sendPages: v } })} label="Ground steps in the script" />
          </Row>
          <Row name="Pages per step" desc="More pages give more context but make each step slower.">
            <span className="row" style={{ gap: 6 }}>
              <input type="range" min={2} max={16} value={s.script.maxPages} onChange={(e) => save({ script: { maxPages: Number(e.target.value) } })} />
              <span className="small" style={{ width: 24, textAlign: 'right' }}>
                {s.script.maxPages}
              </span>
            </span>
          </Row>
        </div>

        <div className="panel">
          <div className="panel-title">
            <h3>Voice</h3>
            <span className="hint">speech recognition runs locally; nothing is uploaded</span>
          </div>
          <Row name="Read cards aloud" desc="Shows a speaker button on each card.">
            <Toggle on={s.voice.tts} onChange={(v) => save({ voice: { tts: v } })} label="Read cards aloud" />
          </Row>
          <Row name="Read new cards automatically">
            <Toggle on={s.voice.autoSpeak} onChange={(v) => save({ voice: { autoSpeak: v } })} label="Read new cards automatically" />
          </Row>
          <Row name="Voice">
            <select className="select" style={{ width: 220 }} value={s.voice.ttsVoice ?? ''} onChange={(e) => save({ voice: { ttsVoice: e.target.value || null } })}>
              <option value="">Automatic</option>
              {(english.length ? english : voiceList).map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
            <button className="btn icon sm ghost" title="Try it" onClick={() => speak('settings-test', 'This is how I will read the cards to you. You can interrupt me any time.', { voice: s.voice.ttsVoice, rate: s.voice.ttsRate })}>
              <Icon name="speaker" size={15} />
            </button>
          </Row>
          <Row name="Speaking rate">
            <span className="row" style={{ gap: 6 }}>
              <input type="range" min={0.8} max={1.5} step={0.05} value={s.voice.ttsRate} onChange={(e) => save({ voice: { ttsRate: Number(e.target.value) } })} />
              <span className="small" style={{ width: 36, textAlign: 'right' }}>
                {s.voice.ttsRate.toFixed(2)}×
              </span>
            </span>
          </Row>
          <Row
            name="Speech recognition model"
            desc={
              sttLive ? (
                <>
                  Your voice is <b>streamed to {sttLive === 'openai' ? 'OpenAI' : 'Google'}</b> while you talk ({sttLive === 'openai' ? OPENAI_LIVE_MODEL : GEMINI_LIVE_MODEL}, with your {sttLive === 'openai' ? 'OpenAI' : 'Google AI'} key) and the words appear as you speak, with the course, the question on screen and its terms as context, so words are read in the course&apos;s sense (&ldquo;ret&rdquo; in an assembly question is the instruction). Math is written as words, not LaTeX: pick Gemini (not live) for that.
                  {(sttLive === 'openai' ? openaiKey : googleKey) === false ? ` No ${sttLive === 'openai' ? 'OpenAI' : 'Google AI'} key is saved yet: add one under Models.` : ''} If the live session fails, this computer transcribes instead (local Whisper Base).
                </>
              ) : sttGemini ? (
                <>
                  Your recording is <b>sent to Google</b> and transcribed by Gemini ({s.gemini.access === 'cli' ? 'through the Gemini CLI' : 'with your Google AI key'}), together with the course name and its topic list, so terms come out right and spoken math is written as LaTeX.
                  {s.gemini.access !== 'cli' && googleKey === false ? ' No Google AI key is saved yet: add one under Models.' : ''} If Gemini fails, this computer transcribes instead (local Whisper Base).
                </>
              ) : (
                'Runs on this computer: downloaded once from Hugging Face, then cached; audio never leaves your Mac. Answer by voice with the microphone button.'
              )
            }
          >
            <select className="select" style={{ width: 260 }} value={s.voice.sttModel} onChange={(e) => save({ voice: { sttModel: e.target.value } })} aria-label="Speech recognition model">
              {STT_MODELS.filter((m) => (m.id === GEMINI_STT ? !!app.backend.transcribeCloud || sttGemini : liveProvider(m.id) ? !!app.backend.liveSttStart || m.id === s.voice.sttModel : true)).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </Row>
          <Row name="Spoken language" desc={sttCloud ? 'The words are written in this language; nothing is translated.' : 'English-only models always transcribe English.'}>
            <select className="select" style={{ width: 160 }} value={s.voice.sttLanguage} onChange={(e) => save({ voice: { sttLanguage: e.target.value as Settings['voice']['sttLanguage'] } })}>
              <option value="english">English</option>
              <option value="german">German</option>
              <option value="auto">Detect</option>
            </select>
          </Row>
          <Row
            name={sttCloud ? 'Prepare the local fallback' : 'Prepare speech recognition'}
            desc={
              stt.state === 'ready'
                ? `Ready${stt.device ? ` (${stt.device === 'webgpu' ? 'GPU' : 'CPU'})` : ''}.`
                : stt.state === 'loading'
                  ? stt.total
                    ? `Downloading… ${pct(stt.loaded / stt.total)}`
                    : 'Loading…'
                  : stt.state === 'error'
                    ? `Failed: ${stt.message}`
                    : 'Otherwise it loads the first time you press the microphone.'
            }
          >
            <button className="btn sm" disabled={stt.state === 'loading' || stt.state === 'ready'} onClick={() => transcriber.preload(sttCloud ? LOCAL_STT_FALLBACK : s.voice.sttModel)}>
              <Icon name="mic" size={15} /> Load now
            </button>
          </Row>
        </div>

        <div className="panel">
          <div className="panel-title">
            <h3>Learning</h3>
          </div>
          <Row
            name="How the tutor works"
            desc="Agent chat: the tutor is an agent you talk to; it builds questions, explanations, plans and demos with its tools and decides the next step. Guided sessions: the fixed probe, plan, teach and wrap-up loop."
          >
            <span className="seg">
              <button className={s.learning.tutorMode !== 'guided' ? 'on' : ''} onClick={() => save({ learning: { tutorMode: 'agent' } })}>
                Agent chat
              </button>
              <button className={s.learning.tutorMode === 'guided' ? 'on' : ''} onClick={() => save({ learning: { tutorMode: 'guided' } })}>
                Guided sessions
              </button>
            </span>
          </Row>
          <Row name="Target memory" desc={`Reviews are scheduled for when your chance of recalling a concept drops to ${pct(s.learning.desiredRetention)}. Higher means more frequent reviews.`}>
            <span className="row" style={{ gap: 6 }}>
              <input type="range" min={0.8} max={0.95} step={0.01} value={s.learning.desiredRetention} onChange={(e) => save({ learning: { desiredRetention: Number(e.target.value) } })} />
              <span className="small" style={{ width: 36, textAlign: 'right' }}>
                {pct(s.learning.desiredRetention)}
              </span>
            </span>
          </Row>
          <Row
            name="Skip optional concepts"
            desc="A concept is optional when no problem set or mock exam practises it or builds on it. When on, the plan, daily time, Today and course progress leave optional concepts out and the tutor does not suggest them; you can still learn any of them from the map. Courses with no problem sets or mocks linked to concepts yet keep everything."
          >
            <Toggle on={s.learning.skipOptional !== false} onChange={(v) => save({ learning: { skipOptional: v } })} label="Skip optional concepts" />
          </Row>
          <Row
            name="Let the tutor run code"
            desc={
              <>
                The tutor can put code on a card that you edit and run on this computer, with the output live, and check snippets itself. Each run is a separate process in a temporary folder with no network, no access to your files, and time, memory and output limits.
                <CodeEnvStatus on={s.learning.runCode !== false} />
              </>
            }
          >
            <Toggle on={s.learning.runCode !== false} onChange={(v) => save({ learning: { runCode: v } })} label="Let the tutor run code" />
          </Row>
          {s.learning.runCode !== false && (
            <Row
              name="Linux image"
              desc="Code that needs Linux (raw system calls, its own _start, Linux-only headers) runs in a throwaway Docker container: no network, read-only system, no privileges. Leave empty for the app's Ubuntu 24.04 image with gcc (built on first use), or name your course's Docker image."
            >
              <LinuxImageInput value={s.learning.linuxImage ?? ''} onSave={(v) => save({ learning: { linuxImage: v.trim() || null } })} />
            </Row>
          )}
          <Row name="Items per practice session">
            <span className="row" style={{ gap: 6 }}>
              <input type="range" min={4} max={16} value={s.learning.practiceItems} onChange={(e) => save({ learning: { practiceItems: Number(e.target.value) } })} />
              <span className="small" style={{ width: 24, textAlign: 'right' }}>
                {s.learning.practiceItems}
              </span>
            </span>
          </Row>
        </div>

        <BreakSettingsPanel s={s} save={save} />

        <div className="panel">
          <div className="panel-title">
            <h3>Debug</h3>
          </div>
          <Row
            name="Log model inputs"
            desc="Records what every model call sends (system prompt by section, tool definitions, conversation history, prompt, files) with a token estimate per section next to what the provider reported, so you can see where input tokens go. Prompts and your answers are written to logs/model-inputs.jsonl in your data folder while this is on."
          >
            <Toggle on={!!s.debug?.modelInputs} onChange={(v) => save({ debug: { modelInputs: v } })} label="Log model inputs" />
          </Row>
          <Row name="Model inputs" desc="Each logged call with its breakdown, and the sections that cost the most over all logged calls.">
            <button className="btn sm" onClick={() => setInputsOpen(true)} disabled={isDemo}>
              <Icon name="layers" size={15} /> Open
            </button>
          </Row>
        </div>
        {inputsOpen && <ModelInputsModal onClose={() => setInputsOpen(false)} />}

        <div className="panel">
          <div className="panel-title">
            <h3>Your data</h3>
            <span className="hint">{info?.dataDir}</span>
          </div>
          <Row name="Export" desc="Your learner model, answers and points as one JSON file.">
            <button className="btn sm" onClick={exportData}>
              <Icon name="copy" size={15} /> Export
            </button>
          </Row>
          <Row name="Import" desc="Replace the learner model with an export.">
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void importData(f)
                e.target.value = ''
              }}
            />
            <button className="btn sm" onClick={() => fileRef.current?.click()}>
              Import…
            </button>
          </Row>
          <Row name="Start over" desc="Forget everything the tutor learned about you. Settings are kept.">
            {confirmReset ? (
              <>
                <button className="btn sm ghost" onClick={() => setConfirmReset(false)}>
                  Keep it
                </button>
                <button
                  className="btn sm danger"
                  onClick={() => {
                    setConfirmReset(false)
                    void app.resetAll().then(() => app.toast({ kind: 'info', text: 'Your learner model was reset.' }))
                  }}
                >
                  Yes, erase it
                </button>
              </>
            ) : (
              <button className="btn sm danger" onClick={() => setConfirmReset(true)}>
                <Icon name="trash" size={15} /> Reset
              </button>
            )}
          </Row>
          <Row name="Welcome tour" desc="See the learning principles again and redo the setup.">
            <button className="btn sm ghost" onClick={() => app.ui.set((u) => ({ ...u, onboarding: true }))}>
              Open
            </button>
          </Row>
          <div className="tiny muted" style={{ marginTop: 10 }}>
            Anamnesis {info?.version ?? ''} · build {typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'unknown'} · {info?.backend === 'electron' ? 'desktop app' : info?.backend === 'http' ? 'browser, dev server' : 'browser demo'}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Study time and breaks: whether the tutor suggests breaks, and the rhythm. */
function BreakSettingsPanel({ s, save }: { s: Settings; save: (patch: Parameters<ReturnType<typeof useApp>['saveSettings']>[0]) => void }): ReactElement {
  const b = normalizeBreakSettings(s.breaks)
  const preset = BREAK_PRESETS.find((p) => p.s.workMin === b.workMin && p.s.shortMin === b.shortMin && p.s.longEveryMin === b.longEveryMin && p.s.longMin === b.longMin)
  const slider = (name: string, key: 'workMin' | 'shortMin' | 'longMin', min: number, max: number, step: number, desc?: string): ReactElement => (
    <Row name={name} desc={desc}>
      <span className="row" style={{ gap: 6 }}>
        <input type="range" aria-label={name} min={min} max={max} step={step} value={b[key]} disabled={!b.enabled} onChange={(e) => save({ breaks: { [key]: Number(e.target.value) } })} />
        <span className="small" style={{ width: 52, textAlign: 'right' }}>
          {b[key]} min
        </span>
      </span>
    </Row>
  )
  return (
    <div className="panel">
      <div className="panel-title">
        <h3>Study time and breaks</h3>
      </div>
      <Row
        name="Suggest breaks"
        desc="The app counts the time you actively study and the tutor suggests a break at a natural pause when one is due. Short breaks of up to 10 minutes reliably reduce fatigue, focus on demanding work fades after roughly 50 to 90 minutes, and breaks away from the screen help most."
      >
        <Toggle on={b.enabled} onChange={(v) => save({ breaks: { enabled: v } })} label="Suggest breaks" />
      </Row>
      <Row name="Rhythm" desc={preset ? preset.desc : 'Your own rhythm (set below).'}>
        <span className="seg" role="group" aria-label="Break rhythm">
          {BREAK_PRESETS.map((p) => (
            <button key={p.id} className={preset?.id === p.id ? 'on' : ''} disabled={!b.enabled} onClick={() => save({ breaks: p.s })} title={p.desc}>
              {p.label}
            </button>
          ))}
        </span>
      </Row>
      {slider('Study before a break', 'workMin', 20, 120, 5)}
      {slider('Short break', 'shortMin', 3, 20, 1)}
      <Row name="Long break every" desc="A longer break after this much study since the last one.">
        <select className="select" style={{ width: 140 }} aria-label="Long break every" disabled={!b.enabled} value={b.longEveryMin} onChange={(e) => save({ breaks: { longEveryMin: Number(e.target.value) } })}>
          {[...new Set([0, 90, 120, 150, 180, 240, b.longEveryMin])]
            .sort((x, y) => x - y)
            .map((m) => (
              <option key={m} value={m}>
                {m === 0 ? 'never' : `${Math.round((m / 60) * 10) / 10} hours`}
              </option>
            ))}
        </select>
      </Row>
      {b.longEveryMin > 0 && slider('Long break', 'longMin', 10, 45, 5)}
      <Row
        name="Pause when inactive"
        desc={`The running timer pauses by itself after this long without any keyboard or mouse activity, so a forgotten timer does not count time you were away. Quiet minutes after the first ${IDLE_GRACE_MIN} only count once you are active again. In the desktop app, work in other apps (Code Expert, a PDF viewer) counts as activity.`}
      >
        <select className="select" style={{ width: 140 }} aria-label="Pause when inactive" value={b.idlePauseMin} onChange={(e) => save({ breaks: { idlePauseMin: Number(e.target.value) } })}>
          {[...new Set([0, 5, 10, 15, 20, 30, 45, 60, b.idlePauseMin])]
            .sort((x, y) => x - y)
            .map((m) => (
              <option key={m} value={m}>
                {m === 0 ? 'never' : `after ${m} min`}
              </option>
            ))}
        </select>
      </Row>
      <Row name="Start when you talk to the tutor" desc="A paused timer starts by itself when you write to the tutor, answer a card or start dictating. Start and Pause in the top bar still work as before.">
        <Toggle on={b.autoStart} onChange={(v) => save({ breaks: { autoStart: v } })} label="Start when you talk to the tutor" />
      </Row>
      <Row
        name="Stay with one course for"
        desc="Once you start on a course, the plan keeps it first for at least this long, even if another course becomes a little more urgent. Each switch costs a warm-up, so courses are spaced across blocks and days instead of flipping within an hour."
      >
        <select className="select" style={{ width: 140 }} aria-label="Stay with one course for" value={b.blockMin} onChange={(e) => save({ breaks: { blockMin: Number(e.target.value) } })}>
          {[...new Set([0, 45, 60, 90, 120, 150, 180, b.blockMin])]
            .sort((x, y) => x - y)
            .map((m) => (
              <option key={m} value={m}>
                {m === 0 ? 'no minimum' : m < 60 ? `${m} minutes` : `${Math.round((m / 60) * 10) / 10} hours`}
              </option>
            ))}
        </select>
      </Row>
    </div>
  )
}
