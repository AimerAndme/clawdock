/**
 * Pet stage: owns the renderer lifecycle, bridges Rust events
 * (cursor / drag-hover / state / set-pet) into `IPetRenderer`, and ships the
 * 64×64 bitmask to Rust whenever the pose silhouette changes.
 *
 * Pointer contract (macOS native drag swallows mouseup, so):
 * - mousedown only records press origin/time — never starts the drag itself;
 * - a move ≥ 4px is the drag threshold → `start_pet_drag` from then on;
 * - a release under 250ms without movement is a short click → `toggle_hud_cmd`
 *   (deferred ~240ms so a double-click boop wins instead);
 * - right-click opens the native Rust context menu (never clipped by the
 *   260×240 stage window);
 * - in a plain browser (no Tauri) the default siamese rig mounts directly
 *   and window mousemove drives the gaze — visual preview without IPC.
 */
import { useEffect, useRef } from 'preact/hooks';
import type { PetInfo, PetState } from '../../shared/types';
import { createRenderer } from './renderer';
import type { IPetRenderer } from './renderer';
import { syncBitmask } from './hitbox';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { SvgRig2DRenderer } from './renderer/SvgRig2DRenderer';
import { isTauri, PREVIEW_PET } from '../../shared/preview';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Movement (px) beyond which a press becomes a window drag. */
const DRAG_THRESHOLD_PX = 4;
/** A release faster than this (ms) counts as a short click. */
const CLICK_MAX_MS = 250;
/** Grace window (ms) so a second quick click (boop) cancels the HUD toggle. */
const CLICK_DEFER_MS = 240;

export function PetStage() {
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<IPetRenderer | null>(null);

  useEffect(() => {
    let disposed = false;
    const inApp = isTauri();

    async function mountPet(info: PetInfo) {
      if (!hostRef.current || disposed) return;
      const previous = rendererRef.current;
      if (previous) {
        try {
          previous.dispose();
        } catch {
          /* noop */
        }
        rendererRef.current = null;
      }
      if (!info.manifest) {
        console.error('pet manifest missing:', info.error);
        return;
      }
      try {
        const next = await createRenderer(info.manifest);
        if (disposed || !hostRef.current) return;
        next.onBitmask = (mask) => syncBitmask(mask);
        await next.mount(hostRef.current, info.manifest);
        rendererRef.current = next;
        syncBitmask(next.exportAlphaBitmask());
      } catch (err) {
        console.error('renderer mount failed, falling back to svg rig:', err);
        // graceful degradation: same params on the built-in rig
        try {
          if (disposed || !hostRef.current) return;
          const fallback = new SvgRig2DRenderer();
          fallback.onBitmask = (mask) => syncBitmask(mask);
          await fallback.mount(hostRef.current, { ...info.manifest!, engine: 'svg-rig-2d' });
          rendererRef.current = fallback;
          syncBitmask(fallback.exportAlphaBitmask());
        } catch {
          /* nothing more we can do */
        }
      }
    }

    if (inApp) {
      invoke<PetInfo>('get_active_pet')
        .then(mountPet)
        .catch((err) => console.error('get_active_pet failed:', err));
    } else {
      // browser preview: no backend, mount the default rig directly
      void mountPet(PREVIEW_PET);
    }

    const unlisteners: Array<() => void> = [];
    let lastDragHover = false;

    // browser preview gaze: window mousemove stands in for the cursor sensor
    let onPreviewMove: ((e: MouseEvent) => void) | null = null;
    if (!inApp) {
      onPreviewMove = (e: MouseEvent) => {
        const nx = clamp(Math.tanh((e.clientX - window.innerWidth * 0.5) / 260) * 1.08, -1, 1);
        const ny = clamp(Math.tanh((e.clientY - window.innerHeight * 0.5) / 220) * 1.08, -1, 1);
        rendererRef.current?.setLookTarget(nx, ny);
      };
      window.addEventListener('mousemove', onPreviewMove);
    }

    void (async () => {
      if (!inApp) return;
      // OS file drops land here once Rust's drag aura has un-pierced the
      // window — forward the paths to the HUD for guardrail classification.
      unlisteners.push(
        await getCurrentWebview().onDragDropEvent((ev) => {
          if (ev.payload.type === 'drop') {
            const paths = (ev.payload as { paths: string[] }).paths ?? [];
            if (paths.length) {
              void emit('hud://dropped', paths);
            }
          }
        }),
      );
      unlisteners.push(
        await listen<{ lx: number; ly: number; w: number; h: number; sleep?: boolean }>(
          'pet://cursor',
          (ev) => {
            const d = ev.payload;
            if (d.sleep || !d.w || !d.h) return;
            // Smooth hyperbolic curve: crisp parallax near the pet stage,
            // continuous directional gaze across the entire monitor.
            const nx = clamp(Math.tanh((d.lx - d.w * 0.5) / 280) * 1.08, -1, 1);
            const ny = clamp(Math.tanh((d.ly - d.h * 0.5) / 240) * 1.08, -1, 1);
            rendererRef.current?.setLookTarget(nx, ny);
          },
        ),
      );
      unlisteners.push(
        await listen<{ active: boolean }>('pet://drag-hover', (ev) => {
          if (ev.payload.active === lastDragHover) return;
          lastDragHover = ev.payload.active;
          rendererRef.current?.transitionTo(ev.payload.active ? 'drag_hover' : 'idle');
        }),
      );
      unlisteners.push(
        await listen<{ state: PetState; payload?: Record<string, unknown> }>('pet://state', (ev) => {
          rendererRef.current?.transitionTo(ev.payload.state, ev.payload.payload);
        }),
      );
      unlisteners.push(
        await listen<PetInfo>('pet://set-pet', (ev) => {
          void mountPet(ev.payload);
        }),
      );
    })();

    return () => {
      disposed = true;
      if (onPreviewMove) window.removeEventListener('mousemove', onPreviewMove);
      for (const u of unlisteners) u();
      try {
        rendererRef.current?.dispose();
      } catch {
        /* noop */
      }
    };
  }, []);

  // short-click vs drag bookkeeping (refs survive renders)
  const pressRef = useRef<{ x: number; y: number; t: number; dragged: boolean } | null>(null);
  const hudTimer = useRef(0);

  return (
    <div
      ref={hostRef}
      class="h-full w-full"
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        pressRef.current = { x: e.clientX, y: e.clientY, t: Date.now(), dragged: false };
        const move = (ev: MouseEvent) => {
          const p = pressRef.current;
          if (!p || p.dragged) return;
          if (Math.hypot(ev.clientX - p.x, ev.clientY - p.y) >= DRAG_THRESHOLD_PX) {
            p.dragged = true;
            if (isTauri()) void invoke('start_pet_drag');
          }
        };
        const up = () => {
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          const p = pressRef.current;
          pressRef.current = null;
          if (!p || p.dragged) return;
          if (Date.now() - p.t >= CLICK_MAX_MS) return;
          // a second quick click means a double-click (boop) — cancel the toggle
          if (hudTimer.current) {
            window.clearTimeout(hudTimer.current);
            hudTimer.current = 0;
            return;
          }
          hudTimer.current = window.setTimeout(() => {
            hudTimer.current = 0;
            if (isTauri()) void invoke('toggle_hud_cmd');
          }, CLICK_DEFER_MS);
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      }}
      onDblClick={() => {
        if (hudTimer.current) {
          window.clearTimeout(hudTimer.current);
          hudTimer.current = 0;
        }
        rendererRef.current?.boop();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (isTauri()) void invoke('show_pet_context_menu');
      }}
    />
  );
}
