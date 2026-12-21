import { describe, it, expect } from "vitest";
import { Redactor, REDACTED } from "../../src/util/redact.js";

describe("redact", () => {
  const fakeGh = "gh" + "p_" + "a".repeat(36);
  const fakeGoogle = "AI" + "za" + "b".repeat(35);
  const fakeSonar = "sq" + "u_" + "0".repeat(40);
  const fakePat = "github" + "_pat_" + "c".repeat(30);

  it("redacts known secrets, token shapes and nested values without changing the input", () => {
    const redactor = new Redactor(["abcdefgh", "abcdefgh12345"]);
    expect(redactor.redact("test abcdefgh12345 test")).toBe("test " + REDACTED + " test");
    redactor.add("abcde"); // too short

    expect(redactor.redact(`Bearer ${fakeGh} ${fakePat} ${fakeSonar} ${fakeGoogle}`)).toBe("Bearer " + REDACTED + " " + REDACTED + " " + REDACTED + " " + REDACTED);

    const input = { a: ["x " + "abcdefgh" + " y", { b: "abcdefgh" }], n: 1 };
    const output = redactor.redactValue(input);
    expect(output).toEqual({ a: ["x " + REDACTED + " y", { b: REDACTED }], n: 1 });
    expect(input.a[0]).toBe("x " + "abcdefgh" + " y");
  });
});
