// @ts-check
/**
 * "Did they finish talking?" for hands-free voice input.
 *
 * `createTurnEndDetector` watches the live transcript. After a pause
 * (PAUSE_MS with no new words) it asks the server (POST /api/chat/turn-end:
 * a word check, then a small Workers AI model) whether that was the end of
 * the turn. Finished: send. Mid-thought: keep listening, and send anyway once
 * they have been quiet for MAX_QUIET_MS. Any new word cancels a pending
 * decision. If the check fails, the pause counts as the end.
 */
import { authHeaders } from "@/api/authBridge";
import { apiUrl } from "@/lib/apiOrigin";

export const PAUSE_MS = 900;
export const MAX_QUIET_MS = 3000;
export const CHECK_TIMEOUT_MS = 1500;

/**
 * @param {string} text
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<{ finished: boolean, source: string }>}
 */
export async function checkTurnEnd(text, { fetchImpl = fetch, timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer = /** @type {ReturnType<typeof setTimeout> | null} */ (null);
  // The timeout covers the whole check, sign-in token included.
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller?.abort();
      resolve({ finished: true, source: "timeout" });
    }, timeoutMs);
  });
  try {
    return await Promise.race([timedOut, runCheck(text, fetchImpl, controller)]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * @param {string} text
 * @param {typeof fetch} fetchImpl
 * @param {AbortController | null} controller
 * @returns {Promise<{ finished: boolean, source: string }>}
 */
async function runCheck(text, fetchImpl, controller) {
  try {
    const headers = await authHeaders({ "Content-Type": "application/json" });
    const res = await fetchImpl(apiUrl("/chat/turn-end"), {
      method: "POST",
      headers,
      credentials: "same-origin",
      body: JSON.stringify({ text: String(text || "").slice(-2000) }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return { finished: true, source: "error" };
    const body = await res.json();
    return { finished: body?.finished !== false, source: String(body?.source || "server") };
  } catch {
    return { finished: true, source: "error" };
  }
}

/**
 * @param {{
 *   onFinished: (text: string) => void,
 *   check?: (text: string) => Promise<{ finished: boolean }>,
 *   pauseMs?: number,
 *   maxQuietMs?: number,
 *   onChecking?: (checking: boolean) => void,
 * }} opts
 */
export function createTurnEndDetector({
  onFinished,
  check = checkTurnEnd,
  pauseMs = PAUSE_MS,
  maxQuietMs = MAX_QUIET_MS,
  onChecking,
}) {
  let text = "";
  let version = 0;
  let pauseTimer = /** @type {ReturnType<typeof setTimeout> | null} */ (null);
  let quietTimer = /** @type {ReturnType<typeof setTimeout> | null} */ (null);
  let done = false;

  const clearTimers = () => {
    if (pauseTimer) clearTimeout(pauseTimer);
    if (quietTimer) clearTimeout(quietTimer);
    pauseTimer = null;
    quietTimer = null;
  };

  const finish = (/** @type {number} */ v) => {
    if (done || v !== version || !text.trim()) return;
    done = true;
    clearTimers();
    onChecking?.(false);
    onFinished(text.trim());
  };

  return {
    /** Feed the whole transcript so far (final + interim) on every change. */
    update(/** @type {string} */ next) {
      const value = String(next || "");
      if (done || value.trim() === text.trim()) return;
      text = value;
      version += 1;
      const v = version;
      clearTimers();
      onChecking?.(false);
      if (!value.trim()) return;
      quietTimer = setTimeout(() => finish(v), maxQuietMs);
      pauseTimer = setTimeout(async () => {
        pauseTimer = null;
        onChecking?.(true);
        let finished;
        try {
          finished = (await check(value)).finished !== false;
        } catch {
          finished = true;
        }
        if (v !== version || done) return;
        onChecking?.(false);
        if (finished) finish(v);
        // Not finished: the quiet timer still sends if they stay silent.
      }, pauseMs);
    },
    /** Start over (after a send, or when listening stops). */
    reset() {
      clearTimers();
      text = "";
      version += 1;
      done = false;
      onChecking?.(false);
    },
    dispose() {
      clearTimers();
      done = true;
    },
  };
}
