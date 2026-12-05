/**
 * Cyberpunk customisation for the realistic (MakeHuman) vessel.
 *
 * Mount as a sibling of the body, with the body's built root:
 *
 *   <HumanCyberware root={built.root} config={config} reducedMotion={reducedMotion} />
 *
 * Props:
 * - `root`: the vessel's cloned GLB scene (HumanVessel's `built.root`). Pieces
 *   are added under its bones / skeleton, so they follow every animation and
 *   the vessel's scale; they are removed again on unmount or config change.
 * - `config`: the vessel config. Reads `accessories` (CYBERWARE + the classic
 *   ACCESSORIES), `neon`, `eyes.color` / `eyes.glow`, `hair.style` / `color`
 *   (mohawk crest, bun, scalp tint), `outfit` (techwear harness, hoodie hood,
 *   cargo pockets) and `effects.glow`.
 * - `faceMap`: the GLB's face landmarks (defaults to `root.userData.animaFace`).
 * - `reducedMotion`: no neon pulse.
 *
 * Hair mesh choice and clothes colour happen at build time in
 * `applyHumanStyle` (lib/vessel/human/humanStyle). Renders nothing itself.
 */
import { useEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { VesselConfig } from "@/lib/vessel/vesselConfig";
import { readFaceMap, type FaceMap } from "@/lib/vessel/human/faceFit";
import { buildCyberware, humanRig, type CyberBuild } from "@/lib/vessel/human/cyberwareParts";
import { irisGlowTexture, patchCyberSkin, type CyberSkinPatch } from "@/lib/vessel/human/cyberwareSkin";

type Props = {
  root: THREE.Object3D;
  config: VesselConfig;
  faceMap?: FaceMap | null;
  reducedMotion?: boolean;
};

const isMesh = (o: THREE.Object3D): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true;
const materialsOf = (m: THREE.Mesh): THREE.Material[] => (Array.isArray(m.material) ? m.material : [m.material]);

/** Subtle emissive iris on the vessel's eye materials; returns the undo. */
function eyeGlow(root: THREE.Object3D, config: VesselConfig): () => void {
  // Only above the default glow (0.4): the cyber looks ask for luminous irises.
  const k = Math.max(0, config.eyes.glow - 0.4) / 0.6;
  if (k <= 0) return () => {};
  const tex = irisGlowTexture();
  const undo: (() => void)[] = [];
  root.traverse((o) => {
    if (!isMesh(o) || !/low-poly|high-poly/i.test(o.name)) return;
    for (const mat of materialsOf(o)) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      const prev = { map: mat.emissiveMap, color: mat.emissive.clone(), i: mat.emissiveIntensity };
      mat.emissiveMap = tex;
      mat.emissive.set(config.eyes.color);
      mat.emissiveIntensity = k * 1.2;
      mat.needsUpdate = true;
      undo.push(() => {
        mat.emissiveMap = prev.map;
        mat.emissive.copy(prev.color);
        mat.emissiveIntensity = prev.i;
        mat.needsUpdate = true;
      });
    }
  });
  return () => {
    undo.forEach((u) => u());
    tex?.dispose();
  };
}

export default function HumanCyberware({ root, config, faceMap, reducedMotion = false }: Props) {
  const invalidate = useThree((s) => s.invalidate);
  const live = useRef<{ build: CyberBuild; patch: CyberSkinPatch | null } | null>(null);
  const key = JSON.stringify([
    config.accessories,
    config.neon,
    config.eyes,
    config.hair,
    config.outfit,
    config.effects.glow,
  ]);

  useEffect(() => {
    const face = faceMap ?? readFaceMap(root.userData);
    const rig = humanRig(root, face);
    if (!rig) return;
    let build: CyberBuild;
    try {
      build = buildCyberware(rig, config);
    } catch (e) {
      console.warn("[vessel] cyberware failed", e);
      return;
    }
    for (const p of build.pieces) {
      const parent = p.bone ? rig.bones.get(p.bone)?.bone : root;
      parent?.add(p.object);
    }
    let patch: CyberSkinPatch | null = null;
    if (build.skin) {
      const clothes: THREE.Material[] = [];
      root.traverse((o) => {
        if (!isMesh(o) || o === rig.body || o.userData.animaPiece || !(o as THREE.SkinnedMesh).isSkinnedMesh) return;
        if (/low-poly|high-poly|eyebrow|eyelash/i.test(o.name)) return;
        for (const mat of materialsOf(o)) if (mat.alphaTest === 0) clothes.push(mat);
      });
      patch = patchCyberSkin(materialsOf(rig.body), build.skin.armJoints.length ? clothes : [], build.skin);
    }
    const undoEyes = eyeGlow(root, config);
    live.current = { build, patch };
    invalidate();
    return () => {
      live.current = null;
      for (const p of build.pieces) p.object.removeFromParent();
      patch?.remove();
      undoEyes();
      build.dispose();
      invalidate();
    };
    // Rebuild only when what the pieces look like changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, faceMap, key]);

  useFrame(({ clock }) => {
    const l = live.current;
    if (!l || reducedMotion) return;
    const t = clock.elapsedTime;
    l.patch?.setTime(t);
    const pulse = 0.88 + 0.12 * Math.sin(t * 2.2);
    for (const m of l.build.neonMaterials) {
      m.userData.baseIntensity ??= m.emissiveIntensity;
      m.emissiveIntensity = (m.userData.baseIntensity as number) * pulse;
    }
  });

  return null;
}
