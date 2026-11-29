import {
  adultRatingBlock,
  compactAdultRatingLine,
  compactNonAdultRatingLine,
  compactTherapyRatingLine,
  nonAdultRatingBlock,
  therapyRatingBlock,
} from "./safety/adultPrompt";

export type ChatModeName =
  | "standard"
  | "therapy"
  | "adult"
  | "crossover"
  | "void";

export type SafetyProfile = "standard" | "care" | "adult" | "crossover";

export type ChatModePolicy = {
  name: ChatModeName;
  adultAllowed: boolean;
  memoryAllowed: boolean;
  webAllowed: boolean;
  safetyProfile: SafetyProfile;
  promptModules: readonly string[];
};

export const CHAT_MODE_REGISTRY: Readonly<Record<ChatModeName, ChatModePolicy>> = {
  standard: {
    name: "standard",
    adultAllowed: false,
    memoryAllowed: true,
    webAllowed: true,
    safetyProfile: "standard",
    promptModules: ["identity", "relationship", "memory", "world", "conversation"],
  },
  therapy: {
    name: "therapy",
    adultAllowed: false,
    memoryAllowed: true,
    webAllowed: true,
    safetyProfile: "care",
    promptModules: [
      "identity",
      "relationship",
      "memory",
      "world",
      "therapy-safety",
      "conversation",
    ],
  },
  adult: {
    name: "adult",
    adultAllowed: true,
    memoryAllowed: true,
    webAllowed: true,
    safetyProfile: "adult",
    promptModules: ["identity", "relationship", "memory", "world", "conversation"],
  },
  crossover: {
    name: "crossover",
    adultAllowed: false,
    memoryAllowed: true,
    webAllowed: true,
    safetyProfile: "crossover",
    promptModules: [
      "identity",
      "relationship",
      "memory",
      "world",
      "crossover",
      "conversation",
    ],
  },
  void: {
    name: "void",
    adultAllowed: false,
    memoryAllowed: true,
    webAllowed: true,
    safetyProfile: "standard",
    promptModules: [
      "identity",
      "relationship",
      "memory",
      "world",
      "evolution",
      "conversation",
    ],
  },
};

export function resolveChatModePolicy(input: {
  requestedMode?: string | null;
  therapy?: boolean;
  adult?: boolean;
  isCrossover?: boolean;
  deepMode?: boolean;
}): ChatModePolicy {
  const requested = String(input.requestedMode || "").toLowerCase();
  if (input.therapy || requested === "therapy") return CHAT_MODE_REGISTRY.therapy;
  if (input.isCrossover || requested === "crossover") {
    return CHAT_MODE_REGISTRY.crossover;
  }
  if (input.deepMode || requested === "void") return CHAT_MODE_REGISTRY.void;
  // Only the server's age/consent decision can grant adult permissions.
  if (input.adult) return CHAT_MODE_REGISTRY.adult;
  return CHAT_MODE_REGISTRY.standard;
}

/**
 * The authoritative mode contract. `compact` is for the token-capped local
 * prompt paths (LOCAL_PROMPT_MAX_TOKENS): the same gate decision and the same
 * age/consent hard limits, merged into short lines. The hosted mind path keeps
 * the full rating blocks. Only `policy.adultAllowed` (the server's adult gate)
 * selects the adult contract on either path.
 */
export function modePolicyPrompt(
  policy: ChatModePolicy,
  options: { compact?: boolean } = {},
): string {
  const compact = options.compact === true;
  const adultRule = policy.adultAllowed
    ? compact
      ? compactAdultRatingLine()
      : adultRatingBlock()
    : policy.name === "therapy"
      ? compact
        ? compactTherapyRatingLine()
        : therapyRatingBlock()
      : compact
        ? compactNonAdultRatingLine()
        : nonAdultRatingBlock();

  if (compact) {
    // The profile only adds information when it differs from the mode name
    // (therapy -> care); standard/adult/crossover would just repeat it.
    const showProfile =
      policy.safetyProfile !== policy.name && policy.safetyProfile !== "standard";
    return `AUTHORITATIVE MODE CONTRACT (server policy; overrides client scene context):
Mode: ${policy.name}${showProfile ? `; safety ${policy.safetyProfile}` : ""}; memory ${policy.memoryAllowed ? "on" : "off"}; web ${policy.webAllowed ? "on" : "off"}. ${adultRule}`;
  }

  return `AUTHORITATIVE MODE CONTRACT (server policy; overrides client scene context):
Mode: ${policy.name}
Safety profile: ${policy.safetyProfile}
${adultRule}
Persistent memory: ${policy.memoryAllowed ? "allowed" : "disabled"}
Real-world context: ${policy.webAllowed ? "allowed when relevant" : "disabled"}`;
}
