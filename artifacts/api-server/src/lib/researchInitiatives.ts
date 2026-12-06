import { getPool } from "@workspace/db";
import { runCompanionSearch } from "./search/searchService";
import { ensureInitiativeSchema } from "./initiativeSchema";

type WatchRow = {
  id: string; user_id: string; character_id: string; initiative_id: string | null;
  query: string; cadence_hours: number; character_name: string;
};
type SearchResult = { title?: string; url?: string; snippet?: string };

async function recordActivity(args: {
  watch: WatchRow; eventType: string; summary: string; details?: Record<string, unknown>;
}) {
  await getPool().query(
    `INSERT INTO anima_initiative_activity
      (user_id, character_id, initiative_id, watch_id, event_type, summary, details)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
    [args.watch.user_id, args.watch.character_id, args.watch.initiative_id,
      args.watch.id, args.eventType, args.summary.slice(0, 1000),
      JSON.stringify(args.details ?? {})],
  );
}

async function executeWatch(watch: WatchRow) {
  const outcome = await runCompanionSearch({
    userId: watch.user_id,
    characterId: watch.character_id,
    characterName: watch.character_name,
    query: watch.query,
    saveAsMemory: false,
  });
  const titles = (Array.isArray(outcome.results) ? outcome.results : [])
    .slice(0, 5)
    .map((row: SearchResult) => ({
      title: String(row.title || "").slice(0, 180),
      url: String(row.url || "").slice(0, 1000),
      snippet: String(row.snippet || "").slice(0, 600),
    }))
    .filter((row) => row.title && /^https?:\/\//i.test(row.url));
  const successful = outcome.status === "ok" || outcome.status === "empty";
  const eventType = successful ? "research_completed" : outcome.status === "disabled" || outcome.status === "rate_limited" ? "research_skipped" : "research_failed";
  const summary = successful
    ? (titles.length ? `Research watch found ${titles.length} source(s): ${watch.query}` : `Research watch completed with no results: ${watch.query}`)
    : `Research watch ${outcome.status}: ${watch.query}`;
  await getPool().query(
    "UPDATE anima_research_watches SET last_status = $3, updated_at = now() WHERE id = $1 AND user_id = $2",
    [watch.id, watch.user_id, outcome.status],
  );
  await recordActivity({
    watch, eventType, summary,
    details: { query: watch.query, status: outcome.status, audit_id: outcome.auditId, remaining: outcome.remaining, sources: titles },
  });
  return { watch_id: watch.id, status: outcome.status, source_count: titles.length, audit_id: outcome.auditId };
}

/** Run one explicitly enabled watch now. Caller must already verify ownership. */
export async function runResearchWatchNow(userId: string, watchId: string) {
  const { rows } = await getPool().query<WatchRow>(
    `SELECT w.id, w.user_id, w.character_id, w.initiative_id, w.query, w.cadence_hours,
            COALESCE(ue.data->>'name', 'Anima') AS character_name
       FROM anima_research_watches w
       JOIN user_entities ue ON ue.user_id = w.user_id
        AND ue.entity_id = w.character_id AND ue.entity_name IN ('Character','Anima')
      WHERE w.id = $1 AND w.user_id = $2
        AND (w.initiative_id IS NULL OR EXISTS (
          SELECT 1 FROM anima_initiatives i
           WHERE i.id = w.initiative_id AND i.user_id = w.user_id
             AND i.character_id = w.character_id AND i.status = 'active'
        ))
      LIMIT 1`,
    [watchId, userId],
  );
  const watch = rows[0];
  if (!watch) return null;
  await getPool().query(
    "UPDATE anima_research_watches SET next_run_at = now() + make_interval(hours => cadence_hours), last_run_at = now(), updated_at = now() WHERE id = $1 AND user_id = $2",
    [watch.id, userId],
  );
  return executeWatch(watch);
}

/**
 * Hourly Cloudflare cron. Claims at most 20 due watches with SKIP LOCKED,
 * advances their next-run timestamp before provider I/O, and relies on the
 * existing search service for enablement, provider filtering and daily limits.
 */
export async function runDueResearchWatches(limit = 20) {
  const batchSize = Math.max(1, Math.min(20, Math.floor(Number(limit) || 20)));
  if (!(await ensureInitiativeSchema(getPool))) return { claimed: 0, results: [] };
  const { rows } = await getPool().query<WatchRow>(
    `WITH due AS (
       SELECT w.id, COALESCE(ue.data->>'name', 'Anima') AS character_name
         FROM anima_research_watches w
         JOIN user_entities ue ON ue.user_id = w.user_id
          AND ue.entity_id = w.character_id AND ue.entity_name IN ('Character','Anima')
        WHERE w.enabled = true AND w.next_run_at <= now()
          AND (w.initiative_id IS NULL OR EXISTS (
            SELECT 1 FROM anima_initiatives i
             WHERE i.id = w.initiative_id AND i.user_id = w.user_id
               AND i.character_id = w.character_id AND i.status = 'active'
          ))
        ORDER BY w.next_run_at ASC
        FOR UPDATE OF w SKIP LOCKED
        LIMIT $1
     )
     UPDATE anima_research_watches w
        SET next_run_at = now() + make_interval(hours => w.cadence_hours),
            last_run_at = now(), updated_at = now()
       FROM due
      WHERE w.id = due.id
     RETURNING w.id, w.user_id, w.character_id, w.initiative_id, w.query, w.cadence_hours,
               due.character_name`,
    [batchSize],
  );
  const results: Array<{ watch_id: string; status: string; source_count: number }> = [];
  for (const watch of rows) {
    try {
      results.push(await executeWatch(watch));
    } catch (error) {
      const message = String((error as Error)?.message || "unknown error").slice(0, 180);
      await getPool().query(
        "UPDATE anima_research_watches SET last_status = 'error', updated_at = now() WHERE id = $1 AND user_id = $2",
        [watch.id, watch.user_id],
      ).catch(() => undefined);
      await recordActivity({
        watch, eventType: "research_failed",
        summary: `Research watch failed: ${watch.query}`,
        details: { status: "error", error: message },
      }).catch(() => undefined);
      results.push({ watch_id: watch.id, status: "error", source_count: 0 });
    }
  }
  return { claimed: rows.length, results };
}
