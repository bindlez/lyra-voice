import { describe, expect, it } from "vitest";
import {
  canApplyRepair,
  codeConcern,
  codeMessages,
  createCodeWriter,
  extractCode,
  functionName,
  isCodeRequest,
  isFollowUpRequest,
  mergeWrittenCode,
  questionSampleArgs,
  reviseCode,
  sampleArgs,
  synthesizeCode,
  syntaxIssue,
  tryCallCode,
} from "./coder";
import type { BrainEngine } from "./brain";

const FILE = ["function summarize(items) {", "  return items.length;", "}", ""].join("\n");
const REVERSE = [
  "function reverse(text) {",
  '  return text.split("").reverse().join("");',
  "}",
  "",
  'console.log(reverse("hello world"));',
].join("\n");

function engineOf(replies: string[]): BrainEngine & { prompts: string[] } {
  const prompts: string[] = [];
  let index = 0;
  return {
    name: "fake",
    prompts,
    async *stream(messages) {
      prompts.push(messages.map((message) => message.content).join("\n"));
      yield replies[index] ?? "";
      index += 1;
    },
  };
}

/** Run generated code and capture its console output. */
function run(code: string): string {
  const logs: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    new Function(code)();
  } finally {
    console.log = original;
  }
  return logs.join("\n");
}

describe("isCodeRequest", () => {
  it("recognises a spoken request to write code", () => {
    for (const text of [
      "make a function that adds two numbers",
      "write a helper that doubles every score",
      "build a function called average",
      "create a function that logs the total",
      "implement a quick sort",
      "generate a function that reverses a string",
      "can you make a function that adds two numbers",
      "please write a function that counts the items",
      "make a quick sort",
      "write code for a reverse helper",
    ]) {
      expect(isCodeRequest(text), text).toBe(true);
    }
  });

  it("leaves edits, questions, reviews and vague “make” edits alone", () => {
    for (const text of [
      "insert a line after line three",
      "replace line five with let total = 100;",
      "rename total to sum",
      "explain this",
      "what does this do?",
      "how many lines are here",
      "read the code",
      "run the code",
      "add a comment",
      "fix the bug",
      "make it shorter",
      "make it",
      "write a comment saying hello",
      "write this line console.log(total)",
      "write a comment about the code",
      "write comments about the code",
      "write notes about the code",
      "write a note",
      "add a note",
      "make a comment",
      "make the code faster",
      "make the function shorter",
      "write this code cleaner",
      "",
    ]) {
      expect(isCodeRequest(text), text).toBe(false);
    }
  });
});

describe("follow-up requests", () => {
  it("recognises a request that refers back to the last build", () => {
    for (const text of [
      "make it async",
      "make it handle empty arrays",
      "rename it to flip",
      "call it flip",
      "add a test for it",
      "fix it",
      "make the function shorter",
    ]) {
      expect(isFollowUpRequest(text, true), text).toBe(true);
    }
  });

  it("does not turn new topics or first builds into follow-ups", () => {
    for (const text of [
      "build a function that adds two numbers",
      "write a function that reverses a string",
      "implement a quick sort",
      "create a new helper for dates",
      "make another function that counts words",
      "make an async function that fetches a user",
      "make a reusable helper for dates",
      "make a component",
      "make a calculator",
      "make a game",
      "make an app",
      "make a quick function",
      "make a working function",
      "make a new component",
      "make a second app",
      "build me a small utility function",
      "",
    ]) {
      expect(isFollowUpRequest(text, true), text).toBe(false);
    }
    expect(isFollowUpRequest("make it async", false)).toBe(false);
    // “it” still refers back, even when the new shape is named after it.
    expect(isFollowUpRequest("make it an async function", true)).toBe(true);
  });

  it("renames the function and every call deterministically", () => {
    const revised = reviseCode(REVERSE, "rename it to flip");
    expect(revised).toBeTruthy();
    expect(functionName(revised!)).toBe("flip");
    expect(revised).toContain('console.log(flip("hello world"));');
    expect(revised).not.toContain("function reverse");
    expect(run(revised!)).toBe("dlrow olleh");
    for (const request of [
      "call it flip",
      "change it to flip",
      "change the name to flip",
      "update it to flip",
      "turn it into flip",
      "convert it to flip",
      "make it flip",
    ]) {
      expect(reviseCode(REVERSE, request)?.trim(), request).toBe(revised?.trim());
    }
  });

  it("leaves comments, strings and unrelated properties alone when renaming", () => {
    const code = [
      REVERSE,
      "// reverse keeps the original around",
      'const label = "reverse";',
      "console.log(label, reverse);",
    ].join("\n");
    const revised = reviseCode(code, "rename it to flip")!;

    expect(revised).toContain("function flip(text)");
    expect(revised).toContain("// reverse keeps the original around");
    expect(revised).toContain('const label = "reverse";');
    expect(revised).toContain("reverse().join");
    expect(revised).toContain("console.log(label, flip);");
  });

  it("does not rename to a stop word or to a non-code change", () => {
    expect(reviseCode(REVERSE, "call it a day")).toBeNull();
    expect(reviseCode(REVERSE, "make it async")).toBeNull();
    expect(reviseCode(REVERSE, "change it to lowercase")).toBeNull();
    expect(reviseCode(REVERSE, "change it to handle empty arrays")).toBeNull();
    expect(reviseCode(REVERSE, "change it to sort the items")).toBeNull();
    expect(reviseCode(REVERSE, "change it to flip and add a log")).toBeNull();
  });

  it("uses the deterministic revision before any recipe", () => {
    const context = { previous: { request: "reverse a string", code: REVERSE } };
    const revised = synthesizeCode("rename it to flip", context);
    expect(revised).toContain("function flip(text)");
    expect(synthesizeCode("change it to flip", context)).toContain("function flip(text)");
    // A behavior request is not a rename: it goes to the model with context.
    expect(synthesizeCode("change it to handle empty arrays", context)).toBeNull();
    expect(synthesizeCode("change it to lowercase", context)).toBeNull();
    // A genuinely new recipe after a build is still a new recipe.
    expect(synthesizeCode("make a function that adds two numbers", context)).toContain(
      "function add(a, b)",
    );
    expect(synthesizeCode("make a component", context)).toBeNull();
    expect(synthesizeCode("make it shorter", context)).toBeNull();
  });

  it("replaces the previous block only when it is a revision", () => {
    const file = `${FILE}\n${REVERSE}\n`;
    const context = { previous: { request: "reverse a string", code: REVERSE } };
    const revised = reviseCode(REVERSE, "rename it to flip")!;
    const merged = mergeWrittenCode(file, revised, context, "rename it to flip");

    expect(merged).toContain("function flip(text)");
    expect(merged).not.toContain("function reverse(text)");
    expect(merged.match(/function flip\(/g)).toHaveLength(1);
    expect(merged).toContain("function summarize");

    const test = "function testReverse() {\n  return true;\n}\n\nconsole.log(testReverse());";
    const withTest = mergeWrittenCode(file, test, context, "add a test for it");
    expect(withTest).toContain(REVERSE);
    expect(withTest.trimEnd().endsWith(test)).toBe(true);

    // A fix replaces the block it is fixing even when the model names the
    // corrected function differently; it must never append a second function.
    const fixed = "function fixed() {\n  return 42;\n}\n\nconsole.log(fixed());";
    const repaired = mergeWrittenCode(file, fixed, context, "Fix the failed function");
    expect(repaired).toContain("function fixed()");
    expect(repaired).not.toContain("function reverse(text)");
    expect(repaired).toContain("function summarize");
    expect(repaired.match(/function fixed\(/g)).toHaveLength(1);

    // “change it to …” is a revision even for a behavior request, and even if
    // the model gives the result a different name.
    const guarded = "function reverse(text) {\n  return String(text ?? \"\").split(\"\").reverse().join(\"\");\n}\n\nconsole.log(reverse(\"hello world\"));";
    const changed = mergeWrittenCode(file, guarded, context, "change it to handle empty arrays");
    expect(changed.match(/function reverse\(/g)).toHaveLength(1);
    expect(changed).toContain("String(text ??");
    expect(changed).toContain("function summarize");

    for (const request of [
      "update it to flip",
      "turn it into flip",
      "convert it to flip",
      "make it flip",
    ]) {
      const output = mergeWrittenCode(file, revised, context, request);
      expect(output, request).not.toContain("function reverse(text)");
      expect(output.match(/function flip\(/g), request).toHaveLength(1);
    }
  });

  it("gives the model the previous function and the follow-up request", () => {
    const messages = codeMessages(FILE, "make it handle empty arrays", {
      previous: { request: "summarize the items", code: FILE },
    });
    expect(messages[0]!.content).toContain("update one JavaScript function");
    expect(messages.at(-1)!.content).toContain("The function you wrote for");
    expect(messages.at(-1)!.content).toContain("function summarize(items)");
    expect(messages.at(-1)!.content).toContain("Follow-up request: make it handle empty arrays");
  });
});

describe("synthesizeCode", () => {
  it("writes working functions with exact output for every recipe", () => {
    const cases: Array<[string, string, string]> = [
      ["make a function that adds two numbers", "add", "5"],
      ["make a function that finds the average of two numbers", "average", "2.5"],
      ["write a function that returns the average of a list", "average", "18"],
      ["write a function that adds up a list of numbers", "sum", "108"],
      ["make a function that finds the maximum of two numbers", "largest", "3"],
      ["make a function that finds the largest number in an array", "largest", "42"],
      ["make a function that finds the minimum of two numbers", "smallest", "2"],
      ["make a function that finds the smallest number in an array", "smallest", "4"],
      ["make a function that clamps a number between a minimum and maximum", "clamp", "10"],
      ["implement a factorial function", "factorial", "120"],
      ["generate a function for fibonacci", "fibonacci", "55"],
      ["build a function that reverses a list", "reverseList", "3,2,1"],
      ["build a function that reverses a string", "reverse", "dlrow olleh"],
      ["make a function that title cases a string", "titleCase", "Hello World"],
      ["make a function that capitalizes a string", "capitalize", "Hello world"],
      ["make a function that slugifies a title", "slugify", "hello-world"],
      ["make a function that trims a string", "trim", "hello"],
      ["make a function that removes whitespace from a string", "removeWhitespace", "abc"],
      ["make a function that truncates text", "truncate", "hello…"],
      ["make a function that counts the characters in a string", "countCharacters", "5"],
      ["make a function that returns the length of a string", "stringLength", "5"],
      ["make a function that counts the vowels in a string", "countVowels", "3"],
      ["create a function that counts the words in a sentence", "countWords", "4"],
      ["make a function that counts the items in an array", "countItems", "4"],
      ["write a function that removes duplicates from a list", "unique", "1,2,3,4"],
      ["write a function that sorts a list of names", "sortWords", "Ada,Grace,Linus"],
      ["write a function that sorts a list of numbers", "sort", "1,2,5,7,9"],
      ["make a function that checks if a number is even", "isEven", "true"],
      ["make a function that checks if a number is odd", "isOdd", "true"],
      ["make a function that checks if a word is a palindrome", "isPalindrome", "true"],
      ["make a function that validates an email address", "isValidEmail", "true"],
      ["make a function that returns hello world", "helloWorld", "Hello, World!"],
      ["build a function that greets someone", "greet", "Hello, Ada!"],
      ["make a function that doubles a number", "double", "42"],
      ["make a function that squares a number", "square", "81"],
      ["make a function that multiplies two numbers", "multiply", "42"],
      ["make a function that divides two numbers", "divide", "5"],
      ["write a function that subtracts two numbers", "subtract", "6"],
      ["make a function that countdowns from five", "countdown", "5,4,3,2,1"],
      ["make a function that returns a range from one to five", "range", "1,2,3,4,5"],
      ["make a function that flattens an array", "flatten", "1,2,3"],
      ["make a function that checks if a number is prime", "isPrime", "true"],
      ["make a function that checks if a year is a leap year", "isLeapYear", "true"],
      ["make a function that converts celsius to fahrenheit", "celsiusToFahrenheit", "68"],
    ];
    for (const [request, name, output] of cases) {
      const code = synthesizeCode(request);
      expect(code, request).toBeTruthy();
      expect(syntaxIssue(code!), request).toBeNull();
      expect(code!, request).toContain(`function ${name}(`);
      expect(code!, request).toContain("console.log(");
      expect(run(code!), request).toBe(output);
    }
  });

  it("shuffles without losing items", () => {
    const code = synthesizeCode("make a function that shuffles an array");
    expect(code).toBeTruthy();
    expect(syntaxIssue(code!)).toBeNull();
    expect(code!).toContain("function shuffle(items)");
    // Random order by design; the exact-output table cannot pin it.
    expect(run(code!).split(",").sort()).toEqual(["1", "2", "3", "4"]);
  });

  it("uses the name the speaker asked for", () => {
    const code = synthesizeCode("make a function called combine that adds two numbers");
    expect(code).toContain("function combine(a, b)");
    expect(run(code!)).toBe("5");
  });

  it("falls back to a valid name when the spoken name is reserved", () => {
    const code = synthesizeCode("build a function called class that adds two numbers");
    expect(code).toContain("function add(a, b)");
    expect(syntaxIssue(code!)).toBeNull();
  });

  it("returns nothing for dictation, edits and open-ended asks", () => {
    expect(synthesizeCode("make a function that sends an email")).toBeNull();
    expect(synthesizeCode("make a function that finds the range of an array")).toBeNull();
    expect(synthesizeCode("make it shorter")).toBeNull();
    expect(synthesizeCode("write a comment saying hello")).toBeNull();
    expect(synthesizeCode("write a note")).toBeNull();
    expect(synthesizeCode("make a comment")).toBeNull();
    expect(synthesizeCode("make the code faster")).toBeNull();
  });
});

describe("extractCode", () => {
  it("takes the code out of fences and drops the prose around it", () => {
    expect(
      extractCode(
        [
          "Sure! Here is the function:",
          "```js",
          "function add(a, b) {",
          "  return a + b;",
          "}",
          "```",
          "This adds the two numbers.",
        ].join("\n"),
      ),
    ).toBe("function add(a, b) {\n  return a + b;\n}");
  });

  it("skips a lead-in without fences and keeps the code", () => {
    expect(
      extractCode("Here is the code:\nfunction add(a, b) {\n  return a + b;\n}\nThis returns the sum."),
    ).toBe("function add(a, b) {\n  return a + b;\n}");
  });

  it("returns nothing when the answer is only prose", () => {
    expect(extractCode("I can help with that.")).toBe("");
    expect(extractCode("")).toBe("");
  });

  it("keeps a console call as the start of valid code", () => {
    expect(extractCode("console.log(2 + 2);")).toBe("console.log(2 + 2);");
  });
});

describe("syntaxIssue and codeConcern", () => {
  it("accepts runnable code and reports broken code", () => {
    expect(syntaxIssue("function add(a, b) { return a + b; }")).toBeNull();
    expect(syntaxIssue("const total = 1; console.log(total);")).toBeNull();
    expect(syntaxIssue("function add(a, b) { return a + b;")).toBeTruthy();
    expect(syntaxIssue("   ")).toBe("the reply had no code");
  });

  it("flags blocking dialogs and code that cannot show it works", () => {
    expect(
      codeConcern("function add(a, b) { return a + b; }\nconsole.log(add(2, 3));"),
    ).toBeNull();
    expect(codeConcern("function add(a, b) { return a + b; }")).toContain("console.log");
    expect(codeConcern('const n = prompt("Number?");')).toContain("prompt");
    expect(codeConcern('alert("done");')).toContain("alert");
  });

  it("allows a repair only for the same live draft", () => {
    expect(canApplyRepair("draft text", "draft text", { before: "original" }, "original")).toBe(true);
    // Kept during the repair, or the file moved.
    expect(canApplyRepair("draft text", "draft text", null, "original")).toBe(false);
    expect(canApplyRepair("changed", "draft text", { before: "original" }, "original")).toBe(false);
    // A different draft started from a different snapshot.
    expect(canApplyRepair("draft text", "draft text", { before: "other" }, "original")).toBe(false);
  });
});

describe("mergeWrittenCode", () => {
  it("appends new code", () => {
    expect(mergeWrittenCode(FILE, "function add(a, b) { return a + b; }")).toBe(
      `${FILE.trimEnd()}\n\nfunction add(a, b) { return a + b; }\n`,
    );
  });

  it("replaces the file when the model returns the whole file", () => {
    const whole = `${FILE.trimEnd()}\n\nfunction add(a, b) { return a + b; }\n`;
    expect(mergeWrittenCode(FILE, whole)).toBe(`${whole.trim()}\n`);
  });

});

describe("createCodeWriter", () => {
  it("asks for code with the file and the request", () => {
    const [system, user] = codeMessages(FILE, "add two numbers");
    expect(system!.content).toContain("code only");
    expect(user!.content).toContain("function summarize");
    expect(user!.content).toContain("add two numbers");
  });

  it("writes valid code on the first try", async () => {
    const engine = engineOf([
      "```js\nfunction add(a, b) { return a + b; }\nconsole.log(add(2, 3));\n```",
    ]);
    const writer = createCodeWriter(engine);
    const result = await writer.write(FILE, "add two numbers", new AbortController().signal);

    expect(result).toMatchObject({
      ok: true,
      attempts: 1,
      code: "function add(a, b) { return a + b; }\nconsole.log(add(2, 3));",
    });
    expect(engine.prompts).toHaveLength(1);
  });

  it("retries once with the problem when the code does not parse", async () => {
    const engine = engineOf([
      "function add(a, b) { return a + b;",
      "function add(a, b) { return a + b; }\nconsole.log(add(2, 3));",
    ]);
    const writer = createCodeWriter(engine);
    const result = await writer.write(FILE, "add two numbers", new AbortController().signal);

    expect(result).toMatchObject({
      ok: true,
      attempts: 2,
      code: "function add(a, b) { return a + b; }\nconsole.log(add(2, 3));",
    });
    expect(engine.prompts).toHaveLength(2);
    expect(engine.prompts[1]).toContain("It has this problem");
  });

  it("stops immediately when the model asks with a blocking dialog", async () => {
    const engine = engineOf([
      'function add(a, b) { alert("hi"); return a + b; }\nconsole.log(add(2, 3));',
      "function add(a, b) { return a + b; }\nconsole.log(add(2, 3));",
    ]);
    const result = await createCodeWriter(engine).write(
      FILE,
      "add two numbers",
      new AbortController().signal,
    );

    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(result.safety).toContain("blocking dialog");
    expect(engine.prompts).toHaveLength(1);
  });

  it("does not retry after a timed-out attempt", async () => {
    const engine: BrainEngine = {
      name: "stall",
      async *stream(_messages, signal) {
        await new Promise<void>((resolve) => {
          if (signal?.aborted) return resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };
    const result = await createCodeWriter(engine, { timeoutMs: 30 }).write(
      FILE,
      "add two numbers",
      new AbortController().signal,
    );

    expect(result).toMatchObject({ ok: false, attempts: 1 });
    expect(result.reason).toContain("too long");
  });

  it("stops when both answers are unusable", async () => {
    const engine = engineOf(["I can help with that.", "Still not code."]);
    const writer = createCodeWriter(engine);
    const result = await writer.write(FILE, "add two numbers", new AbortController().signal);

    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(2);
    expect(result.code).toBe("");
  });

  it("sends the previous function to the model for a follow-up", async () => {
    const engine = engineOf([
      '```js\nfunction flip(text) {\n  return text.split("").reverse().join("");\n}\n\nconsole.log(flip("hello"));\n```',
    ]);
    const result = await createCodeWriter(engine).write(
      FILE,
      "rename it to flip",
      new AbortController().signal,
      { previous: { request: "reverse a string", code: REVERSE } },
    );

    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(engine.prompts[0]).toContain("function reverse(text)");
    expect(engine.prompts[0]).toContain("Follow-up request: rename it to flip");
  });

  it("repairs code that failed at runtime, and only accepts parseable fixes", async () => {
    const fixed = engineOf([
      "function add(a, b) { return a + b; }\nconsole.log(add(2, 3));",
    ]);
    expect(
      await createCodeWriter(fixed).repair(
        FILE,
        "function add(a, b) { return a + b; }",
        "ReferenceError: add is not defined",
        new AbortController().signal,
      ),
    ).toBe("function add(a, b) { return a + b; }\nconsole.log(add(2, 3));");

    const broken = engineOf(["function add(a, b) { return a + b;"]);
    expect(
      await createCodeWriter(broken).repair(
        FILE,
        "function add(a, b) { return a + b; }",
        "ReferenceError",
        new AbortController().signal,
      ),
    ).toBeNull();
  });

  it("adds a visible smoke check for model-written functions", async () => {
    const engine = engineOf([
      "function add(a, b) { return a + b; }\nconsole.log(add(2, 3));",
    ]);
    const result = await createCodeWriter(engine).write(
      FILE,
      "add two numbers",
      new AbortController().signal,
    );

    expect(result.checks).toEqual([
      {
        id: "smoke-add",
        label: "add is callable",
        expression: 'typeof add === "function"',
        expected: "true",
      },
    ]);
  });
});

describe("spoken sample arguments", () => {
  it("turns “and” and commas into a real argument list", () => {
    expect(sampleArgs("5 and 7")).toBe("5, 7");
    expect(sampleArgs("5, 7, 9")).toBe("5, 7, 9");
    expect(sampleArgs('"hello world" and 3')).toBe('"hello world", 3');
  });

  it("keeps arrays and objects intact", () => {
    expect(sampleArgs("[1, 2, 3]")).toBe("[1, 2, 3]");
    expect(sampleArgs('[{ "name": "Ada" }, { "name": "Grace" }]')).toBe(
      '[{ "name": "Ada" }, { "name": "Grace" }]',
    );
  });

  it("understands an empty list and builds the sample call", () => {
    expect(sampleArgs("the empty list")).toBe("[]");
    expect(sampleArgs("an empty list")).toBe("[]");
    expect(tryCallCode("sum", "an empty list")).toBe("console.log(sum([]));");
    expect(tryCallCode("sum", " ")).toBeNull();
  });

  it("parses a spoken return question as a sample call", () => {
    expect(questionSampleArgs("what does it return for an empty list?")).toBe("[]");
    expect(questionSampleArgs("what does it return with 5 and 7?")).toBe("5, 7");
    expect(questionSampleArgs("what is the weather")).toBeNull();
  });
});
