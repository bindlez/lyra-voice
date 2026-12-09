import { describe, expect, it } from "vitest";
import { scanCode } from "./safety";

describe("scanCode", () => {
  it("passes ordinary functions, loops and console output", () => {
    expect(
      scanCode("function sum(numbers) { return numbers.reduce((a, b) => a + b, 0); }\nconsole.log(sum([1, 2]));"),
    ).toBeNull();
    expect(scanCode("for (let i = 0; i < 3; i += 1) console.log(i);")).toBeNull();
  });

  it("stops network, storage, host-page and runtime-code access", () => {
    expect(scanCode("fetch('/api')")).toContain("network");
    expect(scanCode("new WebSocket('ws://x')")).toContain("network");
    expect(scanCode("localStorage.setItem('x', 'y')")).toContain("storage");
    expect(scanCode("document.cookie")).toContain("cookies");
    expect(scanCode("document.body.innerHTML = ''")).toContain("host page");
    expect(scanCode("new Function('return 1')")).toContain("runtime");
    expect(scanCode("import('x')")).toContain("load code");
    expect(scanCode("alert('hi')")).toContain("blocking dialog");
    expect(scanCode("prompt('Number?')")).toContain("blocking dialog");
  });

  it("stops an obvious infinite loop before the timeout", () => {
    expect(scanCode("while (true) {}")).toContain("infinite loop");
    expect(scanCode("for (;;) {}")).toContain("infinite loop");
  });

  it("ignores empty code", () => {
    expect(scanCode("   ")).toBeNull();
  });
});
