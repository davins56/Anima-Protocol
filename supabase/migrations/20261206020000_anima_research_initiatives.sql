-- Autonomous Research & Initiative layer v1.
-- All records are private to the owning Clerk user. Research is opt-in per watch;
-- scheduled execution uses the existing audited companion search service.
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

ALTER TABLE public.anima_initiatives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.anima_research_watches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.anima_initiative_activity ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS anima_initiatives_owner ON public.anima_initiatives;
CREATE POLICY anima_initiatives_owner ON public.anima_initiatives
  USING (user_id = auth.jwt() ->> 'sub') WITH CHECK (user_id = auth.jwt() ->> 'sub');
DROP POLICY IF EXISTS anima_research_watches_owner ON public.anima_research_watches;
CREATE POLICY anima_research_watches_owner ON public.anima_research_watches
  USING (user_id = auth.jwt() ->> 'sub') WITH CHECK (user_id = auth.jwt() ->> 'sub');
DROP POLICY IF EXISTS anima_initiative_activity_owner ON public.anima_initiative_activity;
CREATE POLICY anima_initiative_activity_owner ON public.anima_initiative_activity
  USING (user_id = auth.jwt() ->> 'sub') WITH CHECK (user_id = auth.jwt() ->> 'sub');
