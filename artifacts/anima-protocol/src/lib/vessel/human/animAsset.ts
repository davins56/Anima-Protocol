/**
 * Lazy loader for the shared locomotion clips. The JSON (~80 KB) is fetched
 * only when a realistic body first renders, once per page; clips are
 * retargeted once per loaded body (female / male source scene).
 */
import type * as THREE from "three";
import { isAnimData, retargetClips, type AnimData, type RetargetedClip } from "./animRetarget";

export function humanAnimsUrl(): string {
  const base = (import.meta.env?.BASE_URL as string | undefined) || "/";
  return `${base.endsWith("/") ? base : `${base}/`}vessels/humans/anims.json`;
}

let data: Promise<AnimData> | null = null;
const perBody = new WeakMap<THREE.Object3D, Promise<Map<string, RetargetedClip>>>();

export function loadAnimData(): Promise<AnimData> {
  if (!data) {
    data = fetch(humanAnimsUrl())
      .then((r) => {
        if (!r.ok) throw new Error(`anims ${r.status}`);
        return r.json();
      })
      .then((j: unknown) => {
        if (!isAnimData(j)) throw new Error("anims: unexpected format");
        return j;
      });
    // A failed fetch may be retried on the next body.
    data.catch(() => {
      data = null;
    });
  }
  return data;
}

/** Clips by name ("idle", "walk", "run") for this body's untouched source scene. */
export function loadBodyClips(source: THREE.Object3D): Promise<Map<string, RetargetedClip>> {
  let p = perBody.get(source);
  if (!p) {
    p = loadAnimData().then((d) => new Map(retargetClips(d, source).map((c) => [c.clip.name, c])));
    p.catch(() => perBody.delete(source));
    perBody.set(source, p);
  }
  return p;
}
