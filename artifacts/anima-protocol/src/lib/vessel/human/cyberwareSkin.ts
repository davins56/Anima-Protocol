/**
 * Cyberware painted into the realistic vessel's own skin (and clothes) by a
 * small shader patch, so it deforms exactly with the body in every pose:
 *
 * - cyber arm: the right arm from below the shoulder to the fingertips turns
 *   to plated metal, with neon seams at shoulder, elbow and wrist; the right
 *   sleeve is cut away above the plating;
 * - neon tattoos: circuit bands round the left forearm, and lines on the face;
 * - face lines: any set of rest-space segments glowing on the head (implant
 *   seams, the cheek tattoo);
 * - scalp: shaved / stubble tint under short hair and the mohawk, which also
 *   hides the bald texture between hair cards.
 *
 * Everything is computed from each fragment's rest (bind-pose) position and
 * its skin weights, so no geometry is cloned or rebuilt: the patch only adds
 * uniforms. `patchCyberSkin` returns a handle to update or remove it.
 */
import * as THREE from "three";

export const MAX_FACE_SEGMENTS = 16;

export type CyberSkinParams = {
  /** Joint indices whose weight marks the plated (right) arm; empty = off. */
  armJoints: number[];
  /** Rest-space joint chain shoulder → elbow → wrist → fingertip. */
  armChain: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
  /** Where along the chain (metres from the shoulder) the plating starts. */
  armStart: number;
  /** Joint indices of the tattooed (left) forearm; empty = off. */
  tattooJoints: number[];
  /** Rest-space elbow → wrist of the tattooed forearm. */
  tattooAxis: [THREE.Vector3, THREE.Vector3];
  /** Joint indices of the head (face lines and scalp are limited to it). */
  headJoints: number[];
  /** Glowing segments on the head (rest space), with a width each (metres). */
  faceSegments: { a: THREE.Vector3; b: THREE.Vector3; width: number }[];
  /** Scalp tint: off, or the hairline (rest space) and the hair colour. */
  scalp: null | { frontY: number; frontZ: number; slope: number; color: THREE.Color; strength: number };
  chrome: THREE.Color;
  neon: THREE.Color;
  /** Neon brightness multiplier. */
  glow: number;
};

type Uniforms = Record<string, THREE.IUniform>;

function makeUniforms(): Uniforms {
  return {
    cyArmJ: { value: new Array(8).fill(-1) },
    cyArmN: { value: 0 },
    cyArm: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
    cyArmStart: { value: 0.05 },
    cyTatJ: { value: new Array(4).fill(-1) },
    cyTatN: { value: 0 },
    cyTat: { value: [new THREE.Vector3(), new THREE.Vector3()] },
    cyHeadJ: { value: new Array(4).fill(-1) },
    cyHeadN: { value: 0 },
    cySegA: { value: Array.from({ length: MAX_FACE_SEGMENTS }, () => new THREE.Vector3()) },
    cySegB: { value: Array.from({ length: MAX_FACE_SEGMENTS }, () => new THREE.Vector3()) },
    cySegW: { value: new Array(MAX_FACE_SEGMENTS).fill(0) },
    cySegN: { value: 0 },
    cyScalp: { value: new THREE.Vector4(0, 0, 0, 0) },
    cyHair: { value: new THREE.Color() },
    cyChrome: { value: new THREE.Color() },
    cyNeon: { value: new THREE.Color() },
    cyGlow: { value: 1 },
    cyTime: { value: 0 },
  };
}

const VERT_PARS = /* glsl */ `
varying vec3 vCyRest;
varying vec3 vCyW; // x: arm, y: tattoo forearm, z: head
uniform float cyArmJ[8]; uniform int cyArmN;
uniform float cyTatJ[4]; uniform int cyTatN;
uniform float cyHeadJ[4]; uniform int cyHeadN;
float cyJointW(vec4 si, vec4 sw, float j) {
  return sw.x * step(abs(si.x - j), 0.5) + sw.y * step(abs(si.y - j), 0.5) + sw.z * step(abs(si.z - j), 0.5) + sw.w * step(abs(si.w - j), 0.5);
}
`;

const VERT_MAIN = /* glsl */ `
#ifdef USE_SKINNING
  vCyRest = (bindMatrix * vec4(position, 1.0)).xyz;
  vCyW = vec3(0.0);
  for (int i = 0; i < 8; i++) { if (i < cyArmN) vCyW.x += cyJointW(skinIndex, skinWeight, cyArmJ[i]); }
  for (int i = 0; i < 4; i++) { if (i < cyTatN) vCyW.y += cyJointW(skinIndex, skinWeight, cyTatJ[i]); }
  for (int i = 0; i < 4; i++) { if (i < cyHeadN) vCyW.z += cyJointW(skinIndex, skinWeight, cyHeadJ[i]); }
#else
  vCyRest = position; vCyW = vec3(0.0);
#endif
`;

const FRAG_PARS = /* glsl */ `
varying vec3 vCyRest;
varying vec3 vCyW;
uniform vec3 cyArm[4]; uniform float cyArmStart; uniform int cyArmN;
uniform vec3 cyTat[2]; uniform int cyTatN;
uniform vec3 cySegA[${MAX_FACE_SEGMENTS}]; uniform vec3 cySegB[${MAX_FACE_SEGMENTS}]; uniform float cySegW[${MAX_FACE_SEGMENTS}]; uniform int cySegN;
uniform vec4 cyScalp; uniform vec3 cyHair; uniform vec3 cyChrome; uniform vec3 cyNeon; uniform float cyGlow; uniform float cyTime;
// Distance along the arm chain (x), distance to it (y), angle round it (z).
vec3 cyChain(vec3 p) {
  float best = 1e9; vec3 res = vec3(0.0); float acc = 0.0;
  for (int i = 0; i < 3; i++) {
    vec3 a = cyArm[i]; vec3 b = cyArm[i + 1]; vec3 ab = b - a; float L = max(length(ab), 1e-4);
    vec3 dir = ab / L; float t = clamp(dot(p - a, dir), 0.0, L); vec3 q = a + dir * t; float d = length(p - q);
    if (d < best) {
      best = d;
      vec3 r = normalize(cross(dir, vec3(0.0, 0.0, 1.0)) + vec3(1e-4));
      vec3 r2 = cross(dir, r); vec3 off = p - q;
      res = vec3(acc + t, d, atan(dot(off, r2), dot(off, r)));
    }
    acc += L;
  }
  return res;
}
float cyLine(float d, float w) { float aa = max(fwidth(d), 1e-5); return 1.0 - smoothstep(w * 0.5 - aa, w * 0.5 + aa, abs(d)); }
float cyHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
`;

/** Shared fragment code: computes cyChromeM / cyGlowM / cyScalpM for this fragment. */
const FRAG_MASKS = /* glsl */ `
  float cyChromeM = 0.0; float cyGlowM = 0.0; float cyScalpM = 0.0; float cyDark = 0.0;
  // No branches on varyings here: fwidth() needs uniform control flow.
  if (cyArmN > 0) {
    vec3 c = cyChain(vCyRest);
    float L0 = length(cyArm[1] - cyArm[0]); float L1 = L0 + length(cyArm[2] - cyArm[1]);
    float start = smoothstep(cyArmStart - 0.002, cyArmStart + 0.002, c.x);
    cyChromeM = start * smoothstep(0.45, 0.6, vCyW.x);
    // Neon joints (shoulder port, elbow, wrist) and dark panel seams.
    float joints = cyLine(c.x - cyArmStart - 0.004, 0.006) + cyLine(c.x - L0, 0.008) + cyLine(c.x - L1 + 0.01, 0.006);
    float panels = (c.x < L1 - 0.02) ? cyLine(mod(c.x - cyArmStart, 0.055) - 0.0275, 0.0016) : 0.0;
    float spine = (c.x < L1 - 0.02) ? cyLine(sin(c.z * 1.0) * c.y, 0.0022) + cyLine(sin(c.z - 2.1) * c.y, 0.0016) : 0.0;
    cyGlowM += cyChromeM * clamp(joints, 0.0, 1.0);
    cyDark = cyChromeM * clamp(panels + spine * 0.8, 0.0, 1.0) * (1.0 - clamp(joints, 0.0, 1.0));
  }
  if (cyTatN > 0) {
    vec3 a = cyTat[0]; vec3 b = cyTat[1]; vec3 ab = b - a; float L = length(ab); vec3 dir = ab / L;
    float s = dot(vCyRest - a, dir) / L;
    vec3 off = vCyRest - (a + dir * s * L);
    vec3 r = normalize(cross(dir, vec3(0.0, 0.0, 1.0)) + vec3(1e-4)); vec3 r2 = cross(dir, r);
    float ang = atan(dot(off, r2), dot(off, r)); float rad = length(off);
    float bands = cyLine((s - 0.30) * L, 0.0035) + cyLine((s - 0.34) * L, 0.0015) + cyLine((s - 0.86) * L, 0.0035);
    // Circuit traces between the bands, each with a jog halfway and a terminal dot.
    float traces = 0.0;
    float along = step(0.34, s) * step(s, 0.86);
    for (int k = 0; k < 5; k++) {
      float jog = s > 0.58 ? 0.3 : 0.0;
      float dA = mod(ang - float(k) * 1.2566 - jog + 3.14159, 6.28318) - 3.14159;
      traces += along * cyLine(dA * rad, 0.0016);
      // Jog: a short ring segment joining the two halves.
      float dJ = mod(ang - float(k) * 1.2566 - 0.15 + 3.14159, 6.28318) - 3.14159;
      traces += cyLine((s - 0.58) * L, 0.0016) * step(abs(dJ), 0.15);
      float dD = mod(ang - float(k) * 1.2566 - 0.3 + 3.14159, 6.28318) - 3.14159;
      traces += 1.0 - smoothstep(0.0022, 0.003, length(vec2((s - 0.74 - float(k) * 0.02) * L, dD * rad)));
    }
    cyGlowM += clamp(bands + traces, 0.0, 1.0) * smoothstep(0.5, 0.65, vCyW.y) * step(-0.05, s) * step(s, 1.05);
  }
  {
    float headW = smoothstep(0.45, 0.6, vCyW.z);
    for (int i = 0; i < ${MAX_FACE_SEGMENTS}; i++) {
      if (i >= cySegN) break;
      vec3 a = cySegA[i]; vec3 ab = cySegB[i] - a; float t = clamp(dot(vCyRest - a, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0);
      cyGlowM += cyLine(length(vCyRest - a - ab * t), cySegW[i]) * headW;
    }
    if (cyScalp.w > 0.0) {
      float line = cyScalp.x - (cyScalp.y - vCyRest.z) * cyScalp.z;
      cyScalpM = smoothstep(-0.004, 0.01, vCyRest.y - line) * cyScalp.w * smoothstep(0.5, 0.8, vCyW.z);
    }
  }
  cyGlowM = clamp(cyGlowM, 0.0, 1.0);
`;

function patchShader(shader: THREE.WebGLProgramParametersWithUniforms, uniforms: Uniforms, clothes: boolean) {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\n${VERT_PARS}`)
    .replace("#include <begin_vertex>", `#include <begin_vertex>\n${VERT_MAIN}`);
  shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${FRAG_PARS}`);
  if (clothes) {
    // Clothes: cut the sleeve away where the plated arm starts.
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <clipping_planes_fragment>",
      `#include <clipping_planes_fragment>
  if (cyArmN > 0 && vCyW.x > 0.45) { vec3 c = cyChain(vCyRest); if (c.x > cyArmStart + 0.012) discard; }`,
    );
    return;
  }
  shader.fragmentShader = shader.fragmentShader
    .replace(
      "#include <map_fragment>",
      `#include <map_fragment>
${FRAG_MASKS}
  vec3 cyStubble = cyHair * (0.55 + 0.25 * cyHash(floor(vCyRest * 900.0)));
  diffuseColor.rgb = mix(diffuseColor.rgb, cyStubble, cyScalpM);
  diffuseColor.rgb = mix(diffuseColor.rgb, cyChrome * (1.0 - 0.75 * cyDark), cyChromeM);
  diffuseColor.rgb = mix(diffuseColor.rgb, cyNeon, cyGlowM * 0.8);`,
    )
    .replace(
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.3, cyChromeM);`,
    )
    .replace(
      "#include <metalnessmap_fragment>",
      `#include <metalnessmap_fragment>
  metalnessFactor = mix(metalnessFactor, 0.55, cyChromeM);`,
    )
    .replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>
  float cyPulse = 0.85 + 0.15 * sin(cyTime * 2.2);
  totalEmissiveRadiance += cyNeon * cyGlowM * cyGlow * cyPulse;
  // A painted-on studio reflection so the plating reads as metal without an environment map.
  totalEmissiveRadiance += cyChromeM * (1.0 - cyDark) * cyChrome * (0.08 + 0.22 * smoothstep(-0.2, 0.9, normal.y));`,
    );
}

export type CyberSkinPatch = {
  update: (p: CyberSkinParams) => void;
  setTime: (t: number) => void;
  remove: () => void;
};

/**
 * Patch the body's skin material (and the clothes', for the sleeve cut).
 * Materials must be the vessel's own (HumanVessel clones them per build).
 */
export function patchCyberSkin(skin: THREE.Material[], clothes: THREE.Material[], params: CyberSkinParams): CyberSkinPatch {
  const uniforms = makeUniforms();
  const restore: (() => void)[] = [];
  const hook = (mat: THREE.Material, isClothes: boolean) => {
    const prevCompile = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey;
    mat.onBeforeCompile = (shader, renderer) => {
      prevCompile.call(mat, shader, renderer);
      patchShader(shader, uniforms, isClothes);
    };
    mat.customProgramCacheKey = () => `${prevKey.call(mat)}|anima-cyber-${isClothes ? "c" : "s"}1`;
    mat.needsUpdate = true;
    restore.push(() => {
      mat.onBeforeCompile = prevCompile;
      mat.customProgramCacheKey = prevKey;
      mat.needsUpdate = true;
    });
  };
  skin.forEach((m) => hook(m, false));
  clothes.forEach((m) => hook(m, true));

  const update = (p: CyberSkinParams) => {
    const fill = (arr: number[], src: number[]) => arr.forEach((_, i) => (arr[i] = i < src.length ? src[i] : -1));
    fill(uniforms.cyArmJ.value, p.armJoints);
    uniforms.cyArmN.value = Math.min(8, p.armJoints.length);
    p.armChain.forEach((v, i) => uniforms.cyArm.value[i].copy(v));
    uniforms.cyArmStart.value = p.armStart;
    fill(uniforms.cyTatJ.value, p.tattooJoints);
    uniforms.cyTatN.value = Math.min(4, p.tattooJoints.length);
    p.tattooAxis.forEach((v, i) => uniforms.cyTat.value[i].copy(v));
    fill(uniforms.cyHeadJ.value, p.headJoints);
    uniforms.cyHeadN.value = Math.min(4, p.headJoints.length);
    const segs = p.faceSegments.slice(0, MAX_FACE_SEGMENTS);
    segs.forEach((s, i) => {
      uniforms.cySegA.value[i].copy(s.a);
      uniforms.cySegB.value[i].copy(s.b);
      uniforms.cySegW.value[i] = s.width;
    });
    uniforms.cySegN.value = segs.length;
    if (p.scalp) {
      uniforms.cyScalp.value.set(p.scalp.frontY, p.scalp.frontZ, p.scalp.slope, p.scalp.strength);
      uniforms.cyHair.value.copy(p.scalp.color);
    } else uniforms.cyScalp.value.set(0, 0, 0, 0);
    uniforms.cyChrome.value.copy(p.chrome);
    uniforms.cyNeon.value.copy(p.neon);
    uniforms.cyGlow.value = p.glow;
  };
  update(params);
  return {
    update,
    setTime: (t) => (uniforms.cyTime.value = t),
    remove: () => restore.forEach((r) => r()),
  };
}

/** Iris centres and radius in the MakeHuman eye texture (UV, y down), both eyes. */
export const IRIS_UV = [
  { u: 0.705, v: 0.295, r: 0.113 },
  { u: 0.289, v: 0.71, r: 0.114 },
] as const;

/**
 * Emissive mask for the MakeHuman eye texture: the two irises lit, pupil and
 * sclera dark. Geometric (from the texture layout), so it works on any
 * recoloured iris. Null without a DOM.
 */
export function irisGlowTexture(size = 256): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, size, size);
  for (const { u, v, r } of IRIS_UV) {
    const g = ctx.createRadialGradient(u * size, v * size, r * size * 0.3, u * size, v * size, r * size);
    g.addColorStop(0, "rgba(255,255,255,0.35)");
    g.addColorStop(0.15, "#fff");
    g.addColorStop(0.85, "#fff");
    g.addColorStop(1, "#000");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(u * size, v * size, r * size, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#000";
    ctx.beginPath();
    ctx.arc(u * size, v * size, r * size * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
