import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BUG_SQUASHER_DDL_SQL,
  BUG_SQUASHER_MIGRATION,
  BUG_SQUASHER_SCHEMA_BOOTSTRAP_SQL,
  ensureBugSquasherSchema,
  resetBugSquasherSchemaCache,
} from "../src/lib/bugSquasher/schema";

const migrationPath = fileURLToPath(new URL(`../../../supabase/migrations/${BUG_SQUASHER_MIGRATION}`, import.meta.url));

describe("embedded bug squasher DDL", () => {
  it("is the migration's table and index section, verbatim", () => {
    const sql = readFileSync(migrationPath, "utf8");
    const ddl = sql.slice(0, sql.indexOf("ALTER TABLE public.bug_reports ENABLE"));
    expect(ddl.slice(ddl.indexOf("CREATE TABLE")).trim()).toBe(BUG_SQUASHER_DDL_SQL.trim());
  });

  it("only creates new objects (no drops, alters or data changes)", () => {
    expect(BUG_SQUASHER_DDL_SQL).not.toMatch(/\b(DROP|ALTER|TRUNCATE|INSERT)\b|DELETE\s+FROM|\bUPDATE\s+public/i);
    const creates = BUG_SQUASHER_DDL_SQL.split("\n").filter((l) => /^\s*CREATE\b/i.test(l));
    expect(creates).toHaveLength(5);
    for (const line of creates) expect(line).toMatch(/IF NOT EXISTS/);
  });

  it("has no transaction control and rechecks under the advisory lock", () => {
    expect(BUG_SQUASHER_SCHEMA_BOOTSTRAP_SQL).not.toMatch(/^\s*(BEGIN\s*;|COMMIT\b|ROLLBACK\b)/im);
    const lock = BUG_SQUASHER_SCHEMA_BOOTSTRAP_SQL.indexOf("pg_advisory_xact_lock");
    const recheck = BUG_SQUASHER_SCHEMA_BOOTSTRAP_SQL.indexOf("to_regclass");
    const create = BUG_SQUASHER_SCHEMA_BOOTSTRAP_SQL.indexOf("EXECUTE $anima_mig$");
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(recheck);
    expect(recheck).toBeLessThan(create);
  });

  it("does not use the dollar-quote tags the bootstrap wraps it in", () => {
    for (const tag of ["$anima_mig$", "$anima_boot$", "$anima_rls$"]) expect(BUG_SQUASHER_DDL_SQL).not.toContain(tag);
  });
});

function fakePool(opts: { tables: number; failCreate?: boolean }) {
  const state = { tables: opts.tables, creates: 0 };
  const pool = {
    async query(text: string) {
      if (text === BUG_SQUASHER_SCHEMA_BOOTSTRAP_SQL) {
        state.creates++;
        if (opts.failCreate) throw new Error("permission denied for schema public");
        state.tables = 2;
        return { rows: [] };
      }
      return { rows: [{ n: state.tables }] };
    },
  };
  return { state, pool: () => pool };
}

describe("ensureBugSquasherSchema", () => {
  beforeEach(() => resetBugSquasherSchemaCache());

  it("creates the tables when they are missing, once", async () => {
    const { state, pool } = fakePool({ tables: 0 });
    expect(await ensureBugSquasherSchema(pool)).toBe(true);
    expect(await ensureBugSquasherSchema(pool)).toBe(true);
    expect(state.creates).toBe(1);
  });

  it("does not run the bootstrap when the tables exist", async () => {
    const { state, pool } = fakePool({ tables: 2 });
    expect(await ensureBugSquasherSchema(pool)).toBe(true);
    expect(state.creates).toBe(0);
  });

  it("waits a minute after a failed create, and never throws", async () => {
    let t = 1_000_000;
    const { state, pool } = fakePool({ tables: 0, failCreate: true });
    expect(await ensureBugSquasherSchema(pool, () => t)).toBe(false);
    expect(await ensureBugSquasherSchema(pool, () => t)).toBe(false);
    expect(state.creates).toBe(1);
    t += 60_001;
    expect(await ensureBugSquasherSchema(pool, () => t)).toBe(false);
    expect(state.creates).toBe(2);
  });

  it("returns false instead of throwing when the database is unreachable", async () => {
    const pool = () => ({ query: async () => { throw new Error("connection refused"); } });
    expect(await ensureBugSquasherSchema(pool)).toBe(false);
  });
});
