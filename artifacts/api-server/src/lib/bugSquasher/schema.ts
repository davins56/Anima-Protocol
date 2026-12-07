/**
 * Lets the API create the Bug Squasher tables itself on a database where
 * nobody ran supabase/migrations/20261124010000_bug_squasher.sql by hand (same
 * idea as initiativeSchema.ts). Used by store.ts: when a query fails because a
 * table is missing, it creates the tables once and retries.
 *
 * test/bugSquasherSchema.test.ts fails when the copy below and the .sql file
 * drift apart. Edit both together. The Supabase-only admin function and
 * policies stay in the migration; the API enforces access itself.
 */
export const BUG_SQUASHER_MIGRATION = "20261124010000_bug_squasher.sql";

/** Verbatim copy of the migration's tables and indexes (its section before RLS). */
export const BUG_SQUASHER_DDL_SQL = String.raw`
CREATE TABLE IF NOT EXISTS public.bug_reports (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           text NOT NULL CHECK (length(btrim(user_id)) BETWEEN 1 AND 120),  -- Clerk user id
  fingerprint       text NOT NULL CHECK (fingerprint ~ '^[a-z0-9_:-]{8,80}$'),
  kind              text NOT NULL
                      CHECK (kind IN ('window_error', 'unhandled_rejection', 'react_crash',
                                      'api_error', 'chat_failure', 'manual')),
  status            text NOT NULL DEFAULT 'new'
                      CHECK (status IN ('new', 'triaged', 'fixed', 'ignored')),
  title             text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  message           text CHECK (message IS NULL OR char_length(message) <= 2000),
  stack             text CHECK (stack IS NULL OR char_length(stack) <= 8000),
  route             text CHECK (route IS NULL OR char_length(route) <= 300),
  app_version       text CHECK (app_version IS NULL OR char_length(app_version) <= 64),
  user_agent        text CHECK (user_agent IS NULL OR char_length(user_agent) <= 300),
  description       text CHECK (description IS NULL OR char_length(description) <= 4000),
  context           jsonb NOT NULL DEFAULT '{}'::jsonb,
  screenshot        text CHECK (screenshot IS NULL OR (char_length(screenshot) <= 700000
                                 AND screenshot ~ '^data:image/(jpeg|png|webp);base64,')),
  count             integer NOT NULL DEFAULT 1 CHECK (count >= 1),
  reopen_count      integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  first_seen        timestamptz NOT NULL DEFAULT now(),
  last_seen         timestamptz NOT NULL DEFAULT now(),
  reopened_at       timestamptz,
  fixed_at          timestamptz,
  status_changed_at timestamptz,
  status_changed_by text,
  admin_note        text CHECK (admin_note IS NULL OR char_length(admin_note) <= 2000),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bug_reports_user_fingerprint_key UNIQUE (user_id, fingerprint),
  CONSTRAINT bug_reports_seen_order CHECK (last_seen >= first_seen),
  CONSTRAINT bug_reports_context_size CHECK (pg_column_size(context) <= 65536)
);
CREATE INDEX IF NOT EXISTS bug_reports_fingerprint_idx ON public.bug_reports (fingerprint);
CREATE INDEX IF NOT EXISTS bug_reports_status_last_seen_idx ON public.bug_reports (status, last_seen DESC);
CREATE INDEX IF NOT EXISTS bug_reports_user_first_seen_idx ON public.bug_reports (user_id, first_seen DESC);

-- Optional allowlist for direct Supabase access (the API uses
-- ANIMA_ADMIN_USER_IDS / PROTOCOL_STEWARD_USER_IDS instead).
CREATE TABLE IF NOT EXISTS public.bug_report_admins (
  user_id  text PRIMARY KEY CHECK (length(btrim(user_id)) BETWEEN 1 AND 120),
  added_at timestamptz NOT NULL DEFAULT now()
);
`;

const TABLES_PRESENT_SQL = `SELECT count(*)::int AS n FROM (VALUES ('bug_reports'), ('bug_report_admins')) t(name)
 WHERE to_regclass('public.' || t.name) IS NOT NULL`;

/**
 * One DO block: one statement, one transaction, both tables or none. The
 * advisory lock makes a second isolate wait, then see the tables and return.
 * Only CREATE ... IF NOT EXISTS, so nothing existing is altered. RLS is turned
 * on, with no policies, only for a table this run created (as the migration
 * does on plain Postgres); the Worker
 * connects as the owner and the route handlers scope every query.
 */
export const BUG_SQUASHER_SCHEMA_BOOTSTRAP_SQL = `DO $anima_boot$
DECLARE
  had_reports boolean;
  had_admins boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('anima:bug_squasher_schema'));
  had_reports := to_regclass('public.bug_reports') IS NOT NULL;
  had_admins := to_regclass('public.bug_report_admins') IS NOT NULL;
  IF (${TABLES_PRESENT_SQL}) = 2 THEN
    RETURN;
  END IF;
  EXECUTE $anima_mig$${BUG_SQUASHER_DDL_SQL}$anima_mig$;
  IF NOT had_reports THEN
    ALTER TABLE public.bug_reports ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT had_admins THEN
    ALTER TABLE public.bug_report_admins ENABLE ROW LEVEL SECURITY;
  END IF;
END $anima_boot$;`;

const RETRY_MS = 60_000;
let ready = false;
let lastFailure = 0;

type Queryable = { query: (text: string) => Promise<{ rows: Array<{ n?: number }> }> };

/**
 * Create the Bug Squasher tables when they are missing. True when both exist.
 * Only the positive answer is cached; after a failed create it waits a minute
 * before trying again. Never throws.
 */
export async function ensureBugSquasherSchema(pool: () => Queryable, now: () => number = Date.now): Promise<boolean> {
  if (ready) return true;
  const count = async () => Number((await pool().query(TABLES_PRESENT_SQL)).rows[0]?.n);
  try {
    if ((await count()) === 2) return (ready = true);
    if (now() - lastFailure < RETRY_MS) return false;
    try {
      await pool().query(BUG_SQUASHER_SCHEMA_BOOTSTRAP_SQL);
      console.info(`[bug-squasher] created the bug report tables (${BUG_SQUASHER_MIGRATION})`);
    } catch (err) {
      lastFailure = now();
      console.warn("[bug-squasher] could not create the bug report tables:", (err as Error)?.message);
      return false;
    }
    return (await count()) === 2 ? (ready = true) : false;
  } catch (err) {
    console.warn("[bug-squasher] schema check failed:", (err as Error)?.message);
    return false;
  }
}

/** Test hook. */
export function resetBugSquasherSchemaCache() {
  ready = false;
  lastFailure = 0;
}
