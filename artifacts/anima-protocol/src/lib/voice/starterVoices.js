// Default ElevenLabs voices for the preloaded (starter) characters.
// All are ElevenLabs premade voices, available on every account with no
// extra cost beyond normal speech. Picked to fit each character's age, tone
// and personality; none clones or imitates an actor. A voice the user picks
// (elevenlabs_voice_id) always wins over these defaults.

export const STARTER_VOICE_IDS = {
  "seed_avatar-legend-of-korra-korra": "FGY2WhTYpPnrIDTdsKH5", // Korra: Laura, bright, blunt, energetic
  "seed_avatar-legend-of-korra-asami-sato": "hpp4J3VqNfWAUOO0d1Us", // Asami Sato: Bella, poised, warm, capable
  "seed_avatar-legend-of-korra-mako": "bIHbv24MWmeRgasZH58o", // Mako: Will, low-key, guarded
  "seed_avatar-legend-of-korra-bolin": "TX3LPaxmHKxFdv7VOQHJ", // Bolin: Liam, upbeat, eager
  "seed_avatar-legend-of-korra-tenzin": "pqHfZKP75CvOlQylNhV4", // Tenzin: Bill, wise, measured
  "seed_avatar-legend-of-korra-lin-beifong": "XrExE9yKIg1WjnnlVkGX", // Lin Beifong: Matilda, firm alto, no-nonsense
  "seed_avatar-legend-of-korra-zaheer": "SAz9YHcvj6GT2YYXdXww", // Zaheer: River, calm, detached
  "seed_avatar-legend-of-korra-jinora": "cgSgspJ2msm6clMCkdW9", // Jinora: Jessica, young, bright
  "seed_marvel-cinematic-universe-tony-stark": "pNInz6obpgDQGcFmaJgB", // Tony Stark: Adam, brash, quick, confident
  "seed_marvel-cinematic-universe-steve-rogers": "cjVigY5qzO86Huf0OWal", // Steve Rogers: Eric, steady, trustworthy
  "seed_marvel-cinematic-universe-natasha-romanoff": "EXAVITQu4vr4xnSDxMaL", // Natasha Romanoff: Sarah, cool, controlled
  "seed_marvel-cinematic-universe-thor-odinson": "nPczCjzI2devNBz1zQrb", // Thor Odinson: Brian, deep, resonant
  "seed_marvel-cinematic-universe-wanda-maximoff": "pFZP5JQG7iQjIQuC4Bku", // Wanda Maximoff: Lily, soft, velvety
  "seed_marvel-cinematic-universe-loki": "onwK4e9ZLuTAKqWW03F9", // Loki: Daniel, crisp British, formal
  "seed_marvel-cinematic-universe-peter-parker": "bIHbv24MWmeRgasZH58o", // Peter Parker: Will, young, easygoing
  "seed_marvel-cinematic-universe-t-challa": "JBFqnCBsd6RMkjVDRZzb", // T'Challa: George, warm, regal
  "seed_marvel-cinematic-universe-bruce-banner": "iP95p4xoKVk53GoZ742B", // Bruce Banner: Chris, gentle, down-to-earth
  "seed_marvel-cinematic-universe-nick-fury": "N2lVS1w4EtoT3dr4eOWO", // Nick Fury: Callum, gravelly, edged
  "seed_marvel-cinematic-universe-sersi": "Xb7hH8MSUJpSbSDYk0k2", // Sersi: Alice, warm British
  "seed_marvel-cinematic-universe-ikaris": "CwhRBWXzGAHq8TQ4Fs17", // Ikaris: Roger, resonant, assured
  "seed_marvel-cinematic-universe-thena": "EXAVITQu4vr4xnSDxMaL", // Thena: Sarah, composed warrior
  "seed_marvel-cinematic-universe-gilgamesh": "nPczCjzI2devNBz1zQrb", // Gilgamesh: Brian, deep, kind
  "seed_marvel-cinematic-universe-kingo": "TX3LPaxmHKxFdv7VOQHJ", // Kingo: Liam, showman energy
  "seed_marvel-cinematic-universe-phastos": "cjVigY5qzO86Huf0OWal", // Phastos: Eric, smooth, thoughtful
  "seed_marvel-cinematic-universe-makkari": "cgSgspJ2msm6clMCkdW9", // Makkari: Jessica, bright, lively
  "seed_marvel-cinematic-universe-druig": "IKne3meq5aSn9XLyUdCD", // Druig: Charlie, cocky, mischievous
  "seed_marvel-cinematic-universe-sprite": "FGY2WhTYpPnrIDTdsKH5", // Sprite: Laura, quirky, sharp
  "seed_marvel-cinematic-universe-ajak": "XrExE9yKIg1WjnnlVkGX", // Ajak: Matilda, calm authority
  "seed_invincible-mark-grayson": "TX3LPaxmHKxFdv7VOQHJ", // Mark Grayson: Liam, young, earnest
  "seed_invincible-nolan-grayson": "nPczCjzI2devNBz1zQrb", // Nolan Grayson: Brian, deep, commanding
  "seed_invincible-atom-eve": "cgSgspJ2msm6clMCkdW9", // Atom Eve: Jessica, bright, warm
  "seed_invincible-debbie-grayson": "hpp4J3VqNfWAUOO0d1Us", // Debbie Grayson: Bella, warm, grounded
  "seed_invincible-allen-the-alien": "iP95p4xoKVk53GoZ742B", // Allen the Alien: Chris, friendly, upbeat
  "seed_invincible-cecil-stedman": "pqHfZKP75CvOlQylNhV4", // Cecil Stedman: Bill, older, weathered
  "seed_invincible-rex-splode": "IKne3meq5aSn9XLyUdCD", // Rex Splode: Charlie, hyped, brash
  "seed_invincible-william-clockwell": "bIHbv24MWmeRgasZH58o", // William Clockwell: Will, relaxed, cheerful
  "seed_marvel-cinematic-universe-peter-quill": "CwhRBWXzGAHq8TQ4Fs17", // Peter Quill: Roger, laid-back, casual
  "seed_marvel-cinematic-universe-gamora": "EXAVITQu4vr4xnSDxMaL", // Gamora: Sarah, serious, sharp
  "seed_marvel-cinematic-universe-drax": "SOYHLrjzK2X1ezoPC6cr", // Drax: Harry, rough, booming
  "seed_marvel-cinematic-universe-rocket": "N2lVS1w4EtoT3dr4eOWO", // Rocket: Callum, gravelly, sarcastic
  "seed_marvel-cinematic-universe-groot": "nPczCjzI2devNBz1zQrb", // Groot: Brian, deep, gentle
  "seed_marvel-cinematic-universe-nebula": "XrExE9yKIg1WjnnlVkGX", // Nebula: Matilda, hard, flat
  "seed_marvel-cinematic-universe-mantis": "cgSgspJ2msm6clMCkdW9", // Mantis: Jessica, soft, innocent
};

function starterKey(character) {
  if (!character?.name) return "";
  const slug = `${character.universe || ""}-${character.name}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `seed_${slug}`;
}

/** Default voice for a preloaded character, or "" for anyone else. */
// Stored starter rows can carry a server-assigned id instead of their seed id
// (see characterUpsertIdMap), so fall back to the seed slug from name+universe.
export function starterVoiceId(character) {
  return STARTER_VOICE_IDS[character?.id] || STARTER_VOICE_IDS[starterKey(character)] || "";
}

/** The voice to speak with: the user's pick first, then the starter default. */
export function voiceIdFor(character) {
  return character?.elevenlabs_voice_id || starterVoiceId(character) || "";
}
