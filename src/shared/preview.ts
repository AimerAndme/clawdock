/**
 * Pure-browser preview fallbacks (no Tauri runtime): `pet.html` mounts the
 * default rig directly and `hud.html` renders lightweight read-only data, so
 * opening the entry HTML from `vite dev` never white-screens or hangs.
 */
import type { PetInfo } from './types';

/** True when running inside a Tauri webview (IPC available). */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** Default rig used when the backend cannot be reached (browser preview). */
export const PREVIEW_PET: PetInfo = {
  manifest: {
    format: 'petpack@1',
    id: 'siamese-cat',
    name: '暹罗猫',
    engine: 'svg-rig-2d',
    rig: 'siamese-cat',
    description: '浏览器预览模式：默认暹罗猫',
  },
  origin: 'builtin',
  dir: null,
  error: null,
};
