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
