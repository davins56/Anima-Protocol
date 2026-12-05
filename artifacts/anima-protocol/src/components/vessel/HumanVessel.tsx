/**
 * Realistic humanoid vessel: a rigged MakeHuman body (public/vessels/humans,
 * built by scripts/vessel-humans) instead of the procedural shapes.
 *
 * With `config.photo` the head is fitted to the profile photo on this device:
 * face proportions bent to the photo's landmarks, the photo painted onto the
 * face and the whole skin tinted to match (lib/vessel/human). Without one the
 * skin follows `config.skinTone`. Hair and brows take `config.hair.color`.
 *
 * Movement is the next layer (mocap clips on the CMU skeleton); for now the
 * body stands relaxed and breathes.
 */
import { useEffect, useMemo, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { VesselConfig } from "@/lib/vessel/vesselConfig";
import { decodeLandmarks } from "@/lib/vessel/photoHead";
import { fitFaceToPhoto, readFaceMap, type FaceFit } from "@/lib/vessel/human/faceFit";
import {
  bakeFaceTexture,
  deformToFit,
  hairGain,
  humanParts,
  irisColor,
  lipColor,
  recolorIris,
  skinGain,
  type FaceBake,
  type HumanParts,
} from "@/lib/vessel/human/humanFace";

type Body = NonNullable<VesselConfig["model"]["body"]>;

export function humanModelUrl(body: Body = "female"): string {
  const base = (import.meta.env?.BASE_URL as string | undefined) || "/";
  return `${base.endsWith("/") ? base : `${base}/`}vessels/humans/${body}.glb`;
}

/** Top of the head in the vessel scene at height 1 (the canvases frame the head near 1.6 m). */
const HEAD_TOP = 1.72;

/** Arms down from the export's A-pose (cmu_mb rig: +z lowers the right arm). */
const RELAXED: Record<string, [number, number, number]> = {
  RightArm: [-0.04, 0, 0.74],
  LeftArm: [-0.04, 0, -0.74],
};

type Props = {
  config: VesselConfig;
  track?: boolean;
  reducedMotion?: boolean;
  onFrame?: () => void;
  onLoaded?: () => void;
};

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Pixels are read back (texture + skin sampling): cross-origin photos need CORS.
    if (/^https:/i.test(url)) img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Photo failed to load"));
    img.src = url;
  });
}

type Built = { root: THREE.Object3D; parts: HumanParts; dispose: () => void; scale: number };

function materialOf(m: THREE.Mesh): THREE.MeshStandardMaterial | null {
  const mat = Array.isArray(m.material) ? m.material[0] : m.material;
  return mat instanceof THREE.MeshStandardMaterial ? mat : null;
}

async function buildHuman(
  gl: THREE.WebGLRenderer,
  source: THREE.Object3D,
  config: VesselConfig,
): Promise<Built | null> {
  const root = cloneSkinned(source);
  const parts = humanParts(root);
  if (!parts) return null;
  const owned: { dispose: () => void }[] = [];
  const sourceGeometries = new Set<THREE.BufferGeometry>();
  source.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) sourceGeometries.add((o as THREE.Mesh).geometry);
  });

  // Fit the head to the photo (at rest pose, before any bone moves).
  let bake: FaceBake | null = null;
  let fit: FaceFit | null = null;
  let photo: HTMLImageElement | null = null;
  const ref = config.photo;
  if (ref) {
    try {
      const lm = decodeLandmarks(ref.lm);
      const map = readFaceMap(source.userData);
      if (lm && map) {
        photo = await loadImage(ref.photo);
        fit = fitFaceToPhoto(map, lm, ref.w, ref.h);
        bake = deformToFit(root, parts, fit);
      }
    } catch (e) {
      console.warn("[vessel] photo match unavailable, showing the base face", e);
      bake = null;
      fit = null;
      photo = null;
    }
  }

  // Skin: own material per vessel; photo face baked in, or tinted to the tone.
  const base = materialOf(parts.body);
  if (base) {
    const skin = base.clone();
    owned.push(skin);
    parts.body.material = skin;
    const map = base.map;
    const image = map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
    if (map && image) {
      if (bake && photo && fit) {
        try {
          const gain = skinGain(parts, image, { bake, photo });
          const photoTex = new THREE.Texture(photo);
          photoTex.flipY = false;
          photoTex.colorSpace = THREE.SRGBColorSpace;
          photoTex.needsUpdate = true;
          const lip = lipColor(photo, fit) ?? undefined;
          const target = bakeFaceTexture(gl, parts.body, map, photoTex, bake, gain, lip);
          photoTex.dispose();
          owned.push(target);
          skin.map = target.texture;
          // The photo carries its own brows.
          for (const m of parts.brows) m.visible = false;
        } catch (e) {
          console.warn("[vessel] face bake failed", e);
          skin.color.copy(skinGain(parts, image, { tone: config.skinTone }));
        }
      } else {
        skin.color.copy(skinGain(parts, image, { tone: config.skinTone }));
      }
    }
  }

  // Irises: the photo's eye colour, else the chosen one.
  const iris = (photo && fit ? irisColor(photo, fit) : null) ?? new THREE.Color(config.eyes.color);
  for (const m of parts.eyes) {
    const mat = materialOf(m);
    const image = mat?.map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
    if (!mat || !image) continue;
    const tex = recolorIris(image, iris);
    if (!tex) continue;
    const eye = mat.clone();
    eye.map = tex;
    owned.push(eye, tex);
    m.material = eye;
  }

  // Hair and brows take the chosen hair colour.
  for (const m of [...parts.hair, ...parts.brows]) {
    const mat = materialOf(m);
    const image = mat?.map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
    if (!mat || !image) continue;
    const tinted = mat.clone();
    tinted.color.copy(hairGain(image, config.hair.color));
    owned.push(tinted);
    m.material = tinted;
  }

  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    // Bones move the skin past the rest-pose bounds.
    m.frustumCulled = false;
    if (!sourceGeometries.has(m.geometry)) owned.push(m.geometry);
  });

  for (const [name, [x, y, z]] of Object.entries(RELAXED)) {
    const bone = root.getObjectByName(name);
    if (bone) bone.rotation.set(bone.rotation.x + x, bone.rotation.y + y, bone.rotation.z + z);
  }

  const box = new THREE.Box3().setFromObject(source);
  const height = Math.max(0.5, box.max.y - box.min.y);
  return {
    root,
    parts,
    scale: (HEAD_TOP * config.height) / height,
    dispose: () => owned.forEach((o) => o.dispose()),
  };
}

export default function HumanVessel({ config, track = true, reducedMotion = false, onFrame, onLoaded }: Props) {
  const body: Body = config.model.body ?? "female";
  const gltf = useGLTF(humanModelUrl(body));
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const [built, setBuilt] = useState<Built | null>(null);
  const photoKey = config.photo ? `${config.photo.photo}|${config.photo.w}x${config.photo.h}|${config.photo.lm}` : "";

  useEffect(() => {
    let alive = true;
    let made: Built | null = null;
    buildHuman(gl, gltf.scene, config)
      .then((b) => {
        if (!alive) {
          b?.dispose();
          return;
        }
        made = b;
        setBuilt(b);
        invalidate();
        onLoaded?.();
      })
      .catch((e) => console.warn("[vessel] realistic body failed", e));
    return () => {
      alive = false;
      made?.dispose();
    };
    // Rebuild only when what the body looks like changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, gltf.scene, photoKey, config.skinTone, config.hair.color, config.eyes.color, config.height]);

  const bones = useMemo(() => {
    if (!built) return null;
    const get = (n: string) => built.root.getObjectByName(n) ?? null;
    const spine = get("Spine1"), neck = get("Neck1"), head = get("Head");
    return {
      spine,
      neck,
      head,
      rest: {
        spine: spine?.rotation.clone(),
        neck: neck?.rotation.clone(),
        head: head?.rotation.clone(),
      },
    };
  }, [built]);

  useFrame(({ clock, pointer }) => {
    if (!bones || reducedMotion) return;
    const t = clock.elapsedTime;
    const { spine, head, rest } = bones;
    if (spine && rest.spine) spine.rotation.x = rest.spine.x + Math.sin(t * 1.3) * 0.012;
    if (head && rest.head) {
      const lookX = track ? pointer.x * 0.25 : 0;
      const lookY = track ? pointer.y * 0.12 : 0;
      head.rotation.y = THREE.MathUtils.lerp(head.rotation.y, rest.head.y + lookX + Math.sin(t * 0.4) * 0.03, 0.06);
      head.rotation.x = THREE.MathUtils.lerp(head.rotation.x, rest.head.x - lookY, 0.06);
    }
    onFrame?.();
  });

  if (!built) return null;
  return <primitive object={built.root} scale={built.scale} />;
}

