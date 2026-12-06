/**
 * Private initiative board and opt-in research watches.
 * Research execution is bounded and delegated to the existing audited search
 * service; findings are activity records, never silently promoted to memory.
 */
import { Router } from "express";
import { getAuth } from "@clerk/express";
import { getPool } from "@workspace/db";
import { rateLimit } from "../lib/rateLimit";
import { characterOwnedBy } from "../lib/memoryCore/characterOwnedBy";
import { runResearchWatchNow } from "../lib/researchInitiatives";
import { ensureInitiativeSchema } from "../lib/initiativeSchema";

const router = Router();
router.use(rateLimit);
// Create the three tables on the first signed-in request if nobody ran the
// migration. Signed-out requests never reach the database.
router.use(async (req, _res, next) => {
  try {
    if (getAuth(req).userId) await ensureInitiativeSchema(getPool);
  } catch { /* handlers report their own 503 */ }
  next();
});

function requireUser(req: any, res: any): string | null {
  const { userId } = getAuth(req);
  if (!userId) { res.status(401).json({ error: "Unauthorized" }); return null; }
  return userId;
}
function validId(value: unknown): string {
  const id = String(value || "");
  return /^[A-Za-z0-9_-]{1,120}$/.test(id) ? id : "";
}
function validUuid(value: unknown): string {
  const id = String(value || "");
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : "";
}
function boundedText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
async function ownedCharacter(userId: string, rawId: unknown, res: any): Promise<string | null> {
  const id = validId(rawId);
  if (!id || !(await characterOwnedBy(userId, id))) {
    res.status(404).json({ error: "Anima not found", code: "anima_not_found" });
    return null;
  }
  return id;
}
function privateResponse(res: any) {
  res.setHeader("Cache-Control", "private, no-store");
}

router.get("/", async (req, res) => {
  privateResponse(res);
  const userId = requireUser(req, res);
  if (!userId) return;
  const characterId = await ownedCharacter(userId, req.query.character_id, res);
  if (!characterId) return;
  try {
    const [initiatives, watches, activity] = await Promise.all([
      getPool().query(
        "SELECT id, character_id, title, objective, status, created_at, updated_at FROM anima_initiatives WHERE user_id = $1 AND character_id = $2 ORDER BY updated_at DESC LIMIT 100",
        [userId, characterId],
      ),
      getPool().query(
        "SELECT id, initiative_id, query, cadence_hours, enabled, next_run_at, last_run_at, last_status, created_at FROM anima_research_watches WHERE user_id = $1 AND character_id = $2 ORDER BY created_at DESC LIMIT 100",
        [userId, characterId],
      ),
      getPool().query(
        "SELECT id, initiative_id, watch_id, event_type, summary, details, created_at FROM anima_initiative_activity WHERE user_id = $1 AND character_id = $2 ORDER BY created_at DESC LIMIT 50",
        [userId, characterId],
      ),
    ]);
    res.json({ initiatives: initiatives.rows, watches: watches.rows, activity: activity.rows });
  } catch (err) {
    console.warn("[initiatives] list failed:", (err as Error)?.message);
    res.status(503).json({ error: "Initiative board unavailable" });
  }
});

router.post("/", async (req, res) => {
  privateResponse(res);
  const userId = requireUser(req, res);
  if (!userId) return;
  const characterId = await ownedCharacter(userId, req.body?.character_id, res);
  if (!characterId) return;
  const title = boundedText(req.body?.title, 160);
  const objective = boundedText(req.body?.objective, 2000);
  if (title.length < 2 || objective.length < 3) {
    res.status(400).json({ error: "A title and objective are required", code: "invalid_initiative" });
    return;
  }
  try {
    const count = await getPool().query(
      "SELECT count(*)::int AS total FROM anima_initiatives WHERE user_id = $1 AND character_id = $2 AND status <> 'completed'",
      [userId, characterId],
    );
    if (Number(count.rows[0]?.total || 0) >= 30) {
      res.status(409).json({ error: "This Anima already has 30 open initiatives", code: "initiative_limit" });
      return;
    }
    const { rows } = await getPool().query(
      "INSERT INTO anima_initiatives (user_id, character_id, title, objective) VALUES ($1,$2,$3,$4) RETURNING id, character_id, title, objective, status, created_at, updated_at",
      [userId, characterId, title, objective],
    );
    const initiative = rows[0];
    await getPool().query(
      "INSERT INTO anima_initiative_activity (user_id, character_id, initiative_id, event_type, summary) VALUES ($1,$2,$3,'initiative_created',$4)",
      [userId, characterId, initiative.id, `Initiative created: ${title}`],
    );
    res.status(201).json({ initiative });
  } catch (err) {
    console.warn("[initiatives] create failed:", (err as Error)?.message);
    res.status(503).json({ error: "Initiative could not be created" });
  }
});

router.patch("/:initiativeId", async (req, res) => {
  privateResponse(res);
  const userId = requireUser(req, res);
  if (!userId) return;
  const characterId = await ownedCharacter(userId, req.body?.character_id, res);
  if (!characterId) return;
  const id = validUuid(req.params.initiativeId);
  const status = req.body?.status;
  if (!id || !["active", "paused", "completed"].includes(status)) {
    res.status(400).json({ error: "A valid initiative id and status are required" });
    return;
  }
  try {
    const { rows } = await getPool().query(
      "UPDATE anima_initiatives SET status = $4, updated_at = now() WHERE id = $1 AND user_id = $2 AND character_id = $3 RETURNING id, character_id, title, objective, status, created_at, updated_at",
      [id, userId, characterId, status],
    );
    if (!rows[0]) { res.status(404).json({ error: "Initiative not found" }); return; }
    if (status !== "active") {
      // Pausing/completing an initiative also stops its recurring research.
      // Re-activating the initiative does not silently resume those watches.
      await getPool().query(
        "UPDATE anima_research_watches SET enabled = false, updated_at = now() WHERE initiative_id = $1 AND user_id = $2 AND character_id = $3",
        [id, userId, characterId],
      );
    }
    await getPool().query(
      "INSERT INTO anima_initiative_activity (user_id, character_id, initiative_id, event_type, summary) VALUES ($1,$2,$3,'initiative_updated',$4)",
      [userId, characterId, id, `Initiative status changed to ${status}`],
    );
    res.json({ initiative: rows[0] });
  } catch (err) {
    console.warn("[initiatives] update failed:", (err as Error)?.message);
    res.status(503).json({ error: "Initiative could not be updated" });
  }
});

router.post("/watches", async (req, res) => {
  privateResponse(res);
  const userId = requireUser(req, res);
  if (!userId) return;
  const characterId = await ownedCharacter(userId, req.body?.character_id, res);
  if (!characterId) return;
  const query = boundedText(req.body?.query, 300);
  const cadence = Number(req.body?.cadence_hours ?? 24);
  const initiativeId = req.body?.initiative_id ? validUuid(req.body.initiative_id) : null;
  if (query.length < 3 || !Number.isInteger(cadence) || cadence < 6 || cadence > 168 || (req.body?.initiative_id && !initiativeId)) {
    res.status(400).json({ error: "Query must be 3-300 characters and cadence must be 6-168 hours" });
    return;
  }
  try {
    const activeCount = await getPool().query(
      "SELECT count(*)::int AS total FROM anima_research_watches WHERE user_id = $1 AND character_id = $2 AND enabled = true",
      [userId, characterId],
    );
    if (Number(activeCount.rows[0]?.total || 0) >= 10) {
      res.status(409).json({ error: "This Anima already has 10 active research watches", code: "watch_limit" });
      return;
    }
    if (initiativeId) {
      const owned = await getPool().query(
        "SELECT 1 FROM anima_initiatives WHERE id = $1 AND user_id = $2 AND character_id = $3 AND status = 'active' LIMIT 1",
        [initiativeId, userId, characterId],
      );
      if (!owned.rows.length) { res.status(404).json({ error: "Active initiative not found" }); return; }
    }
    const { rows } = await getPool().query(
      "INSERT INTO anima_research_watches (user_id, character_id, initiative_id, query, cadence_hours, enabled, next_run_at) VALUES ($1,$2,$3,$4,$5,true,now()) RETURNING id, initiative_id, query, cadence_hours, enabled, next_run_at, last_run_at, last_status, created_at",
      [userId, characterId, initiativeId, query, cadence],
    );
    res.status(201).json({ watch: rows[0], consent: "recurring_research_enabled" });
  } catch (err) {
    console.warn("[initiatives] watch create failed:", (err as Error)?.message);
    res.status(503).json({ error: "Research watch could not be created" });
  }
});

router.patch("/watches/:watchId", async (req, res) => {
  privateResponse(res);
  const userId = requireUser(req, res);
  if (!userId) return;
  const characterId = await ownedCharacter(userId, req.body?.character_id, res);
  if (!characterId) return;
  const id = validUuid(req.params.watchId);
  const enabled = req.body?.enabled;
  const cadence = req.body?.cadence_hours;
  if (!id || (enabled !== undefined && typeof enabled !== "boolean") ||
      (cadence !== undefined && (!Number.isInteger(cadence) || cadence < 6 || cadence > 168))) {
    res.status(400).json({ error: "Invalid watch update" });
    return;
  }
  try {
    const { rows } = await getPool().query(
      "UPDATE anima_research_watches SET enabled = COALESCE($4, enabled), cadence_hours = COALESCE($5, cadence_hours), next_run_at = CASE WHEN $4 = false THEN next_run_at ELSE now() + make_interval(hours => COALESCE($5, cadence_hours)) END, updated_at = now() WHERE id = $1 AND user_id = $2 AND character_id = $3 RETURNING id, initiative_id, query, cadence_hours, enabled, next_run_at, last_run_at, last_status, created_at",
      [id, userId, characterId, enabled ?? null, cadence ?? null],
    );
    if (!rows[0]) { res.status(404).json({ error: "Research watch not found" }); return; }
    res.json({ watch: rows[0] });
  } catch (err) {
    console.warn("[initiatives] watch update failed:", (err as Error)?.message);
    res.status(503).json({ error: "Research watch could not be updated" });
  }
});

router.delete("/watches/:watchId", async (req, res) => {
  privateResponse(res);
  const userId = requireUser(req, res);
  if (!userId) return;
  const characterId = await ownedCharacter(userId, req.body?.character_id ?? req.query.character_id, res);
  if (!characterId) return;
  const id = validUuid(req.params.watchId);
  if (!id) { res.status(400).json({ error: "Invalid watch id" }); return; }
  try {
    const { rows } = await getPool().query(
      "DELETE FROM anima_research_watches WHERE id = $1 AND user_id = $2 AND character_id = $3 RETURNING id",
      [id, userId, characterId],
    );
    if (!rows[0]) { res.status(404).json({ error: "Research watch not found" }); return; }
    res.json({ deleted: true });
  } catch (err) {
    console.warn("[initiatives] watch delete failed:", (err as Error)?.message);
    res.status(503).json({ error: "Research watch could not be deleted" });
  }
});

router.post("/watches/:watchId/run", async (req, res) => {
  privateResponse(res);
  const userId = requireUser(req, res);
  if (!userId) return;
  const characterId = await ownedCharacter(userId, req.body?.character_id, res);
  if (!characterId) return;
  const id = validUuid(req.params.watchId);
  if (!id) { res.status(400).json({ error: "Invalid watch id" }); return; }
  try {
    const owned = await getPool().query(
      "SELECT 1 FROM anima_research_watches WHERE id = $1 AND user_id = $2 AND character_id = $3 LIMIT 1",
      [id, userId, characterId],
    );
    if (!owned.rows.length) { res.status(404).json({ error: "Research watch not found" }); return; }
    const result = await runResearchWatchNow(userId, id);
    if (!result) { res.status(409).json({ error: "The parent initiative is paused or this Anima is no longer available" }); return; }
    res.json({ result });
  } catch (err) {
    console.warn("[initiatives] watch run failed:", (err as Error)?.message);
    res.status(503).json({ error: "Research watch could not run" });
  }
});

export default router;
