// Post-process a MakeHuman GLB for the web: correct alpha modes, smaller textures.
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { textureCompress, prune, dedup, weld } from "@gltf-transform/functions";
import sharp from "sharp";
const [,, inp, out, size = "1024"] = process.argv;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(inp);
const CUTOUT = /eyebrow|eyelash|hair|long|short|bob|ponytail|braid|afro/i;
for (const m of doc.getRoot().listMaterials()) {
  const n = m.getName();
  if (CUTOUT.test(n)) { m.setAlphaMode("MASK"); m.setAlphaCutoff(0.4); m.setDoubleSided(true); }
  else { m.setAlphaMode("OPAQUE"); m.setDoubleSided(false); }
  m.setRoughnessFactor(/eye|low-poly|high-poly/.test(n) ? 0.2 : 0.75);
}
await doc.transform(dedup(), prune(),
  textureCompress({ encoder: sharp, targetFormat: "webp", resize: [+size, +size], quality: 85 }));
await io.write(out, doc);
for (const t of doc.getRoot().listTextures()) console.log(t.getName(), t.getMimeType(), t.getImage().byteLength);
