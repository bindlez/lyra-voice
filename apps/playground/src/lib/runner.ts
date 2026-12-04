/**
 * Run a snippet in a sandboxed iframe and stream its console back.
 *
 * The iframe has no same-origin access, so user code can't touch the playground,
 * its cookies or its DOM. A timeout tears down infinite loops.
 */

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

function buildDocument(code: string): string {
  // A JSON string literal is safe to embed: escaping `<` keeps `</script>` out
  // of the HTML, and `new Function` reports syntax errors instead of silently
  // failing to parse the whole script.
  const source = JSON.stringify(code).replace(/</g, "\\u003c");
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body>
    <script>${BRIDGE}</script>
    <script>
      try {
        new Function(${source})();
      } catch (error) {
        console.error(error && error.stack ? String(error.stack).split("\\n")[0] : String(error));
      }
      parent.postMessage({ __lyraRun: true, level: "done", text: "" }, "*");
    </script>
  </body>
</html>`;
}

export type RunStatus = "done" | "timeout";

export function runInSandbox(
  code: string,
  onLine: (line: OutputLine) => void,
  timeoutMs = 2500,
): Promise<RunStatus> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve("done");
      return;
    }

    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("tabindex", "-1");
    iframe.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;";
    iframe.srcdoc = buildDocument(code);

    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (status: RunStatus) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      iframe.remove();
      resolve(status);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const payload = event.data as { __lyraRun?: boolean; level?: string; text?: string } | null;
      if (!payload?.__lyraRun) return;
      if (payload.level === "done") {
        finish("done");
        return;
      }
      const kind = (payload.level ?? "log") as OutputLine["kind"];
      onLine({ kind: kind === "log" || kind === "warn" || kind === "error" || kind === "info" ? kind : "log", text: payload.text ?? "" });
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
