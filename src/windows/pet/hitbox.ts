/**
 * Bitmask bridge: the renderer exports a 64×64 1-bit pose silhouette, this
 * module pushes it into the Rust hit-test engine via `set_pet_bitmask`.
 * Rust then flips `set_ignore_cursor_events` in-process (zero IPC per move).
 * Outside a Tauri webview there is nothing to sync — the preview just skips.
 */
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../../shared/preview';

export function syncBitmask(words: Uint32Array): void {
  if (!isTauri()) return;
  // Array.from: JSON-serialisable numbers (exact — u32 fits in f64).
  invoke('set_pet_bitmask', { words: Array.from(words) }).catch((err) => {
    console.error('set_pet_bitmask failed', err);
  });
}
