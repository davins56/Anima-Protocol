/**
 * POST /api/chat/import-external
 *
 * Accepts a Claude-extracted (or any) transcript and writes it into the
 * matching Anima ChatSession so the messages appear in the live window.
 *
 * Body:
 * {
 *   targetChatKey: string;          // e.g. "Avengers-GOTG"
 *   messages: ExternalMessage[];    // ordered list
 *   replaceExisting?: boolean;      // default false
 *   titleOverride?: string;
 * }
 */
import { Router, type IRouter } from "express";
import { getAuth } from "@clerk/express";
import { createRateLimit } from "../lib/rateLimit";
import { importExternalChat, type ExternalMessage } from "@workspace/db";

const router: IRouter = Router();
const limit = createRateLimit({ name: "chat-import-external", max: 20 });

router.post("/", limit, async (req, res) => {
  const { userId } = getAuth(req);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const body = req.body ?? {};
  const targetChatKey = String(body.targetChatKey ?? "").trim();
  const messages = Array.isArray(body.messages) ? (body.messages as ExternalMessage[]) : [];
  const replaceExisting = Boolean(body.replaceExisting);
  const titleOverride =
    body.titleOverride != null ? String(body.titleOverride).trim() : undefined;

  if (!targetChatKey) {
    res.status(400).json({ error: "targetChatKey is required" });
    return;
  }
  if (messages.length === 0) {
    res.status(400).json({ error: "messages array must be non-empty" });
    return;
  }

  // Light sanitization — keep payload bounded
  if (messages.length > 2000) {
    res.status(400).json({ error: "Too many messages (max 2000)" });
    return;
  }
  for (const m of messages) {
    if (typeof m.content !== "string" || m.content.length > 32_000) {
      res.status(400).json({ error: "Each message content must be a string ≤ 32k chars" });
      return;
    }
  }

  try {
    const result = await importExternalChat({
      targetChatKey,
      messages,
      userId,
      replaceExisting,
      titleOverride,
    });

    res.json({
      ok: true,
      sessionId: result.sessionId,
      sessionTitle: result.sessionTitle,
      insertedCount: result.insertedCount,
      replaced: result.replaced,
    });
  } catch (err) {
    const message = (err as Error)?.message || "Import failed";
    console.error("[chat/import-external]", message);
    res.status(500).json({ error: message });
  }
});

export default router;
