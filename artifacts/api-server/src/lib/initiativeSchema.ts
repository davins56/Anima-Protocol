/**
 * Lets the API create the initiative tables itself on a database where nobody
 * ran supabase/migrations/20261206020000_anima_research_initiatives.sql by
 * hand (same idea as the tool tables in tools/toolStore.ts).
 *
 * The table and index DDL is read from the migration at test time: see
 * test/initiativeSchema.test.ts, which fails when the copy below and the .sql
 * file drift apart. Edit both together.
 */
export const INITIATIVES_MIGRATION = "20261206020000_anima_research_initiatives.sql";

/** Verbatim copy of the migration's tables and indexes (its section before RLS). */
export const INITIATIVES_DDL_SQL = String.raw`
CREATE TABLE IF NOT EXISTS public.anima_initiatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL CHECK (length(btrim(user_id)) BETWEEN 1 AND 120),
  character_id text NOT NULL CHECK (length(btrim(character_id)) BETWEEN 1 AND 120),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  objective text NOT NULL CHECK (char_length(btrim(objective)) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS anima_initiatives_owner_idx
  ON public.anima_initiatives (user_id, character_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.anima_research_watches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL CHECK (length(btrim(user_id)) BETWEEN 1 AND 120),
  character_id text NOT NULL CHECK (length(btrim(character_id)) BETWEEN 1 AND 120),
  initiative_id uuid REFERENCES public.anima_initiatives(id) ON DELETE SET NULL,
  query text NOT NULL CHECK (char_length(btrim(query)) BETWEEN 3 AND 300),
  cadence_hours integer NOT NULL DEFAULT 24 CHECK (cadence_hours BETWEEN 6 AND 168),
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_run_at timestamptz,
  last_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS anima_research_watches_due_idx
  ON public.anima_research_watches (next_run_at)
  WHERE enabled = true;

CREATE TABLE IF NOT EXISTS public.anima_initiative_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL CHECK (length(btrim(user_id)) BETWEEN 1 AND 120),
  character_id text NOT NULL CHECK (length(btrim(character_id)) BETWEEN 1 AND 120),
  initiative_id uuid REFERENCES public.anima_initiatives(id) ON DELETE SET NULL,
  watch_id uuid REFERENCES public.anima_research_watches(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('initiative_created','initiative_updated','research_completed','research_skipped','research_failed')),
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 1000),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(details) <= 65536),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS anima_initiative_activity_owner_idx
  ON public.anima_initiative_activity (user_id, character_id, created_at DESC);
`;

const TABLES_PRESENT_SQL = `SELECT count(*)::int AS n FROM (VALUES ('anima_initiatives'),
   ('anima_research_watches'), ('anima_initiative_activity')) t(name)
 WHERE to_regclass('public.' || t.name) IS NOT NULL`;

/**
 * One DO block: one statement, one transaction, all three tables or none. The
 * advisory lock makes a second isolate wait, then see the tables and return.
 * Only CREATE ... IF NOT EXISTS, so nothing existing is altered. Row level
 * security and the owner policies are added only where Supabase's auth.jwt()
 * exists; the API scopes every query by Clerk user id itself.
 */
export const INITIATIVES_SCHEMA_BOOTSTRAP_SQL = `DO $anima_boot$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('anima:initiatives_schema'));
  IF (${TABLES_PRESENT_SQL}) = 3 THEN
    RETURN;
  END IF;
  EXECUTE $anima_mig$${INITIATIVES_DDL_SQL}$anima_mig$;
  IF to_regproc('auth.jwt') IS NOT NULL THEN
    ALTER TABLE public.anima_initiatives ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.anima_research_watches ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.anima_initiative_activity ENABLE ROW LEVEL SECURITY;
    -- Keep any policy that already exists; only add the owner policy when missing.
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'anima_initiatives' AND policyname = 'anima_initiatives_owner') THEN
      EXECUTE $anima_pol$CREATE POLICY anima_initiatives_owner ON public.anima_initiatives
        USING (user_id = auth.jwt() ->> 'sub') WITH CHECK (user_id = auth.jwt() ->> 'sub')$anima_pol$;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'anima_research_watches' AND policyname = 'anima_research_watches_owner') THEN
      EXECUTE $anima_pol$CREATE POLICY anima_research_watches_owner ON public.anima_research_watches
        USING (user_id = auth.jwt() ->> 'sub') WITH CHECK (user_id = auth.jwt() ->> 'sub')$anima_pol$;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'anima_initiative_activity' AND policyname = 'anima_initiative_activity_owner') THEN
      EXECUTE $anima_pol$CREATE POLICY anima_initiative_activity_owner ON public.anima_initiative_activity
        USING (user_id = auth.jwt() ->> 'sub') WITH CHECK (user_id = auth.jwt() ->> 'sub')$anima_pol$;
    END IF;
  END IF;
END $anima_boot$;`;

const RETRY_MS = 60_000;
let ready = false;
let lastFailure = 0;

type Queryable = { query: (text: string) => Promise<{ rows: Array<{ n?: number }> }> };

/**
 * Create the initiative tables when they are missing. True when all three
 * exist. Only the positive answer is cached; after a failed create it waits a
 * minute before trying again. Never throws.
 */
export async function ensureInitiativeSchema(pool: () => Queryable, now: () => number = Date.now): Promise<boolean> {
  if (ready) return true;
  const count = async () => Number((await pool().query(TABLES_PRESENT_SQL)).rows[0]?.n);
  try {
    if ((await count()) === 3) return (ready = true);
    if (now() - lastFailure < RETRY_MS) return false;
    try {
      await pool().query(INITIATIVES_SCHEMA_BOOTSTRAP_SQL);
      console.info(`[initiatives] created the initiative tables (${INITIATIVES_MIGRATION})`);
    } catch (err) {
      lastFailure = now();
      console.warn("[initiatives] could not create the initiative tables:", (err as Error)?.message);
      return false;
    }
    return (await count()) === 3 ? (ready = true) : false;
  } catch (err) {
    console.warn("[initiatives] schema check failed:", (err as Error)?.message);
    return false;
  }
}

/** Test hook. */
export function resetInitiativeSchemaCache() {
  ready = false;
  lastFailure = 0;
}
