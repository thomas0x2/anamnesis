// The only bridge between the sandboxed renderer and the main process.
import { contextBridge, ipcRenderer } from 'electron'

type Listener = (e: unknown) => void
const listeners = new Map<string, Listener>()

ipcRenderer.on('llm:event', (_e, ev: { id: string }) => listeners.get(ev.id)?.(ev))
const liveListeners = new Map<string, Listener>()
ipcRenderer.on('stt:live:event', (_e, ev: { id: string }) => liveListeners.get(ev.id)?.(ev))
const agentListeners = new Map<string, Listener>()
ipcRenderer.on('agent:event', (_e, ev: { chatId: string }) => agentListeners.get(ev.chatId)?.(ev))
const codeListeners = new Map<string, Listener>()
ipcRenderer.on('code:event', (_e, ev: { runId: string }) => codeListeners.get(ev.runId)?.(ev))

const api = {
  kind: 'electron',
  async generate(req: { id: string }, onEvent?: Listener) {
    if (onEvent) listeners.set(req.id, onEvent)
    try {
      return await ipcRenderer.invoke('llm:generate', req)
    } finally {
      listeners.delete(req.id)
    }
  },
  agentStart(req: { chatId: string }, onEvent: Listener) {
    agentListeners.set(req.chatId, onEvent)
    return ipcRenderer.invoke('agent:start', req)
  },
  agentSend: (chatId: string, text: string) => ipcRenderer.invoke('agent:send', chatId, text),
  agentToolResult: (chatId: string, callId: string, result: unknown) => ipcRenderer.invoke('agent:result', chatId, callId, result),
  agentStop: (chatId: string) => ipcRenderer.invoke('agent:stop', chatId),
  cancel: (id: string) => ipcRenderer.invoke('llm:cancel', id),
  apiKeyStatus: (provider: string) => ipcRenderer.invoke('apikey:status', provider),
  setApiKey: (provider: string, key: string | null) => ipcRenderer.invoke('apikey:set', provider, key),
  listModels: (provider: string) => ipcRenderer.invoke('models:list', provider),
  transcribeCloud: (req: unknown) => ipcRenderer.invoke('stt:cloud', req),
  liveSttStart(req: { id: string }, onEvent: Listener) {
    liveListeners.set(req.id, onEvent)
    return ipcRenderer.invoke('stt:live:start', req).then((r: { ok: boolean }) => {
      if (!r?.ok) liveListeners.delete(req.id)
      return r
    })
  },
  liveSttAudio: (id: string, pcm: Uint8Array) => ipcRenderer.send('stt:live:audio', id, pcm),
  async liveSttStop(id: string) {
    try {
      return await ipcRenderer.invoke('stt:live:stop', id)
    } finally {
      liveListeners.delete(id)
    }
  },
  liveSttCancel(id: string) {
    liveListeners.delete(id)
    return ipcRenderer.invoke('stt:live:cancel', id)
  },
  codeEnv: (refresh?: boolean) => ipcRenderer.invoke('code:env', refresh === true),
  async codeRun(req: { runId: string }, onEvent: Listener) {
    codeListeners.set(req.runId, onEvent)
    try {
      return await ipcRenderer.invoke('code:run', req)
    } finally {
      codeListeners.delete(req.runId)
    }
  },
  codeStop: (runId: string) => ipcRenderer.invoke('code:stop', runId),
  testLlm: () => ipcRenderer.invoke('llm:test'),
  readJson: (name: string) => ipcRenderer.invoke('store:read', name),
  writeJson: (name: string, data: unknown) => ipcRenderer.invoke('store:write', name, data),
  listJson: (prefix: string) => ipcRenderer.invoke('store:list', prefix),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: unknown) => ipcRenderer.invoke('settings:set', patch),
  readScript: () => ipcRenderer.invoke('script:read'),
  chooseScript: () => ipcRenderer.invoke('script:choose'),
  readMaterial: (courseId: string, materialId: string) => ipcRenderer.invoke('material:read', courseId, materialId),
  pickMaterials: () => ipcRenderer.invoke('material:pick'),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  scanFolder: (path: string) => ipcRenderer.invoke('folder:scan', path),
  readNotebook: (path: string) => ipcRenderer.invoke('notebook:read', path),
  saveWork: (courseId: string, submissionId: string, files: { name: string; bytes: Uint8Array }[]) => ipcRenderer.invoke('work:save', courseId, submissionId, files),
  openExternal: (url: string) => ipcRenderer.invoke('shell:open', url),
  openPlatform: (url: string) => ipcRenderer.invoke('platform:open', url),
  platformStatus: () => ipcRenderer.invoke('platform:status'),
  capturePage: () => ipcRenderer.invoke('platform:capture'),
  signOutPlatforms: () => ipcRenderer.invoke('platform:sign-out'),
  codeExpert: (op: unknown) => ipcRenderer.invoke('codeexpert:run', op),
  gitlab: (op: unknown) => ipcRenderer.invoke('gitlab:run', op),
  info: () => ipcRenderer.invoke('app:info'),
  systemIdleSec: () => ipcRenderer.invoke('app:idle'),
  modelInputs: (limit?: number) => ipcRenderer.invoke('debug:inputs', limit),
  modelInput: (id: string) => ipcRenderer.invoke('debug:input', id),
  clearModelInputs: () => ipcRenderer.invoke('debug:inputs:clear'),
  onBeforeQuit(fn: () => Promise<void>) {
    ipcRenderer.removeAllListeners('app:before-quit')
    ipcRenderer.on('app:before-quit', () => {
      void Promise.resolve()
        .then(fn)
        .catch(() => {})
        .finally(() => ipcRenderer.send('app:quit-ready'))
    })
  }
}

contextBridge.exposeInMainWorld('anamnesis', api)
