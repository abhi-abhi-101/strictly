export const REDACTED = "[REDACTED]";

export class Redactor {
  private secrets: string[] = [];

  constructor(secrets: readonly string[] = []) {
    for (const s of secrets) {
      this.add(s);
    }
  }

  add(secret: string): void {
    if (secret.length < 8 || this.secrets.includes(secret)) return;
    this.secrets.push(secret);
    this.secrets.sort((a, b) => b.length - a.length);
  }

  redact(text: string): string {
    let result = text;
    for (const secret of this.secrets) {
      result = result.split(secret).join(REDACTED);
    }
    result = result.replace(/github_pat_[A-Za-z0-9_]{20,}/g, REDACTED);
    result = result.replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED);
    result = result.replace(/sq[apu]_[A-Za-z0-9]{20,}/g, REDACTED);
    result = result.replace(/AIza[0-9A-Za-z_-]{30,}/g, REDACTED);
    result = result.replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}/g, "Bearer " + REDACTED);
    return result;
  }

  redactValue(value: unknown): unknown {
    if (typeof value === "string") {
      return this.redact(value);
    }
    if (Array.isArray(value)) {
      return value.map((v) => this.redactValue(v));
    }
    if (typeof value === "object" && value !== null) {
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        copy[k] = this.redactValue(v);
      }
      return copy;
    }
    return value;
  }
}
