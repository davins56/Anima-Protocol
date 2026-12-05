import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SqlQueryable } from "@workspace/db";
import { TOOLS_GUARDRAILS_MIGRATION, TOOLS_GUARDRAILS_SQL } from "../src/lib/tools/toolSchemaSql";
import { TOOLS_SCHEMA_BOOTSTRAP_SQL, createPostgresToolStore } from "../src/lib/tools/toolStore";

const migrationPath = fileURLToPath(new URL(`../../../supabase/migrations/${TOOLS_GUARDRAILS_MIGRATION}`, import.meta.url));

describe("embedded tools migration", () => {
  it("matches the .sql file", () => {
    expect(TOOLS_GUARDRAILS_SQL.trim()).toBe(readFileSync(migrationPath, "utf8").trim());
  });

  it("has no explicit transaction control (runs as one implicit transaction)", () => {
    expect(TOOLS_SCHEMA_BOOTSTRAP_SQL).not.toMatch(
      /^\s*(START\s+TRANSACTION|BEGIN\s*(WORK|TRANSACTION)?\s*;|COMMIT\b|ROLLBACK\b|ABORT\b|SAVEPOINT\b)/im,
    );
  });

  it("takes the advisory lock and rechecks the tables before migrating", () => {
    expect(TOOLS_SCHEMA_BOOTSTRAP_SQL).toMatch(/pg_advisory_xact_lock\(hashtext\('anima:tools_guardrails_schema'\)\)/);
    const lock = TOOLS_SCHEMA_BOOTSTRAP_SQL.indexOf("pg_advisory_xact_lock");
    const recheck = TOOLS_SCHEMA_BOOTSTRAP_SQL.indexOf("to_regclass");
    const migrate = TOOLS_SCHEMA_BOOTSTRAP_SQL.indexOf("EXECUTE $anima_mig$");
    expect(lock).toBeLessThan(recheck);
    expect(recheck).toBeLessThan(migrate);
  });

  it("does not use the dollar-quote tags the bootstrap wraps it in", () => {
    for (const tag of ["$anima_mig$", "$anima_boot$", "$anima_fn$"]) expect(TOOLS_GUARDRAILS_SQL).not.toContain(tag);
  });
});

function fakePool(opts: { tables: number; failCreate?: boolean }) {
  const state = { tables: opts.tables, creates: 0 };
  const pool: SqlQueryable = {
    async query(text: string) {
      if (text === TOOLS_SCHEMA_BOOTSTRAP_SQL) {
        state.creates++;
        if (opts.failCreate) throw new Error("permission denied for schema public");
        state.tables = 4;
        return { rows: [] as never[] };
      }
      return { rows: [{ n: state.tables }] as never[] };
    },
  } as SqlQueryable;
  return { state, pool: () => pool };
}

describe("schemaReady self-create", () => {
  it("creates the tables when they are missing", async () => {
    const { state, pool } = fakePool({ tables: 0 });
    const store = createPostgresToolStore(pool);
    expect(await store.schemaReady()).toBe(true);
    expect(state.creates).toBe(1);
    expect(await store.schemaReady()).toBe(true);
    expect(state.creates).toBe(1);
  });

  it("does not run the bootstrap when the tables exist", async () => {
    const { state, pool } = fakePool({ tables: 4 });
    expect(await createPostgresToolStore(pool).schemaReady()).toBe(true);
    expect(state.creates).toBe(0);
  });

  it("leaves the database alone when auto-create is off", async () => {
    const { state, pool } = fakePool({ tables: 2 });
    expect(await createPostgresToolStore(pool, { autoCreateSchema: false }).schemaReady()).toBe(false);
    expect(state.creates).toBe(0);
  });

  it("waits a minute after a failed create before trying again", async () => {
    let t = 1_000_000;
    const { state, pool } = fakePool({ tables: 0, failCreate: true });
    const store = createPostgresToolStore(pool, { now: () => t });
    expect(await store.schemaReady()).toBe(false);
    expect(await store.schemaReady()).toBe(false);
    expect(state.creates).toBe(1);
    t += 59_999;
    expect(await store.schemaReady()).toBe(false);
    expect(state.creates).toBe(1);
    t += 2;
    expect(await store.schemaReady()).toBe(false);
    expect(state.creates).toBe(2);
  });

  it("lets concurrent requests each finish", async () => {
    const { state, pool } = fakePool({ tables: 0 });
    const store = createPostgresToolStore(pool);
    const results = await Promise.all([store.schemaReady(), store.schemaReady(), store.schemaReady()]);
    expect(results).toEqual([true, true, true]);
    expect(state.creates).toBeGreaterThanOrEqual(1);
  });
});
