/**
 * three.js side of the realistic-vessel photo match (maths in ./faceFit):
 *
 * - `humanParts` finds the body, eyes, brows, lashes, hair and clothes of a
 *   MakeHuman vessel GLB (scripts/vessel-humans);
 * - `deformToFit` bends every part with the photo's face field (eyeballs move
 *   rigidly) on cloned geometry, so the shared GLB cache is never touched;
 * - `skinGain` / `bakeFaceTexture` tint the whole skin to the photo (or the
 *   chosen skin tone) and paint the photo's face into the face skin.
 *
 * Everything runs on the user's device; the photo never leaves the browser.
 */
import * as THREE from "three";
import { evaluateFaceFit, insideFitBounds, type FaceFit } from "./faceFit";

export type HumanParts = {
  body: THREE.Mesh;
  eyes: THREE.Mesh[];
  brows: THREE.Mesh[];
  lashes: THREE.Mesh[];
  hair: THREE.Mesh[];
  clothes: THREE.Mesh[];
};

const isMesh = (o: THREE.Object3D): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true;

function firstMaterial(m: THREE.Mesh): THREE.Material {
  return Array.isArray(m.material) ? m.material[0] : m.material;
}

/** Part meshes of a MakeHuman vessel (body node is named "Human"). */
export function humanParts(root: THREE.Object3D): HumanParts | null {
  let body: THREE.Mesh | null = null;
  const parts: Omit<HumanParts, "body"> = { eyes: [], brows: [], lashes: [], hair: [], clothes: [] };
  root.traverse((o) => {
    if (!isMesh(o)) return;
    if (o.name === "Human") body = o;
    else if (/low-poly|high-poly/i.test(o.name)) parts.eyes.push(o);
    else if (/eyebrow/i.test(o.name)) parts.brows.push(o);
    else if (/eyelash/i.test(o.name)) parts.lashes.push(o);
    else if (firstMaterial(o).alphaTest > 0) parts.hair.push(o);
    else parts.clothes.push(o);
  });
  return body ? { body, ...parts } : null;
}

export type FaceBake = {
  /** Per body vertex: where it is in the photo (0..1, y down) and how much of the photo to show. */
  photoUv: Float32Array;
  mask: Float32Array;
  /** 1 inside the photo's mouth opening: painted with lip colour instead of the photo. */
  fill: Float32Array;
};

/**
 * Bend the head to the fitted face. Call at rest pose (before any bone
 * moves), once per fresh clone. Returns the body's photo projection.
 */
export function deformToFit(root: THREE.Object3D, parts: HumanParts, fit: FaceFit): FaceBake {
  root.updateMatrixWorld(true);
  const out = new Float64Array(8);
  const v = new THREE.Vector3();
  const count = parts.body.geometry.getAttribute("position").count;
  const bake: FaceBake = { photoUv: new Float32Array(count * 2), mask: new Float32Array(count), fill: new Float32Array(count) };

  const bend = (mesh: THREE.Mesh, onBody: boolean) => {
    mesh.geometry = mesh.geometry.clone();
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    const toWorld = mesh.matrixWorld;
    const toLocal = toWorld.clone().invert();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
      if (!insideFitBounds(fit, v.x, v.y, v.z)) continue;
      evaluateFaceFit(fit, v.x, v.y, v.z, out);
      if (onBody) {
        bake.photoUv[i * 2] = out[3];
        bake.photoUv[i * 2 + 1] = out[4];
        bake.mask[i] = out[5];
        bake.fill[i] = out[7];
      }
      v.set(v.x + out[0], v.y + out[1], v.z + out[2]).applyMatrix4(toLocal);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    pos.needsUpdate = true;
    mesh.geometry.computeBoundingSphere();
  };

  bend(parts.body, true);
  for (const m of [...parts.brows, ...parts.lashes, ...parts.hair, ...parts.clothes]) bend(m, false);

  // Eyeballs move as wholes (a field would squash them): one shift per eye.
  for (const mesh of parts.eyes) {
    mesh.geometry = mesh.geometry.clone();
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    const toWorld = mesh.matrixWorld;
    const toLocal = toWorld.clone().invert();
    const sums = [new THREE.Vector3(), new THREE.Vector3()];
    const counts = [0, 0];
    const side = new Uint8Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
      side[i] = v.x >= 0 ? 0 : 1;
      sums[side[i]].add(v);
      counts[side[i]]++;
    }
    const shifts = sums.map((s, k) => {
      if (!counts[k]) return new THREE.Vector3();
      s.divideScalar(counts[k]);
      evaluateFaceFit(fit, s.x, s.y, s.z, out);
      return new THREE.Vector3(out[0], out[1], out[2]);
    });
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toWorld).add(shifts[side[i]]).applyMatrix4(toLocal);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    pos.needsUpdate = true;
    mesh.geometry.computeBoundingSphere();
  }
  return bake;
}

type Drawable = CanvasImageSource & { width: number; height: number };

function pixels(img: Drawable, maxSide: number): { data: Uint8ClampedArray; w: number; h: number } | null {
  if (typeof document === "undefined" || !img.width || !img.height) return null;
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h).data, w, h };
}

const toLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function sampleAt(p: { data: Uint8ClampedArray; w: number; h: number }, u: number, v: number): [number, number, number] | null {
  const x = Math.floor(u * p.w), y = Math.floor(v * p.h);
  if (x < 0 || y < 0 || x >= p.w || y >= p.h) return null;
  const i = (y * p.w + x) * 4;
  return [toLinear(p.data[i]), toLinear(p.data[i + 1]), toLinear(p.data[i + 2])];
}

/** Median linear colour of the base skin over the face (texture UVs of face-interior vertices). */
function faceSamples(body: THREE.Mesh, bake: FaceBake | null, base: Drawable, photo: Drawable | null) {
  const uv = body.geometry.getAttribute("uv") as THREE.BufferAttribute | undefined;
  const b = pixels(base, 512);
  const p = photo ? pixels(photo, 768) : null;
  const baseRgb: number[][] = [[], [], []];
  const photoRgb: number[][] = [[], [], []];
  if (!uv || !b) return null;
  for (let i = 0; i < uv.count; i++) {
    if (bake && (bake.mask[i] < 0.85 || bake.fill[i] > 0.1)) continue;
    const bs = sampleAt(b, uv.getX(i), uv.getY(i));
    if (!bs) continue;
    if (p && bake) {
      const ps = sampleAt(p, bake.photoUv[i * 2], bake.photoUv[i * 2 + 1]);
      if (!ps) continue;
      ps.forEach((c, k) => photoRgb[k].push(c));
    }
    bs.forEach((c, k) => baseRgb[k].push(c));
  }
  if (baseRgb[0].length < 20) return null;
  return { base: baseRgb.map(median), photo: photoRgb[0].length >= 20 ? photoRgb.map(median) : null };
}

const clampGain = (g: number) => Math.min(3, Math.max(0.06, g));

/**
 * Multiplier (linear RGB) that turns the base skin texture into the target
 * skin: the photo's face skin when baked, else the chosen tone (#rrggbb).
 */
export function skinGain(parts: HumanParts, base: Drawable, opts: { bake?: FaceBake | null; photo?: Drawable | null; tone?: string }): THREE.Color {
  const s = faceSamples(parts.body, opts.bake ?? null, base, opts.photo ?? null);
  if (!s) return new THREE.Color(1, 1, 1);
  let target: number[];
  if (s.photo) target = s.photo;
  else if (opts.tone) {
    const c = new THREE.Color(opts.tone); // three converts #hex to linear working space
    target = [c.r, c.g, c.b];
  } else return new THREE.Color(1, 1, 1);
  return new THREE.Color(...target.map((t, k) => clampGain(t / Math.max(1e-4, s.base[k]))) as [number, number, number]);
}

/** Multiplier (linear) that takes a hair/brow texture's average colour to `hex`. */
export function hairGain(texture: Drawable, hex: string): THREE.Color {
  const p = pixels(texture, 128);
  const target = new THREE.Color(hex);
  if (!p) return target;
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < p.data.length; i += 4) {
    if (p.data[i + 3] < 128) continue;
    sum[0] += toLinear(p.data[i]);
    sum[1] += toLinear(p.data[i + 1]);
    sum[2] += toLinear(p.data[i + 2]);
    n++;
  }
  if (!n) return target;
  return new THREE.Color(
    Math.min(4, target.r / Math.max(1e-3, sum[0] / n)),
    Math.min(4, target.g / Math.max(1e-3, sum[1] / n)),
    Math.min(4, target.b / Math.max(1e-3, sum[2] / n)),
  );
}

function medianColor(samples: [number, number, number][], lo = 0, hi = 1): THREE.Color | null {
  if (samples.length < 4) return null;
  const byLum = [...samples].sort((a, b) => a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722 - (b[0] * 0.2126 + b[1] * 0.7152 + b[2] * 0.0722));
  const band = byLum.slice(Math.floor(byLum.length * lo), Math.max(Math.floor(byLum.length * lo) + 1, Math.ceil(byLum.length * hi)));
  return new THREE.Color(median(band.map((c) => c[0])), median(band.map((c) => c[1])), median(band.map((c) => c[2])));
}

/** Lip colour of the photo (linear), sampled on the lips around the mouth. */
export function lipColor(photo: Drawable, fit: FaceFit): THREE.Color | null {
  const p = pixels(photo, Math.max(photo.width, photo.height));
  if (!p) return null;
  const k = p.w / fit.image.w;
  const out: [number, number, number][] = [];
  for (const [x, y] of fit.lipPoints) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const c = sampleAt(p, (x * k + dx) / p.w, (y * k + dy) / p.h);
        if (c) out.push(c);
      }
    }
  }
  return medianColor(out, 0.2, 0.9);
}

/** Iris colour of the photo (linear): mid-luminance pixels of both irises (no pupil, no catchlight). */
export function irisColor(photo: Drawable, fit: FaceFit): THREE.Color | null {
  if (!fit.irises.length) return null;
  const p = pixels(photo, Math.max(photo.width, photo.height));
  if (!p) return null;
  const k = p.w / fit.image.w;
  const out: [number, number, number][] = [];
  for (const iris of fit.irises) {
    const r = iris.r * k * 0.8;
    if (r < 1.5) continue;
    for (let y = -r; y <= r; y++) {
      for (let x = -r; x <= r; x++) {
        const d = Math.hypot(x, y) / r;
        if (d > 1 || d < 0.35) continue;
        const c = sampleAt(p, (iris.x * k + x) / p.w, (iris.y * k + y) / p.h);
        if (c) out.push(c);
      }
    }
  }
  return medianColor(out, 0.35, 0.85);
}

/**
 * The eye texture with its iris recoloured (sclera, pupil and shading kept):
 * saturated, non-white texels take the target hue at their own brightness.
 */
export function recolorIris(texture: Drawable, target: THREE.Color): THREE.CanvasTexture | null {
  if (typeof document === "undefined" || !texture.width) return null;
  const size = Math.min(512, texture.width);
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(texture, 0, 0, size, size);
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  const lumOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Reference brightness of the original iris.
  const irisLums: number[] = [];
  const weight = new Float32Array(size * size);
  for (let i = 0, px = 0; i < d.length; i += 4, px++) {
    const r = toLinear(d[i]), g = toLinear(d[i + 1]), b = toLinear(d[i + 2]);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = mx > 0 ? (mx - mn) / mx : 0;
    const w = smooth01((sat - 0.25) / 0.25) * smooth01((0.75 - mx) / 0.2);
    weight[px] = w;
    if (w > 0.8) irisLums.push(lumOf(r, g, b));
  }
  const ref = Math.max(1e-3, median(irisLums));
  const tl = lumOf(target.r, target.g, target.b);
  const enc = (v: number) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
  for (let i = 0, px = 0; i < d.length; i += 4, px++) {
    const w = weight[px];
    if (w <= 0) continue;
    const r = toLinear(d[i]), g = toLinear(d[i + 1]), b = toLinear(d[i + 2]);
    // Keep the texel's detail (its brightness relative to the iris), take the target colour.
    const k = (lumOf(r, g, b) / ref) * (tl > 0 ? 1 : 0);
    const nr = Math.min(1, target.r * k), ng = Math.min(1, target.g * k), nb = Math.min(1, target.b * k);
    d[i] = enc(r + (nr - r) * w);
    d[i + 1] = enc(g + (ng - g) * w);
    d[i + 2] = enc(b + (nb - b) * w);
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const smooth01 = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

const BASE_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const BASE_FRAG = /* glsl */ `
uniform sampler2D map; uniform vec3 gain; varying vec2 vUv;
void main() { vec4 c = texture2D(map, vUv); gl_FragColor = vec4(c.rgb * gain, 1.0); }`;
const FACE_VERT = /* glsl */ `
attribute vec2 photoUv; attribute float mask; attribute float fill;
varying vec2 vPhoto; varying float vMask; varying float vFill;
void main() { vPhoto = photoUv; vMask = mask; vFill = fill; gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`;
const FACE_FRAG = /* glsl */ `
uniform sampler2D photo; uniform vec3 lip; varying vec2 vPhoto; varying float vMask; varying float vFill;
void main() { gl_FragColor = vec4(mix(texture2D(photo, vPhoto).rgb, lip, vFill), vMask); }`;

/**
 * Bake the body's colour map: base skin × gain, with the photo painted over
 * the face (by the body's own UVs). Returns a render target the caller owns.
 */
export function bakeFaceTexture(
  gl: THREE.WebGLRenderer,
  body: THREE.Mesh,
  baseMap: THREE.Texture,
  photo: THREE.Texture,
  bake: FaceBake,
  gain: THREE.Color,
  lip: THREE.Color = new THREE.Color(0.35, 0.12, 0.1),
): THREE.WebGLRenderTarget {
  const img = baseMap.image as { width?: number; height?: number } | undefined;
  const w = img?.width || 1024, h = img?.height || 1024;
  const target = new THREE.WebGLRenderTarget(w, h, {
    colorSpace: THREE.SRGBColorSpace,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });
  target.texture.anisotropy = 4;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const scene = new THREE.Scene();

  // Full-screen quad whose uv equals the glTF uv of each texel (see FACE_VERT).
  const quad = new THREE.BufferGeometry();
  quad.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  quad.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const baseMat = new THREE.ShaderMaterial({
    uniforms: { map: { value: baseMap }, gain: { value: new THREE.Vector3(gain.r, gain.g, gain.b) } },
    vertexShader: BASE_VERT,
    fragmentShader: BASE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const baseMesh = new THREE.Mesh(quad, baseMat);
  baseMesh.frustumCulled = false;
  baseMesh.renderOrder = 0;
  scene.add(baseMesh);

  // Only triangles that show some photo.
  const src = body.geometry;
  const index = src.getIndex();
  const tri: number[] = [];
  const n = index ? index.count : src.getAttribute("position").count;
  for (let i = 0; i < n; i += 3) {
    const a = index ? index.getX(i) : i, b = index ? index.getX(i + 1) : i + 1, c = index ? index.getX(i + 2) : i + 2;
    if (bake.mask[a] > 0 || bake.mask[b] > 0 || bake.mask[c] > 0) tri.push(a, b, c);
  }
  const face = new THREE.BufferGeometry();
  face.setAttribute("position", src.getAttribute("position"));
  face.setAttribute("uv", src.getAttribute("uv"));
  face.setAttribute("photoUv", new THREE.BufferAttribute(bake.photoUv, 2));
  face.setAttribute("mask", new THREE.BufferAttribute(bake.mask, 1));
  face.setAttribute("fill", new THREE.BufferAttribute(bake.fill, 1));
  face.setIndex(tri);
  const faceMat = new THREE.ShaderMaterial({
    uniforms: { photo: { value: photo }, lip: { value: new THREE.Vector3(lip.r, lip.g, lip.b) } },
    vertexShader: FACE_VERT,
    fragmentShader: FACE_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  });
  const faceMesh = new THREE.Mesh(face, faceMat);
  faceMesh.frustumCulled = false;
  faceMesh.renderOrder = 1;
  scene.add(faceMesh);

  const prev = gl.getRenderTarget();
  const prevAutoClear = gl.autoClear;
  gl.autoClear = true;
  gl.setRenderTarget(target);
  gl.render(scene, camera);
  gl.setRenderTarget(prev);
  gl.autoClear = prevAutoClear;

  quad.dispose();
  face.dispose();
  baseMat.dispose();
  faceMat.dispose();
  return target;
}
