# Realistic vessel bodies (MakeHuman / MPFB2, headless)

Builds a rigged, clothed, realistic human as a web-ready GLB for the vessel
renderer, with no Blender UI and no GPU. Everything used is free to ship:

- **MakeHuman system assets** (body, skins, eyes, brows, lashes, hair, clothes): CC0.
- **MPFB2** (the Blender add-on that assembles them): GPL code, run as a tool only —
  nothing from it is bundled into the app.
- **Rig `cmu_mb`** (31 bones): same skeleton as the CMU motion-capture library,
  so CMU clips (free for any use) play without retargeting.

## Setup (once)

```bash
python3 -m venv venv && ./venv/bin/pip install bpy          # Blender as a Python module
git clone --depth 1 https://github.com/makehumancommunity/mpfb2
# MakeHuman system assets pack (CC0) unzipped into $MPFB_HOME/data/
#   -> data/{skins,eyes,eyebrows,eyelashes,hair,clothes,...}
(cd scripts/vessel-humans && npm i @gltf-transform/core @gltf-transform/functions @gltf-transform/extensions sharp)
```

## Build

```bash
export MPFB_SRC=$PWD/mpfb2/src/mpfb MPFB_HOME=$PWD/mpfb-home
./venv/bin/python -I scripts/vessel-humans/build_human.py \
  '{"out":"raw.glb","hair":"long01","clothes":["female_casualsuit01","shoes01"],
    "macro":{"gender":0.0,"age":0.5,"muscle":0.5,"weight":0.45,"height":0.55}}'
node scripts/vessel-humans/finish.mjs raw.glb web.glb 1024
# Embed the face map used by "Match profile photo" (needs public/mediapipe:
#   node artifacts/anima-protocol/scripts/fetch-mediapipe-assets.mjs --face-only)
node scripts/vessel-humans/face-map.mjs web.glb artifacts/anima-protocol/public/vessels/humans/female.glb
```

`face-map.mjs` renders the bare head front-on (headless Chromium), runs the same
MediaPipe Face Landmarker the app uses, raycasts each of the 478 landmarks onto
the head and stores the points in the GLB (`scene.extras.animaFace`).

Shipped bases (`public/vessels/humans/`):

| File | Build |
| --- | --- |
| `female.glb` | `skin` young_caucasian_female, `hair` long01, `clothes` female_casualsuit01 + shoes01, macro gender 0 / age 0.5 / muscle 0.5 / weight 0.45 / height 0.5 |
| `male.glb` | `skin` young_caucasian_male, `hair` short02, `clothes` male_casualsuit01 + shoes02, macro gender 1 / age 0.5 / muscle 0.55 / weight 0.5 / height 0.55 |

`build_human.py` keys: `macro` (MakeHuman 0–1 sliders: gender 0 = female),
`race` ({asian, caucasian, african}), `skin` (folder under `skins/`),
`eyebrows`, `hair`, `clothes` (folders), `rig` (`cmu_mb` default; also
`game_engine`, `mixamo`, `default`).

What the build does beyond MPFB defaults:

- bakes the shape targets, deletes the helper geometry (joint cubes, tights,
  eye/teeth helpers), and permanently removes the skin hidden under clothes
  (MPFB only masks it — exported as-is the body pokes through);
- `finish.mjs` sets alpha modes (everything exports as BLEND, which breaks
  depth sorting: OPAQUE for skin/clothes, MASK for hair/brows/lashes) and
  re-encodes textures to 1024 px WebP: 20 MB → about 2 MB.
