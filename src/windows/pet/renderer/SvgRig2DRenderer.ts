/**
 * SvgRig2DRenderer — the zero-asset MVP engine behind `IPetRenderer`
 * (TECHNICAL_DESIGN.md §2.1): parametric layered SVG + damped-spring
 * "physics skeleton". One implementation renders both the siamese cat and
 * the Guangxi dog (and any `.petpack` skin derived from them).
 *
 * Frame loop: requestAnimationFrame → integrate springs → patch SVG
 * transforms → (throttled) re-rasterize the 64×64 click-through silhouette.
 *
 * Illustration craft: layered warm gradients, rounded ear curves, dual eye
 * highlights with a fine rim, muzzle light, toe strokes and a two-tone tail.
 * State markers are minimal vector glyphs (crescent moon, check, bang) —
 * never text or emoji.
 */
import type { PetManifest, PetState } from '../../../shared/types';
import { clamp } from './spring';
import { Spring } from './spring';
import type { AlphaBitmask, IPetRenderer } from './types';
import { BITMASK_SIZE, BITMASK_WORDS } from './types';
import { resolveParams } from './rig-defaults';
import type { RigParams } from '../../../shared/types';

const VIEW_W = 260;
const VIEW_H = 240;

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */
const HEAD_CX = 130;
const HEAD_CY = 124;
const headR = (p: RigParams) => 45 + p.chub * 2;
const BODY_CX = 130;
const BODY_CY = 186;
const bodyRx = (p: RigParams) => 54 + p.chub * 7;
const bodyRy = (p: RigParams) => 31 + p.chub * 4;

const EYE_DX = 15.5;
const EYE_DY = -3;

interface Rig {
  svg: string;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ------------------------------------------------------------------ */
/* Bubble text metrics (canvas measure with CJK-aware fallback)        */
/* ------------------------------------------------------------------ */
let textCanvas: HTMLCanvasElement | null = null;

function measureTextWidth(s: string, fontPx: number): number {
  try {
    textCanvas ??= document.createElement('canvas');
    const ctx = textCanvas.getContext('2d');
    if (ctx) {
      ctx.font = `${fontPx}px -apple-system, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif`;
      return ctx.measureText(s).width;
    }
  } catch {
    /* headless / detached DOM — fall through to the estimate */
  }
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x2e80 ? fontPx : fontPx * 0.56;
  return w;
}

/* ------------------------------------------------------------------ */
/* SVG construction                                                    */
/* ------------------------------------------------------------------ */
function earPaths(p: RigParams): { left: string; right: string; innerL: string; innerR: string } {
  const s = p.earScale;
  if (p.earKind === 'pointed') {
    // cat: tall rounded triangles, gentle outer sweep
    const l = `M ${-37} ${-13}
      C ${-43} ${-26} ${-43 - 4 * s} ${-40 - 8 * s} ${-35 - 4 * s} ${-51 - 6 * s}
      C ${-32 - 3 * s} ${-55 - 6 * s} ${-27 - 2 * s} ${-54 - 5 * s} ${-25 - 2 * s} ${-49 - 4 * s}
      C ${-21} ${-39} ${-16} ${-30} ${-12} ${-26}
      C ${-19} ${-21} ${-29} ${-16} ${-37} ${-13} Z`;
    const r = `M ${37} ${-13}
      C ${43} ${-26} ${43 + 4 * s} ${-40 - 8 * s} ${35 + 4 * s} ${-51 - 6 * s}
      C ${32 + 3 * s} ${-55 - 6 * s} ${27 + 2 * s} ${-54 - 5 * s} ${25 + 2 * s} ${-49 - 4 * s}
      C ${21} ${-39} ${16} ${-30} ${12} ${-26}
      C ${19} ${-21} ${29} ${-16} ${37} ${-13} Z`;
    const il = `M ${-33} ${-17}
      C ${-38} ${-27} ${-38 - 3 * s} ${-37 - 5 * s} ${-32 - 2 * s} ${-45 - 4 * s}
      C ${-30 - 2 * s} ${-48 - 4 * s} ${-27 - 1 * s} ${-47 - 3 * s} ${-26 - 1 * s} ${-44 - 3 * s}
      C ${-23} ${-36} ${-19} ${-29} ${-16} ${-26}
      C ${-21} ${-23} ${-28} ${-19} ${-33} ${-17} Z`;
    const ir = `M ${33} ${-17}
      C ${38} ${-27} ${38 + 3 * s} ${-37 - 5 * s} ${32 + 2 * s} ${-45 - 4 * s}
      C ${30 + 2 * s} ${-48 - 4 * s} ${27 + 1 * s} ${-47 - 3 * s} ${26 + 1 * s} ${-44 - 3 * s}
      C ${23} ${-36} ${19} ${-29} ${16} ${-26}
      C ${21} ${-23} ${28} ${-19} ${33} ${-17} Z`;
    return { left: l, right: r, innerL: il, innerR: ir };
  }
  if (p.earKind === 'erect') {
    const l = `M ${-36} ${-13}
      C ${-42 - 3 * s} ${-25} ${-44 - 5 * s} ${-42 - 6 * s} ${-36 - 4 * s} ${-52 - 7 * s}
      C ${-32 - 3 * s} ${-57 - 6 * s} ${-25 - 2 * s} ${-56 - 6 * s} ${-23 - 2 * s} ${-50 - 5 * s}
      C ${-17} ${-40} ${-12} ${-31} ${-10} ${-25}
      C ${-18} ${-19} ${-28} ${-15} ${-36} ${-13} Z`;
    const r = `M ${36} ${-13}
      C ${42 + 3 * s} ${-25} ${44 + 5 * s} ${-42 - 6 * s} ${36 + 4 * s} ${-52 - 7 * s}
      C ${32 + 3 * s} ${-57 - 6 * s} ${25 + 2 * s} ${-56 - 6 * s} ${23 + 2 * s} ${-50 - 5 * s}
      C ${17} ${-40} ${12} ${-31} ${10} ${-25}
      C ${18} ${-19} ${28} ${-15} ${36} ${-13} Z`;
    const il = `M ${-31} ${-18}
      C ${-35} ${-26} ${-36 - 2 * s} ${-37 - 4 * s} ${-31 - 2 * s} ${-44 - 4 * s}
      C ${-27 - 2 * s} ${-48 - 4 * s} ${-23 - 1 * s} ${-47 - 3 * s} ${-22 - 1 * s} ${-43 - 3 * s}
      C ${-18} ${-35} ${-15} ${-29} ${-13} ${-25}
      C ${-18} ${-22} ${-25} ${-19} ${-31} ${-18} Z`;
    return { left: l, right: r, innerL: il, innerR: '' };
  }
  // semi-fold (dog): left erect and rounded, right with a soft outward flop
  const l = `M ${-36} ${-13}
    C ${-42 - 3 * s} ${-24} ${-45 - 5 * s} ${-40 - 6 * s} ${-37 - 4 * s} ${-50 - 7 * s}
    C ${-34 - 3 * s} ${-56 - 7 * s} ${-26 - 2 * s} ${-56 - 6 * s} ${-24 - 2 * s} ${-49 - 5 * s}
    C ${-18} ${-39} ${-12} ${-30} ${-10} ${-24}
    C ${-18} ${-18} ${-28} ${-15} ${-36} ${-13} Z`;
  const r = `M ${38} ${-13}
    C ${46} ${-19} ${50 + 1 * s} ${-28} ${47 + 2 * s} ${-38 - 4 * s}
    C ${44 + 2 * s} ${-47 - 6 * s} ${35 + 2 * s} ${-50 - 5 * s} ${30 + 1 * s} ${-43 - 4 * s}
    C ${25 + 1 * s} ${-35} ${21} ${-25} ${12} ${-19}
    C ${20} ${-15} ${30} ${-13} ${38} ${-13} Z`;
  const il = `M ${-31} ${-18}
    C ${-35} ${-25} ${-37 - 2 * s} ${-36 - 4 * s} ${-32 - 2 * s} ${-43 - 4 * s}
    C ${-29 - 2 * s} ${-48 - 4 * s} ${-24 - 1 * s} ${-47 - 3 * s} ${-23 - 1 * s} ${-42 - 3 * s}
    C ${-19} ${-34} ${-15} ${-27} ${-13} ${-24}
    C ${-18} ${-21} ${-25} ${-19} ${-31} ${-18} Z`;
  return { left: l, right: r, innerL: il, innerR: '' };
}

function buildSvg(p: RigParams): string {
  const R = headR(p);
  const rx = bodyRx(p);
  const ry = bodyRy(p);
  const ears = earPaths(p);
  const isCat = p.earKind === 'pointed';

  const eyeRx = isCat ? 9.2 : 8.6;
  const eyeRy = isCat ? 7.6 : 8.2;
  const pupilRx = isCat ? 2.7 : 3.9;
  const pupilRy = isCat ? 6.6 : 4.6;

  const mouthBlock = isCat
    ? `<path id="mouth" d="M 0 13 Q -5 19 -10 15 M 0 13 Q 5 19 10 15" fill="none" stroke="${esc(p.mouth)}" stroke-width="2" stroke-linecap="round"/>
       <path id="mouthOpen" d="M -9 12 Q 0 ${12 + 16} 9 12 Q 0 ${12 + 6} -9 12 Z" fill="${esc(p.mouth)}" opacity="0"/>`
    : `<path id="mouth" d="M 0 12 Q -6 18 -12 13 M 0 12 Q 6 18 12 13" fill="none" stroke="${esc(p.mouth)}" stroke-width="2.2" stroke-linecap="round"/>
       <g id="mouthOpen" opacity="0">
         <path d="M -10 11 Q 0 ${11 + 17} 10 11 Q 0 ${11 + 7} -10 11 Z" fill="${esc(p.mouth)}"/>
         <path id="tongue" d="M -4 ${11 + 6} Q 0 ${11 + 20} 4 ${11 + 6} Z" fill="${esc(p.tongue)}"/>
       </g>`;

  const nose = isCat
    ? `<path d="M -4.6 7 Q 0 6.2 4.6 7 Q 4.2 11.6 0 13.4 Q -4.2 11.6 -4.6 7 Z" fill="${esc(p.nose)}"/>
       <circle cx="-1.4" cy="8.4" r="1" fill="#FFF6EC" opacity="0.45"/>`
    : `<ellipse cx="0" cy="8.5" rx="6" ry="4.6" fill="${esc(p.nose)}"/>
       <ellipse cx="-1.8" cy="7" rx="1.7" ry="1" fill="#FFF6EC" opacity="0.4"/>`;

  const faceMask =
    p.mask === 'radial'
      ? `<ellipse cx="0" cy="16" rx="${R * 0.92}" ry="${R * 0.78}" fill="url(#maskGrad)"/>`
      : p.mask === 'bridge'
        ? `<path d="M -6.5 8 L -14 -16 Q 0 -${R * 0.62} 14 -16 L 6.5 8 Z" fill="${esc(p.point)}" opacity="${p.pointSoft}" stroke="none"/>`
        : '';

  const whiskers = isCat
    ? `<g stroke="${esc(p.whisker)}" stroke-width="1" stroke-linecap="round" opacity="0.6">
         <path d="M -15 12 Q -36 10 -48 4"/>
         <path d="M -15 16 Q -37 17 -50 15"/>
         <path d="M 15 12 Q 36 10 48 4"/>
         <path d="M 15 16 Q 37 17 50 15"/>
       </g>`
    : '';

  const browDots = p.browDots
    ? `<circle cx="${-EYE_DX}" cy="${EYE_DY - 13}" r="2.4" fill="${esc(p.earTip)}" opacity="0.85"/>
       <circle cx="${EYE_DX}" cy="${EYE_DY - 13}" r="2.4" fill="${esc(p.earTip)}" opacity="0.85"/>`
    : '';

  const muzzleLight = `<ellipse cx="0" cy="${isCat ? 11 : 11.5}" rx="${isCat ? 13 : 14}" ry="${isCat ? 9 : 9.5}" fill="${esc(p.belly)}" opacity="${isCat ? 0.55 : 0.6}"/>`;

  const blush = `<ellipse cx="${-EYE_DX - 8}" cy="13" rx="6" ry="3.2" fill="${esc(p.blush)}" opacity="0.5"/>
                 <ellipse cx="${EYE_DX + 8}" cy="13" rx="6" ry="3.2" fill="${esc(p.blush)}" opacity="0.5"/>`;

  const headShine = `<ellipse cx="${-R * 0.2}" cy="${-R * 0.52}" rx="${R * 0.46}" ry="${R * 0.24}" fill="${esc(p.belly)}" opacity="0.3"/>`;

  const tail = isCat
    ? `<path d="M 172 198 C 208 196 228 170 212 140" fill="none" stroke="${esc(p.coat)}" stroke-width="11" stroke-linecap="round"/>
       <path d="M 172 198 C 202 195 220 172 206 144" fill="none" stroke="${esc(p.point)}" stroke-width="6" stroke-linecap="round" opacity="${p.pointSoft}"/>`
    : `<path d="M 172 192 Q 208 192 210 160 Q 209 136 188 144" fill="none" stroke="${esc(p.coat)}" stroke-width="12" stroke-linecap="round"/>
       <path d="M 176 190 Q 202 187 203 162" fill="none" stroke="${esc(p.earTip)}" stroke-width="6" stroke-linecap="round" opacity="0.85"/>`;

  const socks = isCat
    ? `<ellipse cx="112" cy="211" rx="12" ry="7.2" fill="${esc(p.point)}" opacity="${Math.min(1, p.pointSoft + 0.07)}"/>
       <ellipse cx="148" cy="211" rx="12" ry="7.2" fill="${esc(p.point)}" opacity="${Math.min(1, p.pointSoft + 0.07)}"/>`
    : '';

  const toes = `<g stroke="${esc(p.coatShade)}" stroke-width="1.2" stroke-linecap="round" opacity="0.55" fill="none">
      <path d="M 108.5 209 v3.4 M 115.5 209 v3.4"/>
      <path d="M 144.5 209 v3.4 M 151.5 209 v3.4"/>
    </g>`;

  const eye = (side: 1 | -1, id: string) => `
    <g id="${id}" transform="translate(${side * EYE_DX}, ${EYE_DY})">
      <ellipse rx="${eyeRx}" ry="${eyeRy}" fill="url(#irisGrad)"/>
      <ellipse id="${id}Pupil" rx="${pupilRx}" ry="${pupilRy}" fill="${esc(p.pupil)}"/>
      <circle cx="${-eyeRx * 0.32}" cy="${-eyeRy * 0.38}" r="2.2" fill="#FFFDF6" opacity="0.95"/>
      <circle cx="${eyeRx * 0.26}" cy="${eyeRy * 0.3}" r="1" fill="#FFFDF6" opacity="0.45"/>
      <rect id="${id}Lid" x="${-eyeRx - 1}" y="${-eyeRy - 1.5}" width="${eyeRx * 2 + 2}" height="0" rx="3" fill="${esc(p.coat)}"/>
      <ellipse rx="${eyeRx + 0.6}" ry="${eyeRy + 0.6}" fill="none" stroke="${esc(p.eyeRim)}" stroke-width="1.1" opacity="0.6"/>
    </g>`;

  return `
<svg id="petSvg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEW_W} ${VIEW_H}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
  <defs>
    <radialGradient id="coatGrad" cx="38%" cy="28%" r="80%">
      <stop offset="0%" stop-color="${esc(p.coat)}"/>
      <stop offset="100%" stop-color="${esc(p.coatShade)}"/>
    </radialGradient>
    <radialGradient id="irisGrad" cx="42%" cy="36%" r="72%">
      <stop offset="0%" stop-color="${esc(p.eyeIris)}"/>
      <stop offset="100%" stop-color="${esc(p.eyeIrisDeep)}"/>
    </radialGradient>
    <radialGradient id="maskGrad" cx="50%" cy="62%" r="55%">
      <stop offset="0%" stop-color="${esc(p.point)}" stop-opacity="${p.pointSoft}"/>
      <stop offset="62%" stop-color="${esc(p.point)}" stop-opacity="${p.pointSoft * 0.55}"/>
      <stop offset="100%" stop-color="${esc(p.point)}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="shadowGrad" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#141210" stop-opacity="0.26"/>
      <stop offset="100%" stop-color="#141210" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <ellipse id="shadow" cx="${BODY_CX}" cy="${BODY_CY + ry * 0.62 + 6}" rx="${rx + 14}" ry="12" fill="url(#shadowGrad)"/>

  <g id="aura" opacity="0" transform-origin="130 168">
    <ellipse class="aura-ring" cx="130" cy="168" rx="98" ry="90" fill="none" stroke="var(--accent, #E08E52)" stroke-width="1.6" stroke-dasharray="5 7" stroke-linecap="round" opacity="0.85"/>
  </g>

  <g id="tail" transform-origin="174 194">${tail}</g>

  <g id="body">
    <ellipse cx="${BODY_CX}" cy="${BODY_CY}" rx="${rx}" ry="${ry}" fill="url(#coatGrad)"/>
    <ellipse cx="${BODY_CX - 8}" cy="${BODY_CY - ry * 0.42}" rx="${rx * 0.52}" ry="${ry * 0.42}" fill="${esc(p.belly)}" opacity="0.3"/>
    <ellipse cx="${BODY_CX}" cy="${BODY_CY + 6}" rx="${rx * 0.62}" ry="${ry * 0.66}" fill="${esc(p.belly)}" opacity="0.9"/>
    <ellipse cx="112" cy="211" rx="11.5" ry="7" fill="${esc(p.coat)}"/>
    <ellipse cx="148" cy="211" rx="11.5" ry="7" fill="${esc(p.coat)}"/>
    ${socks}
    ${toes}
  </g>

  <g id="head" transform="translate(${HEAD_CX}, ${HEAD_CY})">
    <g id="earL" transform-origin="-30 -22">
      <path d="${ears.left}" fill="url(#coatGrad)" stroke="${esc(p.coatShade)}" stroke-width="1.1"/>
      ${ears.innerL ? `<path d="${ears.innerL}" fill="${esc(p.innerEar)}" opacity="0.9"/>` : ''}
      ${isCat ? `<path d="${ears.left}" fill="${esc(p.earTip)}" opacity="0.3"/>` : ''}
    </g>
    <g id="earR" transform-origin="30 -22">
      <path d="${ears.right}" fill="url(#coatGrad)" stroke="${esc(p.coatShade)}" stroke-width="1.1"/>
      ${ears.innerR ? `<path d="${ears.innerR}" fill="${esc(p.innerEar)}" opacity="0.9"/>` : ''}
      ${!isCat && p.earKind === 'semi-fold' ? `<path d="${ears.right}" fill="${esc(p.earTip)}" opacity="0.25"/>` : ''}
    </g>
    <circle id="headShape" r="${R}" fill="url(#coatGrad)"/>
    ${faceMask}
    ${headShine}
    ${muzzleLight}
    ${blush}
    ${browDots}
    ${eye(-1, 'eyeL')}
    ${eye(1, 'eyeR')}
    ${nose}
    ${mouthBlock}
    ${whiskers}
  </g>

  <g id="stateFx">
    <g id="zzz" opacity="0" transform="translate(${HEAD_CX + 24}, ${HEAD_CY - 36})">
      <g class="zz" style="animation: zzz-drift 2.6s ease-out infinite">
        <path d="M 3.2 -4.6 A 5.4 5.4 0 1 0 3.2 4.6 A 4.1 4.1 0 1 1 3.2 -4.6 Z" fill="#9FB6CF"/>
      </g>
      <g class="zz" transform="translate(10 -8)" style="animation: zzz-drift 2.6s ease-out 0.8s infinite">
        <path d="M 0 -2.2 L 0.62 -0.62 L 2.2 0 L 0.62 0.62 L 0 2.2 L -0.62 0.62 L -2.2 0 L -0.62 -0.62 Z" fill="#C7D6E4"/>
      </g>
      <g class="zz" transform="translate(16 -15)" style="animation: zzz-drift 2.6s ease-out 1.6s infinite">
        <path d="M 0 -1.5 L 0.42 -0.42 L 1.5 0 L 0.42 0.42 L 0 1.5 L -0.42 0.42 L -1.5 0 L -0.42 -0.42 Z" fill="#DCE6EF"/>
      </g>
    </g>
    <g id="thinkDots" opacity="0" transform="translate(${HEAD_CX}, ${HEAD_CY - headR(p) - 16})">
      <circle r="2.6" cx="-10" cy="0" fill="#9AA4AD" style="animation: dot-bounce 1.1s infinite"/>
      <circle r="2.6" cx="0" cy="0" fill="#9AA4AD" style="animation: dot-bounce 1.1s infinite 0.18s"/>
      <circle r="2.6" cx="10" cy="0" fill="#9AA4AD" style="animation: dot-bounce 1.1s infinite 0.36s"/>
    </g>
    <g id="badge" opacity="0" transform="translate(${HEAD_CX + headR(p) + 4}, ${HEAD_CY - headR(p) - 2})">
      <circle id="badgeBg" r="10" fill="#1D3A2A"/>
      <path id="badgeCheck" d="M -4 0.5 L -1.2 3.2 L 4.2 -3" fill="none" stroke="#97C08A" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      <path id="badgeBang" d="M 0 -4.2 V 1 M 0 3.4 V 3.7" fill="none" stroke="#E2796B" stroke-width="2.2" stroke-linecap="round" opacity="0"/>
    </g>
    <g id="bubble" opacity="0" transform="translate(${HEAD_CX - headR(p) - 6}, ${HEAD_CY - headR(p) - 10})">
      <rect id="bubbleRect" x="-26" y="-30" width="52" height="24" rx="8" fill="#1B1D21" stroke="#33363C"/>
      <text id="bubbleText" x="0" y="-13" text-anchor="middle" font-size="11" fill="#E9E7E1">!</text>
      <path d="M -4 -6 L 2 -6 L 6 1 Z" fill="#1B1D21"/>
    </g>
  </g>
</svg>`.trim();
}

/* ------------------------------------------------------------------ */
/* Renderer                                                            */
/* ------------------------------------------------------------------ */
export class SvgRig2DRenderer implements IPetRenderer {
  readonly engine = 'svg-rig-2d' as const;
  onBitmask?: (mask: AlphaBitmask) => void;

  private container: HTMLElement | null = null;
  private svg: SVGSVGElement | null = null;
  private els: Record<string, SVGElement> = {};
  private params: RigParams = resolveParams({ engine: 'svg-rig-2d', id: 'x', name: 'x', format: 'petpack@1' } as PetManifest);

  private state: PetState = 'idle';
  private revertAt: number | null = null;
  private streaming = false;

  private lookX = new Spring(42, 11, 0);
  private lookY = new Spring(42, 11, 0);
  private lid = new Spring(320, 24, 0);
  private squash = new Spring(170, 9, 0);
  private mouth = new Spring(230, 15, 0);
  private earLift = new Spring(120, 8, 0);
  private tailAmp = new Spring(28, 6, 0);
  private earTwL = new Spring(220, 7, 0);
  private earTwR = new Spring(220, 7, 0);

  private raf = 0;
  private t = 0;
  private lastFrame = 0;
  private blinkAt = 2.4;
  private blinkUntil = 0;
  private microAt = 7;
  /** Next thinking-state nod/ear-twitch micro-action. */
  private thinkPulseAt = 0;

  private lastMaskAt = 0;
  private maskKey = '';
  private disposed = false;

  async mount(container: HTMLElement, manifest: PetManifest): Promise<void> {
    this.container = container;
    this.params = resolveParams(manifest);
    const rig: Rig = { svg: buildSvg(this.params) };
    container.innerHTML = rig.svg;
    this.svg = container.querySelector('svg');
    if (!this.svg) throw new Error('svg mount failed');
    for (const id of [
      'head', 'earL', 'earR', 'eyeL', 'eyeR', 'eyeLPupil', 'eyeRPupil',
      'eyeLLid', 'eyeRLid', 'mouth', 'mouthOpen', 'body', 'tail', 'shadow', 'aura',
      'zzz', 'thinkDots', 'badge', 'badgeBg', 'badgeCheck', 'badgeBang', 'bubble', 'bubbleRect', 'bubbleText', 'tongue',
    ]) {
      const el = this.svg.querySelector(`#${id}`);
      if (el) this.els[id] = el as unknown as SVGElement;
    }
    this.tailAmp.snap(0.6);
    this.lastFrame = performance.now();
    this.loop(this.lastFrame);
  }

  setLookTarget(nx: number, ny: number): void {
    if (this.state === 'sleep' || this.state === 'thinking') return;
    this.lookX.target = clamp(nx, -1, 1);
    this.lookY.target = clamp(ny, -1, 1);
  }

  transitionTo(state: PetState, payload?: Record<string, unknown>): void {
    this.state = state;
    if (state === 'thinking') this.streaming = true;
    if (state === 'idle' || state === 'sleep') this.streaming = false;

    // transient states auto-revert
    const durations: Partial<Record<PetState, number>> = { done: 2600, error: 3000, remind: 4200 };
    this.revertAt = durations[state] ? performance.now() + durations[state]! : null;

    if (state === 'done' || state === 'error' || state === 'remind') {
      this.squash.impulse(state === 'error' ? -4 : -7);
      this.tailAmp.impulse(1.4);
    }
    if (state === 'error') {
      this.earTwL.impulse(-9);
      this.earTwR.impulse(-9);
    }
    if (payload && typeof payload.text === 'string' && this.els.bubbleText) {
      const text = String(payload.text).slice(0, 26);
      if (state === 'remind') this.sizeBubble(text);
      else this.els.bubbleText.textContent = '!';
    }
  }

  /** Fit the reminder bubble to its text: adaptive width, ellipsis beyond
   * ~118px of glyphs, and clamped so it never leaves the 260px stage. */
  private sizeBubble(text: string): void {
    const txt = this.els.bubbleText;
    if (!txt) return;
    const MAX_TEXT_W = 118;
    let s = text;
    let w = measureTextWidth(s, 11);
    while (w > MAX_TEXT_W && s.length > 1) {
      s = s.slice(0, -1);
      w = measureTextWidth(`${s}…`, 11);
    }
    if (s !== text) s = `${s}…`;
    txt.textContent = s;
    const bw = Math.round(clamp(w + 20, 52, 150));
    this.els.bubbleRect?.setAttribute('x', String(-bw / 2));
    this.els.bubbleRect?.setAttribute('width', String(bw));
    if (this.els.bubble) {
      const baseX = HEAD_CX - headR(this.params) - 6;
      const x = clamp(baseX, bw / 2 + 2, VIEW_W - bw / 2 - 2);
      this.els.bubble.setAttribute(
        'transform',
        `translate(${x}, ${HEAD_CY - headR(this.params) - 10})`,
      );
    }
  }

  boop(): void {
    if (this.state === 'sleep') {
      this.transitionTo('idle');
      return;
    }
    this.squash.impulse(-8);
    this.lid.target = 0;
    this.tailAmp.impulse(2.2);
    this.earTwL.impulse(7);
    this.earTwR.impulse(7);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.container && (this.container.innerHTML = '');
  }

  exportAlphaBitmask(): AlphaBitmask {
    return rasterizeSilhouette(this.currentPose(), this.params);
  }

  /* ---------------- frame loop ---------------- */
  private currentPose() {
    const lx = this.lookX.value;
    const ly = this.lookY.value;
    return {
      lx,
      ly,
      headRot: lx * 7,
      headTx: lx * 3.5,
      headTy: ly * 2.6,
      breathe: Math.sin(this.t * (this.state === 'sleep' ? 1.35 : 2.15)) * (this.state === 'sleep' ? 3 : 2.1),
      squash: this.squash.value,
      earLift: this.earLift.value + this.earTwL.value,
      earTwR: this.earTwR.value,
      tailAmp: this.tailAmp.value,
      tailSway: Math.sin(this.t * (this.state === 'sleep' ? 1.1 : 3.1)) * this.tailAmp.value * 9,
      lid: this.lid.value,
      mouth: this.mouth.value,
    };
  }

  private applyStateTargets(): void {
    let lidTarget = 0;
    let mouthTarget = 0;
    let earTarget = 0;
    let tailTarget = 0.55;
    let lookXOverride: number | null = null;
    let lookYOverride: number | null = null;

    switch (this.state) {
      case 'sleep':
        lidTarget = 1;
        tailTarget = 0.18;
        break;
      case 'drag_hover':
        earTarget = 1;
        mouthTarget = 0.9;
        tailTarget = 1.5;
        break;
      case 'thinking':
        earTarget = 0.45;
        lookXOverride = -0.55;
        lookYOverride = -0.62;
        break;
      case 'done':
        lidTarget = 0.38;
        tailTarget = 1.6;
        break;
      case 'error':
        earTarget = -0.75;
        break;
      case 'remind':
        tailTarget = 2.2;
        mouthTarget = 0.45;
        break;
      default:
        break;
    }
    this.lid.target = lidTarget;
    this.mouth.target = mouthTarget;
    this.earLift.target = earTarget;
    this.tailAmp.target = tailTarget;
    if (lookXOverride !== null) {
      this.lookX.target = lookXOverride;
      this.lookY.target = lookYOverride ?? 0;
    }
  }

  private loop = (now: number): void => {
    if (this.disposed) return;
    const dt = Math.min((now - this.lastFrame) / 1000, 0.05);
    this.lastFrame = now;
    this.t += dt;

    // blink scheduler (skipped while sleeping: lids held closed)
    if (this.state !== 'sleep') {
      if (this.blinkUntil > 0 && now >= this.blinkUntil) {
        this.blinkUntil = 0;
        this.blinkAt = now + 2400 + Math.random() * 2800;
      }
      if (this.blinkUntil === 0 && now >= this.blinkAt) {
        this.blinkUntil = now + 110;
      }
      this.lid.target = this.blinkUntil > 0 ? 1 : this.lid.target;
    }

    // idle micro-actions
    if (this.state === 'idle' && now >= this.microAt) {
      this.microAt = now + 8000 + Math.random() * 8000;
      if (Math.random() < 0.5) this.tailAmp.impulse(1.3);
      else (Math.random() < 0.5 ? this.earTwL : this.earTwR).impulse(6);
    }

    // thinking micro-actions: a gentle nod / ear-tip twitch on top of the
    // bouncing dots so the pet reads as "working on it", not frozen
    if (this.state === 'thinking') {
      if (now >= this.thinkPulseAt) {
        this.thinkPulseAt = now + 1500 + Math.random() * 1500;
        this.squash.impulse(-2.2);
        (Math.random() < 0.5 ? this.earTwL : this.earTwR).impulse(5);
      }
    } else {
      this.thinkPulseAt = 0;
    }

    if (this.revertAt !== null && now >= this.revertAt) {
      this.revertAt = null;
      this.state = this.streaming ? 'thinking' : 'idle';
    }

    this.applyStateTargets();

    this.lookX.step(dt);
    this.lookY.step(dt);
    this.lid.step(dt);
    this.squash.step(dt);
    this.mouth.step(dt);
    this.earLift.step(dt);
    this.tailAmp.step(dt);
    this.earTwL.step(dt);
    this.earTwR.step(dt);

    this.render();

    if (now - this.lastMaskAt > 160) {
      const pose = this.currentPose();
      const key = [
        pose.lx.toFixed(2), pose.ly.toFixed(2), pose.headRot.toFixed(1),
        pose.breathe.toFixed(1), pose.squash.toFixed(1), pose.tailSway.toFixed(1),
        this.state,
      ].join(',');
      if (key !== this.maskKey) {
        this.maskKey = key;
        this.lastMaskAt = now;
        this.onBitmask?.(rasterizeSilhouette(pose, this.params));
      }
    }

    this.raf = requestAnimationFrame(this.loop);
  };

  private render(): void {
    const e = this.els;
    const pose = this.currentPose();
    const p = this.params;
    const isCat = p.earKind === 'pointed';

    // head
    if (e.head) {
      e.head.setAttribute(
        'transform',
        `translate(${HEAD_CX + pose.headTx}, ${HEAD_CY + pose.headTy + pose.breathe * 0.35}) rotate(${pose.headRot})`,
      );
    }
    // body breathing + squash
    if (e.body) {
      const sq = 1 + pose.squash * 0.012;
      e.body.setAttribute(
        'transform',
        `translate(${BODY_CX}, ${BODY_CY}) scale(${sq}, ${1 / sq}) translate(${-BODY_CX}, ${-BODY_CY - pose.breathe * 0.4})`,
      );
    }
    // ears: lift + look influence
    if (e.earL) {
      e.earL.setAttribute(
        'transform',
        `rotate(${pose.earLift * -13 + pose.lx * 4}) translate(0, ${pose.earLift * -3.5})`,
      );
    }
    if (e.earR) {
      e.earR.setAttribute(
        'transform',
        `rotate(${pose.earTwR * -13 + pose.earLift * -13 + pose.lx * 4}) translate(0, ${pose.earLift * -3.5})`,
      );
    }
    // eyes: iris + pupil follow
    for (const [group, pupil] of [['eyeL', 'eyeLPupil'], ['eyeR', 'eyeRPupil']] as const) {
      const g = e[group];
      if (!g) continue;
      const dx = -EYE_DX * (group === 'eyeL' ? 1 : -1);
      g.setAttribute(
        'transform',
        `translate(${dx + pose.lx * 3.1}, ${EYE_DY + pose.ly * 2.3})`,
      );
      const pu = e[pupil];
      if (pu) {
        pu.setAttribute(
          'transform',
          `translate(${pose.lx * 1.2}, ${pose.ly * 0.9})`,
        );
      }
    }
    // lids
    const lidH = clamp(pose.lid, 0, 1) * (isCat ? 16.4 : 18.2);
    const lidY = (isCat ? -9.2 : -9.8) + 0; // grows downward from the top
    for (const id of ['eyeLLid', 'eyeRLid']) {
      const el = e[id];
      if (el) {
        el.setAttribute('y', String(lidY));
        el.setAttribute('height', String(lidH));
      }
    }
    // mouth open amount
    if (e.mouthOpen) {
      const open = clamp(pose.mouth, 0, 1);
      e.mouthOpen.setAttribute('opacity', String(open > 0.04 ? Math.min(1, open * 1.15) : 0));
      if (e.mouth) e.mouth.setAttribute('opacity', String(1 - open));
    }
    // tail sway
    if (e.tail) {
      e.tail.setAttribute('transform', `rotate(${pose.tailSway})`);
    }
    // state fx visibility
    if (e.zzz) e.zzz.setAttribute('opacity', this.state === 'sleep' ? '1' : '0');
    if (e.thinkDots) e.thinkDots.setAttribute('opacity', this.state === 'thinking' ? '1' : '0');
    // drag-hover aura: "release to feed" halo (static under reduced motion)
    if (e.aura) e.aura.setAttribute('opacity', this.state === 'drag_hover' ? '1' : '0');
    if (e.badge) {
      const show = this.state === 'done' || this.state === 'error';
      e.badge.setAttribute('opacity', show ? '1' : '0');
      if (show) {
        const done = this.state === 'done';
        if (e.badgeBg) e.badgeBg.setAttribute('fill', done ? '#1D3A2A' : '#3A1D1D');
        if (e.badgeCheck) e.badgeCheck.setAttribute('opacity', done ? '1' : '0');
        if (e.badgeBang) e.badgeBang.setAttribute('opacity', done ? '0' : '1');
      }
    }
    if (e.bubble) {
      e.bubble.setAttribute('opacity', this.state === 'remind' ? '1' : '0');
    }
  }
}

/* ------------------------------------------------------------------ */
/* Silhouette rasterization → 64×64 1-bit bitmask                      */
/* ------------------------------------------------------------------ */
let maskCanvas: HTMLCanvasElement | null = null;

function rasterizeSilhouette(
  pose: ReturnType<SvgRig2DRenderer['currentPose']> | { lx: number; ly: number; headRot: number; headTx: number; headTy: number; breathe: number; squash: number; earLift: number; earTwR: number; tailAmp: number; tailSway: number; lid: number; mouth: number },
  p: RigParams,
): AlphaBitmask {
  const sx = BITMASK_SIZE / VIEW_W;
  const sy = BITMASK_SIZE / VIEW_H;

  if (!maskCanvas) {
    maskCanvas = document.createElement('canvas');
    maskCanvas.width = BITMASK_SIZE;
    maskCanvas.height = BITMASK_SIZE;
  }
  const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, BITMASK_SIZE, BITMASK_SIZE);
  ctx.fillStyle = '#fff';

  const R = headR(p) * 0.985;
  const hx = (HEAD_CX + pose.headTx) * sx;
  const hy = (HEAD_CY + pose.headTy + pose.breathe * 0.35) * sy;
  const rxs = R * sx;
  const rys = R * sy;

  // body
  const brx = bodyRx(p) * sx * 0.99;
  const bry = bodyRy(p) * sy * 0.99;
  ctx.beginPath();
  ctx.ellipse(BODY_CX * sx, (BODY_CY + pose.breathe * 0.4) * sy, brx, bry, 0, 0, Math.PI * 2);
  ctx.fill();

  // head (rotated ellipse ≈ rotated circle scaled)
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate((pose.headRot * Math.PI) / 180);
  ctx.beginPath();
  ctx.ellipse(0, 0, rxs, rys, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // ears (approximate rounded wedges above head)
  const earSpan = (p.earKind === 'pointed' ? 37 : 38) * p.earScale;
  const earTop = (p.earKind === 'pointed' ? 56 : 58) * p.earScale - pose.earLift * 5;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(hx + side * 22 * sx, hy - 12 * sy);
    ctx.lineTo(hx + side * earSpan * 0.75 * sx, hy - earTop * sy);
    ctx.lineTo(hx + side * 8 * sx, hy - 26 * sy);
    ctx.closePath();
    ctx.fill();
  }

  // tail: thick stroke from the body edge
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 7 * sx;
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (p.tail === 'slink') {
    ctx.moveTo(176 * sx, 196 * sy);
    ctx.quadraticCurveTo(
      214 * sx + pose.tailSway * 0.4 * sx,
      178 * sy,
      (206 + pose.tailSway * 0.8) * sx,
      146 * sy,
    );
  } else {
    ctx.moveTo(176 * sx, 192 * sy);
    ctx.quadraticCurveTo(206 * sx, 168 * sy + pose.tailSway * 0.5 * sy, (192 + pose.tailSway * 0.5) * sx, 146 * sy);
  }
  ctx.stroke();

  // paws
  for (const px of [112, 148]) {
    ctx.beginPath();
    ctx.ellipse(px * sx, 211 * sy, 12 * sx, 7.5 * sy, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const data = ctx.getImageData(0, 0, BITMASK_SIZE, BITMASK_SIZE).data;
  const words = new Uint32Array(BITMASK_WORDS);
  for (let y = 0; y < BITMASK_SIZE; y++) {
    for (let x = 0; x < BITMASK_SIZE; x++) {
      const alpha = data[(y * BITMASK_SIZE + x) * 4 + 3];
      if (alpha > 60) {
        const idx = y * BITMASK_SIZE + x;
        words[idx >> 5] |= 1 << (idx & 31);
      }
    }
  }
  return words;
}
