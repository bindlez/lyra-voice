import { describe, expect, it } from "vitest";
import { buildSandboxDocument, SANDBOX_CSP } from "./runner";

describe("sandbox document", () => {
  it("denies network and subresources but keeps eval for new Function", () => {
    expect(SANDBOX_CSP).toContain("default-src 'none'");
    expect(SANDBOX_CSP).toContain("connect-src 'none'");
    expect(SANDBOX_CSP).toContain("'unsafe-eval'");
    const html = buildSandboxDocument("console.log(1);");
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain(SANDBOX_CSP);
  });

  it("embeds checks with their expressions and expectations", () => {
    const html = buildSandboxDocument("function answer() { return 42; }", [
      {
        id: "answer",
        label: "answer is 42",
        expression: "answer()",
        expected: "42",
      },
    ]);

    expect(html).toContain("answer()");
    expect(html).toContain("answer is 42");
    expect(html).toContain("__lyraChecks");
    expect(html).toContain('"expected":"42"');
  });

  it("escapes a closing script tag in the generated source", () => {
    const html = buildSandboxDocument('console.log("</script>");');
    expect(html).not.toContain('console.log("</script>")');
    expect(html).toContain("\\u003c/script>");
  });

  it("escapes a check label that tries to close the script", () => {
    const html = buildSandboxDocument("const answer = 42;", [
      {
        id: "answer",
        label: "</script><script>alert(1)</script>",
        expression: "answer",
        expected: "42",
      },
    ]);

    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script>");
  });
});
