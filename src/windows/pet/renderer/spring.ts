/**
 * Damped spring integrator — the "physics skeleton" behind every animated
 * channel of the SVG rig (look, ears, lids, squash, tail amplitude...).
 *
 *   a = -k·(x - target) - c·v        (Hooke + viscous damping)
 *
 * Semi-implicit (symplectic) Euler keeps it unconditionally stable for the
 * stiffness/damping pairs used here at dt ≤ 1/30 s.
 */
export class Spring {
  value: number;
  velocity = 0;
  target: number;

  constructor(
    /** Stiffness k (higher = snappier). */
    readonly stiffness: number,
    /** Damping c. Critical damping is 2·√k; lower values wobble. */
    readonly damping: number,
    initial = 0,
  ) {
    this.value = initial;
    this.target = initial;
  }

  /** Advance by `dt` seconds and return the new value. */
  step(dt: number): number {
    const h = Math.min(Math.max(dt, 0), 1 / 30);
    this.velocity += (-this.stiffness * (this.value - this.target) - this.damping * this.velocity) * h;
    this.value += this.velocity * h;
    return this.value;
  }

  /** Jump to a value with no velocity (used on state resets). */
  snap(value: number): void {
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }

  /** Add velocity — an impulse, e.g. the recoil of a poke. */
  impulse(deltaVelocity: number): void {
    this.velocity += deltaVelocity;
  }

  get settled(): boolean {
    return Math.abs(this.value - this.target) < 1e-3 && Math.abs(this.velocity) < 1e-3;
  }
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Smooth 0→1 easing. */
export const smoothstep = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};
