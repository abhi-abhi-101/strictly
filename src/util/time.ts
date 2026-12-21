export type Clock = { now(): Date };

export const systemClock: Clock = {
  now: () => new Date(),
};

export function fixedClock(iso: string): Clock {
  const date = new Date(iso);
  return {
    now: () => date,
  };
}

export function formatIst(date: Date): string {
  const utc = date.getTime();
  const ist = new Date(utc + 330 * 60 * 1000);
  const pad = (n: number) => n.toString().padStart(2, "0");
  const yyyy = ist.getUTCFullYear();
  const mm = pad(ist.getUTCMonth() + 1);
  const dd = pad(ist.getUTCDate());
  const hh = pad(ist.getUTCHours());
  const min = pad(ist.getUTCMinutes());
  const ss = pad(ist.getUTCSeconds());
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss} IST`;
}

export function nightId(date: Date): string {
  const utc = date.getTime();
  const ist = new Date(utc + 330 * 60 * 1000);
  const hours = ist.getUTCHours();
  if (hours < 12) {
    const yesterday = new Date(ist.getTime() - 24 * 60 * 60 * 1000);
    return yesterday.toISOString().split("T")[0];
  }
  return ist.toISOString().split("T")[0];
}
