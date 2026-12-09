import { describe, expect, it, vi } from "vitest";
import { CommandRegistry, DEFAULT_SETTINGS, type CommandRunArgs } from "@lyra/voice";
import { createPlaygroundCommands, type PlaygroundApi } from "./commands";
import type { DraftSelector } from "./draftHistory";

function harness() {
  const describeDraft = vi.fn<() => void>();
  const describeArchivedDraft = vi.fn<(selector: DraftSelector) => void>();
  const speak = vi.fn<(text: string) => Promise<void>>(async () => undefined);
  // A bridge of null keeps the SDK's editor commands unavailable, so only the
  // playground's own commands take part in matching.
  const api = {
    bridge: () => null,
    describeDraft,
    describeArchivedDraft,
  } as unknown as PlaygroundApi;
  const registry = new CommandRegistry(createPlaygroundCommands(() => api));

  /** Match through the real registry, then run the command it picked. */
  const say = async (text: string) => {
    const match = registry.match(text, {
      transcript: text,
      state: "idle",
      mode: "hands-free",
      settings: DEFAULT_SETTINGS,
      data: {},
    });
    expect(match, text).not.toBeNull();
    expect(match!.command.id).toBe("playground.describeDraft");
    const args: CommandRunArgs = {
      slots: match!.slots,
      transcript: text,
      phrase: match!.phrase,
      score: match!.score,
      command: match!.command,
      voice: { speak } as unknown as CommandRunArgs["voice"],
    };
    await match!.command.run(args);
    return { slots: match!.slots, phrase: match!.phrase };
  };

  return { describeDraft, describeArchivedDraft, speak, say };
}

function commandHarness() {
  const build = vi.fn<(request: string) => void>();
  const fixFailure = vi.fn<(hint?: string) => void>();
  const listBuilds = vi.fn<() => void>();
  const keepFirstChange = vi.fn<() => boolean>();
  const keepWithoutLog = vi.fn<() => boolean>();
  const explainFailure = vi.fn<() => void>();
  const proveBuild = vi.fn<() => void>();
  const tryBuild = vi.fn<(id: string | null, args: string) => void>();
  const describeBuild = vi.fn<() => void>();
  const openCommands = vi.fn<() => void>();
  const startFresh = vi.fn<() => void>();
  const speak = vi.fn<(text: string) => Promise<void>>(async () => undefined);
  const api = {
    bridge: () => null,
    build,
    fixFailure,
    listBuilds,
    keepFirstChange,
    keepWithoutLog,
    explainFailure,
    proveBuild,
    tryBuild,
    describeBuild,
    openCommands,
    startFresh,
  } as unknown as PlaygroundApi;
  const registry = new CommandRegistry(createPlaygroundCommands(() => api));

  const match = (text: string, data: Record<string, unknown> = {}) =>
    registry.match(text, {
      transcript: text,
      state: "idle",
      mode: "hands-free",
      settings: DEFAULT_SETTINGS,
      data,
    });

  const run = async (text: string, data: Record<string, unknown> = {}) => {
    const found = match(text, data);
    expect(found, text).not.toBeNull();
    await found!.command.run({
      slots: found!.slots,
      transcript: text,
      phrase: found!.phrase,
      score: found!.score,
      command: found!.command,
      voice: { speak } as unknown as CommandRunArgs["voice"],
    });
    return found!;
  };

  return {
    build,
    fixFailure,
    listBuilds,
    keepFirstChange,
    keepWithoutLog,
    explainFailure,
    proveBuild,
    tryBuild,
    describeBuild,
    openCommands,
    startFresh,
    speak,
    match,
    run,
  };
}

describe("follow-up and failure commands", () => {
  it("routes follow-up language only when there is a build to refer to", async () => {
    const { build, match, run } = commandHarness();

    const make = match("make it async", { lastBuild: "reverse a string" });
    expect(make?.command.id).toBe("playground.revise");
    await run("make it async", { lastBuild: "reverse a string" });
    expect(build).toHaveBeenLastCalledWith("make it async");

    const rename = match("rename it to flip", { lastBuild: "reverse a string" });
    expect(rename?.command.id).toBe("playground.revise");
    expect(match("make it async", {})?.command.id).not.toBe("playground.revise");
  });

  it("routes “fix it” and “why did it fail” to their handlers", async () => {
    const { fixFailure, explainFailure, match, run } = commandHarness();

    const fix = match("fix it");
    expect(fix?.command.id).toBe("playground.fixFailure");
    await run("fix it");
    expect(fixFailure).toHaveBeenCalledTimes(1);

    const why = match("why did it fail");
    expect(why?.command.id).toBe("playground.whyFailure");
    await run("why did it fail");
    expect(explainFailure).toHaveBeenCalledTimes(1);
  });

  it("routes proof, named sample calls and a walkthrough", async () => {
    const { proveBuild, tryBuild, describeBuild, match, run } = commandHarness();

    expect(match("prove it", { buildReady: true })?.command.id).toBe("playground.proveBuild");
    await run("prove it", { buildReady: true });
    expect(proveBuild).toHaveBeenCalledTimes(1);

    const tried = await run("try it with 5", { lastBuild: "answer" });
    expect(tried.slots.args).toBe("5");
    expect(tryBuild).toHaveBeenCalledWith(null, "5");

    expect(match("walk me through it", { buildReady: true })?.command.id).toBe(
      "playground.walkthrough",
    );
    await run("walk me through it", { buildReady: true });
    expect(describeBuild).toHaveBeenCalledTimes(1);
  });

  it("opens the command palette and starts fresh from one phrase", async () => {
    const { match, run, openCommands, startFresh } = commandHarness();

    expect(match("show commands")?.command.id).toBe("playground.commands");
    await run("show commands");
    expect(openCommands).toHaveBeenCalledTimes(1);

    // Help no longer owns “show commands”; the palette is the real answer.
    expect(match("help")?.command.id).toBe("playground.help");

    expect(match("start fresh")?.command.id).toBe("playground.startFresh");
    await run("start fresh");
    expect(startFresh).toHaveBeenCalledTimes(1);
  });

  it("routes a fix hint, a build list and partial keeps", async () => {
    const { fixFailure, listBuilds, keepFirstChange, keepWithoutLog, match, run } =
      commandHarness();

    expect(match("fix it with a loop")?.command.id).toBe("playground.fixWithHint");
    await run("fix it with a loop");
    expect(fixFailure).toHaveBeenLastCalledWith("a loop");

    expect(match("what have you built")?.command.id).toBe("playground.listBuilds");
    await run("what have you built");
    expect(listBuilds).toHaveBeenCalledTimes(1);

    expect(match("keep the first change")?.command.id).toBe("playground.keepFirstChange");
    await run("keep the first change");
    expect(keepFirstChange).toHaveBeenCalledTimes(1);

    expect(match("drop the extra log")?.command.id).toBe("playground.keepWithoutLog");
    await run("drop the extra log");
    expect(keepWithoutLog).toHaveBeenCalledTimes(1);
  });
});

describe("spoken archived drafts", () => {
  it("reads the newest review with an outcome, with or without “last”", async () => {
    const { describeDraft, describeArchivedDraft, say } = harness();

    const last = await say("what changed in the last kept draft");
    expect(last.slots.which).toBe("kept");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "outcome", outcome: "kept" });

    await say("what changed in the discarded draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({
      kind: "outcome",
      outcome: "discarded",
    });

    await say("read the last undone draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({
      kind: "outcome",
      outcome: "reverted",
    });
    expect(describeDraft).not.toHaveBeenCalled();
  });

  it("reads an ordinal as a position, counting from the newest", async () => {
    const { describeArchivedDraft, say } = harness();

    await say("what changed in the second draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "position", position: 2 });

    await say("read the third draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "position", position: 3 });

    await say("show me the second draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "position", position: 2 });

    await say("what changed in the kept one");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "outcome", outcome: "kept" });

    await say("what changed in the latest kept draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "outcome", outcome: "kept" });

    await say("what changed in the recent draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "position", position: 1 });
  });

  it("accepts digits, ordinals written as digits, “last”, and “aloud”", async () => {
    const { describeArchivedDraft, say } = harness();

    await say("what changed in draft 3");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "position", position: 3 });

    await say("what changed in the 2nd draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "position", position: 2 });

    await say("what changed in the last draft");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "position", position: 1 });

    await say("read the second draft aloud");
    expect(describeArchivedDraft).toHaveBeenLastCalledWith({ kind: "position", position: 2 });
  });

  it("leaves the bare request and the live words on the live draft", async () => {
    const { describeDraft, describeArchivedDraft, say } = harness();

    const { slots } = await say("what changed");
    expect(slots.which).toBeUndefined();
    expect(describeDraft).toHaveBeenLastCalledWith();

    for (const phrase of [
      "what changed in the draft",
      "what changed in this draft",
      "read the draft",
      "read the draft aloud",
      "read this draft out loud",
      "what changed in the most recent draft",
      "what changed in the live draft",
    ]) {
      await say(phrase);
      expect(describeDraft).toHaveBeenLastCalledWith();
    }
    expect(describeArchivedDraft).not.toHaveBeenCalled();
  });

  it("asks again when the word is neither an outcome nor a position", async () => {
    const { describeDraft, describeArchivedDraft, speak, say } = harness();

    await say("what changed in the banana draft");
    expect(describeDraft).not.toHaveBeenCalled();
    expect(describeArchivedDraft).not.toHaveBeenCalled();
    expect(speak).toHaveBeenCalledWith(
      "I can read the kept, discarded, or reverted drafts, or a draft by position.",
    );
  });
});
