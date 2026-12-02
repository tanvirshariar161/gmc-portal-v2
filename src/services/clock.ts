import type { Role } from "../domain/types";

/** Overridable clock so seed data and tests can create records at fixed past dates. */
let fixed: string | null = null;

/**
 * Demo: each taxpayer role uses the portal on a set day, so the story reads the same whenever it is shown.
 * Individuals are filing their 2026 return in April 2027; companies are declaring July 2027 payroll.
 * GMCA staff keep the real date.
 */
export const DEMO_DAY: Partial<Record<Role, string>> = { INDIVIDUAL: "2027-04-03", EMPLOYER: "2027-08-03" };

let demoDay: string | null = null;

/** Sets the day the signed-in role uses the portal on (null: the real date). Time of day stays real. */
export function setDemoDay(day: string | null): void {
  demoDay = day;
}

export function nowIso(): string {
  if (fixed) return fixed;
  const real = new Date();
  if (!demoDay) return real.toISOString();
  const [y, m, d] = demoDay.split("-").map(Number) as [number, number, number];
  // Local date so the demo day shows as that day in the viewer's time zone.
  return new Date(y, m - 1, d, real.getHours(), real.getMinutes(), real.getSeconds(), real.getMilliseconds()).toISOString();
}

export function nowMs(): number {
  return Date.parse(nowIso());
}

export function today(): string {
  if (!fixed && demoDay) return demoDay;
  return nowIso().slice(0, 10);
}

export function withClock<T>(iso: string, fn: () => T): T {
  const prev = fixed;
  fixed = iso;
  try {
    return fn();
  } finally {
    fixed = prev;
  }
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
