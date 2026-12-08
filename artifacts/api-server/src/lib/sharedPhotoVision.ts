/**
 * Lets the anima "see" a photo the user attached to a chat message.
 *
 * The chat model is text-only, so a Workers AI vision model describes the
 * image and sharedPhotoPromptNote puts that description beside the caption.
 * Only the Worker's own Workers AI binding is used (same rule as the photo
 * anatomy check): no binding, an error, or a timeout returns null and chat
 * falls back to the "cannot see the image" note. Only the sender's own
 * uploads are read. ANIMA_CHAT_VISION=off turns this off.
 */
import { aiBinding, type WorkersAiBinding } from "./aiBinding";
import { getUploadedImage, uploadIdFromObjectPath, objectPathForUploadId } from "./imageUploads";
import type { SharedPhotoRef } from "./sharedPhoto";
import { extractWorkersAiText } from "./workersAi";

export const DEFAULT_CHAT_VISION_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const VISION_TIMEOUT_MS = 12_000;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
const VISION_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

type Env = Record<string, string | undefined>;

export function chatVisionModel(env: Env = process.env): string {
  const raw = String(env.ANIMA_CHAT_VISION_MODEL ?? "").trim();
  // Workers AI models only: a photo must never reach another provider.
  return /^@(cf|hf)\/.+/.test(raw) ? raw : DEFAULT_CHAT_VISION_MODEL;
}

export function chatVisionEnabled(env: Env = process.env): boolean {
  return !/^(0|false|off|no)$/i.test(String(env.ANIMA_CHAT_VISION ?? "").trim());
}

export function visionMessages(dataUrls: string[]) {
  const many = dataUrls.length > 1;
  return [
    {
      role: "system",
      content:
        "You describe photos a user shares with a companion character so the character can respond to them. " +
        "Be factual and concrete: subjects, setting, colors, notable objects, any visible text, and mood. " +
        "Do not guess identities of real people. Reply in 2 to 4 plain sentences with no preamble.",
    },
    {
      role: "user",
      content: [
        { type: "text", text: many ? "Describe each photo in order." : "Describe this photo." },
        ...dataUrls.map((url) => ({ type: "image_url", image_url: { url } })),
      ],
    },
  ];
}

export async function describePhotosWithVision(args: {
  userId: string;
  photos: SharedPhotoRef[];
  binding?: WorkersAiBinding;
  env?: Env;
  timeoutMs?: number;
}): Promise<string | null> {
  const env = args.env ?? process.env;
  const binding = args.binding ?? aiBinding;
  if (!chatVisionEnabled(env) || typeof binding?.run !== "function" || !args.photos.length) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // One deadline covers the storage reads and the model call.
    let expired = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new Error("photo vision timed out"));
      }, args.timeoutMs ?? VISION_TIMEOUT_MS);
    });
    const work = (async () => {
      const dataUrls: string[] = [];
      let total = 0;
      for (const photo of args.photos) {
        const path = photo.url.replace(/^\/api\/storage/, "");
        const id = uploadIdFromObjectPath(path);
        if (!id) return null;
        const image = await getUploadedImage(objectPathForUploadId(id));
        // Never read another user's upload, or a type the vision model cannot decode.
        // Any unusable photo drops the whole batch, so the note never silently omits one.
        if (!image || image.userId !== args.userId || !VISION_TYPES.has(image.contentType)) return null;
        total += image.byteSize;
        if (image.byteSize > MAX_PHOTO_BYTES || total > MAX_PHOTO_BYTES) return null;
        dataUrls.push(`data:${image.contentType};base64,${image.dataBase64}`);
      }
      // Timed out while reading: do not spend model quota on a reply nobody waits for.
      if (!dataUrls.length || expired) return null;
      const out = await binding.run(chatVisionModel(env), {
        messages: visionMessages(dataUrls),
        max_tokens: 250,
        temperature: 0.2,
      });
      return extractWorkersAiText(out).trim() || null;
    })();
    work.catch(() => {});
    return await Promise.race([work, timeout]);
  } catch (err) {
    console.warn("[chat] photo vision failed:", err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
