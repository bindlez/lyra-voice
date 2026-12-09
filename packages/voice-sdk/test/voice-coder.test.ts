import { describe, expect, it, vi } from "vitest";
import { createVoiceCoder } from "../src/coder/controller";
import type {
  BuildContext,
  BuildPhase,
  CodeWriter,
  VoiceCoderPorts,
} from "../src/coder/types";

function setup(overrides: {
  writer?: CodeWriter;
  merge?: (file: string, code: string, context?: BuildContext) => string;
  synthesize?: (request: string, context?: BuildContext) => string | null;
  context?: (request: string) => BuildContext | null | undefined;
  firstError?: string;
  secondError?: string;
  replaceThrows?: boolean;
} = {}) {
  let file = "const original = true;\n";
  let review: { before: string } | null = null;
  const phases: BuildPhase[] = [];
  const replace = vi.fn((next: string) => {
    if (overrides.replaceThrows) throw new Error("editor gone");
    file = next;
  });
  const begin = vi.fn(() => {
    review = { before: file };
    return true;
  });
  const run = vi.fn(async () => ({ error: overrides.firstError }));
  const secondRun = vi.fn(async () => ({ error: overrides.secondError }));
  const runs = [run, secondRun];
  let runIndex = 0;
  const ports: VoiceCoderPorts = {
    getFile: () => file,
    beginReview: begin,
    replaceFile: replace,
    getReview: () => review,
    run: async () => runs[Math.min(runIndex++, runs.length - 1)]!(),
  };
  const writer: CodeWriter = overrides.writer ?? {
    write: async () => ({ ok: true, code: "console.log(1);", attempts: 1 }),
  };
  const coder = createVoiceCoder({
    writer,
    ports,
    merge: overrides.merge ?? ((before, code) => `${before}${code}\n`),
    synthesize: overrides.synthesize,
    context: overrides.context,
    onState: (state) => phases.push(state.phase),
  });
  return { coder, ports, writer, phases, replace, begin, run, file: () => file, keep: () => (review = null) };
}

describe("createVoiceCoder", () => {
  it("writes, stages a review, runs and finishes", async () => {
    const test = setup();
    const result = await test.coder.build("add a log");

    expect(result.phase).toBe("done");
    expect(test.file()).toBe("const original = true;\nconsole.log(1);\n");
    expect(test.begin).toHaveBeenCalledWith("AI: add a log");
    expect(test.run).toHaveBeenCalledTimes(1);
    expect(test.phases).toEqual(["writing", "running", "done"]);
  });

  it("passes the host context to the writer, synthesizer and merge", async () => {
    const test = setup();
    const context: BuildContext = {
      previous: { request: "reverse a string", code: "function reverse(text) {}" },
      lastRun: { ok: false, error: "TypeError: text is undefined" },
    };
    const write = vi.fn(async () => ({ ok: true, code: "console.log(1);", attempts: 1 }));
    const synthesize = vi.fn(() => null);
    const merge = vi.fn((file: string, code: string) => `${file}${code}`);
    const coder = createVoiceCoder({
      writer: { write },
      ports: test.ports,
      merge,
      synthesize,
      context: () => context,
    });

    const result = await coder.build("make it async");

    expect(write).toHaveBeenCalledWith(
      expect.any(String),
      "make it async",
      expect.anything(),
      context,
      expect.any(Function),
    );
    expect(synthesize).toHaveBeenCalledWith("make it async", context);
    expect(merge).toHaveBeenCalledWith(expect.any(String), "console.log(1);", context);
    expect(result.followUp).toBe("reverse a string");
  });

  it("still builds when the host context throws", async () => {
    const test = setup({
      context: () => {
        throw new Error("context gone");
      },
    });
    const result = await test.coder.build("add a log");

    expect(result.phase).toBe("done");
    expect(result.followUp).toBeUndefined();
  });

  it("does not mark an ordinary build as a follow-up", async () => {
    const test = setup();
    const result = await test.coder.build("add a log");

    expect(result.followUp).toBeUndefined();
    expect(test.coder.state().followUp).toBeUndefined();
  });

  it("does not carry a follow-up label into a build that fails before context", async () => {
    let failNextRead = false;
    const test = setup({
      context: () => ({ previous: { request: "reverse a string", code: "function reverse() {}" } }),
    });
    test.ports.getFile = () => {
      if (failNextRead) throw new Error("editor gone");
      return "const original = true;\n";
    };

    await test.coder.build("make it async");
    failNextRead = true;
    const result = await test.coder.build("another build");

    expect(result.phase).toBe("failed");
    expect(result.followUp).toBeUndefined();
    expect(test.coder.state().followUp).toBeUndefined();
  });

  it("does not label an empty request with the previous follow-up", async () => {
    const test = setup({
      context: () => ({ previous: { request: "reverse a string", code: "function reverse() {}" } }),
    });

    await test.coder.build("make it async");
    const result = await test.coder.build("");

    expect(result.phase).toBe("failed");
    expect(result.followUp).toBeUndefined();
  });

  it("uses a deterministic writer without calling the model", async () => {
    const write = vi.fn();
    const test = setup({
      synthesize: () => "console.log(42);",
      writer: { write },
    });
    const result = await test.coder.build("the answer");

    expect(result.phase).toBe("done");
    expect(write).not.toHaveBeenCalled();
    expect(test.file()).toContain("console.log(42);");
  });

  it("repairs one runtime failure and re-runs", async () => {
    const repair = vi.fn(async () => "console.log(2);");
    const test = setup({
      firstError: "ReferenceError: nope",
      writer: {
        write: async () => ({ ok: true, code: "console.log(nope);", attempts: 1 }),
        repair,
      },
    });
    const result = await test.coder.build("log the answer");

    expect(result.phase).toBe("done");
    expect(repair).toHaveBeenCalledTimes(1);
    expect(test.replace).toHaveBeenCalledTimes(2);
    expect(test.phases).toEqual(["writing", "running", "repairing", "done"]);
  });

  it("drops a repair and settles as cancelled when the review was kept during it", async () => {
    let test!: ReturnType<typeof setup>;
    const repair = vi.fn(async () => {
      // The user keeps the draft while the model is fixing it.
      test.keep();
      return "console.log(2);";
    });
    test = setup({
      firstError: "boom",
      writer: {
        write: async () => ({ ok: true, code: "console.log(1);", attempts: 1 }),
        repair,
      },
    });

    const result = await test.coder.build("fix it");

    expect(result.phase).toBe("cancelled");
    expect(result.message).toContain("review was resolved");
    expect(test.replace).toHaveBeenCalledTimes(1);
    expect(test.phases).toEqual(["writing", "running", "repairing", "cancelled"]);
  });

  it("does not report done when the review was kept during the initial run", async () => {
    const test = setup();
    const run = vi.fn(async () => {
      test.keep();
      return {};
    });
    const coder = createVoiceCoder({
      writer: test.writer,
      ports: { ...test.ports, run },
      merge: (before, code) => `${before}${code}`,
    });

    const result = await coder.build("log it");

    expect(result.phase).toBe("cancelled");
    expect(result.message).toContain("review was resolved");
    expect(test.replace).toHaveBeenCalledTimes(1);
  });

  it("fails without editing when the file moved before the review", async () => {
    const test = setup();
    const write = vi.fn(async () => {
      // Something else edits the file while the model is writing.
      test.ports.replaceFile("changed\n");
      return { ok: true, code: "console.log(1);", attempts: 1 };
    });
    const coder = createVoiceCoder({
      writer: { write },
      ports: test.ports,
      merge: (before, code) => `${before}${code}`,
    });
    const result = await coder.build("add");

    expect(result.phase).toBe("failed");
    expect(result.failure).toBe("file");
    expect(result.message).toContain("file changed");
    expect(test.begin).not.toHaveBeenCalled();
  });

  it("labels a run failure so a host can offer the right recovery", async () => {
    const test = setup({ firstError: "ReferenceError: nope" });
    const result = await test.coder.build("log something");

    expect(result.phase).toBe("failed");
    expect(result.failure).toBe("run");
    expect(result.error).toBe("ReferenceError: nope");
  });

  it("reports a writer that could not produce code", async () => {
    const test = setup({
      writer: { write: async () => ({ ok: false, code: "", attempts: 2, reason: "no code" }) },
    });
    const result = await test.coder.build("something hard");

    expect(result.phase).toBe("failed");
    expect(result.failure).toBe("write");
    expect(result.message).toBe("The local AI couldn't write that one.");
    expect(result.error).toBe("no code");
    expect(test.replace).not.toHaveBeenCalled();
  });

  it("cancels a pending build without editing", async () => {
    const test = setup({
      writer: {
        write: (_file, _request, signal) =>
          new Promise((resolve) => {
            signal.addEventListener(
              "abort",
              () => resolve({ ok: false, code: "", attempts: 1 }),
              { once: true },
            );
          }),
      },
    });
    const pending = test.coder.build("slow request");
    await Promise.resolve();
    expect(test.coder.cancel()).toBe(true);
    const result = await pending;

    expect(result.phase).toBe("cancelled");
    expect(test.replace).not.toHaveBeenCalled();
    expect(test.coder.cancel()).toBe(false);
  });

  it("does not report fixed when the review was kept during the repaired run", async () => {
    const test = setup();
    let runs = 0;
    const run = vi.fn(async () => {
      runs += 1;
      if (runs === 1) return { error: "boom" };
      test.keep();
      return {};
    });
    const coder = createVoiceCoder({
      writer: {
        write: async () => ({ ok: true, code: "console.log(1);", attempts: 1 }),
        repair: async () => "console.log(2);",
      },
      ports: { ...test.ports, run },
      merge: (before, code) => `${before}${code}`,
    });

    const result = await coder.build("fix it");

    expect(result.phase).toBe("cancelled");
    expect(result.message).toContain("review was resolved");
    expect(test.replace).toHaveBeenCalledTimes(2);
  });

  it("does not claim the repaired file runs when the file changed during the repaired run", async () => {
    const test = setup();
    let runs = 0;
    const run = vi.fn(async () => {
      runs += 1;
      if (runs === 1) return { error: "boom" };
      test.ports.replaceFile("edited while repairing\n");
      return {};
    });
    const coder = createVoiceCoder({
      writer: {
        write: async () => ({ ok: true, code: "console.log(1);", attempts: 1 }),
        repair: async () => "console.log(2);",
      },
      ports: { ...test.ports, run },
      merge: (before, code) => `${before}${code}`,
    });

    const result = await coder.build("fix it");

    expect(result.phase).toBe("failed");
    expect(result.message).toContain("file changed");
  });

  it("notifies subscribers and exposes the current state", async () => {
    const test = setup();
    const seen: BuildPhase[] = [];
    const off = test.coder.subscribe((state) => seen.push(state.phase));
    await test.coder.build("log");

    expect(seen[0]).toBe("idle");
    expect(seen).toContain("done");
    expect(test.coder.state().phase).toBe("done");
    off();
  });

  it("runs checks in the same invocation and reports their summary", async () => {
    const checks = [
      { id: "answer", label: "answer is 42", expression: "answer", expected: "42" },
    ];
    const test = setup({
      writer: {
        write: async () => ({ ok: true, code: "const answer = 42;", attempts: 1, checks }),
      },
    });
    const run = vi.fn(async () => ({
      checks: [{ id: "answer", label: "answer is 42", passed: true, actual: "42", expected: "42" }],
    }));
    const coder = createVoiceCoder({
      writer: test.writer,
      ports: { ...test.ports, run },
      merge: (before, code) => `${before}${code}\n`,
    });

    const result = await coder.build("the answer");

    expect(run).toHaveBeenCalledWith(expect.any(String), checks);
    expect(result.phase).toBe("done");
    expect(result.checks).toMatchObject({ total: 1, passed: 1, failed: 0 });
    expect(result.checkCases).toEqual(checks);
  });

  it("labels a failed check and repairs it once", async () => {
    const checks = [
      { id: "answer", label: "answer is 42", expression: "answer", expected: "42" },
    ];
    const test = setup({
      writer: {
        write: async () => ({ ok: true, code: "const answer = 41;", attempts: 1, checks }),
        repair: async () => "const answer = 42;",
      },
    });
    let runs = 0;
    const run = vi.fn(async () => {
      runs += 1;
      return {
        checks: [
          {
            id: "answer",
            label: "answer is 42",
            passed: runs > 1,
            actual: runs > 1 ? "42" : "41",
            expected: "42",
          },
        ],
      };
    });
    const coder = createVoiceCoder({
      writer: test.writer,
      ports: { ...test.ports, run },
      merge: (before, code) => `${before}${code}\n`,
    });

    const result = await coder.build("the answer");

    expect(result.phase).toBe("done");
    expect(result.checks).toMatchObject({ total: 1, passed: 1 });
    expect(test.replace).toHaveBeenCalledTimes(2);
  });

  it("fails as a check failure when no repair can make the check pass", async () => {
    const checks = [
      { id: "answer", label: "answer is 42", expression: "answer", expected: "42" },
    ];
    const test = setup({
      writer: {
        write: async () => ({ ok: true, code: "const answer = 41;", attempts: 1, checks }),
      },
    });
    const run = vi.fn(async () => ({
      checks: [
        {
          id: "answer",
          label: "answer is 42",
          passed: false,
          actual: "41",
          expected: "42",
        },
      ],
    }));
    const coder = createVoiceCoder({
      writer: test.writer,
      ports: { ...test.ports, run },
      merge: (before, code) => `${before}${code}\n`,
    });

    const result = await coder.build("the answer");

    expect(result.phase).toBe("failed");
    expect(result.failure).toBe("check");
    expect(result.error).toContain("expected 42, got 41");
  });

  it("fails when the requested checks did not run", async () => {
    const checks = [
      { id: "answer", label: "answer is 42", expression: "answer", expected: "42" },
    ];
    const test = setup({
      writer: {
        write: async () => ({ ok: true, code: "const answer = 42;", attempts: 1, checks }),
      },
    });

    const result = await test.coder.build("the answer");

    expect(result.phase).toBe("failed");
    expect(result.failure).toBe("check");
    expect(result.error).toBe("The checks did not run.");
  });

  it("does not silently pass when only some requested checks ran", async () => {
    const checks = [
      { id: "one", label: "one", expression: "one", expected: "1" },
      { id: "two", label: "two", expression: "two", expected: "2" },
    ];
    const test = setup({
      writer: {
        write: async () => ({ ok: true, code: "const one = 1; const two = 2;", attempts: 1, checks }),
      },
    });
    const run = vi.fn(async () => ({
      checks: [{ id: "one", label: "one", passed: true, actual: "1", expected: "1" }],
    }));
    const coder = createVoiceCoder({
      writer: test.writer,
      ports: { ...test.ports, run },
      merge: (before, code) => `${before}${code}\n`,
    });

    const result = await coder.build("one and two");

    expect(result.phase).toBe("failed");
    expect(result.failure).toBe("check");
    expect(result.error).toBe("Only 1 of 2 checks ran.");
  });

  it("stops writer-flagged or host-flagged code before it is placed", async () => {
    const test = setup({
      writer: {
        write: async () => ({
          ok: true,
          code: "fetch('https://example.com');",
          attempts: 1,
          safety: "it tries to reach the network",
        }),
      },
    });
    const first = await test.coder.build("call home");
    expect(first.failure).toBe("safety");
    expect(test.replace).not.toHaveBeenCalled();

    const hostTest = setup({
      writer: {
        write: async () => ({ ok: true, code: "fetch('/x');", attempts: 1 }),
      },
    });
    const coder = createVoiceCoder({
      writer: hostTest.writer,
      ports: hostTest.ports,
      merge: (before, code) => `${before}${code}`,
      safety: (code) => (code.includes("fetch") ? "it tries to reach the network" : null),
    });
    const second = await coder.build("call home");
    expect(second.failure).toBe("safety");
    expect(hostTest.replace).not.toHaveBeenCalled();
  });

  it("streams a bounded preview and elapsed time to the host", async () => {
    const seen: Array<{ preview?: string; elapsedMs?: number }> = [];
    const coder = createVoiceCoder({
      writer: {
        write: async (_file, _request, _signal, _context, onProgress) => {
          onProgress?.({ text: "function answer() {", chars: 19 });
          return { ok: true, code: "function answer() { return 42; }", attempts: 1 };
        },
      },
      ports: {
        getFile: () => "",
        beginReview: () => true,
        replaceFile: () => undefined,
        getReview: () => ({ before: "" }),
        run: async () => ({}),
      },
      merge: (_before, code) => code,
      onState: (state) => {
        if (state.preview || state.elapsedMs !== undefined) seen.push(state);
      },
    });

    await coder.build("answer");

    expect(seen.some((state) => state.preview === "function answer() {")).toBe(true);
    expect(seen.some((state) => (state.elapsedMs ?? -1) >= 0)).toBe(true);
  });

  it("passes a scoped target and fix hint to the writer", async () => {
    const context: BuildContext = {
      target: { name: "answer", code: "function answer() { return 41; }" },
      fixHint: "return 42",
      previous: { request: "answer", code: "function answer() { return 41; }" },
    };
    const write = vi.fn(async () => ({ ok: true, code: "function answer() { return 42; }", attempts: 1 }));
    const coder = createVoiceCoder({
      writer: { write },
      ports: {
        getFile: () => "function answer() { return 41; }",
        beginReview: () => true,
        replaceFile: () => undefined,
        getReview: () => ({ before: "function answer() { return 41; }" }),
        run: async () => ({}),
      },
      merge: (_before, code) => code,
      context: () => context,
    });

    await coder.build("return 42");

    expect(write).toHaveBeenCalledWith(
      expect.any(String),
      "return 42",
      expect.anything(),
      context,
      expect.any(Function),
    );
  });
});
