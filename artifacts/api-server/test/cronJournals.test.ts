/**
 * Journals written while the app is closed: the Cloudflare crons must open
 * their own DB scope, the dream cron must create its tables, and the
 * chronicle day math must stay cheap and exact. Pure — no Postgres.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  chronicleDateFor,
  startOfChronicleDay,
} from "../src/lib/chronicles/compileChronicles";

/** The old minute-by-minute search, kept as the reference answer. */
function bruteStartOfDay(dateKey: string, timeZone: string): Date {
  const probe = Date.parse(`${dateKey}T12:00:00.000Z`);
  const t = new Date(probe - 14 * 3600e3);
  t.setUTCMinutes(0, 0, 0);
  for (let ms = t.getTime(); ms <= probe + 14 * 3600e3; ms += 60e3) {
    if (chronicleDateFor(new Date(ms), timeZone) === dateKey) return new Date(ms);
  }
  return new Date(`${dateKey}T00:00:00.000Z`);
}

describe("chronicle day math", () => {
  const zones = [
    "UTC",
    "America/New_York",
    "America/Los_Angeles",
    "Asia/Kolkata",
    "Asia/Kathmandu",
    "Australia/Lord_Howe",
    "Pacific/Kiritimati",
    "Pacific/Pago_Pago",
    "America/St_Johns",
  ];
  const days = ["2026-03-08", "2026-03-29", "2026-11-01", "2026-12-05", "2026-04-05"];

  it("matches the minute-by-minute search in every zone", () => {
    for (const zone of zones) {
      for (const day of days) {
        expect(startOfChronicleDay(day, zone).toISOString(), `${zone} ${day}`).toBe(
          bruteStartOfDay(day, zone).toISOString(),
        );
      }
    }
  });

  it("finds New York midnight", () => {
    expect(startOfChronicleDay("2026-12-05", "America/New_York").toISOString()).toBe(
      "2026-12-05T05:00:00.000Z",
    );
  });
});

describe("cron wiring", () => {
  const worker = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");

  it("runs every cron job in its own DB request scope", () => {
    expect(worker).toContain('import { runWithDbRequestScope } from "@workspace/db"');
    const scheduled = worker.slice(worker.indexOf("async scheduled("));
    expect(scheduled.match(/ctx\.waitUntil\(\s*runCronJob\(/g)?.length).toBe(3);
    expect(scheduled).not.toMatch(/ctx\.waitUntil\(\s*\(async/);
  });

  it("dream cron creates missing dream tables before giving up", () => {
    const layer = readFileSync(new URL("../src/lib/dreams/dreamLayer.ts", import.meta.url), "utf8");
    const cycle = layer.slice(layer.indexOf("export async function runDreamCycle"));
    expect(cycle).toContain("await ensureDreamJournalSchema()");
  });

  it("chronicles only load messages from the lookback window", () => {
    const src = readFileSync(
      new URL("../src/lib/chronicles/compileChronicles.ts", import.meta.url),
      "utf8",
    );
    const perUser = src.slice(src.indexOf("export async function compileChroniclesForUser"));
    expect(perUser).toMatch(/eq\(userEntities\.entityName, CHAT_MESSAGE\),\s*or\(gte\(userEntities\.createdAt, since\)/);
  });
});
