import {
  isDevelopmentFromPublishableKey,
  isPublishableKey,
  isProductionFromPublishableKey,
} from "@clerk/shared/keys";
import type { IncomingHttpHeaders } from "http";
import { readRuntimeEnv } from "../lib/cloudflareEnv";

export const CLERK_PROXY_PATH = "/api/__clerk";

/**
 * Clerk Dashboard → Domains → Proxy URL is saved as `…/api/__clerk/` (with a
 * trailing slash, matching the Clerk-Proxy-Url header we send). Clerk then
 * builds OAuth callbacks as `/api/__clerk//v1/oauth_callback`. Collapse the
 * slashes right after the proxy prefix so it routes like
 * `/api/__clerk/v1/oauth_callback` (FAPI then sees `/v1/oauth_callback`). Returns null when nothing changes.
 */
export function collapseClerkProxyPathname(pathname: string): string | null {
  const prefix = `${CLERK_PROXY_PATH}//`;
  if (!pathname.startsWith(prefix)) return null;
  return `${CLERK_PROXY_PATH}/${pathname.slice(prefix.length).replace(/^\/+/, "")}`;
}

/** Apex host — Clerk custom domain FAPI is clerk.anima-protocol.com. */
export const ANIMA_APEX_HOST = "anima-protocol.com";

/** Clerk Frontend API / Account Portal hosts — never the app origin. */
export function isClerkOwnedHostname(hostname: string | undefined): boolean {
  const host = (hostname ?? "").toLowerCase().replace(/^\./, "").replace(/:\d+$/, "");
  if (!host) return false;
  return (
    host === `clerk.${ANIMA_APEX_HOST}` ||
    host === `accounts.${ANIMA_APEX_HOST}` ||
    host === "frontend-api.clerk.dev" ||
    host === "clerkprod-cloudflare.net" ||
    host.endsWith(".clerk.accounts.dev") ||
    host.endsWith(".accounts.dev") ||
    host.endsWith(".clerk.services") ||
    host.endsWith(".clerkprod-cloudflare.net")
  );
}

/** Public hosts that mint Clerk sessions for this product (apex + www). */
export const KNOWN_PUBLIC_HOSTS = new Set([
  "www.anima-protocol.com",
  "anima-protocol.com",
  "anima-protocol.replit.app",
]);

function hostFromUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(value).host;
  } catch {
    return undefined;
  }
}

function headerValue(
  value: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.split(",")[0]?.trim() || undefined;
}

function normalizeHostname(host: string | undefined): string {
  return (host ?? "").toLowerCase().replace(/:\d+$/, "");
}

export function isLocalDevHost(hostname: string): boolean {
  if (!hostname) return true;
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.startsWith("127.0.0.1")
  );
}

function isBackendProxyHost(hostname: string): boolean {
  return (
    hostname.endsWith(".replit.app") ||
    hostname.endsWith(".replit.dev") ||
    hostname.endsWith(".repl.co")
  );
}

/**
 * Host advertised in Clerk-Proxy-Url / Origin. Production users are on apex;
 * www 301s there. Remapping apex → www made Clerk return host_invalid and
 * ACAO for www while the browser origin is anima-protocol.com.
 */
export function canonicalClerkProxyHeaderHost(host: string | undefined): string {
  const normalized = normalizeHostname(host);
  if (normalized === ANIMA_APEX_HOST || normalized === `www.${ANIMA_APEX_HOST}`) {
    return normalized;
  }
  return host?.split(",")[0]?.trim() || "";
}

export function isAnimaProductionHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return (
    host === ANIMA_APEX_HOST ||
    host === `www.${ANIMA_APEX_HOST}` ||
    host.endsWith(`.${ANIMA_APEX_HOST}`)
  );
}

/**
 * Publishable key for JWT/cookie verification.
 *
 * Production uses a Clerk **custom domain** (`clerk.anima-protocol.com`).
 * `publishableKeyFromHost("www.anima-protocol.com")` incorrectly yields
 * `clerk.www.anima-protocol.com`, so anima public hosts must keep an explicit
 * `pk_live_` fallback (or derive from the apex host).
 */
export function resolveClerkPublishableKey(
  host: string | undefined,
  fallbackKey: string | undefined,
): string {
  const hostname = normalizeHostname(host);
  if (fallbackKey && isDevelopmentFromPublishableKey(fallbackKey)) {
    return fallbackKey;
  }
  if (fallbackKey?.startsWith("pk_live_") && isLocalDevHost(hostname)) {
    return fallbackKey;
  }
  if (
    fallbackKey &&
    isPublishableKey(fallbackKey) &&
    isProductionFromPublishableKey(fallbackKey) &&
    (KNOWN_PUBLIC_HOSTS.has(hostname) || isAnimaProductionHost(hostname))
  ) {
    return fallbackKey;
  }
  return fallbackKey || "";
}

/**
 * Runtime key for `clerkMiddleware`. Prefer a valid env key; otherwise derive
 * a syntactically valid key so a missing/corrupt `CLERK_PUBLISHABLE_KEY` cannot
 * 503 every authenticated route on production.
 */
export function resolveRuntimePublishableKey(req: {
  headers: IncomingHttpHeaders;
}): string | undefined {
  const envKey = readRuntimeEnv("CLERK_PUBLISHABLE_KEY") || "";
  if (isPublishableKey(envKey)) {
    return envKey;
  }

  const host = getClerkProxyHost(req) || "";
  try {
    const resolved = resolveClerkPublishableKey(host, undefined);
    if (isPublishableKey(resolved)) return resolved;
  } catch {
    // Host empty / unparseable
  }

  return undefined;
}

/**
 * Origin / Referer can name a third party: GitHub's OAuth redirect lands on
 * `/api/__clerk/v1/oauth_callback` with `Referer: https://github.com/`.
 * Advertising that host in Clerk-Proxy-Url makes Clerk answer host_invalid.
 * Only trust a browser-supplied host that is ours or is the request's own host.
 */
function trustedBrowserHost(
  host: string | undefined,
  req: { headers: IncomingHttpHeaders },
): string | undefined {
  if (!host) return undefined;
  const normalized = normalizeHostname(host);
  if (
    KNOWN_PUBLIC_HOSTS.has(normalized) ||
    isAnimaProductionHost(normalized) ||
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "127.0.0.1"
  ) {
    return host;
  }
  const own = [
    headerValue(req.headers.host),
    headerValue(req.headers["x-forwarded-host"]),
    headerValue(req.headers["x-anima-public-host"]),
  ].map((h) => normalizeHostname(h));
  return own.includes(normalized) ? host : undefined;
}

export function getClerkProxyHost(req: {
  headers: IncomingHttpHeaders;
}): string | undefined {
  const originHost = trustedBrowserHost(
    hostFromUrl(
      typeof req.headers.origin === "string" ? req.headers.origin : undefined,
    ),
    req,
  );
  const refererHost = trustedBrowserHost(
    hostFromUrl(
      typeof req.headers.referer === "string" ? req.headers.referer : undefined,
    ),
    req,
  );

  const forwarded = headerValue(req.headers["x-forwarded-host"]);
  if (forwarded && !isBackendProxyHost(normalizeHostname(forwarded))) {
    return forwarded;
  }
  const publicHost = headerValue(req.headers["x-anima-public-host"]);
  if (
    forwarded &&
    !originHost &&
    !refererHost &&
    !(publicHost && KNOWN_PUBLIC_HOSTS.has(normalizeHostname(publicHost)))
  ) {
    return forwarded;
  }

  if (publicHost) {
    const normalized = normalizeHostname(publicHost);
    if (KNOWN_PUBLIC_HOSTS.has(normalized)) {
      return publicHost;
    }
    if (
      normalized === normalizeHostname(originHost) ||
      normalized === normalizeHostname(refererHost)
    ) {
      return publicHost;
    }
  }

  if (originHost) return originHost;
  if (refererHost) return refererHost;
  if (forwarded) return forwarded;

  const hostHeader = headerValue(req.headers.host);
  if (hostHeader && !isBackendProxyHost(normalizeHostname(hostHeader))) {
    return hostHeader;
  }

  return hostHeader;
}

export function getClerkAuthHostCandidates(req: {
  headers: IncomingHttpHeaders;
}): string[] {
  const hosts = new Set<string>();
  const primary = getClerkProxyHost(req);
  if (primary) hosts.add(normalizeHostname(primary));
  for (const known of KNOWN_PUBLIC_HOSTS) hosts.add(known);
  for (const h of [...hosts]) {
    if (h.startsWith("www.")) hosts.add(h.slice(4));
    else if (h.includes(".") && !isLocalDevHost(h)) hosts.add(`www.${h}`);
  }
  return [...hosts].filter(Boolean);
}
