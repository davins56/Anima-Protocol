# Photo-to-vessel (experiment 1)

In-house, on-device pipeline that turns one locked frontal photo into a rigged-face GLB for the
`config.model.kind = "gltf"` vessel slot. No outside avatar providers; the photo never leaves the tab.

## Run the lab

```bash
node scripts/fetch-mediapipe-assets.mjs   # once: copies the WASM, downloads + checksums the .task models into public/mediapipe/ (gitignored)
pnpm dev                                  # then open /vessel/lab
```

`/vessel/lab` only exists in `vite dev` (or a build with `VITE_VESSEL_LAB=1`); production builds compile it out.
Production builds keep the wasm runtime and the face model (fetched with `--face-only` at build start) for the
studio's realistic-body photo match below, and drop the pose model.

## Realistic body + "Match profile photo" (Vessel Studio)

Body style → **Realistic · female / male** renders a rigged MakeHuman body (`public/vessels/humans/*.glb`, CC0,
built by `scripts/vessel-humans`). **Match profile photo** runs the Face Landmarker on the companion's
`avatar_url` in the browser and saves `config.photo` = `{ photo, lm, w, h }` (478 landmarks, ~3.8 KB base64).
Every device then fits the head itself (`components/vessel/HumanVessel.tsx`):

- `lib/vessel/human/faceFit.ts` (pure): the GLB's `animaFace` map (where each landmark sits on the head) +
  the photo landmarks → a Gaussian-RBF displacement field (photo proportions at the base head's size; eyelid
  rings and inner lips move rigidly, so open eyes / a smile are not baked in) and a head → photo-pixel map
  with a face-oval mask that cuts out the eyes and mouth opening.
- `lib/vessel/human/humanFace.ts`: bends body / hair / brows / lashes / clothes on cloned geometry (eyeballs
  move whole), bakes the skin map (base skin × photo-matched gain, photo painted over the face, mouth opening
  filled with the photo's lip colour), recolours the irises from the photo.

Without a photo the skin follows `skinTone` and the irises `eyes.color`; hair and brows follow `hair.color`.
Best results: front-facing photo, relaxed or closed mouth.

1. Pick a frontal photo (fictional or consenting likeness only).
2. Face Landmarker (478 points, 52 ARKit blendshapes) + Pose Landmarker (33 points) run on-device and are overlaid.
3. **Build head** fits `lib/vessel/photoFit` → GLB (blob URL) → Vessel Studio canvas (`VesselCanvas focus="head"`).
   Pose buttons pin morphs (blink / jaw / smile); idle runs the blink loop; talk drives `jawOpen` from speech openness.

## Pieces

| File | What |
| --- | --- |
| `src/lib/vessel/photoFit/landmarker.ts` | Lazy MediaPipe tasks-vision loader, local asset paths only |
| `src/lib/vessel/photoFit/headFit.ts` | Pure fitter: landmarks → pose-removed face mesh (canonical topology), frontal UV projection, procedural cranium, mouth cavity, ARKit morph deltas |
| `src/lib/vessel/photoFit/headMesh.ts` | three.js mesh + photo texture + cranium vertex colours, GLB export |
| `src/lib/vessel/photoFit/faceTopology.data.ts` | MediaPipe canonical face model (Apache 2.0), generated |
| `src/lib/vessel/arkitFace.ts`, `components/vessel/useArkitFace.ts` | Drives ARKit morphs on any plain GLB vessel (blink loop, smile from Expression, jaw from speech) |

## Licensing

MediaPipe tasks-vision, its models and the canonical face mesh: Apache 2.0. Everything else is authored here.
Not used (non-commercial or restrictive): FLAME, SMPL-X, DECA, EMOCA, MICA, MB-Lab, TRELLIS nvdiffrast/nvdiffrec, Hunyuan3D.
