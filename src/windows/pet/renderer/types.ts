/**
 * `IPetRenderer` — the single seam between the pet stage and any rendering
 * engine (TECHNICAL_DESIGN.md §2.1). The stage never talks to SVG, Rive or
 * Three.js directly; it only speaks this interface.
 */
import type { EngineType, PetManifest, PetState } from '../../../shared/types';

export type { EngineType, PetManifest, PetState };

/** Mouse look target, normalised to -1..1 on both axes. */
export interface LookTarget {
  x: number;
  y: number;
}

/** 64×64 1-bit opacity mask as 128 little-endian u32 words (bit r*64+c → word (r*64+c)>>5). */
export type AlphaBitmask = Uint32Array;

export const BITMASK_SIZE = 64;
export const BITMASK_WORDS = (BITMASK_SIZE * BITMASK_SIZE) / 32;

export interface IPetRenderer {
  readonly engine: EngineType;
  /** Build the pet inside `container`. Resolves once the first frame is drawable. */
  mount(container: HTMLElement, manifest: PetManifest): Promise<void>;
  /** Normalised mouse coordinates (-1..1) driving 2.5D parallax or a 3D LookAt. */
  setLookTarget(nx: number, ny: number): void;
  /** Switch core behaviour state. `payload` is engine-specific (e.g. `{ text }` for a bubble). */
  transitionTo(state: PetState, payload?: Record<string, unknown>): void;
  /** Latest 64×64 1-bit opaque mask for Rust-side pixel-perfect click-through. */
  exportAlphaBitmask(): AlphaBitmask;
  /** Called whenever the exported mask actually changed (renderer-owned throttling). */
  onBitmask?: (mask: AlphaBitmask) => void;
  /** Physical "poke" reaction (click on the head). */
  boop(): void;
  dispose(): void;
}

export class EngineUnavailableError extends Error {
  constructor(
    readonly engine: EngineType,
    detail: string,
  ) {
    super(`${engine} adapter unavailable: ${detail}`);
    this.name = 'EngineUnavailableError';
  }
}
