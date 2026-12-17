/**
 * Bitmask bridge: the renderer exports a 64×64 1-bit pose silhouette, this
 * module pushes it into the Rust hit-test engine via `set_pet_bitmask`.
 * Rust then flips `set_ignore_cursor_events` in-process (zero IPC per move).
 */
import { invoke } from '@tauri-apps/api/core';

export function syncBitmask(words: Uint32Array): void {
  // Array.from: JSON-serialisable numbers (exact — u32 fits in f64).
  invoke('set_pet_bitmask', { words: Array.from(words) }).catch((err) => {
    console.error('set_pet_bitmask failed', err);
  });
}
