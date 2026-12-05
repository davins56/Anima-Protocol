import { Router, type Request, type Response } from "express";
import { getAuth } from "@clerk/express";
import { createRateLimit } from "../lib/rateLimit";
import { judgeTurnEnd, TURN_END_MAX_CHARS, workersAiTurnEndCompleter } from "../lib/turnEnd";

/**
 * POST /api/chat/turn-end { text } -> { finished, source }
 * Hands-free voice input asks this after the person pauses. Mounted beside
 * `/chat` so it skips the chat router's schema check and answers fast.
 */
const router = Router();

const limitChecks = createRateLimit({ name: "chat-turn-end", max: 90, windowMs: 60_000 });

function signedInUserId(req: Request): string | null {
  try {
    const userId = getAuth(req).userId;
    return typeof userId === "string" && userId.trim() ? userId : null;
  } catch {
    return null;
  }
}

router.post("/", (req: Request, res: Response) => {
  if (!signedInUserId(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  return limitChecks(req, res, async () => {
    const raw = (req.body as { text?: unknown } | undefined)?.text;
    if (typeof raw !== "string" || !raw.trim() || raw.length > TURN_END_MAX_CHARS * 20) {
      res.status(400).json({ error: "text is required" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    try {
      res.json(await judgeTurnEnd(raw, workersAiTurnEndCompleter()));
    } catch {
      // judgeTurnEnd already falls back; this only guards the unexpected.
      if (!res.headersSent) res.json({ finished: true, source: "fallback" });
    }
  });
});

export default router;
