import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  checkMicrophone,
  describeMicPermission,
  listMicrophones,
  probeMicrophone,
  setMicrophoneDevice,
  type MicDevice,
  type MicPermission,
  type MicrophoneCheck,
  type MicrophoneProbe,
} from "@lyra/voice";
import { useVoice, useVoiceActivity } from "@lyra/voice/react";
import { ENGINES, type EngineId } from "../lib/engines";

const BARS = 28;
const TEST_MS = 3_500;

function zeroBars(): number[] {
  return Array.from({ length: BARS }, () => 0);
}

/** A successful test is proof the permission is granted, even where the
 * Permissions API won't say (Safari). A denial, however, always wins. */
function effectivePermission(
  probe: MicrophoneProbe | null,
  check: MicrophoneCheck | null,
): MicPermission {
  if (probe?.permission === "denied" || check?.permission === "denied") return "denied";
  if (check?.permission === "granted" || probe?.permission === "granted") return "granted";
  return probe?.permission ?? "unknown";
}

const DEVICE_KEY = "lyra-playground:mic-device";

function readStoredDevice(): string {
  try {
    return localStorage.getItem(DEVICE_KEY) ?? "";
  } catch {
    return "";
  }
}

function storeDevice(deviceId: string): void {
  try {
    if (deviceId) localStorage.setItem(DEVICE_KEY, deviceId);
    else localStorage.removeItem(DEVICE_KEY);
  } catch {
    // Private mode; the picker still works for this visit.
  }
}

interface MicPanelProps {
  engine: EngineId;
  onReloadEngine: () => void;
}

/**
 * The "is my microphone actually on?" panel.
 *
 * Everything here is measured, not guessed: the permission and device come from
 * the browser, the bars are the live level the session hears, and **Test mic**
 * opens the real input for a few seconds and reports whether audio arrived.
 */
export function MicPanel({ engine, onReloadEngine }: MicPanelProps) {
  const voice = useVoice();
  const activity = useVoiceActivity();
  const [probe, setProbe] = useState<MicrophoneProbe | null>(null);
  const [check, setCheck] = useState<MicrophoneCheck | null>(null);
  const [phase, setPhase] = useState<"idle" | "waiting" | "listening">("idle");
  const [levels, setLevels] = useState<number[]>(zeroBars);
  const levelsRef = useRef<number[]>(zeroBars());
  const [extraDevices, setExtraDevices] = useState<MicDevice[]>([]);
  const [inputDevice, setInputDevice] = useState(readStoredDevice);
  const testing = phase !== "idle";

  const refreshProbe = useCallback(() => {
    void probeMicrophone().then((next) => {
      setProbe(next);
      // A saved input that has been unplugged shouldn't stay selected: the SDK
      // has already fallen back to the default, so the picker should too.
      if (
        next.devices.length &&
        inputDevice &&
        !next.devices.some((device) => device.id === inputDevice)
      ) {
        setInputDevice("");
        storeDevice("");
      }
    });
  }, [inputDevice]);

  // The shared microphone reads this when the next stream opens; the picker
  // below restarts listening so a change takes effect on an open device.
  useEffect(() => {
    setMicrophoneDevice(inputDevice);
  }, [inputDevice]);

  const pushLevel = useCallback((level: number) => {
    levelsRef.current = [...levelsRef.current.slice(1), level];
    setLevels(levelsRef.current);
  }, []);

  // Permission can change in another tab or in the site settings; re-read it
  // whenever the microphone opens or closes and whenever the page is shown.
  useEffect(refreshProbe, [refreshProbe, voice.listening]);

  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!devices?.addEventListener) return;
    const onDeviceChange = () => {
      // The input that was tested may no longer exist; don't keep its result.
      setCheck(null);
      refreshProbe();
    };
    devices.addEventListener("devicechange", onDeviceChange);
    return () => devices.removeEventListener("devicechange", onDeviceChange);
  }, [refreshProbe]);

  // Permission can be granted or revoked in the site settings while the page is
  // open. Re-probe when that happens, so the panel and the old result stay honest.
  useEffect(() => {
    let live = true;
    let status: PermissionStatus | null = null;
    void navigator.permissions
      ?.query({ name: "microphone" as PermissionName })
      .then((next) => {
        if (!live) return;
        status = next;
        next.onchange = () => {
          // A grant/revoke makes the previous check a historical note, not state.
          setCheck(null);
          refreshProbe();
        };
      })
      .catch(() => undefined);
    return () => {
      live = false;
      if (status) status.onchange = null;
    };
  }, [refreshProbe]);

  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) refreshProbe();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refreshProbe]);

  // Live waveform while the session is listening. The self-test below feeds the
  // same bars, so the visual language stays one thing.
  useEffect(() => {
    if (!voice.listening) return;
    pushLevel(activity.level);
  }, [activity.level, voice.listening, pushLevel]);

  // Let the bars fall back to rest when neither the session nor a test is feeding
  // them. A finished test must not leave the meter raised as if it were still hot.
  useEffect(() => {
    if (voice.listening || testing) return;
    const timer = setInterval(() => {
      if (levelsRef.current.every((value) => value < 0.01)) {
        clearInterval(timer);
        return;
      }
      levelsRef.current = levelsRef.current.map((value) => value * 0.55);
      setLevels(levelsRef.current);
    }, 70);
    return () => clearInterval(timer);
  }, [voice.listening, testing]);

  const runTest = useCallback(async () => {
    if (testing) return;
    setCheck(null);
    levelsRef.current = zeroBars();
    setLevels(levelsRef.current);
    setPhase("waiting");
    try {
      const result = await checkMicrophone({
        durationMs: TEST_MS,
        onPhase: (next) => setPhase(next === "opening" ? "waiting" : "listening"),
        onLevel: pushLevel,
      });
      setCheck(result);
      // Safari (and some embedded views) won't answer the microphone Permissions
      // API, so probe.devices stays empty even after a successful capture. A
      // granted check is proof enough to list the inputs with their labels.
      if (result.permission === "granted") {
        void listMicrophones()
          .then(setExtraDevices)
          .catch(() => undefined);
      }
      refreshProbe();
    } finally {
      setPhase("idle");
    }
  }, [refreshProbe, pushLevel, testing]);

  const chooseDevice = useCallback(
    (deviceId: string) => {
      setInputDevice(deviceId);
      storeDevice(deviceId);
      setCheck(null);
      // An open stream keeps its device until the last lease goes; restarting
      // listening is what actually switches the input.
      if (voice.listening) {
        voice.stop();
        window.setTimeout(() => voice.start(), 240);
      }
      refreshProbe();
    },
    [refreshProbe, voice],
  );

  const supported = probe?.supported ?? voice.supported;
  const permissionState = effectivePermission(probe, check);
  const permission = describeMicPermission(permissionState);
  const listening = voice.listening;
  const speaking = listening && activity.speaking;
  const engineOption = ENGINES.find((option) => option.id === engine);
  const engineName = engineOption?.label ?? engine;
  const recognition = voice.recognition;
  const engineBusy = recognition.status === "loading" || recognition.status === "transcribing";

  const tone =
    !supported || permissionState === "denied"
      ? "error"
      : testing || speaking
        ? "active"
        : listening
          ? "listening"
          : "idle";

  const headline = !supported
    ? "No speech input here"
    : permissionState === "denied"
      ? "Blocked"
      : testing
        ? phase === "listening"
          ? "Measuring your input…"
          : "Waiting for permission…"
        : check
          ? check.ok
            ? "Input checked"
            : "No signal"
          : voice.state === "error"
            ? "Something failed"
            : listening
              ? speaking
                ? "Hearing speech"
                : "Listening — quiet"
              : "Ready";

  const inputLabel =
    check?.device ??
    (probe?.devices.length
      ? `${probe.devices.length} input${probe.devices.length === 1 ? "" : "s"} available`
      : "System default");

  const note =
    recognition.status === "loading"
      ? (recognition.message ?? "Getting the speech engine ready…")
      : recognition.status === "transcribing"
        ? "Transcribing your speech…"
        : listening
          ? "Say something — the bars move when audio reaches the page."
          : "Press “Test mic” to check the input without starting a turn.";

  const devices = probe?.devices.length ? probe.devices : extraDevices;

  return (
    <section
      className="mic-panel"
      data-state={tone}
      aria-label="Microphone diagnostics"
      aria-busy={testing}
    >
      <header className="mic-panel__head">
        <span className="mic-panel__led" aria-hidden="true" />
        <div className="mic-panel__heading">
          <h2>Microphone</h2>
          <p role="status" aria-live="polite">
            {headline}
          </p>
        </div>
        <button
          type="button"
          className="mic-panel__test"
          onClick={() => void runTest()}
          disabled={!supported || testing}
          title={
            supported
              ? "Listen for a few seconds and report what came in"
              : "Speech input is unavailable in this browser"
          }
        >
          {testing ? <span className="mic-panel__spinner" aria-hidden="true" /> : null}
          {testing ? (phase === "waiting" ? "Waiting…" : "Listening…") : "Test mic"}
        </button>
      </header>

      <div className="mic-panel__wave" aria-hidden="true">
        {levels.map((level, index) => (
          <span
            key={index}
            className="mic-panel__bar"
            style={{ height: `${Math.max(7, Math.min(100, level * 100))}%` } as CSSProperties}
          />
        ))}
      </div>

      <dl className="mic-panel__rows">
        <div>
          <dt>Permission</dt>
          <dd data-state={permissionState}>{permission.label}</dd>
        </div>
        <div>
          <dt>Input</dt>
          <dd title={check?.device ?? undefined}>
            {devices.length ? (
              <select
                className="mic-panel__select"
                aria-label="Microphone input"
                value={inputDevice}
                disabled={testing}
                title={testing ? "Finish the test before switching inputs." : undefined}
                onChange={(event) => chooseDevice(event.target.value)}
              >
                <option value="">System default</option>
                {devices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.label}
                  </option>
                ))}
                {inputDevice && !devices.some((device) => device.id === inputDevice) ? (
                  <option value={inputDevice}>Saved input (unavailable)</option>
                ) : null}
              </select>
            ) : (
              inputLabel
            )}
          </dd>
        </div>
        <div>
          <dt>Engine</dt>
          <dd title={recognition.message}>
            {engineName}
            {engineBusy ? <span className="mic-panel__busy"> · {recognition.status}</span> : null}
          </dd>
        </div>
        <div>
          <dt>Signal</dt>
          <dd data-state={speaking ? "speech" : undefined}>
            {permissionState === "denied"
              ? "Blocked"
              : listening
                ? speaking
                  ? "Speech"
                  : "Quiet"
                : check
                  ? check.ok
                    ? "Heard audio"
                    : "Silent"
                  : "—"}
          </dd>
        </div>
      </dl>

      {recognition.status === "error" ? (
        <div className="mic-panel__error">
          <span>{recognition.message ?? "The speech engine failed to load."}</span>
          <button type="button" onClick={onReloadEngine}>
            Reload engine
          </button>
        </div>
      ) : null}

      {check ? (
        <p className={`mic-panel__result ${check.ok ? "is-ok" : "is-warn"}`} role="status">
          <strong>Last test</strong> {check.message}
        </p>
      ) : null}

      {permissionState === "denied" ? (
        <ol className="mic-panel__steps">
          <li>Click the microphone (or lock) icon in the address bar.</li>
          <li>Set Microphone to “Allow”.</li>
          <li>Reload the page, then press “Test mic”.</li>
        </ol>
      ) : (
        <p className="mic-panel__note">{note}</p>
      )}

      {check && check.sampleRate !== null ? (
        <p className="mic-panel__meta">
          Peak {Math.round(check.peak * 100)}% · average {Math.round(check.average * 100)}%
          {check.sampleRate ? ` · ${(check.sampleRate / 1000).toFixed(1)} kHz` : ""} ·{" "}
          {(check.durationMs / 1000).toFixed(1)}s check
        </p>
      ) : null}
    </section>
  );
}
