import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import {
  INITIATIVES_DDL_SQL,
  INITIATIVES_MIGRATION,
  INITIATIVES_SCHEMA_BOOTSTRAP_SQL,
  ensureInitiativeSchema,
  resetInitiativeSchemaCache,
} from "../src/lib/initiativeSchema";

const migrationPath = fileURLToPath(new URL(`../../../supabase/migrations/${INITIATIVES_MIGRATION}`, import.meta.url));

describe("embedded initiatives DDL", () => {
  it("is the migration's table and index section, verbatim", () => {
    const sql = readFileSync(migrationPath, "utf8");
    const ddl = sql.slice(0, sql.indexOf("ALTER TABLE public.anima_initiatives ENABLE"));
    expect(ddl.slice(ddl.indexOf("CREATE TABLE")).trim()).toBe(INITIATIVES_DDL_SQL.trim());
  });

  it("only creates new objects (no drops, alters or data changes)", () => {
    expect(INITIATIVES_DDL_SQL).not.toMatch(/\b(DROP|ALTER|TRUNCATE|INSERT)\b|DELETE\s+FROM|\bUPDATE\s+public/i);
    const creates = INITIATIVES_DDL_SQL.split("\n").filter((l) => /^\s*CREATE\b/i.test(l));
    expect(creates).toHaveLength(6);
    for (const line of creates) expect(line).toMatch(/IF NOT EXISTS/);
  });

  it("has no transaction control and rechecks under the advisory lock", () => {
    expect(INITIATIVES_SCHEMA_BOOTSTRAP_SQL).not.toMatch(/^\s*(BEGIN\s*;|COMMIT\b|ROLLBACK\b)/im);
    const lock = INITIATIVES_SCHEMA_BOOTSTRAP_SQL.indexOf("pg_advisory_xact_lock");
    const recheck = INITIATIVES_SCHEMA_BOOTSTRAP_SQL.indexOf("to_regclass");
    const create = INITIATIVES_SCHEMA_BOOTSTRAP_SQL.indexOf("EXECUTE $anima_mig$");
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(recheck);
    expect(recheck).toBeLessThan(create);
  });

  it("does not use the dollar-quote tags the bootstrap wraps it in", () => {
    for (const tag of ["$anima_mig$", "$anima_boot$", "$anima_rls$"]) expect(INITIATIVES_DDL_SQL).not.toContain(tag);
  });
});

function fakePool(opts: { tables: number; failCreate?: boolean }) {
  const state = { tables: opts.tables, creates: 0 };
  const pool = {
    async query(text: string) {
      if (text === INITIATIVES_SCHEMA_BOOTSTRAP_SQL) {
        state.creates++;
        if (opts.failCreate) throw new Error("permission denied for schema public");
        state.tables = 3;
        return { rows: [] };
      }
      return { rows: [{ n: state.tables }] };
    },
  };
  return { state, pool: () => pool };
}

describe("ensureInitiativeSchema", () => {
  beforeEach(() => resetInitiativeSchemaCache());

  it("creates the tables when they are missing, once", async () => {
    const { state, pool } = fakePool({ tables: 0 });
    expect(await ensureInitiativeSchema(pool)).toBe(true);
    expect(await ensureInitiativeSchema(pool)).toBe(true);
    expect(state.creates).toBe(1);
  });

  it("does not run the bootstrap when the tables exist", async () => {
    const { state, pool } = fakePool({ tables: 3 });
    expect(await ensureInitiativeSchema(pool)).toBe(true);
    expect(state.creates).toBe(0);
  });

  it("waits a minute after a failed create, and never throws", async () => {
    let t = 1_000_000;
    const { state, pool } = fakePool({ tables: 0, failCreate: true });
    expect(await ensureInitiativeSchema(pool, () => t)).toBe(false);
    expect(await ensureInitiativeSchema(pool, () => t)).toBe(false);
    expect(state.creates).toBe(1);
    t += 60_001;
    expect(await ensureInitiativeSchema(pool, () => t)).toBe(false);
    expect(state.creates).toBe(2);
  });

  it("returns false instead of throwing when the database is unreachable", async () => {
    const pool = () => ({ query: async () => { throw new Error("connection refused"); } });
    expect(await ensureInitiativeSchema(pool)).toBe(false);
  });
});
