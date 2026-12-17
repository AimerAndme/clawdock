/**
 * Base rig parameters for the two built-in pets. Skins override any subset
 * via `manifest.params` — unknown keys fall back to these values.
 */
import type { PetManifest, RigName, RigParams } from '../../../shared/types';

export const SIAMESE_CAT: RigParams = {
  coat: '#F2DFC6',
  coatShade: '#D9BE9A',
  belly: '#FBF2E3',
  point: '#4B3126',
  pointSoft: 0.93,
  mask: 'radial',
  innerEar: '#9A6A5C',
  earTip: '#3A251C',
  eyeIris: '#8FD0FA',
  eyeIrisDeep: '#2F84D4',
  eyeRim: '#2A1A12',
  pupil: '#0C121A',
  nose: '#7A4A40',
  mouth: '#2B1A13',
  tongue: '#F39AA6',
  blush: '#F2A6A0',
  whisker: '#FFF7EA',
  earKind: 'pointed',
  earScale: 1.0,
  tail: 'slink',
  chub: 0.95,
  browDots: false,
  tongueOut: 0.0,
};

export const GUANGXI_DOG: RigParams = {
  coat: '#E2A44C',
  coatShade: '#C68731',
  belly: '#F8E8C8',
  point: '#231E1B',
  pointSoft: 0.92,
  mask: 'bridge',
  innerEar: '#E9B49B',
  earTip: '#C98A34',
  eyeIris: '#7A4A22',
  eyeIrisDeep: '#38200B',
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
