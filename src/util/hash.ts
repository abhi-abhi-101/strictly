import { createHash } from "node:crypto";

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Invalid number: ${value}`);
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts = value.map((el) => (el === undefined ? "null" : canonicalJson(el)));
    return "[" + parts.join(",") + "]";
  }
  if (typeof value === "object" && value !== null) {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError(`Unsupported object type: ${value.constructor?.name}`);
    }
    const parts: string[] = [];
    for (const [key, entry] of Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (entry !== undefined) {
        parts.push(JSON.stringify(key) + ":" + canonicalJson(entry));
      }
    }
    return "{" + parts.join(",") + "}";
  }
  throw new TypeError(`Unsupported type: ${typeof value}`);
}
