/**
 * Pet stage: owns the renderer lifecycle, bridges Rust events
 * (cursor / drag-hover / state / set-pet) into `IPetRenderer`, and ships the
 * 64×64 bitmask to Rust whenever the pose silhouette changes.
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

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function PetStage() {
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<IPetRenderer | null>(null);

  useEffect(() => {
    let disposed = false;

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

    invoke<PetInfo>('get_active_pet')
      .then(mountPet)
      .catch((err) => console.error('get_active_pet failed:', err));

    const unlisteners: Array<() => void> = [];
    let lastDragHover = false;

    void (async () => {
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
      for (const u of unlisteners) u();
      try {
        rendererRef.current?.dispose();
      } catch {
        /* noop */
      }
    };
  }, []);

  return (
    <div
      ref={hostRef}
      class="h-full w-full"
      onMouseDown={() => void invoke('start_pet_drag')}
      onDblClick={() => rendererRef.current?.boop()}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
