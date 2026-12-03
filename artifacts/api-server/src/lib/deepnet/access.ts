/**
 * Deepnet (working name) access, decided on the server only (#757).
 *
 *   ANIMA_AETHERIAL_NET            on|1|true|yes enables the prototype.
 *   ANIMA_AETHERIAL_NET_USER_IDS   comma-separated Clerk user ids; empty = nobody.
 * Legacy ANIMA_DEEPNET names are fallback aliases only when the new name is unset.
 *
 * The client only displays what these return; it never decides access.
 */
export type DeepnetAccessReason = "flag_off" | "signed_out" | "not_allowlisted" | "ok";

let legacyWarningLogged = false;

function setting(env: NodeJS.ProcessEnv, current: string, legacy: string): string | undefined {
  if (env[current] !== undefined) return env[current];
  if (env[legacy] !== undefined && !legacyWarningLogged) {
    legacyWarningLogged = true;
    console.warn("ANIMA_DEEPNET environment variables are deprecated; use ANIMA_AETHERIAL_NET names.");
  }
  return env[legacy];
}

export function deepnetEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|on|true|yes)$/i.test(String(setting(env, "ANIMA_AETHERIAL_NET", "ANIMA_DEEPNET") ?? "").trim());
}

export function deepnetAllowlist(env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  return new Set(
    String(setting(env, "ANIMA_AETHERIAL_NET_USER_IDS", "ANIMA_DEEPNET_USER_IDS") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^user_[A-Za-z0-9]+$/.test(s)),
  );
}

export function decideDeepnetAccess(
  userId: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { allowed: boolean; reason: DeepnetAccessReason } {
  if (!deepnetEnabled(env)) return { allowed: false, reason: "flag_off" };
  if (!userId) return { allowed: false, reason: "signed_out" };
  if (!deepnetAllowlist(env).has(userId)) return { allowed: false, reason: "not_allowlisted" };
  return { allowed: true, reason: "ok" };
}
