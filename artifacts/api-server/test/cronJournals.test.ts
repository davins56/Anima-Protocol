/**
 * Journals written while the app is closed: the Cloudflare crons must open
 * their own DB scope, the dream cron must create its tables, and the
 * chronicle day math must stay cheap and exact. Source and date checks
 * only; no test here queries the database.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  chronicleDateFor,
  startOfChronicleDay,
} from "../src/lib/chronicles/compileChronicles";

/** True when `at` is the first minute of `dateKey` in `zone`. */
function isLocalMidnight(at: Date, dateKey: string, zone: string): boolean {
  return (
    chronicleDateFor(at, zone) === dateKey &&
    chronicleDateFor(new Date(at.getTime() - 60e3), zone) !== dateKey
  );
}

describe("chronicle day math", () => {
  const zones = [
    "UTC",
    "America/New_York",
    "America/Los_Angeles",
    "America/St_Johns",
    "Pacific/Pago_Pago",
    "Europe/Berlin",
    "Asia/Kolkata",
    "Asia/Kathmandu",
    "Asia/Tokyo",
    "Australia/Sydney",
    "Australia/Lord_Howe",
    "Pacific/Auckland",
    "Pacific/Chatham",
    "Pacific/Kiritimati",
  ];
  const days = ["2026-03-08", "2026-03-29", "2026-04-05", "2026-10-04", "2026-11-01", "2026-12-05"];

  it("finds the exact local midnight in every zone, east and west", () => {
    for (const zone of zones) {
      for (const day of days) {
        const at = startOfChronicleDay(day, zone);
        expect(isLocalMidnight(at, day, zone), `${zone} ${day} -> ${at.toISOString()}`).toBe(true);
      }
    }
  });

  it("finds New York, Sydney and Kiritimati midnight", () => {
    expect(startOfChronicleDay("2026-12-05", "America/New_York").toISOString()).toBe(
      "2026-12-05T05:00:00.000Z",
    );
    expect(startOfChronicleDay("2026-12-05", "Australia/Sydney").toISOString()).toBe(
      "2026-12-04T13:00:00.000Z",
    );
    expect(startOfChronicleDay("2026-12-05", "Pacific/Kiritimati").toISOString()).toBe(
      "2026-12-04T10:00:00.000Z",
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
    const missing = cycle.slice(cycle.indexOf("if (!isMissingDreamSchema(err)) throw err;"));
    const ensureAt = missing.indexOf("ensureDreamJournalSchema()");
    const retryAt = missing.indexOf("candidates = await findDreamCandidates(cfg)");
    expect(ensureAt).toBeGreaterThan(-1);
    expect(retryAt).toBeGreaterThan(ensureAt);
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
