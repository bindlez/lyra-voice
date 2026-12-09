import { describe, expect, it } from "vitest";
import { clarifyAnswer, clarifyRequest } from "./clarify";

describe("clarifyRequest", () => {
  it("asks one concrete question for a vague whole request", () => {
    expect(clarifyRequest("make a game")).toMatchObject({
      question: "What kind of game?",
      options: ["a dice roller", "a rock-paper-scissors round", "a score tracker"],
    });
    expect(clarifyRequest("build an app")?.question).toBe("What should the app do?");
    expect(clarifyRequest("make something")).not.toBeNull();
  });

  it("asks text-or-list when the reverse target is missing, even if a recipe matched", () => {
    expect(clarifyRequest("reverse it")).toMatchObject({
      question: "Reverse text or a list?",
      options: ["reverse a string", "reverse a list"],
    });
    expect(clarifyRequest("make a function that reverses", { isRecipe: true })).toMatchObject({
      question: "Reverse text or a list?",
    });
  });

  it("does not ask when the request already names the reverse target", () => {
    expect(clarifyRequest("make a function that reverses a string", { isRecipe: true })).toBeNull();
    expect(clarifyRequest("reverse a list", { isRecipe: true })).toBeNull();
    expect(clarifyRequest("reverse the text", { isRecipe: true })).toBeNull();
  });

  it("resolves missing sort, count, add and average targets", () => {
    expect(clarifyRequest("sort it")?.options).toEqual(["sort the words", "sort the numbers"]);
    expect(clarifyRequest("sort the numbers", { isRecipe: true })).toBeNull();
    expect(clarifyRequest("count them")?.options).toContain("count the characters");
    expect(clarifyRequest("count the words", { isRecipe: true })).toBeNull();
    expect(clarifyRequest("count down", { isRecipe: true })).toBeNull();
    expect(clarifyRequest("make a function that adds")?.options).toEqual([
      "add two numbers",
      "add up a list of numbers",
    ]);
    expect(clarifyRequest("make a function that sums")?.question).toBe(
      "Add two numbers, or add up a list?",
    );
    expect(clarifyRequest("add two numbers", { isRecipe: true })).toBeNull();
    expect(clarifyRequest("average it")?.options).toEqual([
      "average two numbers",
      "average a list of numbers",
    ]);
    expect(clarifyRequest("average a list of numbers", { isRecipe: true })).toBeNull();
  });

  it("asks new-or-change only for an exact name collision", () => {
    expect(
      clarifyRequest("make add", { existingNames: ["add"] })?.options,
    ).toEqual(["build a new function called add", "change the existing add function"]);
    expect(clarifyRequest("make add", { targetName: "add" })).not.toBeNull();
    expect(
      clarifyRequest("make add", { targetName: "add", hasPrevious: true, isFollowUp: true }),
    ).not.toBeNull();
    expect(clarifyRequest("make a function called add", { existingNames: ["add"] })?.options).toEqual([
      "change the existing add function",
      "build a new function called add2",
    ]);
    expect(clarifyRequest("make a function called add")).toBeNull();
    expect(clarifyRequest("make add async", { targetName: "add", isFollowUp: true })).toBeNull();
  });

  it("leaves recipes, named targets and follow-ups alone", () => {
    expect(clarifyRequest("make a function that adds two numbers", { isRecipe: true })).toBeNull();
    expect(clarifyRequest("fix factorial", { targetName: "factorial" })).toBeNull();
    expect(
      clarifyRequest("make it async", { hasPrevious: true, isFollowUp: true }),
    ).toBeNull();
  });

  it("allows requests that are specific enough to attempt", () => {
    expect(clarifyRequest("make a calculator")).toBeNull();
    expect(clarifyRequest("make a function that reverses a string")).toBeNull();
    expect(clarifyRequest("make a game about dice")).toBeNull();
  });

  it("turns a chosen option into one actionable request", () => {
    expect(clarifyAnswer("reverse it", "reverse a list")).toBe("reverse a list");
    expect(clarifyAnswer("make add", "build a new function called add")).toBe(
      "build a new function called add",
    );
    expect(clarifyAnswer("make a game!", "a dice roller")).toBe("make a game — a dice roller");
    expect(clarifyAnswer("make a game!", "just build it")).toBe(
      "make a game (build as heard)",
    );
    expect(clarifyRequest("make a game (build as heard)")).toBeNull();
    expect(clarifyAnswer("make a game", "the first one", ["a dice roller", "a score tracker"])).toBe(
      "make a game — a dice roller",
    );
    expect(clarifyAnswer("reverse it", "the second one", ["reverse a string", "reverse a list"])).toBe(
      "reverse a list",
    );
  });

  it("does not re-ask after a new-function collision choice", () => {
    const answer = clarifyAnswer("make add", "build a new function called add");
    expect(clarifyRequest(answer, { existingNames: ["add"] })).toBeNull();
  });
});
