/**
 * Read-only list of one companion's past web searches
 * (GET /api/search/history, from the append-only search_audit table).
 * Searches run through chat, so they are not in the tool action log.
 */
import { requireChatAuthHeaders } from "@/api/animaApi";
import { apiUrl } from "@/lib/apiOrigin";

export type PastSearch = {
  id: string;
  query: string;
  status: string;
  result_count: number;
  results: { title: string; url: string }[];
  created_at: string;
};

type FetchOpts = { fetchImpl?: typeof fetch };

const SAFE_URL = /^https?:\/\//i;

function clean(raw: unknown): PastSearch | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.query !== "string") return null;
  const results = Array.isArray(r.results)
    ? r.results
        .map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : null))
        .filter((x): x is Record<string, unknown> => !!x && typeof x.url === "string" && SAFE_URL.test(x.url))
        .slice(0, 5)
        .map((x) => ({ title: typeof x.title === "string" && x.title ? x.title : String(x.url), url: String(x.url) }))
    : [];
  return {
    id: r.id,
    query: r.query,
    status: typeof r.status === "string" ? r.status : "unknown",
    result_count: typeof r.result_count === "number" ? r.result_count : results.length,
    results,
    created_at: typeof r.created_at === "string" ? r.created_at : "",
  };
}

export async function listPastSearches(
  characterId: string,
  limit = 20,
  { fetchImpl = globalThis.fetch }: FetchOpts = {},
): Promise<{ ok: true; searches: PastSearch[] } | { ok: false; status: number; message: string }> {
  const n = Math.max(1, Math.min(50, Math.floor(limit) || 20));
  try {
    const headers = await requireChatAuthHeaders({});
    const res = await fetchImpl(apiUrl(`/search/history?character_id=${encodeURIComponent(characterId)}&limit=${n}`), {
      method: "GET",
      headers,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        message: res.status === 404
            ? "Couldn't find past searches for this Anima. It may not be yours, or this server doesn't list them yet."
            : "Couldn't load past searches.",
      };
    }
    const json = (await res.json().catch(() => null)) as { searches?: unknown } | null;
    if (!Array.isArray(json?.searches)) return { ok: false, status: res.status, message: "Couldn't load past searches." };
    return { ok: true, searches: json.searches.map(clean).filter((s): s is PastSearch => !!s) };
  } catch (err) {
    // A missing sign-in keeps its own message ("Not signed in…").
    const e = err as { status?: number; message?: string } | null;
    if (e?.status === 401 && e.message) return { ok: false, status: 401, message: e.message };
    return { ok: false, status: 0, message: "Couldn't reach the server." };
  }
}
