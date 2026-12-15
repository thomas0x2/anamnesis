// Demo mode (demo branch): listens to the presenter during the tour and ticks off the topics they cover.
// It has its own microphone stream and its own Whisper worker, so the tutor's dictation (its own stream, the shared
// transcriber or a live cloud session) runs at the same time, untouched. Speech goes to the model in ~10 s pieces
// (and at every step change), on this computer: nothing is sent anywhere.
import { LOCAL_STT_FALLBACK } from '@shared/stt'
import { heard, setListen, tour } from '../engine/demoTour'
import { LiveMic, Transcriber } from './voice'

const RATE = 16000

class TourListener {
  private mic: LiveMic | null = null
  private parts: Float32Array[] = []
  private length = 0
  private chunkStep = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private unsubs: (() => void)[] = []
  private stt: Transcriber | null = null
  private queue: Promise<void> = Promise.resolve()
  private model = LOCAL_STT_FALLBACK
  private language = 'english'

  async start(sttModel: string, language: string): Promise<void> {
    this.stop()
    this.model = sttModel.startsWith('onnx-community/') ? sttModel : LOCAL_STT_FALLBACK
    this.language = language
    setListen('starting')
    const stt = new Transcriber()
    this.stt = stt
    try {
      const mic = new LiveMic(RATE, (x) => {
        this.parts.push(x)
        this.length += x.length
      })
      this.mic = mic
      await mic.start()
    } catch (e) {
      setListen('error', `microphone: ${String((e as Error)?.message ?? e)}`)
      this.mic = null
      return
    }
    this.chunkStep = tour.get()?.step ?? 0
    setListen('loading')
    stt.preload(this.model)
    this.unsubs.push(
      stt.status.subscribe(() => {
        const s = stt.status.get()
        if (s.state === 'ready') setListen('on')
        else if (s.state === 'error') setListen('error', s.message)
      })
    )
    // a step change closes the piece of speech, so it counts for the step it was said on
    let last = this.chunkStep
    this.unsubs.push(
      tour.subscribe(() => {
        const t = tour.get()
        if (!t || t.endedAt !== null) return
        if (t.step !== last) {
          this.flush()
          last = t.step
          this.chunkStep = t.step
        }
      })
    )
    this.timer = setInterval(() => this.flush(), 10_000)
  }

  private flush(): void {
    if (!this.stt || this.length < RATE) return
    const audio = new Float32Array(this.length)
    let at = 0
    for (const p of this.parts) {
      audio.set(p, at)
      at += p.length
    }
    this.parts = []
    this.length = 0
    const step = this.chunkStep
    this.chunkStep = tour.get()?.step ?? step
    // silence makes Whisper invent words ("Thank you."): skip quiet pieces
    let sum = 0
    for (let i = 0; i < audio.length; i++) sum += audio[i] * audio[i]
    if (Math.sqrt(sum / audio.length) < 0.006) return
    const stt = this.stt
    this.queue = this.queue
      .then(() => stt.transcribe(audio, this.model, this.language))
      .then((text) => heard(step, text))
      .catch(() => {})
  }

  stop(): void {
    this.flush()
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.unsubs.forEach((u) => u())
    this.unsubs = []
    this.mic?.cancel()
    this.mic = null
    this.parts = []
    this.length = 0
    if (tour.get()?.listen !== 'error') setListen('off')
  }
}

export const tourListener = new TourListener()
