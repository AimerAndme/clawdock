/**
 * Rive adapter slot (reserved). Real `.riv` playback needs the
 * `@rive-app/canvas` package; it is loaded at runtime so the core bundle
 * stays dependency-free. Until the package is installed this adapter throws
 * a friendly `EngineUnavailableError` and the stage falls back to svg-rig-2d.
 */
import { EngineUnavailableError, type IPetRenderer } from './types';

export class RivePetRenderer implements IPetRenderer {
  readonly engine = 'rive-2d' as const;
  onBitmask?: (mask: Uint32Array) => void;

  async mount(_container: HTMLElement, _manifest: Parameters<IPetRenderer['mount']>[1]): Promise<void> {
    let Rive: unknown = null;
    try {
      const spec = '@rive-app/canvas';
      const mod = (await import(/* @vite-ignore */ spec)) as { Rive?: unknown };
      Rive = mod.Rive;
    } catch {
      // not installed — expected in the MVP
    }
    if (!Rive) {
      throw new EngineUnavailableError('rive-2d', '请安装 @rive-app/canvas 并在 .petpack 中提供 .riv 文件');
    }
    // A real implementation binds the canvas, state machine inputs
    // (lookX/lookY) and maps PetState → state machine names.
    throw new EngineUnavailableError('rive-2d', 'Rive 状态机绑定尚未实现');
  }

  setLookTarget(): void {}
  transitionTo(): void {}
  boop(): void {}
  exportAlphaBitmask(): Uint32Array {
    return new Uint32Array(128);
  }
  dispose(): void {}
}
