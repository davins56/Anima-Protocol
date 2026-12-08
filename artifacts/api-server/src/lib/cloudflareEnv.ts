/**
 * Cloudflare Workers expose secrets on the `env` binding. That object is a
 * special proxy: `Object.entries(env)` often only lists wrangler `vars`
 * (here: NODE_ENV) and skips dashboard/secrets-store bindings.
 *
 * Reading `env.CLERK_SECRET_KEY` by name still works. If we only copy
 * enumerable keys, Clerk and Postgres stay unset and every /api/store call
 * returns "API is misconfigured on the server."
 *
 * Two more Worker-specific pitfalls:
 * 1. `process.env` is populated lazily on first `process` access
 *    (`nodejs_compat_populate_process_env`). `app.listen()` / Express import
 *    can snapshot only wrangler `vars` before dashboard secrets are visible.
 *    Assignments in `fetch()` may then be overwritten by `cloudflare:node`'s
 *    httpServerHandler, or not stick on the isolate's process.env object.
 * 2. Clerk proxy used to close over `CLERK_SECRET_KEY` at module load, so a
 *    binding-only deploy reused an isolate whose secretKey was permanently "".
 *
 * Prefer request-time / importable-env reads over startup closures.
 */

import type { RequestHandler } from "express";

export const DATABASE_URL_ENV_NAMES = [
  "DATABASE_URL",
  "POSTGRES_URL",
  "PRISMA_DATABASE_URL",
] as const;

/**
 * Bindings the Express app reads from process.env. Keep this list in sync with
 * `scripts/cloudflare/production-secret-names.txt` plus runtime aliases the
 * API actually uses (local LLM URL, OpenRouter key spellings, Clerk JWT).
 */
export const CLOUDFLARE_RUNTIME_ENV_NAMES = [
  "ADULT_MODE_ENABLED",
  "AI_GATEWAY_API_KEY",
  "AINMA_OPENROUTER_API_KEY",
  "ANIMA_LLM_PROVIDER",
  "ANIMA_CHAT_BRAIN",
  "ANIMA_CHAT_MIND",
  // Cross-platform cloud inference settings (health diagnostics + request routing).
  "ANIMA_CLOUD_CLIENT_MODE",
  "ANIMA_CLOUD_API_KEY",
  "ANIMA_CLOUD_PROVIDER",
  "ANIMA_CLOUD_MODEL",
  "ANIMA_CLOUD_BASE_URL",
  "ANIMA_CLOUD_NAME",
  "ANIMA_MIND_CONTEXT_TOKENS",
  "ANIMA_MIND_HISTORY_EXCHANGES",
  "ANIMA_MIND_PROMPT_TOKENS",
  "ANIMA_MIND_TEMPERATURE",
  "ANIMA_WORKERS_AI_MODEL",
  "ANIMA_WORKERS_AI_LORA",
  "ANIMA_WORKERS_AI_BACKGROUND",
  "ANIMA_WORKERS_AI_BACKGROUND_MODEL",
  // Companion photos in chat (docs/companion-photos.md).
  "ANIMA_COMPANION_PHOTOS",
  "ANIMA_COMPANION_PHOTO_MODEL",
  "ANIMA_COMPANION_PHOTO_FALLBACK_MODEL",
  "ANIMA_COMPANION_PHOTO_DAILY_LIMIT",
  "ANIMA_COMPANION_PHOTO_HOURLY_LIMIT",
  "ANIMA_COMPANION_PHOTO_TIMEOUT_MS",
  "ANIMA_COMPANION_PHOTO_REFERENCE",
  "ANIMA_COMPANION_PHOTO_SIZE_SQUARE",
  "ANIMA_COMPANION_PHOTO_SIZE_PORTRAIT",
  "ANIMA_COMPANION_PHOTO_SIZE_LANDSCAPE",
  "ANIMA_COMPANION_PHOTO_SPONTANEOUS",
  "ANIMA_COMPANION_PHOTO_SPONTANEOUS_EXCHANGES",
  "ANIMA_COMPANION_PHOTO_SPONTANEOUS_COOLDOWN_MIN",
  "ANIMA_PHOTO_ANATOMY_CHECK",
  "ANIMA_CHAT_VISION",
  "ANIMA_CHAT_VISION_MODEL",
  "ANIMA_PHOTO_ANATOMY_CHECK_MODEL",
  "ANIMA_PHOTO_ANATOMY_RETRIES",
  "ANIMA_PHOTO_ANATOMY_CHECK_TIMEOUT_MS",
  "ANIMA_RUNTIME",
  // Server-side admin allowlist and CORS (security audit 2026-11-14 L1/L3).
  "ANIMA_ADMIN_USER_IDS",
  "ANIMA_ADMIN_EMAILS",
  "ANIMA_CORS_ALLOWED_ORIGINS",
  "ANIMA_CORS_ALLOW_LOOPBACK",
  "ANIMA_LOCAL_LLM_API_KEY",
  "ANIMA_LOCAL_LLM_BACKEND",
  "ANIMA_LOCAL_LLM_BASE_URL",
  "ANIMA_LOCAL_LLM_FALLBACK",
  "ANIMA_MINIMAX_API_KEY",
  "ANIMA_MINIMAX_BASE_URL",
  "ANIMA_MINIMAX_MODEL",
  "ANIMA_DEEPSHI_API_KEY",
  "ANIMA_DEEPSHI_BASE_URL",
  "ANIMA_DEEPSHI_MODEL",
  "ANIMA_OLLAMA_MODEL_HEAVY",
  "ANIMA_OLLAMA_MODEL_LIGHT",
  "ANIMA_OLLAMA_MODEL_STANDARD",
  "ANIMA_OPENROUTER_API_KEY",
  "ANIMA_OPENROUTER_FALLBACK",
  "ANIMA_OPENROUTER_FREE",
  "ANIMA_ADULT_MODEL",
  "ANIMA_ADULT_MODEL_FALLBACKS",
  "ANIMA_ADULT_LOCAL_MODEL",
  "ANIMA_OLLAMA_MODEL_ADULT",
  "ANIMA_CODESPACE_TERMINAL",
  "ANIMA_MEMORY_CORE",
  "ANIMA_MEMORY_EMBED_MODEL",
  "ANIMA_MEMORY_EMBED_PROVIDER",
  "ANIMA_LEAN_GROUP_PROMPT",
  "ANIMA_ACT_TAGS",
  "ANIMA_TURN_END_MODEL",
  "ANIMA_DREAM_LAYER",
  "ANIMA_DREAM_INACTIVITY_MINUTES",
  "ANIMA_DREAM_LOOKBACK_HOURS",
  "ANIMA_DREAM_MIN_EVENTS",
  "ANIMA_DREAM_COOLDOWN_HOURS",
  "ANIMA_DREAM_MAX_PER_RUN",
  "ANIMA_DREAM_CLUSTER_THRESHOLD",
  "ANIMA_DREAM_OPENER_GAP_HOURS",
  "ANIMA_DREAM_OPENER_CHANCE",
  "ANIMA_RECALL_HALF_LIFE_DAYS",
  "ANIMA_RECALL_W_SIMILARITY",
  "ANIMA_RECALL_W_RECENCY",
  "ANIMA_RECALL_W_EMOTION",
  "ANIMA_SEARCH_PROVIDER",
  "ANIMA_SEARCH_DAILY_LIMIT",
  "ANIMA_SEARCH_MAX_RESULTS",
  "BRAVE_SEARCH_API_KEY",
  "SERPER_API_KEY",
  "TAVILY_API_KEY",
  "ANIMA_AGE_PROVIDER",
  // Stripe Checkout (test mode only; see docs/stripe-checkout.md).
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_PRICE_PHOTO_CREDITS",
  "STRIPE_PRICE_VOICE_MINUTES",
  "STRIPE_PRICE_DEEP_MODE",
  "STRIPE_PHOTO_CREDITS_PER_PACK",
  "STRIPE_VOICE_MINUTES_PER_PACK",
  "STRIPE_DEEP_MODE_DAYS",
  "BILLING_APP_ORIGIN",
  // Metering + durable per-user limits (security audit 2026-11-14 H1;
  // lib/billing/meter.ts, lib/usage/userRateLimit.ts).
  "ANIMA_METERING",
  "ANIMA_METERING_EXEMPT_USER_IDS",
  "ANIMA_FREE_PHOTOS_PER_DAY",
  "ANIMA_FREE_VOICE_UNITS_PER_DAY",
  "ANIMA_VOICE_SESSION_UNITS",
  "ANIMA_RL_CHAT_PROXY_PER_MIN",
  "ANIMA_RL_CHAT_PROXY_PER_DAY",
  "ANIMA_RL_INVOKE_PER_MIN",
  "ANIMA_RL_INVOKE_PER_DAY",
  "ANIMA_RL_PHOTO_PER_MIN",
  "ANIMA_RL_PHOTO_PER_DAY",
  "ANIMA_RL_VOICE_PER_MIN",
  "ANIMA_RL_VOICE_PER_DAY",
  // Public app origin for background jobs (Anima media photo signing).
  "ANIMA_APP_ORIGIN",
  // Calendar awareness (Settings > Day Rhythm): busy/free only. See
  // docs/calendar-awareness.md. Secrets, not wrangler.jsonc vars.
  "ANIMA_CALENDAR_TOKEN_KEY",
  "ANIMA_CALENDAR_REDIRECT_ORIGIN",
  "GOOGLE_CALENDAR_CLIENT_ID",
  "GOOGLE_CALENDAR_CLIENT_SECRET",
  "MICROSOFT_CALENDAR_CLIENT_ID",
  "MICROSOFT_CALENDAR_CLIENT_SECRET",
  "MICROSOFT_CALENDAR_TENANT",
  // Forward Kernel roadmap kill switches. Unset is off. See kernelFeatures.ts.
  // Classic Worker secrets (`wrangler secret put`), not wrangler.jsonc vars.
  "ANIMA_KERNEL_AGENCY",
  "ANIMA_KERNEL_DRIVE",
  "ANIMA_KERNEL_MEDIA",
  "ANIMA_KERNEL_MEMORY_CONSOLIDATION",
  "ANIMA_KERNEL_ORCHESTRATOR",
  "ANIMA_KERNEL_REFLECTION",
  "ANIMA_KERNEL_RELATIONSHIP_MODEL",
  "ANIMA_KERNEL_SELF_MODEL",
  "ANIMA_KERNEL_SENSES",
  // Shadow Lattice prototype: unset is off; legacy names are temporary aliases.
  "ANIMA_AETHERIAL_NET",
  "ANIMA_AETHERIAL_NET_USER_IDS",
  "ANIMA_DEEPNET",
  "ANIMA_DEEPNET_USER_IDS",
  // Companion tools (/api/tools). Unset ANIMA_TOOLS is off; ANIMA_TOOLS_KILL is the global kill switch.
  "ANIMA_TOOLS",
  "ANIMA_TOOLS_KILL",
  // Situational scenes, #763. Unset is off (scene routes answer 409).
  "ANIMA_SITUATIONAL_SCENES",
  "API_KEY",
  "CLERK_JWT_KEY",
  "CLERK_PUBLISHABLE_KEY",
  "CLERK_SECRET_KEY",
  "CRON_SECRET",
  "ADMIN_MIGRATION_SECRET",
  "DATABASE_URL",
  "DEFAULT_OBJECT_STORAGE_BUCKET_ID",
  "DEEPSEEK_PUBLISHABLE_KEY",
  "DEEPSHI_API_KEY",
  // Photo generator (fal.ai) — see supabase/migrations/*_photo_generator.sql.
  "ELEVENLABS_API_KEY",
  "ELEVENLABS_VOICE_ID",
  "FAL_KEY",
  "FAL_KONTEXT_MODEL",
  "FAL_LORA_MODEL",
  "FAL_LORA_TRAINING_MODEL",
  "FAL_PULID_MODEL",
  "FAL_PULID_TRUE_CFG",
  "FIRECRAWL_DEV",
  "FIREWORKS_AI_KEY",
  "GEMINI_API_KEY",
  // Optional: start the own-model trainer right after a lesson instead of
  // waiting for its 15-minute schedule — see docs/own-model.md.
  "GITHUB_TRAINER_REF",
  "GITHUB_TRAINER_REPO",
  "GITHUB_TRAINER_TOKEN",
  "GROQ_API_KEY",
  "KIMI_API_KEY",
  "LEONARDO_AI_API",
  "MINIMAX_API_KEY",
  "NSFW_INTENSITY",
  "OLLAMA_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "OPEN_ROUTER_API_KEY",
  "PERMISSIVE_API_BASE",
  "PERMISSIVE_API_KEY",
  "POSTGRES_URL",
  "PRISMA_DATABASE_URL",
  "PRIVATE_OBJECT_DIR",
  "PUBLIC_OBJECT_SEARCH_PATHS",
  "SESSION_SECRET",
  // Steward identity by Clerk user id (security audit 2026-11-14 M3). Read
  // by lib/protocolUpgrade.ts; listed so a secret-typed value is mirrored.
  "PROTOCOL_STEWARD_USER_IDS",
  "PROTOCOL_UPGRADE_ADMIN_USER_IDS",
  "PROTOCOL_STEWARD_LABEL",
  "PROTOCOL_UPGRADE_ADMIN_EMAILS",
  "SUPABASE_ANON_KEY",
  "SUPABASE_PHOTO_BUCKET",
  "SUPABASE_MODEL_BUCKET",
  "SUPABASE_DOCUMENT_BUCKET",
  "ANIMA_DOCUMENT_MEMORY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_URL",
  "VAPID_PRIVATE_KEY",
  "VAPID_PUBLIC_KEY",
  "VAPID_SUBJECT",
  "VENICE_INFERENCE_KEY_",
  "XAI_API_KEY",
  "ANIMA_VOICE_AGENT",
  "ANIMA_VOICE_MODEL",
  "ANIMA_VOICE_SHARE_MEMORY",
  "ANIMA_VOICE_TOKEN_TTL_S",
  // Self-hosted voice on the home box (docs/voice-local.md). The URL and key
  // are Secrets Store entries; create them before adding any binding.
  "ANIMA_LOCAL_VOICE",
  "ANIMA_LOCAL_VOICE_BASE_URL",
  "ANIMA_LOCAL_VOICE_API_KEY",
  "ANIMA_LOCAL_VOICE_DEFAULT",
  "ANIMA_LOCAL_STT_MODEL",
  "ANIMA_VOICE_SLOT_WAIT_MS",
] as const;

const mirroredRuntimeEnv: Record<string, string> = {};
let importableEnv: Record<string, unknown> | undefined;
let lastRequestEnv: Record<string, unknown> | undefined;
const RUNTIME_ENV_READER = Symbol.for("anima.cloudflare.readRuntimeEnv");

export function bindImportableEnv(
  env: Record<string, unknown> | undefined,
): void {
  importableEnv = env;
  publishRuntimeEnvReader();
}

export function bindRequestEnv(env: Record<string, unknown> | undefined): void {
  lastRequestEnv = env;
  publishRuntimeEnvReader();
}

/** Test-only: drop isolate-style caches without touching the host process.env. */
export function resetCloudflareEnvBindingsForTests(): void {
  importableEnv = undefined;
  lastRequestEnv = undefined;
  for (const key of Object.keys(mirroredRuntimeEnv)) {
    delete mirroredRuntimeEnv[key];
  }
  delete (globalThis as Record<PropertyKey, unknown>)[RUNTIME_ENV_READER];
}

/**
 * Cloudflare Hyperdrive binding: `{ connectionString }` (never a secret in
 * wrangler.jsonc). Prefer this over DATABASE_URL from Workers so Postgres
 * goes through the pooler instead of Supabase direct :5432.
 *
 * `connectionString` is a lazy getter that performs isolate I/O. Reading it
 * at module load / global scope fails Worker upload with error 10021.
 * Only call this from the request path after `bindRequestEnv`.
 */
export function unwrapHyperdriveConnectionString(
  value: unknown,
): string | undefined {
  if (typeof value === "string") {
    return unwrapBindingString(value);
  }
  if (value && typeof value === "object") {
    const record = value as { connectionString?: unknown };
    return unwrapBindingString(record.connectionString);
  }
  return undefined;
}

/**
 * Worker secrets are strings. Secrets Store bindings are objects with async
 * `get()`. Some dashboard wrappers expose `{ value }`. Never log the result.
 */
export function unwrapBindingString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (value && typeof value === "object") {
    const record = value as { value?: unknown };
    if (typeof record.value === "string") {
      const trimmed = record.value.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

export async function unwrapBindingStringAsync(
  value: unknown,
): Promise<string | undefined> {
  const sync = unwrapBindingString(value);
  if (sync) return sync;
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { get?: unknown }).get === "function"
  ) {
    try {
      const got = await (value as { get: () => unknown }).get();
      return unwrapBindingString(got);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function publishRuntimeEnvReader(): void {
  (globalThis as Record<PropertyKey, unknown>)[RUNTIME_ENV_READER] =
    readRuntimeEnv;
}

function rememberMirrored(key: string, value: string): void {
  mirroredRuntimeEnv[key] = value;
}

function writeEnvValue(
  target: Record<string, string | undefined>,
  key: string,
  value: string,
): void {
  try {
    target[key] = value;
  } catch {
    // process.env on some Worker isolates rejects assignment
  }
  if (target[key] === value) return;
  try {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } catch {
    // leave the cache / importable env as the source of truth
  }
}

function applyStringBinding(
  target: Record<string, string | undefined>,
  key: string,
  value: unknown,
  remember: boolean,
): void {
  const text = unwrapBindingString(value);
  if (!text) return;
  writeEnvValue(target, key, text);
  if (remember) rememberMirrored(key, text);
}

export function resolveDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  for (const name of DATABASE_URL_ENV_NAMES) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

/**
 * Read a binding from the current isolate: process.env, the last mirrored
 * cache, the current request `env`, then `import { env } from "cloudflare:workers"`.
 */
/**
 * Non-string Worker bindings (Durable Object namespaces, Hyperdrive).
 * String secrets still go through `readRuntimeEnv`.
 */
export function readRuntimeBinding(name: string): unknown {
  const fromRequest = lastRequestEnv?.[name];
  if (fromRequest != null) return fromRequest;
  return importableEnv?.[name];
}

export function readRuntimeEnv(name: string): string | undefined {
  const fromProcess = unwrapBindingString(process.env[name]);
  if (fromProcess) return fromProcess;
  const fromMirror = mirroredRuntimeEnv[name];
  if (fromMirror) return fromMirror;
  if (lastRequestEnv) {
    const fromRequest = unwrapBindingString(lastRequestEnv[name]);
    if (fromRequest) return fromRequest;
  }
  if (importableEnv) {
    const fromImportable = unwrapBindingString(importableEnv[name]);
    if (fromImportable) return fromImportable;
  }
  return undefined;
}

export function readHyperdriveConnectionString(): string | undefined {
  // Hyperdrive.connectionString does isolate I/O. The importable Worker env
  // and process.env may hold the same proxy at module load — never unwrap
  // those. Only the request `env` (set in applyCloudflareRequestEnv) is safe.
  if (!lastRequestEnv) return undefined;
  return unwrapHyperdriveConnectionString(lastRequestEnv.HYPERDRIVE);
}

export function readRuntimeDatabaseUrl(): string | undefined {
  const hyperdrive = readHyperdriveConnectionString();
  if (hyperdrive) return hyperdrive;
  for (const name of DATABASE_URL_ENV_NAMES) {
    const value = readRuntimeEnv(name);
    if (value) return value;
  }
  return undefined;
}

export function runtimeEnvPresence(): {
  hasDatabaseUrl: boolean;
  hasClerkSecret: boolean;
  hasClerkPublishable: boolean;
} {
  return {
    hasDatabaseUrl: Boolean(readRuntimeDatabaseUrl()),
    hasClerkSecret: Boolean(readRuntimeEnv("CLERK_SECRET_KEY")),
    hasClerkPublishable: Boolean(readRuntimeEnv("CLERK_PUBLISHABLE_KEY")),
  };
}

function aliasDatabaseUrl(target: Record<string, string | undefined>): void {
  if (target.DATABASE_URL?.trim()) return;
  const alias = resolveDatabaseUrl(target) ?? readRuntimeDatabaseUrl();
  if (!alias) return;
  writeEnvValue(target, "DATABASE_URL", alias);
  if (target === process.env) rememberMirrored("DATABASE_URL", alias);
}

function aliasHyperdriveUrl(
  target: Record<string, string | undefined>,
  env?: Record<string, unknown>,
): void {
  const hd =
    unwrapHyperdriveConnectionString(env?.HYPERDRIVE) ??
    readHyperdriveConnectionString();
  if (!hd) return;
  writeEnvValue(target, "DATABASE_URL", hd);
  if (target === process.env) rememberMirrored("DATABASE_URL", hd);
}

/**
 * Mirror Worker bindings into `process.env` so existing Express/Clerk/pg
 * reads keep working. Always assign known secret names by property access —
 * do not rely on Object.entries for secrets.
 */
export function mirrorCloudflareBindings(
  env: Record<string, unknown>,
  target: Record<string, string | undefined> = process.env,
): void {
  const remember = target === process.env;
  for (const [key, value] of Object.entries(env)) {
    applyStringBinding(target, key, value, remember);
  }
  for (const name of CLOUDFLARE_RUNTIME_ENV_NAMES) {
    applyStringBinding(target, name, env[name], remember);
  }
  aliasDatabaseUrl(target);
  // Do not unwrap Hyperdrive here. connectionString is lazy I/O and is
  // illegal at Worker module load. applyCloudflareRequestEnv does that.
}

async function copyUnwrappedBindings(
  env: Record<string, unknown>,
  target: Record<string, string | undefined>,
): Promise<void> {
  const remember = target === process.env;
  for (const name of CLOUDFLARE_RUNTIME_ENV_NAMES) {
    const text = await unwrapBindingStringAsync(env[name]);
    if (!text) continue;
    writeEnvValue(target, name, text);
    if (remember) rememberMirrored(name, text);
  }
}

async function ensureImportableEnv(): Promise<void> {
  if (importableEnv) return;
  try {
    const mod = (await import("cloudflare:workers")) as {
      env?: Record<string, unknown>;
    };
    if (mod?.env) bindImportableEnv(mod.env);
  } catch {
    // Node, vitest, and Vercel do not provide this built-in.
  }
}

/**
 * Request-time apply: fetch `env` + importable env, including async Secrets
 * Store `get()`. Call this from the Worker fetch handler before Express.
 */
export async function applyCloudflareRequestEnv(
  env: Record<string, unknown>,
  target: Record<string, string | undefined> = process.env,
): Promise<void> {
  bindRequestEnv(env);
  publishRuntimeEnvReader();
  await ensureImportableEnv();
  mirrorCloudflareBindings(env, target);
  if (importableEnv && importableEnv !== env) {
    mirrorCloudflareBindings(importableEnv, target);
  }
  await copyUnwrappedBindings(env, target);
  if (importableEnv && importableEnv !== env) {
    await copyUnwrappedBindings(importableEnv, target);
  }
  aliasDatabaseUrl(target);
  // Request path only — Worker fetch has started, so Hyperdrive I/O is legal.
  aliasHyperdriveUrl(target, env);
}

/**
 * Re-apply cached / importable / last-request strings onto process.env.
 * `cloudflare:node` httpServerHandler may snapshot or reset process.env
 * after `fetch()` mirroring; Express must remirror inside the request.
 */
export function remirrorRuntimeEnvIntoProcess(
  target: Record<string, string | undefined> = process.env,
): void {
  publishRuntimeEnvReader();
  const remember = target === process.env;
  for (const [key, value] of Object.entries(mirroredRuntimeEnv)) {
    if (value) writeEnvValue(target, key, value);
  }
  if (importableEnv) {
    for (const name of CLOUDFLARE_RUNTIME_ENV_NAMES) {
      applyStringBinding(target, name, importableEnv[name], remember);
    }
  }
  if (lastRequestEnv) {
    for (const name of CLOUDFLARE_RUNTIME_ENV_NAMES) {
      applyStringBinding(target, name, lastRequestEnv[name], remember);
    }
  }
  aliasDatabaseUrl(target);
}

export function syncCloudflareRuntimeEnvMiddleware(): RequestHandler {
  return (_req, _res, next) => {
    remirrorRuntimeEnvIntoProcess();
    next();
  };
}
