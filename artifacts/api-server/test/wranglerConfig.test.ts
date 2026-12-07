import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { interpretClerkCnameGatewayProbe } from "../../../scripts/src/verify-clerk-cname-gateway";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

function parseJsonc(source: string): Record<string, unknown> {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(withoutComments) as Record<string, unknown>;
}

describe("Cloudflare wrangler config", () => {
  const config = parseJsonc(
    readFileSync(path.join(repoRoot, "wrangler.jsonc"), "utf8"),
  );
  const workerSource = readFileSync(
    path.join(repoRoot, "artifacts/api-server/src/worker.ts"),
    "utf8",
  );
  const assets = config.assets as Record<string, unknown>;

  it("uses worker.ts as the fetch entry for anima-protocol-worker", () => {
    expect(config.name).toBe("anima-protocol-worker");
    expect(config.main).toBe("artifacts/api-server/src/worker.ts");
    expect(config.compatibility_flags).toEqual(
      expect.arrayContaining([
        "nodejs_compat",
        "nodejs_compat_populate_process_env",
      ]),
    );
  });

  it("enables Workers Logs so Observability ingests invocation events", () => {
    expect(config.observability).toEqual({
      enabled: true,
      logs: {
        invocation_logs: true,
        head_sampling_rate: 1,
      },
      traces: { enabled: false },
    });
    const source = readFileSync(path.join(repoRoot, "wrangler.jsonc"), "utf8");
    expect(source).toMatch(/Workers Logs/);
    expect(source).toMatch(/API HTML\/5xx/);
  });

  it("serves the SPA from the root pnpm build output with an ASSETS binding", () => {
    expect(assets.directory).toBe("./dist");
    expect(assets.binding).toBe("ASSETS");
    expect(assets.not_found_handling).toBe("single-page-application");
  });

  it("runs the Worker first for /api so Express handles healthz, store, and Clerk", () => {
    expect(assets.run_worker_first).toEqual(
      expect.arrayContaining([
        "/api",
        "/api/*",
        "/assets",
        "/assets/*",
        "/v1",
        "/v1/*",
      ]),
    );
    expect(workerSource).toContain("isWorkerApiPath");
    expect(workerSource).toContain("fetchApiThroughExpress");
    expect(workerSource).toContain("expressHandler");
    expect(workerSource).toContain("apexRedirectForWww");
    expect(workerSource).toContain("fetchAssetsRejectingSpaHtml");
    expect(workerSource).toContain("httpServerHandler");
    expect(workerSource).toContain("app.listen(WORKER_API_PORT)");
    expect(workerSource).toContain("httpServerHandler({ port: WORKER_API_PORT })");
    expect(workerSource).toContain("applyCloudflareRequestEnv(env)");
    expect(workerSource).toContain("cloudflare:workers");
    expect(workerSource).toContain("cloudflareEnvBootstrap");
  });

  it("runs the Worker first for /assets so missing hashed JS is not HTML-fallback", () => {
    expect(assets.not_found_handling).toBe("single-page-application");
    expect(assets.html_handling).toBeUndefined();
    expect(assets.run_worker_first).toEqual(
      expect.arrayContaining(["/assets", "/assets/*"]),
    );
    expect(workerSource).toContain("fetchAssetsRejectingSpaHtml");
    expect(readFileSync(path.join(repoRoot, "package.json"), "utf8")).toContain(
      "assertSpaAssets.js dist",
    );
  });

  it("excludes Netlify _redirects from Cloudflare asset uploads", () => {
    const assetsIgnore = readFileSync(
      path.join(repoRoot, "artifacts/anima-protocol/public/.assetsignore"),
      "utf8",
    );
    expect(assetsIgnore).toMatch(/_redirects/);
    expect(readFileSync(path.join(repoRoot, "package.json"), "utf8")).toContain(
      "rm -f dist/_redirects",
    );
    const headers = readFileSync(
      path.join(repoRoot, "artifacts/anima-protocol/public/_headers"),
      "utf8",
    );
    expect(headers).toContain("/assets/*");
    expect(headers).toContain("max-age=31536000, immutable");
    expect(assetsIgnore).not.toMatch(/^_headers$/m);
  });

  it("persists Secrets Store bindings only for store entries that already exist", () => {
    const bindings = config.secrets_store_secrets as Array<
      Record<string, unknown>
    >;
    expect(Array.isArray(bindings)).toBe(true);
    // Clerk/DB/OpenRouter already exist. Local LLM names must exist in
    // store a31e40473ef34db896b5bc1e6c1c4b86 BEFORE this binding list
    // is deployed — a missing secret_name fails wrangler deploy.
    const declaredNames = [
      "CLERK_SECRET_KEY",
      "CLERK_PUBLISHABLE_KEY",
      "DATABASE_URL",
      "OPENROUTER_API_KEY",
      "ANIMA_LOCAL_LLM_BASE_URL",
      "ANIMA_LOCAL_LLM_API_KEY",
    ];
    expect(bindings.map((row) => row.binding).sort()).toEqual(
      [...declaredNames].sort(),
    );
    for (const name of declaredNames) {
      const row = bindings.find((entry) => entry.binding === name);
      expect(row).toEqual({
        binding: name,
        store_id: "a31e40473ef34db896b5bc1e6c1c4b86",
        secret_name: name,
      });
    }
    const bound = new Set(bindings.map((row) => row.binding));
    expect(bound.has("ANIMA_LOCAL_LLM_BASE_URL")).toBe(true);
    expect(bound.has("ANIMA_LOCAL_LLM_API_KEY")).toBe(true);
    expect(bound.has("ANIMA_LOCAL_LLM_BACKEND")).toBe(false);
    expect(bound.has("MINIMAX_API_KEY")).toBe(false);
    expect(bound.has("ANIMA_MINIMAX_API_KEY")).toBe(false);
    expect(bound.has("OPENROUTER_API_KEY")).toBe(true);
    const source = readFileSync(
      path.join(repoRoot, "wrangler.jsonc"),
      "utf8",
    );
    expect(source).toMatch(
      /A binding for a missing secret_name fails/,
    );
    expect(source).toMatch(/ORDERED RUNBOOK/);
    expect(source).toMatch(/ANIMA_LOCAL_LLM_BASE_URL/);
    expect(source).toMatch(/ANIMA_LOCAL_LLM_API_KEY/);
    expect(source).toMatch(/ANIMA_LOCAL_LLM_BACKEND stays in vars only/);
    expect(source).toMatch(/OPENROUTER_API_KEY/);
    expect(source).toMatch(/MINIMAX_API_KEY stays a classic Worker secret/);
    expect(source).toMatch(/"ANIMA_LLM_PROVIDER": "custom"/);
    expect(source).not.toMatch(/"ANIMA_LLM_PROVIDER": "minimax"/);
    expect(source).toMatch(/"ANIMA_OPENROUTER_FALLBACK": "true"/);
    expect(source).toMatch(/Temporary until Workers Paid \/ quota recovers/);
  });

  it("does not reuse a vars name as a Secrets Store binding", () => {
    const vars = (config.vars ?? {}) as Record<string, unknown>;
    const bindings = (config.secrets_store_secrets ?? []) as Array<
      Record<string, unknown>
    >;
    const varNames = new Set(Object.keys(vars));
    const collisions = bindings
      .map((row) => String(row.binding ?? ""))
      .filter((name) => name && varNames.has(name));
    expect(collisions).toEqual([]);
  });

  it("does not embed secrets in the committed Worker config", () => {
    const vars = (config.vars ?? {}) as Record<string, unknown>;
    expect(vars.NODE_ENV).toBe("production");
    expect(vars.ANIMA_RUNTIME).toBe("worker");
    expect(vars.ANIMA_LOCAL_LLM_BACKEND).toBe("ollama");
    expect(vars.ANIMA_OLLAMA_MODEL_STANDARD).toBe("anima-chat");
    expect(vars.ANIMA_LLM_PROVIDER).toBe("custom");
    // Chat brain lives in the Worker (Workers AI), not on Fly.io / a droplet.
    expect(vars.ANIMA_CHAT_BRAIN).toBe("cloudflare");
    expect(vars.ANIMA_OPENROUTER_FREE).toBe("true");
    expect(vars.ANIMA_OPENROUTER_FALLBACK).toBe("true");
    // Non-secret feature flag: turns on Day Rhythm (/api/senses, /api/calendar).
    expect(vars.ANIMA_KERNEL_SENSES).toBe("1");
    // Non-secret feature flag: the Workers AI anatomy check on character
    // photos (#780). Model and timeout stay on their code defaults.
    expect(vars.ANIMA_PHOTO_ANATOMY_CHECK).toBe("on");
    // Public tunnel URL stays out of committed vars. Bind it only via
    // Secrets Store (see wrangler.jsonc runbook).
    expect(vars).not.toHaveProperty("ANIMA_LOCAL_LLM_BASE_URL");
    expect(vars).not.toHaveProperty("ANIMA_LOCAL_LLM_API_KEY");
    expect(vars).not.toHaveProperty("OPENROUTER_API_KEY");
    expect(vars).not.toHaveProperty("MINIMAX_API_KEY");
    expect(Object.keys(vars).sort()).toEqual(
      [
        "ANIMA_ADMIN_USER_IDS",
        "ANIMA_CHAT_BRAIN",
        "ANIMA_KERNEL_SENSES",
        "ANIMA_LLM_PROVIDER",
        "ANIMA_LOCAL_LLM_BACKEND",
        "ANIMA_OLLAMA_MODEL_STANDARD",
        "ANIMA_OPENROUTER_FALLBACK",
        "ANIMA_OPENROUTER_FREE",
        "ANIMA_PHOTO_ANATOMY_CHECK",
        "ANIMA_RUNTIME",
        "NODE_ENV",
      ].sort(),
    );
    const serialized = JSON.stringify(config);
    expect(serialized).not.toMatch(/sk_live_|sk_test_|pk_live_|pk_test_/);
    expect(serialized).not.toMatch(/postgres(?:ql)?:\/\//i);
    expect(serialized).not.toMatch(/connectionString/i);
    // Hyperdrive id only — never the origin connection string or a password.
    const hyperdrive = config.hyperdrive as Array<Record<string, unknown>>;
    expect(Array.isArray(hyperdrive)).toBe(true);
    expect(hyperdrive.length).toBeGreaterThan(0);
    for (const row of hyperdrive) {
      expect(Object.keys(row).sort()).toEqual(["binding", "id"]);
      expect(row.binding).toBe("HYPERDRIVE");
      expect(String(row.id)).toMatch(
        /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i,
      );
      expect(row).not.toHaveProperty("connectionString");
      expect(row).not.toHaveProperty("localConnectionString");
    }
    const bindings = (config.secrets_store_secrets ?? []) as Array<
      Record<string, unknown>
    >;
    for (const row of bindings) {
      expect(row).not.toHaveProperty("value");
      expect(row).not.toHaveProperty("secret");
      expect(Object.keys(row).sort()).toEqual([
        "binding",
        "secret_name",
        "store_id",
      ]);
      for (const field of Object.values(row)) {
        expect(String(field)).not.toMatch(/sk_live_|sk_test_|pk_live_|pk_test_/);
        expect(String(field)).not.toMatch(/postgres(?:ql)?:\/\//i);
      }
    }
  });

  it("does not assume a wrangler www route until the zone rule keeps ${1}", () => {
    const routes = (config.routes ?? []) as Array<Record<string, unknown>>;
    expect(routes.map((row) => row.pattern)).toEqual([
      "anima-protocol.com",
      "clerk.anima-protocol.com",
    ]);
    expect(routes).toHaveLength(2);
    expect(routes.every((row) => row.custom_domain === true)).toBe(true);
    expect(routes.every((row) => row.zone_name === undefined)).toBe(true);
    expect(JSON.stringify(routes)).not.toMatch(/www\.anima-protocol\.com/);
    const wrangler = readFileSync(
      path.join(repoRoot, "wrangler.jsonc"),
      "utf8",
    );
    expect(wrangler).toMatch(/scripts\/cloudflare\/www-redirect\.md/);
    expect(wrangler).toMatch(/Redirect www to root/);
    expect(wrangler).toMatch(/Do not add www\.anima-protocol\.com routes/);
    expect(wrangler).toMatch(/Apex \+ clerk MUST both stay/);
    expect(wrangler).toMatch(/custom_domain/);
    expect(wrangler).toMatch(/clerk-cname-gateway\.md/);
    expect(workerSource).toContain("handleClerkCnameGateway");
    expect(workerSource).toContain("isClerkCnameRequestHost");
    expect(workerSource).toContain("applyCloudflareRequestEnv");
    const frontendFetch = readFileSync(
      path.join(repoRoot, "artifacts/api-server/src/lib/clerkFrontendFetch.ts"),
      "utf8",
    );
    expect(frontendFetch).toContain("clerkCnameUpstreamUrl");
    expect(frontendFetch).toContain("https://frontend-api.clerk.dev");
    expect(frontendFetch).not.toMatch(
      /cf:\s*\{[^}]*resolveOverride/,
    );
    const cnameNotes = readFileSync(
      path.join(repoRoot, "scripts/cloudflare/clerk-cname-gateway.md"),
      "utf8",
    );
    expect(cnameNotes).toContain("frontend-api.clerk.services");
    expect(cnameNotes).toContain("frontend-api.clerk.dev");
    expect(cnameNotes).toContain("522");
    expect(cnameNotes).toContain("custom_domain");
    expect(cnameNotes).toContain("verify:clerk-cname-gateway");
    expect(cnameNotes).toContain("run_worker_first");
    expect(workerSource).toContain("applyCloudflareRequestEnv(env)");
    expect(assets.run_worker_first).toEqual(
      expect.arrayContaining(["/v1", "/v1/*"]),
    );
    const notes = readFileSync(
      path.join(repoRoot, "scripts/cloudflare/www-redirect.md"),
      "utf8",
    );
    expect(notes).toMatch(/\$\{1\}/);
    expect(notes).toMatch(/Do \*\*not\*\* add a `www\.anima-protocol\.com` route/);
    expect(notes).toMatch(/Apex Custom Domain/);
    expect(notes).toMatch(/"pattern": "anima-protocol.com"/);
    expect(notes).toMatch(/Do \*\*not\*\* list only clerk/);
    expect(cnameNotes).toMatch(/Do \*\*not\*\* list only clerk/);
  });

  it("detects a grey-cloud Clerk CNAME as an unsuccessful gateway cutover", () => {
    const environmentOk = {
      status: 200,
      location: null,
      bodySnippet: '{"auth_config":{},"display_config":{}}',
    };
    const oauthGatewayOk = {
      status: 303,
      location:
        "https://anima-protocol.com/sign-in?clerk_error=authorization_invalid",
      bodySnippet: "",
    };
    expect(
      interpretClerkCnameGatewayProbe({
        oauthCallback: {
          status: 301,
          location: "/v1/oauth_callback?err_code=authorization_invalid#",
          bodySnippet: "",
        },
        environment: environmentOk,
        cnameTarget: "frontend-api.clerk.services.",
      }).ok,
    ).toBe(false);
    expect(
      interpretClerkCnameGatewayProbe({
        oauthCallback: oauthGatewayOk,
        environment: environmentOk,
        cnameTarget: null,
      }),
    ).toEqual({
      ok: true,
      reason:
        "gateway 303 to apex /sign-in?clerk_error= and environment 200 Clerk JSON",
    });
    expect(
      interpretClerkCnameGatewayProbe({
        oauthCallback: {
          status: 303,
          location:
            "https://evil.example/sign-in?clerk_error=authorization_invalid",
          bodySnippet: "",
        },
        environment: environmentOk,
        cnameTarget: null,
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("Unexpected oauth_callback 303"),
    });
    expect(
      interpretClerkCnameGatewayProbe({
        oauthCallback: {
          status: 303,
          location: "/sign-in?clerk_error=authorization_invalid",
          bodySnippet: "",
        },
        environment: environmentOk,
        cnameTarget: null,
      }).ok,
    ).toBe(false);
    expect(
      interpretClerkCnameGatewayProbe({
        oauthCallback: oauthGatewayOk,
        environment: {
          status: 502,
          location: null,
          bodySnippet: "error code: 502",
        },
        cnameTarget: null,
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("GET /v1/environment returned 502"),
    });
    expect(
      interpretClerkCnameGatewayProbe({
        oauthCallback: oauthGatewayOk,
        environment: {
          status: 200,
          location: null,
          bodySnippet: "<!DOCTYPE html><html><title>Anima Protocol</title>",
        },
        cnameTarget: null,
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("not Clerk environment JSON"),
    });
  });

  it("pins wrangler so production GET /deployments cannot abort clerk-js deploys", () => {
    const pkg = JSON.parse(
      readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    ) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.devDependencies?.wrangler).toBe("4.141.0");
    expect(pkg.scripts?.postinstall).toContain(
      "install-wrangler-deploy-guard.mjs",
    );
    expect(pkg.scripts?.["deploy:cloudflare"]).toContain(
      "workers-builds-deploy.mjs",
    );
    expect(pkg.scripts?.["deploy:cloudflare"]).toContain(
      "--compatibility-date=2026-08-14",
    );
    const workspace = readFileSync(
      path.join(repoRoot, "pnpm-workspace.yaml"),
      "utf8",
    );
    expect(workspace).toMatch(/^ {2}- wrangler$/m);
    expect(workspace).toMatch(/^ {2}- miniflare$/m);
    expect(workspace).toMatch(/^ {2}- '@cloudflare\/\*'$/m);
    expect(workspace).toMatch(/workerd:\s*true/);
    const notes = readFileSync(
      path.join(repoRoot, "scripts/cloudflare/workers-builds-deploy.md"),
      "utf8",
    );
    expect(notes).toContain("wrangler versions upload");
    expect(notes).toContain(
      "/workers/scripts/anima-protocol/deployments",
    );
    expect(notes).toContain("d2ee859e-8544-4d56-9598-f70cba9e7448");
    expect(notes).toContain("jsonc-parser");
    expect(notes).toContain("Did main #401");
    expect(notes).toContain("/workers/subdomain");
    expect(notes).toContain("28346896-021c-4567-be4a-8e17d9684b40");
    expect(notes).toContain("7a7d1ec0-95fe-42b5-8ad4-81f4beb5b4da");
    expect(notes).toContain("83c54401-61b2-4070-ab5a-38982e3d6eb8");
    expect(notes).not.toMatch(/sk_live_|sk_test_/);
    const wrangler = readFileSync(
      path.join(repoRoot, "wrangler.jsonc"),
      "utf8",
    );
    expect(wrangler).toContain("scripts/cloudflare/workers-builds-deploy.md");
  });

  it("documents GitHub OAuth App callback and clerk-js 200 via the proxy", () => {
    const notes = readFileSync(
      path.join(repoRoot, "scripts/cloudflare/clerk-oauth.md"),
      "utf8",
    );
    expect(notes).toContain(
      "https://clerk.anima-protocol.com/v1/oauth_callback",
    );
    expect(notes).toContain("https://anima-protocol.com/sign-in/sso-callback");
    expect(notes).toContain(
      "/api/__clerk/npm/@clerk/clerk-js@6/dist/clerk.browser.js",
    );
    expect(notes).toContain("custom_domain");
    expect(notes).toContain("clerk-cname-gateway.md");
    expect(notes).not.toMatch(/sk_live_[A-Za-z0-9]{8,}|sk_test_[A-Za-z0-9]{8,}/);
    expect(notes).not.toMatch(/postgres(?:ql)?:\/\//i);
  });

  it("binds Workers AI through AI Gateway deepseek-gateway", () => {
    expect(config.ai).toEqual({
      binding: "AI",
      gateway: { id: "deepseek-gateway" },
    });
    expect(workerSource).toContain("setAiBinding(env.AI)");
    expect(workerSource).not.toMatch(/console\.log\(["']AI BINDING/);
    const source = readFileSync(path.join(repoRoot, "wrangler.jsonc"), "utf8");
    expect(source).toMatch(/self-hosted Anima LLM \(anima-chat\)/);
    expect(source).toMatch(/Workers AI \(Llama 3\.3 70B\) is only/);
    expect(source).toMatch(/deepseek-gateway/);
  });

  it("binds Hyperdrive anima-postgres as HYPERDRIVE", () => {
    expect(config.hyperdrive).toEqual([
      {
        binding: "HYPERDRIVE",
        id: "bae77549623a4320b10211ca499fdb93",
      },
    ]);
  });

  it("documents the Hyperdrive binding without embedding a connection string", () => {
    const source = readFileSync(path.join(repoRoot, "wrangler.jsonc"), "utf8");
    expect(source).toMatch(/"binding": "HYPERDRIVE"/);
    expect(source).toMatch(/"id": "bae77549623a4320b10211ca499fdb93"/);
    expect(source).toMatch(/scripts\/cloudflare\/hyperdrive\.md/);
    expect(source).toMatch(/secrets_store_secrets/);
    expect(source).toMatch(/Keep the Secrets Store DATABASE_URL/);
    expect(source).not.toMatch(/postgres(?:ql)?:\/\/[^\s"]+/i);
  });
});
