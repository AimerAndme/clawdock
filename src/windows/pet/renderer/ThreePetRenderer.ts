/**
 * Three.js adapter slot (reserved). Loads `three` at runtime (lazy, optional
 * peer) and renders `.glb/.vrm` models from a petpack. Until `three` is
 * installed this adapter throws `EngineUnavailableError` and the stage falls
 * back to svg-rig-2d — no rebuild needed.
 */
import { EngineUnavailableError, type IPetRenderer } from './types';

export class ThreePetRenderer implements IPetRenderer {
  readonly engine = 'three-3d' as const;
  onBitmask?: (mask: Uint32Array) => void;

  async mount(_container: HTMLElement, _manifest: Parameters<IPetRenderer['mount']>[1]): Promise<void> {
    let three: unknown = null;
    try {
      const spec = 'three';
      const mod = (await import(/* @vite-ignore */ spec)) as { default?: unknown };
      three = mod.default ?? null;
    } catch {
      // not installed — expected in the MVP
    }
    if (!three) {
      throw new EngineUnavailableError('three-3d', '请安装 three 并在 .petpack 中提供 .glb/.vrm 模型');
    }
    // A real implementation sets up the WebGL scene, loads the model, drives
    // bone LookAt from setLookTarget and maps PetState → animation clips.
    throw new EngineUnavailableError('three-3d', 'GLTF/VRM 绑定尚未实现');
  }

  setLookTarget(): void {}
  transitionTo(): void {}
  boop(): void {}
  exportAlphaBitmask(): Uint32Array {
    return new Uint32Array(128);
  }
  dispose(): void {}
}
