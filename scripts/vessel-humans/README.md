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
  '{"out":"raw.glb","hair":"long01",
    "hairs":["long01","bob01","short03","braid01","ponytail01","afro01","short02","short04"],
    "clothes":["female_casualsuit01","shoes01"],
    "macro":{"gender":0.0,"age":0.5,"muscle":0.5,"weight":0.45,"height":0.5}}'
node scripts/vessel-humans/finish.mjs raw.glb web.glb 1024 512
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
| `female.glb` (2.7 MB) | `skin` young_caucasian_female, `hair` long01, `hairs` (all eight below), `clothes` female_casualsuit01 + shoes01, macro gender 0 / age 0.5 / muscle 0.5 / weight 0.45 / height 0.5 |
| `male.glb` (2.8 MB) | `skin` young_caucasian_male, `hair` short02, `hairs` (all eight below), `clothes` male_casualsuit01 + shoes02, macro gender 1 / age 0.5 / muscle 0.55 / weight 0.5 / height 0.55 |

Both carry every hair the app can switch to — `long01 bob01 short03 braid01
ponytail01 afro01 short02 short04` — as separate meshes (`Human.<asset>`, in
three.js `Human<asset>`). At runtime `applyHumanStyle`
(`src/lib/vessel/human/humanStyle.ts`) shows the one for `config.hair.style`
and recolours the clothes to `config.outfit`:

| `hair.style` | asset | extra (HumanCyberware) |
| --- | --- | --- |
| long | long01 | |
| bob | bob01 | |
| pixie | short03 | |
| braid | braid01 | |
| ponytail | ponytail01 | |
| wild | afro01 | |
| bun | short04 | bun with a neon-tipped pin |
| undercut | short02 | stubble scalp |
| mohawk | none | crest of blades, stubble scalp |

Cyberware, accessories and outfit details (`src/components/vessel/HumanCyberware.tsx`)
are built at runtime from these bodies' vertices, bones and face map; nothing
for them is baked into the GLBs.

`build_human.py` keys: `macro` (MakeHuman 0–1 sliders: gender 0 = female),
`race` ({asian, caucasian, african}), `skin` (folder under `skins/`),
`eyebrows`, `hair`, `hairs` (list; several hair meshes in one body), `clothes` (folders), `rig` (`cmu_mb` default; also
`game_engine`, `mixamo`, `default`).

What the build does beyond MPFB defaults:

- bakes the shape targets, deletes the helper geometry (joint cubes, tights,
  eye/teeth helpers), and permanently removes the skin hidden under clothes
  (MPFB only masks it — exported as-is the body pokes through);
- `finish.mjs` sets alpha modes (everything exports as BLEND, which breaks
  depth sorting: OPAQUE for skin/clothes, MASK for hair/brows/lashes),
  packs skin weights as normalized bytes and in-range UVs as normalized
  shorts (core glTF, no extension), and re-encodes textures to WebP: 1024 px,
  hair 512 px (a base carries eight hairs): 45 MB → under 3 MB.
- `face-map.mjs` hides every hair mesh (`long0|short0|bob0|ponytail|braid|afro`)
  before it detects the face.

## Animation

Idle / walk / run for both bodies come from the **CMU Graphics Lab Motion
Capture Database** (mocap.cs.cmu.edu, created with funding from NSF
EIA-0196217; free for any use, credited in the asset). `build_anims.py`
(numpy only, no Blender) turns ASF/AMC takes into
`artifacts/anima-protocol/public/vessels/humans/anims.json` (~80 KB):

```bash
mkdir -p cmu && cd cmu
for f in 82/82.asf 82/82_08.amc 16/16.asf 16/16_15.amc 16/16_35.amc; do
  curl -sO "http://mocap.cs.cmu.edu/subjects/$f"; done
cd .. && python3 -I scripts/vessel-humans/build_anims.py cmu \
  artifacts/anima-protocol/public/vessels/humans/anims.json
```

| Clip | Take | Notes |
| --- | --- | --- |
| `idle` | 82_08 "stand still" | ~7 s calm loop; neck/head centred on the torso, a third of the glancing kept |
| `walk` | 16_15 "walk" | one right-heel-to-right-heel cycle, 1.2 s, 1.10 m/s |
| `run` | 16_35 "run/jog" | one cycle, 0.8 s, 2.82 m/s |

Each clip is in place (straight-line travel removed, sway and bob kept), faces
+z, loops (end-to-start error spread over the cycle), is resampled to 30 fps and
records its natural speed in hip heights per second. Walk and run start on the
same foot event so the app can blend them on one phase.

The asset stores world-space rotations away from the CMU rest pose (a T-pose),
not bone-local values, so it does not depend on the GLBs: the app retargets at
load (`src/lib/vessel/human/animRetarget.ts`) by pointing every bone where the
mocap bone points, from each body's own A-pose rest, keeping clavicles, hip
joints and fingers at their rest relation, scaling the hips by leg height and
settling the planted foot on the floor. Playback
(`locomotionMixer.ts` / `locomotion.ts`) blends idle → walk → run by ground
speed and advances walk + run on a shared phase at speed ÷ stride, so feet do
not slide.
