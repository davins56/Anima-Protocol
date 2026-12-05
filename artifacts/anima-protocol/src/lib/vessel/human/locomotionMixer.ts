/**
 * Drives idle / walk / run on one realistic body with a THREE.AnimationMixer:
 * speed → smoothed blend weights, and one shared gait phase for walk + run so
 * stride matches ground speed (see ./locomotion).
 */
import * as THREE from "three";
import { advancePhase, damp, gaitWeights, type Gait, type GaitWeights } from "./locomotion";
import type { RetargetedClip } from "./animRetarget";

/** How fast blend weights follow the speed (1/s). */
const WEIGHT_RATE = 7;

export class LocomotionMixer {
  readonly mixer: THREE.AnimationMixer;
  /** Natural speeds in the body's parent space (clip speed × body scale). */
  readonly gait: Gait | null;
  private readonly idle: THREE.AnimationAction | null;
  private readonly walk: THREE.AnimationAction | null;
  private readonly run: THREE.AnimationAction | null;
  private weights: GaitWeights = { idle: 1, walk: 0, run: 0 };
  private phase = 0;

  constructor(
    private readonly root: THREE.Object3D,
    clips: Map<string, RetargetedClip>,
    scale: number,
  ) {
    this.mixer = new THREE.AnimationMixer(root);
    const make = (name: string, manual: boolean) => {
      const c = clips.get(name);
      if (!c) return null;
      const a = this.mixer.clipAction(c.clip);
      a.setLoop(THREE.LoopRepeat, Infinity);
      // Walk / run time is set from the shared phase each frame.
      if (manual) a.timeScale = 0;
      a.play();
      return a;
    };
    this.idle = make("idle", false);
    this.walk = make("walk", true);
    this.run = make("run", true);
    const w = clips.get("walk");
    const r = clips.get("run");
    this.gait =
      w && r && w.speed > 0 && r.speed > 0
        ? { walkSpeed: w.speed * scale, walkDuration: w.duration, runSpeed: r.speed * scale, runDuration: r.duration }
        : null;
    if (this.idle) {
      // Start somewhere in the breath so neighbouring bodies don't move in sync.
      this.idle.time = Math.random() * this.idle.getClip().duration;
    }
    this.apply();
  }

  get currentWeights(): GaitWeights {
    return { ...this.weights };
  }

  /** Advance by dt seconds at a ground speed (parent-space units/s). */
  update(dt: number, speed: number): void {
    const step = Math.min(Math.max(dt, 0), 0.1);
    if (this.gait) {
      const target = gaitWeights(speed, this.gait);
      const w = {
        idle: damp(this.weights.idle, target.idle, WEIGHT_RATE, step),
        walk: damp(this.weights.walk, target.walk, WEIGHT_RATE, step),
        run: damp(this.weights.run, target.run, WEIGHT_RATE, step),
      };
      const sum = w.idle + w.walk + w.run || 1;
      this.weights = { idle: w.idle / sum, walk: w.walk / sum, run: w.run / sum };
      this.phase = advancePhase(this.phase, step, speed, this.weights, this.gait);
    }
    this.apply();
    this.mixer.update(step);
  }

  private apply(): void {
    const { idle, walk, run } = this.weights;
    this.idle?.setEffectiveWeight(this.idle && !this.gait ? 1 : idle);
    if (this.walk) {
      this.walk.setEffectiveWeight(walk);
      this.walk.time = this.phase * this.walk.getClip().duration;
    }
    if (this.run) {
      this.run.setEffectiveWeight(run);
      this.run.time = this.phase * this.run.getClip().duration;
    }
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
  }
}
