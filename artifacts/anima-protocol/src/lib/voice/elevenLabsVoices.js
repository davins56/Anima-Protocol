// @ts-check
import { apiUrl } from "@/lib/apiOrigin";
import { authHeaders } from "@/api/authBridge";

/**
 * The ElevenLabs voices on the server's account, from GET /api/voices.
 * The old `functions.invoke("elevenLabsVoices")` stub always returned an empty
 * list, so no companion could ever be given a real voice.
 *
 * Resolves to { voices, error }: error is a short reason (for example the
 * server has no ELEVENLABS_API_KEY) and voices is then empty. Successful lists
 * are cached for the page's lifetime; failures are retried on the next call.
 */

/** @typedef {{ voice_id: string, name: string, category?: string, preview_url?: string }} ElevenLabsVoice */

/** @type {Promise<{ voices: ElevenLabsVoice[], error: string | null }> | null} */
let cached = null;

/** @param {typeof fetch} [fetchImpl] */
export function fetchElevenLabsVoices(fetchImpl = fetch) {
  if (cached) return cached;
  const run = (async () => {
    try {
      const res = await fetchImpl(apiUrl("/voices"), {
        headers: await authHeaders(),
        credentials: "include",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { voices: [], error: String(body?.error || `HTTP ${res.status}`) };
      }
      const voices = Array.isArray(body?.voices) ? body.voices.filter((v) => v && v.voice_id && v.name) : [];
      return { voices, error: null };
    } catch (err) {
      return { voices: [], error: err instanceof Error ? err.message : String(err) };
    }
  })();
  cached = run;
  run.then((r) => {
    if (r.error && cached === run) cached = null;
  });
  return run;
}

/** Test hook. */
export function resetElevenLabsVoicesCache() {
  cached = null;
}
