import { describe, expect, it } from "vitest";
import { createWakeDetector } from "../src/core/wake";

describe("createWakeDetector", () => {
  it("returns null without phrases", () => {
    expect(createWakeDetector(undefined)).toBeNull();
    expect(createWakeDetector([])).toBeNull();
  });

  it("detects the phrase and returns the rest", () => {
    const detector = createWakeDetector("hey lyra")!;
    expect(detector.detect("hey lyra run the code")).toEqual({
      phrase: "hey lyra",
      remainder: "run the code",
    });
  });

  it("detects the phrase alone", () => {
    const detector = createWakeDetector(["hey lyra"])!;
    expect(detector.detect("Hey, Lyra!")).toEqual({ phrase: "hey lyra", remainder: "" });
  });

  it("allows one leading word", () => {
    const detector = createWakeDetector("hey lyra")!;
    expect(detector.detect("okay hey lyra explain this")?.remainder).toBe("explain this");
  });

  it("tolerates a misheard token", () => {
    const detector = createWakeDetector("hey lyra")!;
    expect(detector.detect("hey lira what time is it")?.remainder).toBe("what time is it");
  });

  it("does not fire on a normal sentence", () => {
    const detector = createWakeDetector("hey lyra")!;
    expect(detector.detect("run the code")).toBeNull();
    expect(detector.detect("they lied about it")).toBeNull();
  });

  it("prefers the longer phrase when both match", () => {
    const detector = createWakeDetector(["hey", "hey lyra"])!;
    expect(detector.detect("hey lyra go")?.phrase).toBe("hey lyra");
  });
});
