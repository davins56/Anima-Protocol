/**
 * Realistic humanoid vessel: a rigged MakeHuman body (public/vessels/humans,
 * built by scripts/vessel-humans) instead of the procedural shapes.
 *
 * With `config.photo` the head is fitted to the profile photo on this device:
 * face proportions bent to the photo's landmarks, the photo painted onto the
 * face and the whole skin tinted to match (lib/vessel/human). Without one the
 * skin follows `config.skinTone`. Hair and brows take `config.hair.color`.
 *
 * Movement: CMU motion-capture idle / walk / run (public/vessels/humans/
 * anims.json, loaded only once a realistic body renders) retargeted onto this
 * body and blended by ground speed (lib/vessel/human/locomotion*). Callers that
 * move the body (Cyberworld) pass its speed through `motion`; elsewhere it
 * idles. Head pointer-look and a talking nod layer on top. Reduced motion: a
 * still, relaxed pose.
 *
 * Face: blinks, eyes that meet the viewer and small eye darts
 * (lib/vessel/human/faceRig); reduced motion keeps the blinks only.
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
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
import { applyHumanStyle } from "@/lib/vessel/human/humanStyle";
import { buildFaceRig, type FaceRig } from "@/lib/vessel/human/faceRig";
import { MouthDriver, MOUTH_REST, mouthFromRhythm, mouthFromSpectrum, type MouthWeights } from "@/lib/vessel/human/mouthLife";
import { speechAnalyser } from "@/lib/voice/speechLevel";
import HumanCyberware from "@/components/vessel/HumanCyberware";
import { loadBodyClips } from "@/lib/vessel/human/animAsset";
import { LocomotionMixer } from "@/lib/vessel/human/locomotionMixer";
import type { Gait } from "@/lib/vessel/human/locomotion";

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

/** Live movement fed by the caller each frame. */
export type HumanMotion = {
  /** Ground speed in the units of this component's parent (per second). */
  speed: number;
};

type Props = {
  config: VesselConfig;
  track?: boolean;
  reducedMotion?: boolean;
  /** Ground speed for the idle / walk / run blend; absent = stand and idle. */
  motion?: MutableRefObject<HumanMotion>;
  /** Natural walk / run speeds (parent units) once the clips are ready. */
  onGait?: (gait: Gait) => void;
  /** Talking: lip sync to the playing voice (or a talking rhythm) and a subtle head / neck motion. */
  speaking?: boolean;
  /** Mouth shapes from the caller (e.g. the Cyberworld's resident voices); overrides `speaking`'s lip sync. */
  mouth?: MutableRefObject<MouthWeights | null>;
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

type Built = { root: THREE.Object3D; parts: HumanParts; face: FaceRig | null; dispose: () => void; scale: number };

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
  // Hair style + outfit first: the photo fit and hair tint then only see the shown hair.
  owned.push(applyHumanStyle(root, parts, config));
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

  // Living face: blink, eye contact and eye darts (shapes built from the face map).
  const ownGeometries = new Set<THREE.BufferGeometry>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !sourceGeometries.has(m.geometry)) ownGeometries.add(m.geometry);
  });
  let face: FaceRig | null = null;
  const faceMap = readFaceMap(source.userData);
  if (faceMap) {
    try {
      face = buildFaceRig(root, parts, faceMap, fit, ownGeometries, { seed: (Math.random() * 2 ** 32) >>> 0 });
    } catch (e) {
      console.warn("[vessel] living face unavailable", e);
    }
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
    face,
    scale: (HEAD_TOP * config.height) / height,
    dispose: () => {
      face?.dispose();
      owned.forEach((o) => o.dispose());
    },
  };
}

export default function HumanVessel({ config, track = true, reducedMotion = false, motion, onGait, speaking = false, mouth, onFrame, onLoaded }: Props) {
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
  }, [gl, gltf.scene, photoKey, config.skinTone, config.hair.color, config.eyes.color, config.height, config.hair.style, config.outfit.top, config.outfit.bottom, config.outfit.color, config.outfit.accent]);

  // Locomotion clips: fetched once a body is on screen, retargeted per body.
  const [loco, setLoco] = useState<LocomotionMixer | null>(null);
  const gaitCb = useRef(onGait);
  gaitCb.current = onGait;
  useEffect(() => {
    if (!built || reducedMotion) return;
    let alive = true;
    let made: LocomotionMixer | null = null;
    loadBodyClips(gltf.scene)
      .then((clips) => {
        if (!alive || !clips.size) return;
        made = new LocomotionMixer(built.root, clips, built.scale);
        setLoco(made);
        if (made.gait) gaitCb.current?.(made.gait);
        invalidate();
      })
      .catch((e) => console.warn("[vessel] movement clips unavailable", e));
    return () => {
      alive = false;
      made?.dispose();
      setLoco(null);
    };
  }, [built, gltf.scene, reducedMotion, invalidate]);

  const bones = useMemo(() => {
    if (!built) return null;
    const get = (n: string) => built.root.getObjectByName(n) ?? null;
    return { neck: get("Neck1"), head: get("Head") };
  }, [built]);
  const look = useRef({ yaw: 0, pitch: 0, talk: 0 });
  const mouthDriver = useMemo(() => new MouthDriver(), []);
  const spectrum = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const tmpQ = useMemo(() => new THREE.Quaternion(), []);
  const tmpE = useMemo(() => new THREE.Euler(), []);

  useFrame(({ clock, pointer, camera }, delta) => {
    const dt = Math.min(delta, 0.1);
    // Eyes meet the viewer when they are in front and near; blinks always.
    // Mouth: the caller's shapes, else the playing voice's spectrum, else a rhythm.
    if (built?.face) {
      let target: MouthWeights = MOUTH_REST;
      if (mouth?.current) target = mouth.current;
      else if (speaking) {
        const an = speechAnalyser();
        if (an) {
          // Voice sources differ in bin count (voice bus vs tapped TTS), so resize on a switch.
          if (spectrum.current?.length !== an.frequencyBinCount) spectrum.current = new Uint8Array(an.frequencyBinCount);
          an.getByteFrequencyData(spectrum.current);
          target = mouthFromSpectrum(spectrum.current, an.context.sampleRate / an.fftSize);
        } else if (!reducedMotion) target = mouthFromRhythm(clock.elapsedTime);
      }
      built.face.update(dt, camera.position, mouthDriver.update(target, dt), reducedMotion);
    }
    if (!bones || reducedMotion || !loco) {
      // Demand-frameloop hosts that pass onFrame keep blinks running; others
      // show them only while they render anyway.
      if (built?.face) onFrame?.();
      return;
    }
    loco.update(dt, motion?.current.speed ?? 0);
    // Layered on the clip pose (the mixer rewrites bones every frame).
    const l = look.current;
    const k = 1 - Math.exp(-4 * dt);
    l.yaw += ((track ? pointer.x * 0.35 : 0) - l.yaw) * k;
    l.pitch += ((track ? -pointer.y * 0.18 : 0) - l.pitch) * k;
    l.talk += ((speaking ? 1 : 0) - l.talk) * (1 - Math.exp(-6 * dt));
    const t = clock.elapsedTime;
    if (bones.head && (Math.abs(l.yaw) > 1e-4 || Math.abs(l.pitch) > 1e-4)) {
      // Head bone axes: +Y along the neck, so yaw turns about local Y.
      bones.head.quaternion.multiply(tmpQ.setFromEuler(tmpE.set(l.pitch, l.yaw, 0)));
    }
    if (bones.neck && l.talk > 0.01) {
      // Small irregular nods and tilts while speaking.
      const nod = (Math.sin(t * 7.1) * 0.6 + Math.sin(t * 3.3 + 1.2) * 0.4) * 0.045 * l.talk;
      const tilt = Math.sin(t * 2.3 + 0.4) * 0.03 * l.talk;
      bones.neck.quaternion.multiply(tmpQ.setFromEuler(tmpE.set(nod, tilt * 0.5, tilt)));
    }
    onFrame?.();
  });

  if (!built) return null;
  return (
    <group>
      <primitive object={built.root} scale={built.scale} />
      <HumanCyberware root={built.root} config={config} reducedMotion={reducedMotion} />
    </group>
  );
}

