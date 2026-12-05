import { describe, expect, it } from "vitest";
import { collapseClerkProxyPathname } from "../src/middlewares/clerkProxyHosts";
import { resolveClerkUpstreamPath } from "../src/middlewares/clerkProxyFetch";

describe("Clerk proxy URL saved with a trailing slash", () => {
  it("collapses /api/__clerk//v1/oauth_callback", () => {
    expect(collapseClerkProxyPathname("/api/__clerk//v1/oauth_callback")).toBe(
      "/api/__clerk/v1/oauth_callback",
    );
    expect(collapseClerkProxyPathname("/api/__clerk///v1/client")).toBe(
      "/api/__clerk/v1/client",
    );
  });

  it("leaves normal paths alone", () => {
    expect(collapseClerkProxyPathname("/api/__clerk/v1/oauth_callback")).toBeNull();
    expect(collapseClerkProxyPathname("/api/health")).toBeNull();
  });

  it("sends /v1/oauth_callback upstream for a double-slash request", () => {
    const req = {
      url: "//v1/oauth_callback?code=x&state=y",
      originalUrl: "/api/__clerk//v1/oauth_callback?code=x&state=y",
      headers: {},
    } as unknown as Parameters<typeof resolveClerkUpstreamPath>[0];
    expect(resolveClerkUpstreamPath(req)).toBe("/v1/oauth_callback?code=x&state=y");
  });
});

import { getClerkProxyHost } from "../src/middlewares/clerkProxyHosts";
import { buildClerkProxyHeaderValues } from "../src/middlewares/clerkProxyFetch";

describe("GitHub OAuth callback Referer", () => {
  const githubCallback = {
    headers: {
      host: "anima-protocol.com",
      referer: "https://github.com/",
    },
  };

  it("never advertises github.com as the Clerk proxy host", () => {
    expect(getClerkProxyHost(githubCallback)).toBe("anima-protocol.com");
    expect(buildClerkProxyHeaderValues(githubCallback, "sk_test_x").proxyUrl).toBe(
      "https://anima-protocol.com/api/__clerk/",
    );
  });

  it("ignores a third-party Origin too", () => {
    expect(
      getClerkProxyHost({
        headers: { host: "anima-protocol.com", origin: "https://accounts.google.com" },
      }),
    ).toBe("anima-protocol.com");
  });

  it("still trusts a preview Origin that matches the request host", () => {
    expect(
      getClerkProxyHost({
        headers: { host: "preview.vercel.app", origin: "https://preview.vercel.app" },
      }),
    ).toBe("preview.vercel.app");
  });
});

describe("trusted browser hosts (review follow-ups)", () => {
  it("does not trust a 127.0.0.1.* lookalike Referer", () => {
    expect(
      getClerkProxyHost({
        headers: {
          host: "anima-protocol.com",
          referer: "https://127.0.0.1.attacker.example/",
        },
      }),
    ).toBe("anima-protocol.com");
  });

  it("prefers the known public host over a Replit backend host after a GitHub Referer", () => {
    expect(
      getClerkProxyHost({
        headers: {
          "x-forwarded-host": "anima-protocol.replit.app",
          "x-anima-public-host": "anima-protocol.com",
          referer: "https://github.com/",
        },
      }),
    ).toBe("anima-protocol.com");
  });
});
