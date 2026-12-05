import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { decodeInt16, isAnimData, KEEP_REST, restHipHeight, retargetClips, type AnimData } from "./animRetarget";

const PUBLIC = path.resolve(__dirname, "../../../../public/vessels/humans");

type GltfNode = { name?: string; translation?: number[]; rotation?: number[]; scale?: number[]; children?: number[] };

/** Bone hierarchy of a shipped body, straight from the GLB's JSON chunk (no meshes). */
function loadRig(body: "female" | "male"): THREE.Object3D {
  const buf = readFileSync(path.join(PUBLIC, `${body}.glb`));
  const len = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + len).toString("utf8")) as { nodes: GltfNode[]; scenes: { nodes: number[] }[] };
  const objs = json.nodes.map((n) => {
    const o = new THREE.Bone();
    o.name = n.name ?? "";
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    return o;
  });
  json.nodes.forEach((n, i) => n.children?.forEach((c) => objs[i].add(objs[c])));
  const root = new THREE.Group();
  for (const i of json.scenes[0].nodes) root.add(objs[i]);
  return root;
}

const data = JSON.parse(readFileSync(path.join(PUBLIC, "anims.json"), "utf8")) as AnimData;

/** Pose `root` with frame `f` of a clip by reading each track's keyframe values. */
function pose(root: THREE.Object3D, clip: THREE.AnimationClip, f: number) {
  for (const t of clip.tracks) {
    const [name, prop] = t.name.split(".");
    const o = root.getObjectByName(name)!;
    const n = prop === "quaternion" ? 4 : 3;
    const v = Array.from(t.values.slice(f * n, f * n + n));
    if (prop === "quaternion") o.quaternion.fromArray(v);
    else o.position.fromArray(v);
  }
  root.updateMatrixWorld(true);
}

const worldPos = (root: THREE.Object3D, name: string) => root.getObjectByName(name)!.getWorldPosition(new THREE.Vector3());

describe("anims asset", () => {
  it("is well formed and small", () => {
    expect(isAnimData(data)).toBe(true);
    expect(data.bones).toHaveLength(31);
    expect(data.clips.map((c) => c.name)).toEqual(expect.arrayContaining(["idle", "walk", "run"]));
    for (const c of data.clips) {
      expect(decodeInt16(c.rot)).toHaveLength(c.frames * data.bones.length * 4);
      expect(decodeInt16(c.hips)).toHaveLength(c.frames * 3);
      expect(c.restDirs).toHaveLength(data.bones.length);
    }
    const walk = data.clips.find((c) => c.name === "walk")!;
    const run = data.clips.find((c) => c.name === "run")!;
    expect(run.speed).toBeGreaterThan(walk.speed * 1.8);
    expect(readFileSync(path.join(PUBLIC, "anims.json")).length).toBeLessThan(300_000);
  });

  it("decodes little-endian int16", () => {
    expect(Array.from(decodeInt16(btoa(String.fromCharCode(0x01, 0x00, 0xff, 0xff, 0x00, 0x80))))).toEqual([1, -1, -32768]);
  });
});

describe.each(["female", "male"] as const)("retargetClips on the %s body", (body) => {
  const rig = loadRig(body);
  const clips = retargetClips(data, rig);
  const byName = new Map(clips.map((c) => [c.clip.name, c]));
  const restToe = worldPos(rig, "LeftToeBase").y;

  it("builds a track for every rig bone plus the hips position", () => {
    for (const c of clips) {
      expect(c.clip.tracks).toHaveLength(32);
      expect(c.clip.tracks.every((t) => t.values.every(Number.isFinite))).toBe(true);
    }
    expect(byName.get("walk")!.speed).toBeGreaterThan(0.5);
    expect(byName.get("walk")!.speed).toBeLessThan(2);
    expect(byName.get("idle")!.speed).toBe(0);
    expect(restHipHeight(rig)).toBeGreaterThan(0.6);
  });

  it("points each bone where the mocap bone points", () => {
    const walk = data.clips.find((c) => c.name === "walk")!;
    const rot = decodeInt16(walk.rot);
    const nb = data.bones.length;
    const clip = byName.get("walk")!.clip;
    const probe = loadRig(body);
    for (const f of [0, 9, 18, 27]) {
      pose(probe, clip, f);
      for (const name of ["LeftUpLeg", "LeftLeg", "RightLeg", "LeftArm", "RightForeArm", "Spine1", "Head"]) {
        const j = data.bones.indexOf(name);
        const k = (f * nb + j) * 4;
        const g = new THREE.Quaternion(rot[k], rot[k + 1], rot[k + 2], rot[k + 3]).normalize();
        const want = new THREE.Vector3(...walk.restDirs[j]).normalize().applyQuaternion(g);
        const bone = probe.getObjectByName(name)!;
        const got = new THREE.Vector3(0, 1, 0).applyQuaternion(bone.getWorldQuaternion(new THREE.Quaternion()));
        expect(got.angleTo(want)).toBeLessThan(0.01);
      }
    }
  });

  it("keeps structural bones at their rest relation", () => {
    const clip = byName.get("run")!.clip;
    for (const name of KEEP_REST) {
      const t = clip.tracks.find((x) => x.name === `${name}.quaternion`)!;
      const rest = rig.getObjectByName(name)!.quaternion;
      expect(Math.abs(new THREE.Quaternion().fromArray(Array.from(t.values.slice(0, 4))).dot(rest))).toBeCloseTo(1, 4);
    }
  });

  it("stands on the floor, in place, and loops", () => {
    for (const c of clips) {
      const probe = loadRig(body);
      const n = c.clip.tracks[0].times.length;
      const lows: number[] = [];
      let maxDrift = 0;
      for (let f = 0; f < n; f++) {
        pose(probe, c.clip, f);
        lows.push(Math.min(worldPos(probe, "LeftToeBase").y, worldPos(probe, "RightToeBase").y));
        const hips = worldPos(probe, "Hips");
        maxDrift = Math.max(maxDrift, Math.hypot(hips.x, hips.z));
      }
      // Planted foot within a couple of centimetres of its rest height, never far below.
      lows.sort((a, b) => a - b);
      expect(Math.abs(lows[Math.floor(lows.length * 0.05)] - restToe)).toBeLessThan(0.02);
      expect(lows[0]).toBeGreaterThan(restToe - 0.03);
      // In place: the hips only sway.
      expect(maxDrift).toBeLessThan(0.15);
      // Last key repeats the first.
      for (const t of c.clip.tracks) {
        const w = t.getValueSize();
        const first = Array.from(t.values.slice(0, w));
        const last = Array.from(t.values.slice(t.values.length - w));
        first.forEach((v, i) => expect(last[i]).toBeCloseTo(v, 5));
      }
    }
  });
});
