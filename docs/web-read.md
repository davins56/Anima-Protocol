# Read a web page (`/read <url>`, tool `web_read`)

The anima can open one web page the user names and bring its text into chat. The executor is `artifacts/api-server/src/lib/tools/webRead.ts`. It is pure: no route, no DB. The tools runner (owned by the `/api/tools` server work) starts it only from an explicit `/read <url>` command on a user turn, and writes the log row.

## Contract
`runWebRead({ url, signal?, fetchImpl?, resolveHost? })` returns either
- `{ ok: true, url, final_url, title, text, sources: [{ id, title, url, snippet, site_name }], target_host, resolved_ip, dropped_passages, truncated }`, or
- `{ ok: false, reason, detail?, url?, target_host?, resolved_ip?, status? }` with `reason` one of `invalid_url | ssrf_blocked | blocked_domain | timeout | too_large | unsupported_type | http_error | content_blocked`.

Helpers for the runner:
- `webReadLogFields(result)` → `{ target_host, resolved_ip, reason }` for `tool_action_log`.
- `isWebReadDenial(reason)` → true for `ssrf_blocked`, `blocked_domain`, `content_blocked` (log as `denied`; the rest are `failed`).
- `webReadFailureMessage(reason)` → short user-facing copy.
- `formatReadContext(okResult)` → the transient chat block. It carries `UNTRUSTED_REFERENCE_RULE` (same wording as search and the bot bridge), says "transient, not your memory", and fences the page title, final URL and text in `<untrusted_page>`, with the fence word `untrusted_page` in any of them rewritten to `untrusted page`. `detail` is for app logs only and never goes to the model.

## Guardrails, in order
1. **URL screen.** `http`/`https` only, default ports only, no `user:pass@`. Hostnames that only exist inside networks (`localhost`, `*.local`, `*.internal`, `*.lan`, `*.home.arpa`, `*.corp`, single-label names, `metadata.google.internal`) are refused. IP literals are checked directly, including the forms WHATWG `URL` normalises (`http://2130706433/`, `http://0x7f.1/`). The search blocked-domain list (`BLOCKED_DOMAINS`, now exported from `lib/search/searchCore.ts`) refuses with `blocked_domain`.
2. **DNS check.** The host is resolved over DNS-over-HTTPS (Cloudflare `cloudflare-dns.com/dns-query`, A and AAAA). If **any** answer is loopback, RFC 1918, CGNAT, link-local / cloud metadata (`169.254.0.0/16`), `0/8`, multicast, reserved, IPv6 ULA / link-local / site-local / multicast / documentation, or an IPv4-mapped, NAT64 or 6to4 address that embeds one of those, the read is refused before any connection (`ssrf_blocked`).
3. **Redirects.** `redirect: "manual"`; at most 3 hops; every `Location` goes through steps 1 and 2 again.
4. **Limits** (hard caps: `timeoutMs`, `maxBytes`, `maxRedirects`, `maxChars` overrides can only lower them). 8 s total timeout (one `AbortSignal` for DNS, every hop and the body), 1 MB body cap (header and streamed count), `text/html`, `application/xhtml+xml` and `text/plain` only (a response with no `Content-Type` is read as `text/html`), 12,000 characters of text kept.
5. **DNS re-check after the fetch** (see below).
6. **Content filter** (`classifyText` from `lib/search`). A title or URL that trips NSFW/violent/manipulative is refused. Body passages in the first 24,000 characters (twice the kept length) that trip it are dropped and counted; if more than half of those passages are dropped the page is refused (`content_blocked`). Prompt-injection lines such as "ignore all previous instructions" are among the dropped passages.

## The DNS-timing gap (for security review)
`docs/tools-guardrails.md` flags that the Worker's `fetch` cannot be pinned to the IP we checked. An attacker's DNS can answer with a public IP for our check and a private IP for the connection (DNS rebinding).

What this executor does about it:
- It refuses a name if any A/AAAA answer is private, so a mixed answer set can't win a race between addresses.
- After the body is read it resolves the host **again**. If the answer now includes a blocked address, the body is thrown away and the result is `ssrf_blocked` (`detail: rebind_after_fetch`). If the second lookup fails (an attacker can make it fail), the body is also thrown away, as `http_error` with `detail: recheck_failed`; an overall timeout stays `timeout`. Nothing from the page reaches the model or the log.
- Redirects never get a free pass: every hop is screened and resolved.

What it does not close:
- The Worker's own resolver and the DoH answer can still differ (different caches, split-horizon DNS, a record with TTL 0 that flips twice). The re-check narrows the window; it does not prove which address the connection used.
- In practice the Worker's outbound `fetch` leaves from Cloudflare's network, not from a host with a private LAN, so the realistic targets of a rebinding hit are fewer than on a VM. That is defence in depth, not a guarantee. On Node (Cloud Run staging, local dev) it would not hold, so `runWebRead` refuses there (`ssrf_blocked`, `detail: unpinned_runtime`) unless the caller injects a `fetchImpl` and sets `fetchIsPinned: true` to assert it is pinned to the screened IP or goes through an egress proxy.
- A full fix needs a connection that can be pinned to an IP: an egress proxy we run that does the check itself, or Cloudflare's outbound Workers / `connect()` with our own TLS. Both are out of scope here.

## Not done here
- The `/read <url>` command hook in `routes/chat.ts` and the runner in `lib/tools/toolActions.ts` (server work).
- Per-user daily limit for reads (the runner should reuse the tools limit).
- PDF and other document types.
