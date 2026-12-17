/**
 * Engine registry: routes `manifest.engine` to a renderer implementation.
 * Only `svg-rig-2d` ships in the MVP bundle; the other engines load lazily
 * (dynamic `import`) so a future 3D/Rive pack needs zero binary changes.
 */
import type { PetManifest } from '../../../shared/types';
import { EngineUnavailableError, type IPetRenderer } from './types';
import { SvgRig2DRenderer } from './SvgRig2DRenderer';

export async function createRenderer(manifest: PetManifest): Promise<IPetRenderer> {
  switch (manifest.engine) {
    case 'svg-rig-2d':
    case undefined:
      return new SvgRig2DRenderer();
    case 'rive-2d': {
      // @vite-ignore keeps this a runtime import — no build-time dependency.
      const mod = (await import(/* @vite-ignore */ './RivePetRenderer.ts')) as {
        RivePetRenderer?: new () => IPetRenderer;
      };
      if (!mod?.RivePetRenderer) {
        throw new EngineUnavailableError('rive-2d', 'RivePetRenderer 未随本版本发布');
      }
      return new mod.RivePetRenderer();
    }
    case 'three-3d': {
      // The adapter first tries to load the `three` package itself.
      const mod = (await import(/* @vite-ignore */ './ThreePetRenderer.ts')) as {
        ThreePetRenderer?: new () => IPetRenderer;
      };
      if (!mod?.ThreePetRenderer) {
        throw new EngineUnavailableError('three-3d', 'ThreePetRenderer 未随本版本发布');
      }
      return new mod.ThreePetRenderer();
    }
    case 'sprite-2d':
    default:
      throw new EngineUnavailableError(
        manifest.engine ?? 'sprite-2d',
        '该渲染引擎尚未内置（可通过社区 .petpack 扩展）',
      );
  }
}

export { SvgRig2DRenderer, EngineUnavailableError };
export type { IPetRenderer };
