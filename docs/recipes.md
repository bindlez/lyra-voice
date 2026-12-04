# Recipes

Practical wiring for the things the browser can't do well: deterministic speech-to-text,
provider voices, custom editors and headless UIs.

- [Whisper (or any batch model) with push-to-talk](#whisper-or-any-batch-model-with-push-to-talk)
- [Streaming speech-to-text](#streaming-speech-to-text)
- [Provider voices (ElevenLabs, OpenAI)](#provider-voices-elevenlabs-openai)
- [A headless UI](#a-headless-ui)
- [A custom editor bridge](#a-custom-editor-bridge)
- [Writing commands people can actually say](#writing-commands-people-can-actually-say)
- [Accessible voice UX](#accessible-voice-ux)
- [Multiple languages](#multiple-languages)

---

## Whisper (or any batch model) with push-to-talk

> If you only need English dictation, `createWhisperRecognition()` already runs Whisper
> on the device — no backend and no key. Use the pattern below when you want a larger
> model, more languages, or one API for every device.

The pattern: the browser records, your backend transcribes, the SDK never sees a key.

**Client**

```ts
import { createVoice, createUploadRecognition } from "@lyra/voice";

const voice = createVoice({
  recognition: createUploadRecognition({
    maxMs: 45_000,
    transcribe: async (audio) => {
      const body = new FormData();
      body.append("file", audio, "speech.webm");
      const response = await fetch("/api/transcribe", { method: "POST", body });
      if (!response.ok) throw new Error("Transcription failed");
      return (await response.json()).text as string;
    },
  }),
  mode: "hold",
});
```

`createUploadRecognition` is deliberately push-to-talk only: it records while the mic is
open, transcribes on release, then emits one final result. Wire the orb's press/release or
use the hold-mode orb from the React UI.

**Server (Hono — works on any fetch runtime)**

```ts
import { Hono } from "hono";

const app = new Hono();

app.post("/api/transcribe", async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "missing file" }, 400);

  const upstream = new FormData();
  upstream.append("file", file, "speech.webm");
  upstream.append("model", "whisper-1");
  upstream.append("response_format", "json");

  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: upstream,
  });

  if (!response.ok) return c.json({ error: "provider error" }, 502);
  const data = (await response.json()) as { text: string };
  return c.json({ text: data.text });
});
```

Keep the key in the server environment. Add auth, a file-size cap and a rate limit before
shipping; an open transcription endpoint is an open wallet.

## Streaming speech-to-text

For low latency, stream audio to Deepgram/AssemblyAI and emit their interim results as
`RecognitionResult`s. The adapter contract is small:

```ts
import type { RecognitionAdapter, RecognitionResult } from "@lyra/voice";

export function deepgramRecognition(token: string): RecognitionAdapter {
  const resultHandlers = new Set<(result: RecognitionResult) => void>();
  const errorHandlers = new Set<(error: any) => void>();
  const endHandlers = new Set<() => void>();

  let socket: WebSocket | null = null;
  let recorder: MediaRecorder | null = null;
  let active = false;

  const emit = (result: RecognitionResult) => resultHandlers.forEach((fn) => fn(result));

  return {
    name: "deepgram",
    available: typeof WebSocket !== "undefined" && typeof MediaRecorder !== "undefined",
    async start({ lang }) {
      active = true;
      socket = new WebSocket(
        `wss://api.deepgram.com/v1/listen?model=nova-2&language=${lang ?? "en-US"}&interim_results=true&punctuate=true`,
        ["token", token],
      );
      socket.onmessage = (event) => {
        const data = JSON.parse(event.data);
        const alternative = data.channel?.alternatives?.[0];
        if (!alternative?.transcript) return;
        emit({
          transcript: alternative.transcript,
          isFinal: Boolean(data.is_final),
          confidence: alternative.confidence ?? 0.9,
        });
      };
      socket.onerror = () => errorHandlers.forEach((fn) => fn({ code: "network", message: "Deepgram socket failed" }));
      socket.onclose = () => active && endHandlers.forEach((fn) => fn());

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
      recorder.ondataavailable = (event) => {
        if (event.data.size && socket?.readyState === WebSocket.OPEN) socket.send(event.data);
      };
      recorder.start(250);
    },
    stop() {
      active = false;
      recorder?.stop();
      socket?.send(JSON.stringify({ type: "CloseStream" }));
    },
    abort() {
      active = false;
      recorder?.stop();
      socket?.close();
    },
    onResult(handler) { resultHandlers.add(handler); return () => resultHandlers.delete(handler); },
    onError(handler) { errorHandlers.add(handler); return () => errorHandlers.delete(handler); },
    onEnd(handler) { endHandlers.add(handler); return () => endHandlers.delete(handler); },
  };
}
```

Mint short-lived tokens on your backend rather than shipping a long-lived key to the
browser. This sketch omits reconnect/backoff and cleanup; add both in production.

## Provider voices (ElevenLabs, OpenAI)

`createUrlSynthesis` plays an audio URL or Blob returned by your endpoint and stops
instantly on `cancel()` (which is what makes barge-in work).

```ts
import { createVoice, createUrlSynthesis } from "@lyra/voice";

const voice = createVoice({
  synthesis: createUrlSynthesis({
    synthesize: async (text) => {
      const response = await fetch("/api/speak", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error("TTS failed");
      return await response.blob();
    },
  }),
});
```

**Server (Hono)**

```ts
app.post("/api/speak", async (c) => {
  const { text } = await c.req.json<{ text: string }>();

  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: "alloy", input: text }),
  });

  if (!response.ok) return c.text("provider error", 502);
  return new Response(response.body, { headers: { "content-type": "audio/mpeg" } });
});
```

Cache by `hash(text + voice)` — assistant replies repeat, and TTS is the expensive part.
`voice.voices()` returns `[]` for URL synthesis; put voice IDs in your settings UI instead.

## A headless UI

```tsx
import { VoiceProvider, useVoice, useVoiceLevel, useVoiceStatus } from "@lyra/voice/react";

function Mic() {
  const { state, listening, toggle, settings } = useVoice();
  const level = useVoiceLevel();
  const { label } = useVoiceStatus();

  return (
    <button onClick={toggle} aria-pressed={listening} data-state={state}>
      <span style={{ transform: `scale(${1 + level * 0.4})` }} />
      {label}
      {settings.dictationMode ? " · dictation" : ""}
    </button>
  );
}

export function App() {
  return (
    <VoiceProvider config={{ commands: [] }}>
      <Mic />
    </VoiceProvider>
  );
}
```

No CSS import is needed for a headless UI. `level` is throttled to meaningful changes;
the session itself emits it at microphone frame rate.

## A custom editor bridge

Monaco example (the same shape works for CodeMirror 6):

```ts
import type { TextEditorBridge } from "@lyra/voice";
import type * as monaco from "monaco-editor";

export function monacoBridge(editor: monaco.editor.IStandaloneCodeEditor): TextEditorBridge {
  const model = editor.getModel()!;

  return {
    getText: () => model.getValue(),
    getSelection() {
      const selection = editor.getSelection()!;
      return {
        start: model.getOffsetAt(selection.getStartPosition()),
        end: model.getOffsetAt(selection.getEndPosition()),
      };
    },
    setSelection(start, end = start) {
      const from = model.getPositionAt(start);
      const to = model.getPositionAt(end);
      editor.setSelection(new monaco.Selection(from.lineNumber, from.column, to.lineNumber, to.column));
      editor.focus();
    },
    replaceRange(start, end, text) {
      const from = model.getPositionAt(start);
      const to = model.getPositionAt(end);
      editor.executeEdits("voice", [{ range: monaco.Range.fromPositions(from, to), text, forceMoveMarkers: true }]);
    },
    focus: () => editor.focus(),
    undo: () => editor.trigger("voice", "undo", null),
    redo: () => editor.trigger("voice", "redo", null),
    lineComment: "//",
  };
}
```

Then `createEditorCommands(() => monacoBridge(editor))`. The lazy target matters: the
bridge should not be built before the editor exists.

## Writing commands people can actually say

- **Write phrases, not keywords.** `"go to line {line:number}"` beats `"{line}"`; the
  matcher rewards specificity.
- **Add the ways you actually talk.** Three or four variants per command is usually enough:
  `"comment this line"`, `"comment out this line"`, `"comment line"`.
- **Add `example`** for every command with a slot. That is what the hint chips run, and it
  is the fastest way to test the command without a microphone.
- **Use `when` for context.** Hide "undo" when there is no history, "run" when the editor
  is empty.
- **Don't overload "stop".** If "stop" means both "stop talking" and "stop the server",
  scope it with `when()` or use distinct phrases.
- **Watch the threshold.** 0.72 is a good default. Lower it if accents or microphones cause
  misses; raise it if similar commands fire each other. Log `command.score` and
  `alternatives` to see what the matcher heard.
- **Keep `reply` short.** A spoken confirmation should be shorter than the command itself.

## Accessible voice UX

- Give every voice action a typed or clickable equivalent. Recognition is unavailable in
  Firefox, blocked in some enterprise browsers, and unreliable in noise.
- Never make speech the only confirmation. Show the text you heard.
- Announce transcripts in a polite live region; do not interrupt the user's screen reader.
- Provide a visible stop control and bind `Escape`. Barge-in should never be the only way
  out of a long reply.
- Mark the mic state with text ("Mic off"), not just colour, and keep focus on the button
  after toggling.
- Respect `prefers-reduced-motion` for orbs and waveforms.
- Let people choose a voice, rate and whether replies are spoken. `VoiceSettingsPanel` does
  this for you; the settings persist.

## Multiple languages

Set `lang` in the config (recognition + synthesis) and in settings for runtime changes:

```ts
const voice = createVoice({ lang: "de-DE" });
voice.updateSettings({ lang: "de-DE" });
```

`formatDictation` symbol phrases are English. For another language, pass `symbols` to
replace them, and build a `dictionary` for local vocabulary:

```ts
formatDictation(text, {
  symbols: { "punkt": ".", "komma": ",", "neue zeile": "\n" },
});
```

Wake phrases are matched per token, so non-English phrases work; add the variations people
actually say. Recognition quality and available TTS voices depend on the browser and OS.
