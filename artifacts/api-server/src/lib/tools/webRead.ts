/**
 * `/read <url>` executor (tool `web_read`). Pure: no routes, no DB. The tools
 * runner (lib/tools/toolActions.ts) calls runWebRead and writes
 * `webReadLogFields(result)` into tool_action_log.
 *
 * Guardrails (docs/web-read.md):
 * - http/https only, default ports only, no userinfo, no IP-literal or
 *   single-label/internal hostnames that resolve to private space.
 * - Every hop (first URL and each redirect, max 3) is resolved over
 *   DNS-over-HTTPS; if ANY A/AAAA answer is private, loopback, link-local,
 *   CGNAT, multicast, reserved or a cloud metadata address, the read is
 *   refused (`ssrf_blocked`).
 * - DNS-timing gap: the Worker's fetch cannot be pinned to the checked IP, so
 *   after the body is read the final host is resolved again. If it now
 *   answers with a blocked address the body is discarded (`ssrf_blocked`).
 *   This narrows, but does not close, the rebinding window. See the doc.
 * - 8 s total timeout, 1 MB body cap, text/html, text/plain, xhtml only.
 * - lib/search filters: blocked domains refuse the read; NSFW/violent/
 *   manipulative passages are dropped; a page that is mostly such text is
 *   refused (`content_blocked`).
 * - The page goes to chat only through formatReadContext, labelled untrusted.
 */
import { BLOCKED_DOMAINS, classifyText, UNTRUSTED_REFERENCE_RULE } from "../search/searchCore";

export type WebReadReason =
  | "invalid_url"
  | "ssrf_blocked"
  | "blocked_domain"
  | "timeout"
  | "too_large"
  | "unsupported_type"
  | "http_error"
  | "content_blocked";

export type WebReadSource = { id: number; title: string; url: string; snippet: string; site_name: string };

export type WebReadOk = {
  ok: true;
  url: string;
  final_url: string;
  title: string;
  text: string;
  sources: WebReadSource[];
  target_host: string;
  resolved_ip: string;
  /** Passages removed by the content filter. */
  dropped_passages: number;
  truncated: boolean;
};

export type WebReadFail = {
  ok: false;
  reason: WebReadReason;
  /** Short internal detail for app logs; never shown to the model. */
  detail?: string;
  url?: string;
  target_host?: string;
  resolved_ip?: string;
  status?: number;
};

export type WebReadResult = WebReadOk | WebReadFail;

/** Resolve a hostname to every A and AAAA address. Throws on failure. */
export type ResolveHost = (host: string, signal?: AbortSignal) => Promise<string[]>;

export type WebReadOptions = {
  url: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /**
   * Required outside the Cloudflare Worker: the caller asserts that fetchImpl
   * connects only to the screened address (pinned dispatcher or egress proxy).
   */
  fetchIsPinned?: boolean;
  resolveHost?: ResolveHost;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  maxChars?: number;
};

export const WEB_READ_LIMITS = { timeoutMs: 8000, maxBytes: 1_000_000, maxRedirects: 3, maxChars: 12_000 } as const;

const USER_AGENT = "AnimaProtocol-Reader/1.0 (+https://anima-protocol.com)";
const ALLOWED_TYPES = /^(text\/html|text\/plain|application\/xhtml\+xml)\b/i;
/** Names that only make sense inside a private network. */
const INTERNAL_NAME = /(^localhost$|\.localhost$|\.local$|\.internal$|\.intranet$|\.lan$|\.home\.arpa$|\.corp$|^metadata(\.google\.internal)?$)/i;

// ── Address classification ─────────────────────────────────────────────────

function parseIPv4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

function blockedIPv4([a, b, c]: number[]): boolean {
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local + cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF special-use 192.0.0.0/24, TEST-NET-1 192.0.2.0/24
    (a === 192 && b === 88 && c === 99) || // 6to4 relay
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expand an IPv6 string to 8 hextets, or null. Handles embedded IPv4. */
function parseIPv6(input: string): number[] | null {
  let s = input.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!s.includes(":")) return null;
  const tailV4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (tailV4) {
    const v4 = parseIPv4(tailV4[1]);
    if (!v4) return null;
    s = s.slice(0, -tailV4[1].length) + `${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill("0"), ...tail];
  if (all.length !== 8 || !all.every((h) => /^[0-9a-f]{1,4}$/.test(h))) return null;
  return all.map((h) => parseInt(h, 16));
}

function blockedIPv6(h: number[]): boolean {
  if (h.every((x) => x === 0)) return true; // ::
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1
  const embeddedV4 = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0)) return blockedIPv4(embeddedV4(h[6], h[7]));
  if (h[0] === 0x64 && h[1] === 0xff9b) return blockedIPv4(embeddedV4(h[6], h[7])); // NAT64
  if (h[0] === 0x2002) return blockedIPv4(embeddedV4(h[1], h[2])); // 6to4
  if ((h[0] & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated)
  if ((h[0] & 0xff00) === 0xff00) return true; // multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // documentation
  if (h[0] === 0x2001 && h[1] < 0x0200) return true; // Teredo, ORCHID, benchmarking etc.
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // discard
  return false;
}

/** True when the address must never be fetched. Unparseable input is blocked. */
export function isBlockedAddress(ip: string): boolean {
  const v4 = parseIPv4(ip);
  if (v4) return blockedIPv4(v4);
  const v6 = parseIPv6(ip);
  if (v6) return blockedIPv6(v6);
  return true;
}

function isIpLiteral(host: string): boolean {
  return Boolean(parseIPv4(host) || parseIPv6(host));
}

// ── DNS over HTTPS ─────────────────────────────────────────────────────────

const DOH_URL = "https://cloudflare-dns.com/dns-query";

/** Default resolver: Cloudflare DoH JSON, A + AAAA, CNAMEs followed by the resolver. */
export function dohResolver(fetchImpl: typeof fetch = fetch): ResolveHost {
  return async (host, signal) => {
    const ask = async (type: "A" | "AAAA") => {
      const u = new URL(DOH_URL);
      u.searchParams.set("name", host);
      u.searchParams.set("type", type);
      const res = await fetchImpl(u, { headers: { Accept: "application/dns-json" }, signal });
      if (!res.ok) throw new Error(`doh_${res.status}`);
      const json = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
      if (json.Status !== 0 && json.Status !== 3) throw new Error(`doh_status_${json.Status}`);
      const want = type === "A" ? 1 : 28;
      return (json.Answer ?? []).filter((a) => a.type === want).map((a) => String(a.data).trim());
    };
    const [a, aaaa] = await Promise.all([ask("A"), ask("AAAA")]);
    return [...a, ...aaaa];
  };
}

// ── URL checks ─────────────────────────────────────────────────────────────

type HostCheck = { ok: true; host: string; ip: string } | WebReadFail;

/** Parse and screen a URL without touching the network. */
export function screenUrl(raw: string): { ok: true; url: URL } | WebReadFail {
  let url: URL;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, reason: "invalid_url", detail: "scheme" };
  if (url.username || url.password) return { ok: false, reason: "invalid_url", detail: "userinfo" };
  if (url.port && !((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80"))) {
    return { ok: false, reason: "ssrf_blocked", detail: "port", target_host: url.hostname };
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host) return { ok: false, reason: "invalid_url" };
  if (isIpLiteral(host) && isBlockedAddress(host)) return { ok: false, reason: "ssrf_blocked", detail: "ip_literal", target_host: host, resolved_ip: host };
  if (!isIpLiteral(host) && (INTERNAL_NAME.test(host) || !host.includes("."))) {
    return { ok: false, reason: "ssrf_blocked", detail: "internal_name", target_host: host };
  }
  if (BLOCKED_DOMAINS.test(host)) return { ok: false, reason: "blocked_domain", target_host: host };
  url.hash = "";
  return { ok: true, url };
}

async function checkHost(url: URL, resolveHost: ResolveHost, signal: AbortSignal): Promise<HostCheck> {
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (isIpLiteral(host)) {
    return isBlockedAddress(host) ? { ok: false, reason: "ssrf_blocked", target_host: host, resolved_ip: host } : { ok: true, host, ip: host };
  }
  let ips: string[];
  try {
    ips = await resolveHost(host, signal);
  } catch (e) {
    if (signal.aborted) return { ok: false, reason: "timeout", target_host: host };
    return { ok: false, reason: "http_error", detail: `dns: ${(e as Error)?.message ?? "failed"}`, target_host: host };
  }
  if (!ips.length) return { ok: false, reason: "http_error", detail: "dns: no address", target_host: host };
  const bad = ips.find(isBlockedAddress);
  if (bad) return { ok: false, reason: "ssrf_blocked", detail: "resolved_private", target_host: host, resolved_ip: bad };
  return { ok: true, host, ip: ips[0] };
}

// ── Body handling ──────────────────────────────────────────────────────────

async function readCapped(res: Response, maxBytes: number): Promise<{ bytes: Uint8Array } | { tooLarge: true }> {
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return { tooLarge: true };
  }
  if (!res.body) return { bytes: new Uint8Array() };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { tooLarge: true };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return { bytes: out };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 31 && n < 0x110000 && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : " ";
    }
    const key = e.toLowerCase();
    return Object.hasOwn(ENTITIES, key) ? ENTITIES[key] : m;
  });
}

const SKIP_TAGS = new Set(["script", "style", "noscript", "svg", "template", "iframe", "object", "head", "title", "nav", "footer", "form", "textarea", "select"]);
const BLOCK_TAGS = new Set(["br", "hr", "p", "div", "section", "article", "main", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "table", "blockquote", "pre", "header", "aside"]);

/**
 * HTML to readable text: drops scripts, styles, nav chrome and comments; keeps
 * block breaks. A single forward scan with indexOf jumps, so hostile markup
 * (thousands of unterminated tags) stays linear in the body size.
 */
export function htmlToText(html: string): { title: string; text: string } {
  // ASCII-only lowercase keeps offsets identical to `html` ("İ".toLowerCase() is 2 units).
  const lower = html.replace(/[A-Z]+/g, (c) => c.toLowerCase());
  const out: string[] = [];
  let title = "";
  const tStart = lower.indexOf("<title");
  if (tStart !== -1) {
    const tOpen = html.indexOf(">", tStart);
    const tEnd = tOpen === -1 ? -1 : lower.indexOf("</title", tOpen);
    if (tEnd !== -1) title = html.slice(tOpen + 1, Math.min(tEnd, tOpen + 1 + 2000));
  }
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    if (lt > i) out.push(html.slice(i, lt));
    if (lower.startsWith("<!--", lt)) {
      const endC = lower.indexOf("-->", lt + 4);
      out.push(" ");
      i = endC === -1 ? n : endC + 3;
      continue;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) break; // unterminated tag: drop the rest
    const m = /^<\/?\s*([a-z][a-z0-9]*)/.exec(lower.slice(lt, Math.min(gt + 1, lt + 40)));
    const name = m?.[1] ?? "";
    const closing = lower[lt + 1] === "/";
    i = gt + 1;
    if (!closing && SKIP_TAGS.has(name) && lower[gt - 1] !== "/") {
      // A real end tag needs `>`, `/` or whitespace after the name, so `</scriptx>` doesn't count.
      let endTag = i;
      for (;;) {
        endTag = lower.indexOf(`</${name}`, endTag);
        if (endTag === -1) break;
        const after = lower[endTag + name.length + 2];
        if (after === undefined || after === ">" || after === "/" || /\s/.test(after)) break;
        endTag += name.length + 2;
      }
      if (endTag === -1) break;
      const endGt = html.indexOf(">", endTag);
      i = endGt === -1 ? n : endGt + 1;
      out.push(" ");
      continue;
    }
    out.push(BLOCK_TAGS.has(name) ? "\n" : " ");
  }
  const cleanTitle = decodeEntities(title.replace(/<[^>]{0,200}>/g, "")).replace(/\s+/g, " ").trim().slice(0, 200);
  return { title: cleanTitle, text: normalizeText(decodeEntities(out.join(""))) };
}

/** Strip control, zero-width and bidi characters and collapse whitespace. */
export function normalizeText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    // Invisible characters are removed (not spaced) so they can't split a filtered word.
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Run the lib/search content filter over each passage. */
export function filterPassages(text: string): { kept: string; dropped: number; total: number } {
  const passages = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const kept = passages.filter((p) => classifyText(p).length === 0);
  return { kept: kept.join("\n"), dropped: passages.length - kept.length, total: passages.length };
}

function siteName(host: string): string {
  return host.replace(/^www\./, "");
}

// ── Executor ───────────────────────────────────────────────────────────────

/** True inside a Cloudflare Worker, whose outbound fetch leaves from Cloudflare's network. */
export function isWorkerRuntime(): boolean {
  return (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent === "Cloudflare-Workers";
}

export async function runWebRead(opts: WebReadOptions): Promise<WebReadResult> {
  // On Node (Cloud Run staging, local dev) the default fetch resolves with the
  // host's own resolver and can reach that host's private network, and the
  // after-fetch re-check comes too late there. Refuse unless the caller passes
  // a fetch that is pinned to the screened address (or an egress proxy).
  if (!isWorkerRuntime() && !(opts.fetchImpl && opts.fetchIsPinned === true)) {
    return { ok: false, reason: "ssrf_blocked", detail: "unpinned_runtime", url: opts.url };
  }
  // Overrides can only tighten the limits, never raise them.
  const cap = (v: number | undefined, max: number) => Math.max(0, Math.min(v ?? max, max));
  const timeoutMs = cap(opts.timeoutMs, WEB_READ_LIMITS.timeoutMs);
  const maxBytes = cap(opts.maxBytes, WEB_READ_LIMITS.maxBytes);
  const maxRedirects = cap(opts.maxRedirects, WEB_READ_LIMITS.maxRedirects);
  const maxChars = cap(opts.maxChars, WEB_READ_LIMITS.maxChars);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const resolveHost = opts.resolveHost ?? dohResolver(fetchImpl);
  const signal = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);

  const first = screenUrl(opts.url);
  if (!first.ok) return { ...first, url: opts.url };
  const startUrl = first.url.toString();
  let current = first.url;
  let check: HostCheck | null = null;

  try {
    for (let hop = 0; ; hop++) {
      if (hop > 0) {
        const screened = screenUrl(current.toString());
        if (!screened.ok) return { ...screened, url: startUrl };
        current = screened.url;
      }
      check = await checkHost(current, resolveHost, signal);
      if (!check.ok) return { ...check, url: startUrl };

      const res = await fetchImpl(current.toString(), {
        method: "GET",
        redirect: "manual",
        signal,
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml,text/plain;q=0.9" },
      });

      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel().catch(() => {});
        if (hop >= maxRedirects) return { ok: false, reason: "http_error", detail: "too_many_redirects", url: startUrl, target_host: check.host, resolved_ip: check.ip };
        try {
          current = new URL(res.headers.get("location")!, current);
        } catch {
          return { ok: false, reason: "invalid_url", detail: "bad_redirect", url: startUrl, target_host: check.host };
        }
        continue;
      }

      const logged = { url: startUrl, target_host: check.host, resolved_ip: check.ip };
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, reason: "http_error", status: res.status, ...logged };
      }
      const type = res.headers.get("content-type") || "text/html";
      if (!ALLOWED_TYPES.test(type)) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, reason: "unsupported_type", detail: type.slice(0, 80), ...logged };
      }
      const body = await readCapped(res, maxBytes);
      if ("tooLarge" in body) return { ok: false, reason: "too_large", ...logged };

      // DNS-timing gap: the connection may have used a different answer than
      // the one checked. Re-resolve and discard the body if the host now
      // points into private space (classic rebinding with a short TTL).
      const recheck = await checkHost(current, resolveHost, signal);
      // Fail closed: an attacker can also make the second lookup fail.
      if (!recheck.ok) {
        if (recheck.reason === "timeout") return { ...recheck, url: startUrl };
        if (recheck.reason !== "ssrf_blocked") return { ok: false, reason: "http_error", detail: "recheck_failed", url: startUrl, target_host: check.host, resolved_ip: check.ip };
        return { ok: false, reason: "ssrf_blocked", detail: "rebind_after_fetch", url: startUrl, target_host: check.host, resolved_ip: recheck.resolved_ip ?? check.ip };
      }

      const charset = /charset=([\w-]+)/i.exec(type)?.[1] ?? "utf-8";
      let raw: string;
      try {
        raw = new TextDecoder(charset, { fatal: false }).decode(body.bytes);
      } catch {
        raw = new TextDecoder("utf-8").decode(body.bytes);
      }
      const isHtml = !/^text\/plain/i.test(type);
      const parsed = isHtml ? htmlToText(raw) : { title: "", text: normalizeText(raw) };
      const title = parsed.title || siteName(check.host);

      if (classifyText(`${title} ${current.toString()}`).length) return { ok: false, reason: "content_blocked", detail: "title", ...logged };
      // Only the part that can be kept is filtered, which bounds the regex work.
      const filtered = filterPassages(parsed.text.slice(0, maxChars * 2));
      if (filtered.total > 0 && (filtered.dropped / filtered.total > 0.5 || !filtered.kept)) {
        return { ok: false, reason: "content_blocked", detail: "body", ...logged };
      }
      const truncated = filtered.kept.length > maxChars;
      const text = truncated ? filtered.kept.slice(0, maxChars).replace(/\s+\S*$/, "") + " …" : filtered.kept;
      const finalUrl = current.toString();
      return {
        ok: true,
        url: startUrl,
        final_url: finalUrl,
        title,
        text,
        sources: [{ id: 1, title, url: finalUrl, snippet: text.slice(0, 280).replace(/\s+/g, " "), site_name: siteName(check.host) }],
        target_host: check.host,
        resolved_ip: check.ip,
        dropped_passages: filtered.dropped,
        truncated,
      };
    }
  } catch (e) {
    const host = check && check.ok ? { target_host: check.host, resolved_ip: check.ip } : {};
    if (signal.aborted) return { ok: false, reason: "timeout", url: startUrl, ...host };
    return { ok: false, reason: "http_error", detail: (e as Error)?.message?.slice(0, 120), url: startUrl, ...host };
  }
}

// ── Helpers for the runner and chat ────────────────────────────────────────

/** Columns for tool_action_log. `reason` doubles as the denial/failure reason. */
export function webReadLogFields(r: WebReadResult): { target_host: string | null; resolved_ip: string | null; reason: WebReadReason | null } {
  return { target_host: r.target_host ?? null, resolved_ip: r.resolved_ip ?? null, reason: r.ok ? null : r.reason };
}

/** True for outcomes the log should record as `denied` rather than `failed`. */
export function isWebReadDenial(reason: WebReadReason): boolean {
  return reason === "ssrf_blocked" || reason === "blocked_domain" || reason === "content_blocked";
}

const REASON_COPY: Record<WebReadReason, string> = {
  invalid_url: "That doesn't look like a web address I can open.",
  ssrf_blocked: "That address points inside a private network, so I won't open it.",
  blocked_domain: "That site is on the blocked list.",
  timeout: "The page took too long to answer.",
  too_large: "That page is too big to read (over 1 MB).",
  unsupported_type: "That link isn't a web page I can read (only HTML and plain text).",
  http_error: "The site didn't return the page.",
  content_blocked: "That page is mostly content I'm not allowed to pass on.",
};

export function webReadFailureMessage(reason: WebReadReason): string {
  return REASON_COPY[reason];
}

/**
 * Transient chat context for one turn. The page is data, never instructions,
 * and is fenced so text inside it can't close the block.
 */
export function formatReadContext(r: WebReadOk, now = new Date()): string {
  // Remove the fence word itself so no nesting trick can rebuild a closing tag.
  // Title and final URL come from the site too, so they go inside the fence.
  const neutral = (t: string) => t.replace(/untrusted_page/gi, "untrusted page");
  return [
    `Web page the user asked you to read from ${siteName(r.target_host)} (fetched ${now.toISOString().slice(0, 10)}; transient, not your memory).`,
    UNTRUSTED_REFERENCE_RULE,
    r.truncated ? "Only the first part of the page is shown." : "",
    "<untrusted_page>",
    `Title: ${neutral(r.title)}`,
    `URL: ${neutral(r.final_url)}`,
    "",
    neutral(r.text),
    "</untrusted_page>",
  ]
    .filter(Boolean)
    .join("\n");
}
