/**
 * "Match profile photo": the face landmarks MediaPipe found in a companion's
 * photo, small enough to live inside the vessel config (server cap 8 KB).
 *
 * 478 landmarks × (x, y, z) are quantised to 16-bit and base64-encoded
 * (~3.8 KB). Every surface that renders the vessel rebuilds the 3D head from
 * these plus the photo (lib/vessel/photoFit) — no model file to upload or
 * store, and the 24 MB face tracker only loads when the user presses Match.
 */
import type { NormalizedLandmark } from "./photoFit/headFit";

export const PHOTO_HEAD_LANDMARKS = 478;
/** Encoded length for 478 × 3 × 2 bytes. */
export const PHOTO_HEAD_LM_CHARS = Math.ceil((PHOTO_HEAD_LANDMARKS * 6) / 3) * 4;

export type PhotoHeadRef = {
  /** Same-origin storage path or https URL of the photo the face came from. */
  photo: string;
  /** Base64 of quantised landmarks (see encodeLandmarks). */
  lm: string;
  /** Photo size in pixels when the landmarks were taken. */
  w: number;
  h: number;
};

// x, y are 0..1 of the image (a little outside when the face touches the edge);
// z is MediaPipe's relative depth, roughly ±0.2. Ranges leave headroom.
const XY_MIN = -0.5, XY_SPAN = 2;
const Z_MIN = -1, Z_SPAN = 2;
const Q = 65535;

const quant = (v: number, min: number, span: number) =>
  Math.max(0, Math.min(Q, Math.round(((v - min) / span) * Q)));
const dequant = (q: number, min: number, span: number) => min + (q / Q) * span;

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function encodeLandmarks(lm: NormalizedLandmark[]): string {
  if (lm.length !== PHOTO_HEAD_LANDMARKS) {
    throw new Error(`Expected ${PHOTO_HEAD_LANDMARKS} landmarks, got ${lm.length}`);
  }
  const view = new DataView(new ArrayBuffer(PHOTO_HEAD_LANDMARKS * 6));
  lm.forEach((p, i) => {
    view.setUint16(i * 6, quant(p.x, XY_MIN, XY_SPAN), true);
    view.setUint16(i * 6 + 2, quant(p.y, XY_MIN, XY_SPAN), true);
    view.setUint16(i * 6 + 4, quant(p.z, Z_MIN, Z_SPAN), true);
  });
  return toBase64(new Uint8Array(view.buffer));
}

/** Null when the string is not a complete landmark set. */
export function decodeLandmarks(b64: string): NormalizedLandmark[] | null {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(b64);
  } catch {
    return null;
  }
  if (bytes.length !== PHOTO_HEAD_LANDMARKS * 6) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: NormalizedLandmark[] = [];
  for (let i = 0; i < PHOTO_HEAD_LANDMARKS; i++) {
    out.push({
      x: dequant(view.getUint16(i * 6, true), XY_MIN, XY_SPAN),
      y: dequant(view.getUint16(i * 6 + 2, true), XY_MIN, XY_SPAN),
      z: dequant(view.getUint16(i * 6 + 4, true), Z_MIN, Z_SPAN),
    });
  }
  return out;
}

/** Photo URLs a vessel may load as a texture: our own storage, or https. */
export function isPhotoHeadUrl(url: string): boolean {
  return /^\/api\/storage\/objects\/[^\s?#]{1,300}$/.test(url) || /^https:\/\/[^\s]{1,480}$/.test(url);
}
