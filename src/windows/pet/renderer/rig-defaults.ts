/**
 * Base rig parameters for the two built-in pets. Skins override any subset
 * via `manifest.params` — unknown keys fall back to these values.
 *
 * Palette intent: soft cream ivory + deep seal points for the Siamese; warm
 * golden coat + dark bridge mask for the Guangxi dog. Every shade sits in
 * the same warm hue family as its base coat so shading reads as light, not
 * as a different material.
 */
import type { PetManifest, RigName, RigParams } from '../../../shared/types';

export const SIAMESE_CAT: RigParams = {
  coat: '#F4E5CF',
  coatShade: '#D9BC97',
  belly: '#FCF5E8',
  point: '#4A3126',
  pointSoft: 0.93,
  mask: 'radial',
  innerEar: '#A96F60',
  earTip: '#3A251C',
  eyeIris: '#92D4F8',
  eyeIrisDeep: '#2E7CC9',
  eyeRim: '#2A1A12',
  pupil: '#10151D',
  nose: '#8A5548',
  mouth: '#2B1A13',
  tongue: '#F39AA6',
  blush: '#F2A6A0',
  whisker: '#FFF9EE',
  earKind: 'pointed',
  earScale: 1.0,
  tail: 'slink',
  chub: 0.95,
  browDots: false,
  tongueOut: 0.0,
};

export const GUANGXI_DOG: RigParams = {
  coat: '#E5A94F',
  coatShade: '#BF812B',
  belly: '#F9EBCB',
  point: '#26201B',
  pointSoft: 0.92,
  mask: 'bridge',
  innerEar: '#E9B49B',
  earTip: '#C98A34',
  eyeIris: '#8A5A2C',
  eyeIrisDeep: '#3B2410',
  eyeRim: '#1E1915',
  pupil: '#0A0806',
  nose: '#17120F',
  mouth: '#1E1915',
  tongue: '#F38FA0',
  blush: '#F2B48C',
  whisker: '#FFF6E6',
  earKind: 'semi-fold',
  earScale: 1.08,
  tail: 'curl',
  chub: 0.45,
  browDots: true,
  tongueOut: 0.9,
};

export function baseParams(rig: RigName | undefined): RigParams {
  return rig === 'siamese-cat' ? SIAMESE_CAT : GUANGXI_DOG;
}

/** Merge a skin's params over the base rig defaults. */
export function resolveParams(manifest: PetManifest): RigParams {
  const base = baseParams(manifest.rig ?? (manifest.id === 'siamese-cat' ? 'siamese-cat' : 'guangxi-dog'));
  return { ...base, ...(manifest.params ?? {}) };
}
