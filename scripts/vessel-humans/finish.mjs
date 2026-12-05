// Post-process a MakeHuman GLB for the web: correct alpha modes, smaller textures.
//   node finish.mjs in.glb out.glb [size=1024] [hairSize=512]
// Hair textures get their own (smaller) size: a base ships several hair meshes
// (one shown at a time), and hair cards read fine at half resolution.
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { textureCompress, prune, dedup } from "@gltf-transform/functions";
import sharp from "sharp";
const [,, inp, out, size = "1024", hairSize = "512"] = process.argv;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(inp);
// Hair assets (MakeHuman hair folders) plus brows and lashes are alpha cut-outs.
const HAIR = /long0|short0|bob0|ponytail|braid|afro/i;
const CUTOUT = /eyebrow|eyelash|hair|long|short|bob|ponytail|braid|afro/i;
for (const m of doc.getRoot().listMaterials()) {
  const n = m.getName();
  if (CUTOUT.test(n)) { m.setAlphaMode("MASK"); m.setAlphaCutoff(0.4); m.setDoubleSided(true); }
  else { m.setAlphaMode("OPAQUE"); m.setDoubleSided(false); }
  m.setRoughnessFactor(/eye|low-poly|high-poly/.test(n) ? 0.2 : 0.75);
}
// Core-glTF vertex packing (no extension needed): skin weights as normalized
// bytes (each vertex still sums to exactly 255), UVs as normalized shorts.
for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
  const w = prim.getAttribute("WEIGHTS_0");
  if (w && w.getComponentType() === 5126) {
    const src = w.getArray(), dst = new Uint8Array(src.length);
    for (let i = 0; i < src.length; i += 4) {
      const sum = src[i] + src[i + 1] + src[i + 2] + src[i + 3] || 1;
      let big = i, total = 0;
      for (let k = i; k < i + 4; k++) {
        dst[k] = Math.round((src[k] / sum) * 255);
        total += dst[k];
        if (src[k] > src[big]) big = k;
      }
      dst[big] += 255 - total;
    }
    w.setArray(dst).setNormalized(true);
  }
  const uv = prim.getAttribute("TEXCOORD_0");
  if (uv && uv.getComponentType() === 5126) {
    const src = uv.getArray();
    if (src.every((v) => v >= 0 && v <= 1)) {
      uv.setArray(Uint16Array.from(src, (v) => Math.round(v * 65535))).setNormalized(true);
    }
  }
}
await doc.transform(dedup(), prune(),
  textureCompress({ encoder: sharp, targetFormat: "webp", resize: [+hairSize, +hairSize], quality: 85, pattern: HAIR }),
  textureCompress({ encoder: sharp, targetFormat: "webp", resize: [+size, +size], quality: 85,
    pattern: new RegExp(`^(?!.*(${HAIR.source})).*$`, "i") }));
await io.write(out, doc);
for (const t of doc.getRoot().listTextures()) console.log(t.getName(), t.getMimeType(), t.getImage().byteLength);
