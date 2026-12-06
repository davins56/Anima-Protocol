/**
 * Reviewed skill registry. Skills are declarative capability manifests only;
 * this API never executes uploaded code. Installations are isolated by user
 * and Anima. Runtime executors must separately enforce each skill's grants.
 */
import { Router } from "express";
import { getAuth } from "@clerk/express";
import { getPool } from "@workspace/db";
import { rateLimit } from "../lib/rateLimit";
import { characterOwnedBy } from "../lib/memoryCore/characterOwnedBy";

const router = Router();
router.use(rateLimit);
const SKILLS = [
  { id: "lore-research", name: "Lore Research", category: "Knowledge", version: "1.0.0", description: "Organise research questions, sources and cited findings for review.", permissions: ["web_search", "web_read"], risk: "external_read", creator: "Anima Protocol" },
  { id: "chronicle-curator", name: "Chronicle Curator", category: "Memory", version: "1.0.0", description: "Prepare proposed milestones and summaries for the Anima Chronicle.", permissions: ["memory_read", "memory_propose"], risk: "memory_proposal", creator: "Anima Protocol" },
  { id: "dream-interpreter", name: "Dream Interpreter", category: "Reflection", version: "1.0.0", description: "Organise dream journal themes and reflective prompts without changing identity.", permissions: ["dreams_read"], risk: "private_read", creator: "Anima Protocol" },
  { id: "world-builder", name: "World Builder", category: "Creation", version: "1.0.0", description: "Structure locations, characters and lore for private world projects.", permissions: ["world_read", "world_propose"], risk: "workspace_write", creator: "Anima Protocol" },
  { id: "conversation-scribe", name: "Conversation Scribe", category: "Memory", version: "1.0.0", description: "Draft session summaries for user review before they enter durable memory.", permissions: ["conversation_read", "memory_propose"], risk: "memory_proposal", creator: "Anima Protocol" },
  { id: "creative-companion", name: "Creative Companion", category: "Creation", version: "1.0.0", description: "Support outlines, character development and structured creative sessions.", permissions: [], risk: "local_only", creator: "Anima Protocol" },
] as const;

function requireUser(req: any, res: any): string | null {
  const { userId } = getAuth(req);
  if (!userId) { res.status(401).json({ error: "Unauthorized", code: "unauthorized" }); return null; }
  return userId;
}
async function authorize(req: any, res: any) {
  res.setHeader("Cache-Control", "private, no-store");
  const userId = requireUser(req, res);
  if (!userId) return null;
  const characterId = String(req.params.characterId || "");
  if (!characterId || characterId.length > 120 || !(await characterOwnedBy(userId, characterId))) {
    res.status(404).json({ error: "Anima not found", code: "anima_not_found" });
    return null;
  }
  return { userId, characterId };
}

router.get("/catalog", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  res.json({ skills: SKILLS, execution: "manifest_only", note: "Installing a manifest does not grant tool permissions or execute code." });
});

router.get("/:characterId", async (req, res) => {
  try {
    const auth = await authorize(req, res);
    if (!auth) return;
    const { rows } = await getPool().query(
      "SELECT skill_id, enabled, installed_at, updated_at FROM anima_skill_installations WHERE user_id = $1 AND character_id = $2 ORDER BY installed_at DESC",
      [auth.userId, auth.characterId],
    );
    res.json({ character_id: auth.characterId, installations: rows });
  } catch (err) {
    console.warn("[skills] list failed:", (err as Error)?.message);
    res.status(503).json({ error: "Skill registry unavailable", code: "registry_unavailable" });
  }
});

router.put("/:characterId/:skillId", async (req, res) => {
  try {
    const auth = await authorize(req, res);
    if (!auth) return;
    const skill = SKILLS.find((item) => item.id === req.params.skillId);
    if (!skill) { res.status(404).json({ error: "Skill not found", code: "skill_not_found" }); return; }
    const enabled = req.body?.enabled;
    if (typeof enabled !== "boolean") { res.status(400).json({ error: "enabled must be a boolean", code: "invalid_body" }); return; }
    if (enabled) {
      await getPool().query(
        `INSERT INTO anima_skill_installations (user_id, character_id, skill_id, enabled)
         VALUES ($1, $2, $3, true)
         ON CONFLICT (user_id, character_id, skill_id)
         DO UPDATE SET enabled = true, updated_at = now()`,
        [auth.userId, auth.characterId, skill.id],
      );
    } else {
      await getPool().query(
        "UPDATE anima_skill_installations SET enabled = false, updated_at = now() WHERE user_id = $1 AND character_id = $2 AND skill_id = $3",
        [auth.userId, auth.characterId, skill.id],
      );
    }
    const { rows } = await getPool().query(
      "SELECT skill_id, enabled, installed_at, updated_at FROM anima_skill_installations WHERE user_id = $1 AND character_id = $2 AND skill_id = $3",
      [auth.userId, auth.characterId, skill.id],
    );
    res.json({ installation: rows[0] ?? null });
  } catch (err) {
    console.warn("[skills] update failed:", (err as Error)?.message);
    res.status(503).json({ error: "Skill registry unavailable", code: "registry_unavailable" });
  }
});

export default router;
