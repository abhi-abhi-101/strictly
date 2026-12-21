import { describe, it, expect } from "vitest";
import { byCodeUnit, trimTrailing } from "../../src/util/text.js";

describe("text", () => {
  it("sorts by code unit, the order of the default sort, whatever the locale", () => {
    const words = ["b", "B", "a", "Z", "_x", "10", "9", "\u00e9", "e"];
    expect([...words].sort(byCodeUnit)).toEqual(["10", "9", "B", "Z", "_x", "a", "b", "e", "\u00e9"]);
    expect(byCodeUnit("a", "a")).toBe(0);
  });

  it("trims every trailing copy of a character and nothing else", () => {
    expect(trimTrailing("https://sonarcloud.io///", "/")).toBe("https://sonarcloud.io");
    expect(trimTrailing("https://sonarcloud.io", "/")).toBe("https://sonarcloud.io");
    expect(trimTrailing("///", "/")).toBe("");
    expect(trimTrailing("", "/")).toBe("");
  });
});
