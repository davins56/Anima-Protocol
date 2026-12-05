"""
Locomotion clips for the realistic vessel bodies, from the CMU Graphics Lab
Motion Capture Database (mocap.cs.cmu.edu, ASF/AMC; free for any use).

Output: compact JSON (public/vessels/humans/anims.json) that stores, per clip
and frame, each bone's *world-space rotation away from the CMU rest pose*
(quaternions, int16) plus the hips offset in "hip heights". The app retargets
that onto whichever cmu_mb body it renders (lib/vessel/human/animRetarget.ts):
rest poses differ (CMU rest is a T-pose, our export an A-pose) and so do bone
lengths, so nothing here depends on the GLB files.

Every clip is in place (forward travel removed, sway and bob kept), faces +z,
loops (end-to-start error spread over the cycle), is resampled to 30 fps and
records its natural ground speed so playback can match movement speed.

Usage (numpy only, no Blender):
  python3 -I scripts/vessel-humans/build_anims.py <dir with ASF/AMC> <out.json>
The takes are listed in TAKES below; fetch them from
http://mocap.cs.cmu.edu/subjects/<subject>/<file>.
"""
import base64
import json
import math
import sys

import numpy as np

FPS_OUT = 30
INCH = 0.0254
LENGTH_UNIT = INCH / 0.45  # ASF "length 0.45": 1 unit = 1/0.45 in

# cmu_mb bone (our rig) <- ASF bone
BONES = [
    ("Hips", "root"),
    ("LHipJoint", "lhipjoint"), ("LeftUpLeg", "lfemur"), ("LeftLeg", "ltibia"),
    ("LeftFoot", "lfoot"), ("LeftToeBase", "ltoes"),
    ("RHipJoint", "rhipjoint"), ("RightUpLeg", "rfemur"), ("RightLeg", "rtibia"),
    ("RightFoot", "rfoot"), ("RightToeBase", "rtoes"),
    ("LowerBack", "lowerback"), ("Spine", "upperback"), ("Spine1", "thorax"),
    ("Neck", "lowerneck"), ("Neck1", "upperneck"), ("Head", "head"),
    ("LeftShoulder", "lclavicle"), ("LeftArm", "lhumerus"), ("LeftForeArm", "lradius"),
    ("LeftHand", "lwrist"), ("LeftFingerBase", "lhand"), ("LeftHandFinger1", "lfingers"),
    ("LThumb", "lthumb"),
    ("RightShoulder", "rclavicle"), ("RightArm", "rhumerus"), ("RightForeArm", "rradius"),
    ("RightHand", "rwrist"), ("RightFingerBase", "rhand"), ("RightHandFinger1", "rfingers"),
    ("RThumb", "rthumb"),
]

# name, ASF, AMC, kind, (start s, end s) window to search in, capture fps
TAKES = [
    ("idle", "82.asf", "82_08.amc", "idle", (0.0, 9.5)),
    ("walk", "16.asf", "16_15.amc", "cycle", (0.8, 3.2)),
    ("run", "16.asf", "16_35.amc", "cycle", (0.0, 1.35)),
]


# ── ASF / AMC ────────────────────────────────────────────────────────────

def parse_asf(path):
    bones = {"root": {"dir": np.zeros(3), "len": 0.0, "axis": np.zeros(3), "dof": ["rx", "ry", "rz"], "children": []}}
    section = None
    cur = None
    hierarchy = []
    root_axis = np.zeros(3)
    for raw in open(path, encoding="latin1"):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith(":"):
            section = line.split()[0]
            continue
        parts = line.split()
        if section == ":root" and parts[0] == "orientation":
            root_axis = np.array([float(v) for v in parts[1:4]])
        elif section == ":bonedata":
            if parts[0] == "begin":
                cur = {"dof": [], "children": []}
            elif parts[0] == "end":
                bones[cur["name"]] = cur
                cur = None
            elif parts[0] == "name":
                cur["name"] = parts[1]
            elif parts[0] == "direction":
                cur["dir"] = np.array([float(v) for v in parts[1:4]])
            elif parts[0] == "length":
                cur["len"] = float(parts[1]) * LENGTH_UNIT
            elif parts[0] == "axis":
                cur["axis"] = np.array([float(v) for v in parts[1:4]])
            elif parts[0] == "dof":
                cur["dof"] = [p.lower() for p in parts[1:]]
        elif section == ":hierarchy" and parts[0] not in ("begin", "end"):
            hierarchy.append(parts)
    bones["root"]["axis"] = root_axis
    for parts in hierarchy:
        for child in parts[1:]:
            bones[parts[0]]["children"].append(child)
            bones[child]["parent"] = parts[0]
    return bones


def parse_amc(path):
    frames = []
    cur = None
    for raw in open(path, encoding="latin1"):
        line = raw.strip()
        if not line or line.startswith("#") or line.startswith(":"):
            continue
        parts = line.split()
        if len(parts) == 1 and parts[0].isdigit():
            cur = {}
            frames.append(cur)
            continue
        cur[parts[0]] = [float(v) for v in parts[1:]]
    return frames


def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def rot_y(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def euler_xyz(deg):
    """ASF/AMC convention: rotate about X, then Y, then Z (fixed axes)."""
    x, y, z = np.radians(deg)
    return rot_z(z) @ rot_y(y) @ rot_x(x)


def order_bones(bones):
    out = []
    stack = ["root"]
    while stack:
        b = stack.pop()
        out.append(b)
        stack.extend(reversed(bones[b]["children"]))
    return out


def forward_kinematics(bones, frame, order):
    """World rotation (delta from the ASF rest pose) and end point of every bone."""
    G, end = {}, {}
    for name in order:
        b = bones[name]
        C = euler_xyz(b["axis"])
        vals = frame.get(name, [])
        if name == "root":
            pos = np.array(vals[0:3]) * LENGTH_UNIT
            M = euler_xyz(vals[3:6])
            G[name] = C @ M @ C.T
            end[name] = pos
            continue
        deg = {"rx": 0.0, "ry": 0.0, "rz": 0.0}
        for dof, v in zip(b["dof"], vals):
            deg[dof] = v
        M = euler_xyz([deg["rx"], deg["ry"], deg["rz"]])
        G[name] = G[b["parent"]] @ C @ M @ C.T
        end[name] = end[b["parent"]] + G[name] @ b["dir"] * b["len"]
    return G, end


# ── quaternions (x, y, z, w) ─────────────────────────────────────────────

def mat_to_quat(m):
    t = m[0, 0] + m[1, 1] + m[2, 2]
    if t > 0:
        s = math.sqrt(t + 1.0) * 2
        q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, 0.25 * s]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q = [0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q = [(m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s, (m[1, 0] - m[0, 1]) / s]
    q = np.array(q)
    return q / np.linalg.norm(q)


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ])


def qinv(q):
    return np.array([-q[0], -q[1], -q[2], q[3]])


def qslerp(a, b, t):
    d = float(np.dot(a, b))
    if d < 0:
        b, d = -b, -d
    if d > 0.9995:
        r = a + (b - a) * t
        return r / np.linalg.norm(r)
    th = math.acos(d)
    return (math.sin((1 - t) * th) * a + math.sin(t * th) * b) / math.sin(th)


def qpow(q, t):
    """Fraction t of rotation q (shortest arc)."""
    if q[3] < 0:
        q = -q
    return qslerp(np.array([0.0, 0, 0, 1]), q, t)


def qyaw(a):
    return np.array([0.0, math.sin(a / 2), 0.0, math.cos(a / 2)])


# ── clip building ────────────────────────────────────────────────────────

def sample(bones, frames):
    order = order_bones(bones)
    rots, hips, ends = [], [], []
    for f in frames:
        G, end = forward_kinematics(bones, f, order)
        rots.append(np.array([mat_to_quat(G[asf]) for _, asf in BONES]))
        hips.append(end["root"])
        ends.append(end)
    rots = np.array(rots)
    # Keep quaternions sign-continuous over time (clean slerp).
    for i in range(1, len(rots)):
        flip = np.sum(rots[i] * rots[i - 1], axis=1) < 0
        rots[i][flip] *= -1
    return rots, np.array(hips), ends


def rest_hip_height(bones):
    """Hips above the ball-of-foot joint with the legs straight down (thigh and
    shin vertical): independent of how splayed the rest pose is. The app
    measures its bodies the same way (animRetarget.legHeight)."""
    hip = -bones["lhipjoint"]["dir"][1] * bones["lhipjoint"]["len"]
    ankle = -bones["lfoot"]["dir"][1] * bones["lfoot"]["len"]
    return hip + bones["lfemur"]["len"] + bones["ltibia"]["len"] + ankle


def pose_distance(ra, rb):
    d = np.abs(np.sum(ra * rb, axis=1)).clip(0, 1)
    return float(np.sum(np.arccos(d) ** 2))


def facing_yaw(rot_root):
    """Heading of the root's +z (ASF rest faces +z)."""
    m = rot_root
    fwd = np.array([
        2 * (m[0] * m[2] + m[3] * m[1]),
        0.0,
        1 - 2 * (m[0] ** 2 + m[1] ** 2),
    ])
    return math.atan2(fwd[0], fwd[2])


def resample(rots, hips, n_out, i0, n_in):
    """n_out evenly spaced samples across the cycle [i0, i0 + n_in) (input frames)."""
    out_r, out_h = [], []
    for k in range(n_out):
        x = i0 + k * n_in / n_out
        a = int(math.floor(x))
        t = x - a
        out_r.append(np.array([qslerp(rots[a][j], rots[a + 1][j], t) for j in range(rots.shape[1])]))
        out_h.append(hips[a] * (1 - t) + hips[a + 1] * t)
    return np.array(out_r), np.array(out_h)


def close_loop(rots, hips, end_rot, end_hip):
    """Spread the end-to-start mismatch linearly over the cycle."""
    n = len(rots)
    out_r = rots.copy()
    for j in range(rots.shape[1]):
        err = qmul(rots[0][j], qinv(end_rot[j]))  # end -> start
        for k in range(n):
            out_r[k][j] = qmul(qpow(err, k / n), rots[k][j])
    drift = hips[0] - end_hip
    out_h = hips + np.outer(np.arange(n) / n, drift)
    return out_r, out_h


def center_head(r):
    """Idle: centre the neck/head on the torso and keep a third of their motion,
    so the face looks ahead (the take glances around; studio cameras face her)."""
    names = [b for b, _ in BONES]
    out = r.copy()
    for child, parent in (("Neck", "Spine1"), ("Neck1", "Neck"), ("Head", "Neck1")):
        j, p = names.index(child), names.index(parent)
        rel = np.array([qmul(qinv(r[k][p]), r[k][j]) for k in range(len(r))])
        for k in range(1, len(rel)):
            if np.dot(rel[k], rel[0]) < 0:
                rel[k] = -rel[k]
        mean = rel.mean(axis=0)
        mean /= np.linalg.norm(mean)
        for k in range(len(r)):
            out[k][j] = qmul(out[k][p], qpow(qmul(rel[k], qinv(mean)), 0.35))
    return out


def build_clip(name, bones, frames, kind, window, FPS_IN=120):
    rots, hips, ends = sample(bones, frames)
    h_rest = rest_hip_height(bones)
    lo, hi = int(window[0] * FPS_IN), min(int(window[1] * FPS_IN), len(frames) - 2)
    toe = np.array([min(e["lfoot"][1], e["rfoot"][1]) for e in ends])
    ground = float(np.percentile(toe[lo:hi], 2))

    if kind == "cycle":
        # Start on the right foot reaching furthest forward (heel strike), at
        # the same event for walk and run so their phases blend.
        travel = hips[hi] - hips[lo]
        heading = math.atan2(travel[0], travel[2])
        dirv = np.array([math.sin(heading), 0, math.cos(heading)])
        lead = np.array([np.dot(e["rfoot"] - e["root"], dirv) - np.dot(e["lfoot"] - e["root"], dirv) for e in ends])
        peaks = [i for i in range(lo + 1, hi - 1) if lead[i] >= lead[i - 1] and lead[i] >= lead[i + 1] and lead[i] > 0.5 * lead[lo:hi].max()]
        best = None
        for a in peaks:
            for b in peaks:
                if b <= a + 0.4 * FPS_IN or b > a + 1.6 * FPS_IN:
                    continue
                d = pose_distance(rots[a][1:], rots[b][1:])
                if best is None or d < best[0]:
                    best = (d, a, b)
                break  # first following peak = one full cycle (right-left-right)
        _, i0, i1 = best
        n_in = i1 - i0
        disp = hips[i1] - hips[i0]
        dist = math.hypot(disp[0], disp[2])
        speed = dist / (n_in / FPS_IN)
        yaw = -math.atan2(disp[0], disp[2])
    else:
        # Calm stretch that loops: lowest pose + root mismatch between ends.
        best = None
        for a in range(lo, hi - 4 * FPS_IN, 4):
            for b in range(a + 4 * FPS_IN, min(hi, a + 7 * FPS_IN), 4):
                d = pose_distance(rots[a], rots[b]) + 40 * float(np.sum((hips[a] - hips[b]) ** 2))
                if best is None or d < best[0]:
                    best = (d, a, b)
        _, i0, i1 = best
        n_in = i1 - i0
        speed = 0.0
        yaws = [facing_yaw(rots[i][0]) for i in range(i0, i1)]
        yaw = -math.atan2(np.mean(np.sin(yaws)), np.mean(np.cos(yaws)))

    n_out = max(2, round(n_in * FPS_OUT / FPS_IN))
    r, h = resample(rots, hips, n_out, i0, n_in)
    # Face +z.
    Y = qyaw(yaw)
    Ym = rot_y(yaw)
    r = np.array([[qmul(Y, q) for q in fr] for fr in r])
    h = (Ym @ h.T).T
    end_r = np.array([qmul(Y, q) for q in rots[i1]])
    end_h = Ym @ hips[i1]
    if kind == "cycle":
        # In place: remove the straight-line travel across the cycle.
        travel = end_h - h[0]
        lin = np.outer(np.arange(n_out) / n_out, [travel[0], 0, travel[2]])
        h = h - lin
        end_h = end_h - np.array([travel[0], 0, travel[2]])
    r, h = close_loop(r, h, end_r, end_h)
    if kind == "idle":
        r = center_head(r)
    # Hips: horizontal offset around its mean, height above ground; in hip heights.
    off = h.copy()
    off[:, 0] -= off[:, 0].mean()
    off[:, 2] -= off[:, 2].mean()
    off[:, 1] -= ground
    off /= h_rest
    for i in range(1, len(r)):
        flip = np.sum(r[i] * r[i - 1], axis=1) < 0
        r[i][flip] *= -1
    return {
        "name": name,
        "frames": n_out,
        "duration": round(n_out / FPS_OUT, 4),
        # Natural ground speed in hip heights per second (0 for idle).
        "speed": round(speed / h_rest, 4),
        "speedMps": round(speed, 3),
        "rot": base64.b64encode(np.round(r * 32767).astype("<i2").tobytes()).decode(),
        "hips": base64.b64encode(np.round(off * 10000).astype("<i2").tobytes()).decode(),
    }, (i0, i1)


def main():
    src, out = sys.argv[1], sys.argv[2]
    clips = []
    for name, asf, amc, kind, window, *fps in TAKES:
        bones = parse_asf(f"{src}/{asf}")
        frames = parse_amc(f"{src}/{amc}")
        clip, (i0, i1) = build_clip(name, bones, frames, kind, window, *fps)
        clip["source"] = f"CMU {amc[:-4]} frames {i0 + 1}-{i1 + 1}"
        # Each CMU subject has its own skeleton: keep its rest bone directions.
        clip["restDirs"] = [[round(float(v), 5) for v in bones[a]["dir"]] for _, a in BONES]
        print(f"{name}: {clip['source']} -> {clip['frames']} frames, {clip['duration']} s, {clip['speedMps']} m/s, hip {rest_hip_height(bones):.3f} m")
        clips.append(clip)
    data = {
        "version": 1,
        "fps": FPS_OUT,
        "credit": "Motion capture: CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu), created with funding from NSF EIA-0196217. Free for any use.",
        "bones": [b for b, _ in BONES],
        "clips": clips,
    }
    with open(out, "w") as f:
        json.dump(data, f, separators=(",", ":"))


if __name__ == "__main__":
    main()
