/**
 * Safety preflight for generated code.
 *
 * The sandbox already blocks same-origin access, but a code playground should
 * not quietly stage a snippet that tries to phone home, read cookies or load a
 * module. This is a deliberately small denylist: it names the first clear
 * problem and lets ordinary JavaScript through.
 */

interface Rule {
  test: RegExp;
  reason: string;
}

const RULES: Rule[] = [
  {
    test: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/,
    reason: "it tries to reach the network",
  },
  {
    test: /\b(?:navigator\s*\.\s*sendBeacon|import\s*\(|require\s*\()/,
    reason: "it tries to load code or send data outside the sandbox",
  },
  {
    test: /\b(?:localStorage|sessionStorage|indexedDB)\b/,
    reason: "it tries to read or write browser storage",
  },
  {
    test: /\bdocument\s*\.\s*cookie\b/,
    reason: "it tries to read browser cookies",
  },
  {
    test: /\b(?:document|window)\s*\./,
    reason: "it tries to use the host page instead of plain JavaScript",
  },
  {
    test: /\b(?:eval|Function)\s*\(/,
    reason: "it builds code at runtime",
  },
  {
    test: /\b(?:alert|prompt|confirm)\s*\(/,
    reason: "it opens a blocking dialog",
  },
  {
    test: /\bprocess\s*\./,
    reason: "it tries to use a Node process",
  },
  {
    test: /\bwhile\s*\(\s*true\s*\)|\bfor\s*\(\s*;\s*;\s*\)/,
    reason: "it has an obvious infinite loop",
  },
];

/** The first safety reason, or null when the code passes the preflight. */
export function scanCode(code: string): string | null {
  if (!code.trim()) return null;
  for (const rule of RULES) {
    if (rule.test.test(code)) return rule.reason;
  }
  return null;
}
