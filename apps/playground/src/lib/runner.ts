/**
 * Run a snippet in a sandboxed iframe and stream its console back.
 *
 * The iframe has no same-origin access, so user code can't touch the playground,
 * its cookies or its DOM. A timeout tears down infinite loops.
 *
 * Checks run in the same `new Function` invocation as the code, so declarations
 * made by the snippet are in scope. The iframe never decides that a check is
 * correct by itself for a missing expectation; it only reports what it saw.
 */

import type { CheckCase, CheckResult } from "@lyra/voice";

export interface OutputLine {
  kind: "log" | "warn" | "error" | "info" | "done";
  text: string;
}

const BRIDGE = String.raw`
(function () {
  var format = function (value) {
    if (typeof value === "string") return value;
    if (value === undefined) return "undefined";
    if (value === null) return "null";
    if (typeof value === "function") return "ƒ " + (value.name || "anonymous") + "()";
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
    if (value instanceof Error) return value.message;
    try {
      var seen = new WeakSet();
      var json = JSON.stringify(value, function (key, item) {
        if (typeof item === "object" && item !== null) {
          if (seen.has(item)) return "[Circular]";
          seen.add(item);
        }
        return item;
      });
      return json === undefined ? String(value) : json;
    } catch (error) {
      return String(value);
    }
  };
  window.__lyraFormat = format;
  var send = function (level, args) {
    try { parent.postMessage({ __lyraRun: true, level: level, text: args.map(format).join(" ") }, "*"); } catch (error) {}
  };
  ["log", "info", "warn", "error"].forEach(function (level) {
    console[level] = function () { send(level, Array.prototype.slice.call(arguments)); };
  });
  window.onerror = function (message, source, line) {
    send("error", [String(message) + " (line " + line + ")"]);
    return true;
  };
  window.addEventListener("unhandledrejection", function (event) {
    send("error", ["Unhandled rejection: " + format(event.reason)]);
  });
})();
`;

/** The iframe's policy: no network, no subresources, but eval for the runner. */
export const SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; img-src 'none'; style-src 'none'";

function checkHarness(checks: CheckCase[]): string {
  return checks
    .map(
      (check) =>
        `(function(){try{return {value:(${check.expression})};}catch(error){return {error:String(error)};}})()`,
    )
    .join(",");
}

function checkMeta(checks: CheckCase[]): string {
  return JSON.stringify(
    checks.map((check) => ({
      id: check.id,
      label: check.label,
      ...(check.expected !== undefined ? { expected: check.expected } : {}),
    })),
  );
}

/**
 * A complete sandbox document. Exported so tests can assert the CSP and the
 * check harness without needing a browser.
 */
export function buildSandboxDocument(code: string, checks: CheckCase[] = []): string {
  const hasChecks = checks.length > 0;
  const body = hasChecks ? `${code}\n;return [${checkHarness(checks)}];` : code;
  // A JSON string literal is safe to embed: escaping `<` keeps `</script>` out
  // of the HTML, and `new Function` reports syntax errors instead of silently
  // failing to parse the whole script.
  const source = JSON.stringify(body).replace(/</g, "\\u003c");
  // The metadata is embedded in a classic script, so a label containing
  // `</script>` must not be able to close the tag. The check expressions are
  // already inside the JSON-escaped source literal.
  const meta = checkMeta(checks).replace(/</g, "\\u003c");
  const checkScript = hasChecks
    ? `
      var __lyraChecks = ${meta};
      try {
        var __lyraValues = new Function(${source})();
        var __lyraResults = __lyraValues.map(function (entry, index) {
          var check = __lyraChecks[index];
          var actual = entry && !entry.error ? window.__lyraFormat(entry.value) : undefined;
          var passed = Boolean(entry) && !entry.error && (check.expected === undefined || actual === check.expected);
          return {
            id: check.id,
            label: check.label,
            passed: passed,
            ...(actual !== undefined ? { actual: actual } : {}),
            ...(check.expected !== undefined ? { expected: check.expected } : {}),
            ...(entry && entry.error ? { error: entry.error } : {})
          };
        });
        parent.postMessage({ __lyraRun: true, level: "checks", checks: __lyraResults }, "*");
      } catch (error) {
        parent.postMessage({ __lyraRun: true, level: "checks", checks: [] }, "*");
        console.error(error && error.stack ? String(error.stack).split("\\n")[0] : String(error));
      }
      parent.postMessage({ __lyraRun: true, level: "done", text: "" }, "*");
    `
    : `
      try {
        new Function(${source})();
      } catch (error) {
        console.error(error && error.stack ? String(error.stack).split("\\n")[0] : String(error));
      }
      parent.postMessage({ __lyraRun: true, level: "done", text: "" }, "*");
    `;
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}" />
  </head>
  <body>
    <script>${BRIDGE}</script>
    <script>${checkScript}</script>
  </body>
</html>`;
}

export type RunStatus = "done" | "timeout";

export interface RunOutcome {
  /** The line that closes the run in the console. */
  line: OutputLine;
  /** The failure a build should see, including a timeout. */
  error?: string;
}

export interface SandboxRun {
  status: RunStatus;
  checks: CheckResult[];
}

/** Browser tests can widen the sandbox clock to observe a run mid-flight. */
let runTimeoutMs = 2500;

export function setRunTimeoutForTests(ms: number | null): void {
  runTimeoutMs = ms ?? 2500;
}

/**
 * One truthful ending for a run. A timeout is a failure, not a quiet finish:
 * the build loop may only claim “the file runs” after this returns no error.
 */
export function runOutcome(status: RunStatus): RunOutcome {
  if (status === "timeout") {
    const text = "Timed out — the file may be stuck in a loop.";
    return { line: { kind: "error", text }, error: text };
  }
  return { line: { kind: "done", text: "— finished" } };
}

function runDocument(
  code: string,
  onLine: (line: OutputLine) => void,
  timeoutMs: number,
  checks: CheckCase[],
): Promise<SandboxRun> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve({ status: "done", checks: [] });
      return;
    }

    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("tabindex", "-1");
    iframe.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;";
    iframe.srcdoc = buildSandboxDocument(code, checks);

    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let results: CheckResult[] = [];

    const finish = (status: RunStatus) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      iframe.remove();
      resolve({ status, checks: results });
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const payload = event.data as {
        __lyraRun?: boolean;
        level?: string;
        text?: string;
        checks?: CheckResult[];
      } | null;
      if (!payload?.__lyraRun) return;
      if (payload.level === "checks") {
        if (Array.isArray(payload.checks)) results = payload.checks;
        return;
      }
      if (payload.level === "done") {
        finish("done");
        return;
      }
      const kind = (payload.level ?? "log") as OutputLine["kind"];
      onLine({
        kind:
          kind === "log" || kind === "warn" || kind === "error" || kind === "info"
            ? kind
            : "log",
        text: payload.text ?? "",
      });
    };

    window.addEventListener("message", onMessage);
    document.body.appendChild(iframe);

    timer = setTimeout(() => {
      if (finished) return;
      onLine({ kind: "info", text: `— stopped after ${(timeoutMs / 1000).toFixed(1)}s` });
      finish("timeout");
    }, timeoutMs);
  });
}

export async function runInSandbox(
  code: string,
  onLine: (line: OutputLine) => void,
  timeoutMs = runTimeoutMs,
): Promise<RunStatus> {
  return (await runDocument(code, onLine, timeoutMs, [])).status;
}

/** Run code and the checks in one invocation, returning both. */
export async function runChecksInSandbox(
  code: string,
  checks: CheckCase[],
  onLine: (line: OutputLine) => void,
  timeoutMs = runTimeoutMs,
): Promise<SandboxRun> {
  return runDocument(code, onLine, timeoutMs, checks);
}
