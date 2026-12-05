// Embed the MediaPipe-landmark → head-surface map into a MakeHuman vessel GLB.
//   node face-map.mjs in.glb out.glb
// The map lands in the default scene's extras as `animaFace` (three.js:
// gltf.scene.userData.animaFace): 478 world-space rest-pose points in metres,
// null where a landmark's ray missed the head (jaw silhouette).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "../../artifacts/anima-protocol");
const [, , inp, out] = process.argv;
if (!inp || !out) throw new Error("usage: node face-map.mjs in.glb out.glb");

const routes = [
  ["/three/", path.join(app, "node_modules/three/")],
  ["/tv/", path.join(app, "node_modules/@mediapipe/tasks-vision/")],
  ["/mediapipe/", path.join(app, "public/mediapipe/")],
];
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".wasm": "application/wasm" };
const server = createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  let file = null;
  if (url === "/" || url === "/face-map.html") file = path.join(here, "face-map.html");
  else if (url === "/model.glb") file = path.resolve(inp);
  else for (const [prefix, dir] of routes) if (url.startsWith(prefix)) file = path.join(dir, url.slice(prefix.length));
  try {
    if (!file) throw new Error("not found");
    const body = await readFile(file);
    res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    res.end(body);
  } catch {
    res.statusCode = 404;
    res.end();
  }
}).listen(0);
const port = server.address().port;

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader"] });
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(`http://127.0.0.1:${port}/face-map.html?f=/model.glb`);
  await page.waitForFunction(() => window.__done, null, { timeout: 180_000 });
  const result = await page.evaluate(() => window.__done);
  if (result.error) throw new Error(result.error);
  if (result.n !== 478 || result.miss > 12) throw new Error(`bad face map: n=${result.n} miss=${result.miss}`);
  if (process.env.FACE_MAP_PNG) await page.screenshot({ path: process.env.FACE_MAP_PNG });

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(inp);
  const scene = doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0];
  scene.setExtras({ ...scene.getExtras(), animaFace: { version: 1, points: result.points } });
  await io.write(out, doc);
  console.log(`${out}: ${result.n} landmarks, ${result.miss} missed`);
} finally {
  await browser.close();
  server.close();
}
