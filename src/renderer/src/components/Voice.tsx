// Microphone button (local Whisper, Gemini, or live Gemini/OpenAI as chosen in Settings → Voice) and the read-aloud button.
import { useEffect, useRef, useState, type ReactElement } from "react";
import { useApp } from "../engine/app";
import { useStore } from "../engine/store";
import {
  LiveMic,
  Recorder,
  resample,
  speak,
  speaking,
  stopSpeaking,
  transcriber,
} from "../voice/voice";
import { encodeWav, focusTerms, focusText, GEMINI_STT, LOCAL_STT_FALLBACK, sttContext, toBase64, type FocusCard } from "@shared/stt";
import type { AppController } from "../engine/app";
import { floatToPcm16, liveProvider, liveVocabulary, liveSampleRate } from "@shared/liveStt";
import { uid } from "@shared/util";
import { Icon } from "./Icon";

export type DictationPhase = "idle" | "recording" | "working";

/**
 * What the learner is looking at while they speak: the card in front (its question first) and, in a
 * chat, the tutor's last message. Speech models use it to pick the right word ("ret" in an assembly
 * question is the instruction). Generic: it reads the open session or chat, whatever the course.
 */
export function dictationFocus(app: AppController): { card: FocusCard | null; extra: string | null } {
  const route = app.ui.get().route.name;
  const sc = route === "session" ? app.session.get() : route === "chat" ? app.chat.get()?.cards ?? null : null;
  let card: FocusCard | null = null;
  if (sc) {
    const v = sc.view.get();
    card = v.session.steps[v.cursor.step]?.step.cards[v.cursor.card] ?? null;
  }
  let extra: string | null = null;
  if (route === "chat") {
    const items = app.chat.get()?.view.get().chat.items ?? [];
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "assistant" && it.text.trim()) {
        extra = it.text.trim().slice(-600);
        break;
      }
    }
  }
  return { card, extra };
}

/**
 * Dictation: toggle() starts recording, the next toggle() stops and transcribes into onText.
 * With a live model (Settings → Voice) the words stream in while the learner speaks: `live` holds
 * them (and onLive gets them) until the final text goes to onText.
 */
export function useDictation(
  onText: (text: string) => void,
  onLive?: (text: string | null) => void,
): {
  phase: DictationPhase;
  toggle: () => Promise<void>;
  cancel: () => void;
  loading: string | null;
  live: string | null;
} {
  const app = useApp();
  const voice = useStore(app.settings, (s) => s.voice);
  const stt = useStore(transcriber.status, (s) => s);
  const [phase, setPhase] = useState<DictationPhase>("idle");
  const cloud = voice.sttModel === GEMINI_STT && !!app.backend.transcribeCloud;
  const liveProv = app.backend.liveSttStart ? liveProvider(voice.sttModel) : null;
  const [usingCloud, setUsingCloud] = useState<string | null>(null);
  const localModel = voice.sttModel === GEMINI_STT || liveProvider(voice.sttModel) ? LOCAL_STT_FALLBACK : voice.sttModel;
  const rec = useRef<Recorder | null>(null);
  const mic = useRef<LiveMic | null>(null);
  const session = useRef<{ id: string; ok: boolean; error: string | null; announced: boolean } | null>(null);
  const [live, setLiveState] = useState<string | null>(null);
  const cb = useRef(onText);
  cb.current = onText;
  const liveCb = useRef(onLive);
  liveCb.current = onLive;
  const setLive = (t: string | null): void => {
    setLiveState(t);
    liveCb.current?.(t);
  };
  useEffect(
    () => () => {
      rec.current?.cancel();
      mic.current?.cancel();
      if (session.current) void app.backend.liveSttCancel?.(session.current.id);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const providerName = liveProv === "openai" ? "OpenAI" : "Gemini";

  const courseContext = (): { context: string; titles: string[]; course: string; focus: string; terms: string[] } => {
    const titles = [...app.graph.byId.values()].map((c) => c.title);
    let focus = "";
    let terms: string[] = [];
    try {
      const f = dictationFocus(app);
      focus = focusText(f.card, f.extra);
      terms = focusTerms(f.card, f.extra);
    } catch {
      /* no card on screen: the course alone */
    }
    const course = `${app.course.title}${app.course.short ? ` (${app.course.short})` : ""}`;
    return { context: sttContext(app.course, titles, 80, focus), titles, course, focus, terms };
  };

  /** Live: the microphone streams to the main process from the first chunk; the session opens meanwhile. */
  const startLive = async (prov: "gemini" | "openai"): Promise<void> => {
    const id = uid("live_");
    const s = { id, ok: true, error: null as string | null, announced: false };
    session.current = s;
    const m = new LiveMic(liveSampleRate(prov), (x) => {
      if (s.ok) app.backend.liveSttAudio?.(id, floatToPcm16(x));
    });
    mic.current = m;
    const { context, titles, course, focus, terms } = courseContext();
    const opened = app.backend.liveSttStart!(
      { id, provider: prov, language: voice.sttLanguage, context, course, focus, vocabulary: liveVocabulary([...terms, ...titles]) },
      (e) => {
        if (session.current !== s) return;
        if (e.type === "text") setLive(e.text);
        else {
          s.ok = false;
          s.error = e.error;
        }
      },
    ).catch((e: unknown) => ({ ok: false as const, error: String((e as Error)?.message ?? e) }));
    await m.start();
    setLive("");
    setPhase("recording");
    const r = await opened;
    if (!r.ok && session.current === s) {
      s.ok = false;
      s.error = r.error;
      s.announced = true;
      transcriber.preload(localModel);
      app.toast({
        kind: "info",
        text: `Live transcription is not available (${r.error}). Keep talking: this computer transcribes when you stop.`,
      });
    }
  };

  const stopLive = async (): Promise<void> => {
    const s = session.current!;
    const m = mic.current!;
    session.current = null;
    mic.current = null;
    const audio = m.stop();
    let text: string | null = null;
    if (s.ok) {
      setUsingCloud(`Finishing with ${providerName}…`);
      const r = await app.backend.liveSttStop!(s.id).catch((e: unknown) => ({
        ok: false as const,
        error: String((e as Error)?.message ?? e),
        text: "",
      }));
      setUsingCloud(null);
      if (r.ok) text = r.text;
      else s.error = r.error;
    } else void app.backend.liveSttCancel?.(s.id);
    if (text === null) {
      if (audio.length < m.rate / 10) return;
      // a failure mid-way: the whole recording goes to the local model instead
      if (s.error && !s.announced)
        app.toast({ kind: "info", text: `${providerName} live transcription failed (${s.error}), so this computer transcribed instead.` });
      text = await transcriber.transcribe(resample(audio, m.rate, 16000), localModel, voice.sttLanguage);
    }
    if (text) cb.current(text);
    else if (audio.length > m.rate / 2)
      app.toast({ kind: "info", text: "I could not hear any words. Try again a little closer to the mic." });
  };

  const toggle = async (): Promise<void> => {
    if (phase === "working") return;
    if (phase === "idle") {
      // dictating to the tutor counts as talking to it (starts a paused study timer)
      const route = app.ui.get().route.name;
      if (route === "session" || route === "chat") app.study.tutorActivity();
      try {
        if (liveProv) await startLive(liveProv);
        else {
          if (!cloud) transcriber.preload(localModel);
          rec.current = new Recorder();
          await rec.current.start();
          setPhase("recording");
        }
      } catch (e) {
        mic.current?.cancel();
        mic.current = null;
        if (session.current) void app.backend.liveSttCancel?.(session.current.id);
        session.current = null;
        setLive(null);
        app.toast({
          kind: "error",
          text: `Microphone unavailable: ${String((e as Error).message ?? e)}. You can type instead.`,
        });
        setPhase("idle");
      }
      return;
    }
    setPhase("working");
    try {
      if (mic.current && session.current) {
        await stopLive();
        return;
      }
      const audio = await rec.current!.stop();
      if (audio.length < 1600) {
        return;
      }
      let text: string | null = null;
      if (cloud) {
        // Gemini: the recording goes to Google with the course's name and topics, so terms and math come out right
        setUsingCloud("Transcribing with Gemini…");
        const r = await app.backend
          .transcribeCloud!({
            audio: toBase64(encodeWav(audio)),
            context: courseContext().context,
            language: voice.sttLanguage,
          })
          .catch((e: unknown) => ({ ok: false as const, error: String((e as Error)?.message ?? e) }));
        setUsingCloud(null);
        if (r.ok) text = r.text;
        else
          app.toast({
            kind: "info",
            text: `Gemini could not transcribe (${r.error}), so this computer did instead.`,
          });
      }
      if (text === null)
        text = await transcriber.transcribe(
          audio,
          localModel,
          voice.sttLanguage,
        );
      if (text) cb.current(text);
      else
        app.toast({
          kind: "info",
          text: "I could not hear any words. Try again a little closer to the mic.",
        });
    } catch (e) {
      app.toast({
        kind: "error",
        text: `Transcription failed: ${String((e as Error).message ?? e)}`,
      });
    } finally {
      setUsingCloud(null);
      setLive(null);
      setPhase("idle");
    }
  };
  const loading =
    phase === "working"
      ? usingCloud
        ? usingCloud
        : stt.state === "loading"
        ? `Loading the speech model${stt.total ? ` ${Math.round((100 * stt.loaded) / stt.total)}%` : ""} (first time only)`
        : "Transcribing on this computer…"
      : null;
  const cancel = (): void => {
    if (phase !== "recording") return;
    rec.current?.cancel();
    rec.current = null;
    mic.current?.cancel();
    mic.current = null;
    if (session.current) void app.backend.liveSttCancel?.(session.current.id);
    session.current = null;
    setLive(null);
    setPhase("idle");
  };
  return { phase, toggle, cancel, loading, live };
}

// ------------------------------------------------------------ one shortcut for whichever dictation is in front

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** ⌘D on macOS, Ctrl+D elsewhere: starts dictation in the answer in front, and stops it again. */
export const DICTATION_HOTKEY = isMac ? "⌘D" : "Ctrl+D";

type HotkeyTarget = {
  id: number;
  priority: number;
  busy: () => boolean;
  toggle: () => void;
};
const targets: HotkeyTarget[] = [];
let nextTargetId = 1;

function onHotkey(e: KeyboardEvent): void {
  if (e.key.toLowerCase() !== "d" || e.shiftKey || e.altKey) return;
  if (isMac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
  if (e.repeat) return;
  // a dialog on top owns the keyboard
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
  // the one that is listening stops first; otherwise the most important (answer card over chat), newest first
  const pick =
    targets.find((t) => t.busy()) ??
    [...targets].sort((a, b) => b.priority - a.priority || b.id - a.id)[0];
  if (!pick) return;
  e.preventDefault();
  pick.toggle();
}

/**
 * Lets the dictation shortcut reach this control while it is mounted and enabled. Priority 2 is an
 * answer on a card, 1 the chat composer: with both on screen the shortcut goes to the answer.
 */
export function useDictationHotkey(
  enabled: boolean,
  priority: number,
  toggle: () => void,
  busy: boolean,
): void {
  const t = useRef(toggle);
  t.current = toggle;
  const b = useRef(busy);
  b.current = busy;
  useEffect(() => {
    if (!enabled) return;
    const target: HotkeyTarget = {
      id: nextTargetId++,
      priority,
      busy: () => b.current,
      toggle: () => t.current(),
    };
    if (!targets.length) window.addEventListener("keydown", onHotkey);
    targets.push(target);
    return () => {
      targets.splice(targets.indexOf(target), 1);
      if (!targets.length) window.removeEventListener("keydown", onHotkey);
    };
  }, [enabled, priority]);
}

/**
 * The big dictation button: a vermilion point with the mic, what it will do, and the shortcut.
 * `compact` is the round version that sits next to the chat's send button.
 */
export function TalkButton({
  phase,
  loading,
  idleLabel,
  onClick,
  disabled,
  compact,
  className,
}: {
  phase: DictationPhase;
  loading: string | null;
  idleLabel: string;
  onClick: () => void;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
}): ReactElement {
  const label =
    phase === "recording"
      ? "Listening… click when done"
      : phase === "working"
        ? (loading ?? "Transcribing…")
        : idleLabel;
  const title = `${phase === "recording" ? "Stop and transcribe" : phase === "working" ? label : idleLabel} (${DICTATION_HOTKEY})`;
  return (
    <button
      type="button"
      className={`talk ${phase} ${compact ? "compact" : ""} ${className ?? ""}`}
      onClick={onClick}
      disabled={disabled || phase === "working"}
      title={title}
      aria-label={compact ? title : undefined}
    >
      <span className="talk-point" aria-hidden>
        {phase === "recording" ? (
          <span className="talk-bars">
            <i />
            <i />
            <i />
          </span>
        ) : (
          <Icon name={phase === "working" ? "clock" : "mic"} size={compact ? 17 : 18} />
        )}
      </span>
      {!compact && <span className="talk-label">{label}</span>}
      {!compact && phase !== "working" && <kbd>{DICTATION_HOTKEY}</kbd>}
    </button>
  );
}

/** Dictation into a text field: the big talk button (or the round one in the chat), with the shortcut. */
export function VoiceButton({
  onText,
  onLive,
  compact,
  priority = 2,
  idleLabel = "Say it",
}: {
  onText: (text: string) => void;
  /** live dictation: the words so far while listening, null when done */
  onLive?: (text: string | null) => void;
  compact?: boolean;
  priority?: number;
  idleLabel?: string;
}): ReactElement {
  const { phase, toggle, loading } = useDictation(onText, onLive);
  const app = useApp();
  const voice = useStore(app.settings, (s) => s.voice);
  useDictationHotkey(true, priority, () => void toggle(), phase !== "idle");
  const prov = liveProvider(voice.sttModel);
  const where =
    voice.sttModel === GEMINI_STT
      ? "transcribed by Gemini"
      : prov
        ? `transcribed live by ${prov === "openai" ? "OpenAI" : "Gemini"}`
        : "transcribed locally";
  const status =
    phase === "recording" ? "Listening… click when done" : loading;
  return (
    <span className={`talk-wrap ${compact ? "compact" : ""}`}>
      <TalkButton
        phase={phase}
        loading={loading}
        idleLabel={compact ? `Answer by voice (${where})` : idleLabel}
        onClick={() => void toggle()}
        compact={compact}
      />
      {compact && status && <span className="voice-status talk-status">{status}</span>}
    </span>
  );
}

export function SpeakButton({
  id,
  text,
}: {
  id: string;
  text: string | null;
}): ReactElement | null {
  const app = useApp();
  const voice = useStore(app.settings, (s) => s.voice);
  const now = useStore(speaking, (s) => s);
  if (!voice.tts || !text) return null;
  const on = now === id;
  return (
    <button
      className={`btn icon sm ghost speak ${on ? "on" : ""}`}
      title={on ? "Stop reading" : "Read aloud"}
      aria-label={on ? "Stop reading" : "Read aloud"}
      onClick={() =>
        on
          ? stopSpeaking()
          : speak(id, text, { voice: voice.ttsVoice, rate: voice.ttsRate })
      }
    >
      <Icon name={on ? "stop" : "speaker"} size={16} />
    </button>
  );
}
