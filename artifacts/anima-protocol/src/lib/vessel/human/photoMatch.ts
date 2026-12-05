/**
 * "Match profile photo": find the face in a companion's photo on this device
 * and turn it into the compact reference the vessel config stores
 * (lib/vessel/photoHead). The realistic body is fitted from it at render time.
 */
import { loadFaceLandmarker } from "../photoFit/landmarker";
import { alignToCanonical, landmarksToPixelSpace, type NormalizedLandmark } from "../photoFit/headFit";
import { encodeLandmarks, isPhotoHeadUrl, PHOTO_HEAD_LANDMARKS, type PhotoHeadRef } from "../photoHead";

export type PhotoMatch = { ref: PhotoHeadRef; yawDeg: number; pitchDeg: number; warnings: string[] };

export class PhotoMatchError extends Error {}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (/^https:/i.test(url)) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new PhotoMatchError("The profile photo could not be loaded."));
    img.src = url;
  });
}

/** Head turn in the photo, degrees (from the canonical-face alignment). */
export function headPose(lm: NormalizedLandmark[], w: number, h: number): { yawDeg: number; pitchDeg: number } {
  const { R } = alignToCanonical(landmarksToPixelSpace(lm, w, h));
  // Canonical +z (out of the face) after rotation: column 2 of R (row-major).
  const fx = R[2], fy = R[5], fz = R[8];
  const deg = 180 / Math.PI;
  return { yawDeg: Math.atan2(fx, fz) * deg, pitchDeg: Math.atan2(fy, Math.hypot(fx, fz)) * deg };
}

/** Plain-language advice for a photo that will match poorly. */
export function photoWarnings(pose: { yawDeg: number; pitchDeg: number }): string[] {
  const out: string[] = [];
  if (Math.abs(pose.yawDeg) > 22) out.push("The face is turned to the side; a front-facing photo matches better.");
  if (Math.abs(pose.pitchDeg) > 22) out.push("The head is tilted up or down; a level, front-facing photo matches better.");
  return out;
}

export async function matchProfilePhoto(url: string): Promise<PhotoMatch> {
  if (!isPhotoHeadUrl(url)) throw new PhotoMatchError("This photo is not stored where a vessel can use it.");
  const img = await loadImage(url);
  let landmarker;
  try {
    landmarker = await loadFaceLandmarker();
  } catch {
    throw new PhotoMatchError("The face tracker is unavailable right now.");
  }
  let lm: NormalizedLandmark[] | undefined;
  try {
    lm = landmarker.detect(img).faceLandmarks?.[0];
  } catch {
    throw new PhotoMatchError("This photo could not be read (it may block cross-site use).");
  }
  if (!lm || lm.length < PHOTO_HEAD_LANDMARKS) throw new PhotoMatchError("No face was found in the profile photo.");
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const pose = headPose(lm, w, h);
  return {
    ref: { photo: url, lm: encodeLandmarks(lm.slice(0, PHOTO_HEAD_LANDMARKS)), w, h },
    ...pose,
    warnings: photoWarnings(pose),
  };
}
