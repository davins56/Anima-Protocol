-- Anima Skill Registry v1: per-user, per-Anima activation of reviewed capabilities.
-- This migration adds one table only. It does not execute uploaded code or alter
-- memory, identity, or existing tool permissions.
CREATE TABLE IF NOT EXISTS public.anima_skill_installations (
  user_id       text NOT NULL,
  character_id  text NOT NULL,
  skill_id      text NOT NULL CHECK (length(skill_id) BETWEEN 1 AND 80),
  enabled       boolean NOT NULL DEFAULT true,
  installed_at  timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, character_id, skill_id)
);
CREATE INDEX IF NOT EXISTS anima_skill_installations_character_idx
  ON public.anima_skill_installations (user_id, character_id, enabled);
ALTER TABLE public.anima_skill_installations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS anima_skill_installations_owner ON public.anima_skill_installations;
CREATE POLICY anima_skill_installations_owner ON public.anima_skill_installations
  USING (user_id = auth.jwt() ->> 'sub')
  WITH CHECK (user_id = auth.jwt() ->> 'sub');
