/**
 * ClawDock site — the living pet stage.
 *
 * A faithful vanilla-JS port of the app's real renderer,
 * src/windows/pet/renderer/SvgRig2DRenderer.ts: same parametric SVG rig,
 * same damped-spring skeleton (see spring.ts), same blink scheduler and
 * state machine. Colors resolve through CSS custom properties declared in
 * tokens.css (one palette per pet), so the static no-JS markup and the
 * animated rig stay in sync. The desktop-only 64x64 alpha bitmask is
 * intentionally omitted — a web page has no click-through concern.
 *
 * Also wires the HUD demo: four scripted presets that drive both the HUD
 * panel and the pet's states, exactly like the real app links them.
 */

/* ------------------------------------------------------------------ */
/* Spring (ported from src/windows/pet/renderer/spring.ts)             */
/* ------------------------------------------------------------------ */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const REDUCED =
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;

class Spring {
  constructor(stiffness, damping, initial = 0) {
    this.k = stiffness;
    this.c = damping;
    this.value = initial;
    this.target = initial;
    this.velocity = 0;
  }
  step(dt) {
    if (REDUCED) {
      // reduced motion: jump to the end state, no wobble
      this.value = this.target;
      this.velocity = 0;
      return this.value;
    }
    const h = Math.min(Math.max(dt, 0), 1 / 30);
    this.velocity += (-this.k * (this.value - this.target) - this.c * this.velocity) * h;
    this.value += this.velocity * h;
    return this.value;
  }
  snap(value) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }
  impulse(dv) {
    if (!REDUCED) this.velocity += dv;
  }
}

/* ------------------------------------------------------------------ */
/* Rig geometry (constants from SvgRig2DRenderer.ts)                   */
/* ------------------------------------------------------------------ */

const VIEW_W = 260;
const VIEW_H = 240;
const HEAD_CX = 130;
const HEAD_CY = 124;
const BODY_CX = 130;
const BODY_CY = 186;
const EYE_DX = 15.5;
const EYE_DY = -3;

const headR = (p) => 45 + p.chub * 2;
const bodyRx = (p) => 54 + p.chub * 7;
const bodyRy = (p) => 31 + p.chub * 4;

/* Numeric params per pet (colors live in tokens.css as --cat-* / --dog-*) */
const PETS = {
  dog: {
    earKind: 'semi-fold',
    earScale: 1.08,
    chub: 0.45,
    mask: 'bridge',
    pointSoft: 0.92,
    browDots: true,
    tail: 'curl',
    label: '广西田园犬',
  },
  cat: {
    earKind: 'pointed',
    earScale: 1.0,
    chub: 0.95,
    mask: 'radial',
    pointSoft: 0.93,
    browDots: false,
    tail: 'slink',
    label: '暹罗猫',
  },
};

/* ------------------------------------------------------------------ */
/* SVG construction — mirrors buildSvg() in SvgRig2DRenderer.ts,       */
/* with fills routed through CSS variables declared in tokens.css.     */
/* ------------------------------------------------------------------ */

function earPaths(p) {
  const s = p.earScale;
  if (p.earKind === 'pointed') {
    const left = `M ${-37} ${-13}
      C ${-43} ${-26} ${-43 - 4 * s} ${-40 - 8 * s} ${-35 - 4 * s} ${-51 - 6 * s}
      C ${-32 - 3 * s} ${-55 - 6 * s} ${-27 - 2 * s} ${-54 - 5 * s} ${-25 - 2 * s} ${-49 - 4 * s}
      C ${-21} ${-39} ${-16} ${-30} ${-12} ${-26}
      C ${-19} ${-21} ${-29} ${-16} ${-37} ${-13} Z`;
    const right = `M ${37} ${-13}
      C ${43} ${-26} ${43 + 4 * s} ${-40 - 8 * s} ${35 + 4 * s} ${-51 - 6 * s}
      C ${32 + 3 * s} ${-55 - 6 * s} ${27 + 2 * s} ${-54 - 5 * s} ${25 + 2 * s} ${-49 - 4 * s}
      C ${21} ${-39} ${16} ${-30} ${12} ${-26}
      C ${19} ${-21} ${29} ${-16} ${37} ${-13} Z`;
    const innerL = `M ${-33} ${-17}
      C ${-38} ${-27} ${-38 - 3 * s} ${-37 - 5 * s} ${-32 - 2 * s} ${-45 - 4 * s}
      C ${-30 - 2 * s} ${-48 - 4 * s} ${-27 - 1 * s} ${-47 - 3 * s} ${-26 - 1 * s} ${-44 - 3 * s}
      C ${-23} ${-36} ${-19} ${-29} ${-16} ${-26}
      C ${-21} ${-23} ${-28} ${-19} ${-33} ${-17} Z`;
    const innerR = `M ${33} ${-17}
      C ${38} ${-27} ${38 + 3 * s} ${-37 - 5 * s} ${32 + 2 * s} ${-45 - 4 * s}
      C ${30 + 2 * s} ${-48 - 4 * s} ${27 + 1 * s} ${-47 - 3 * s} ${26 + 1 * s} ${-44 - 3 * s}
      C ${23} ${-36} ${19} ${-29} ${16} ${-26}
      C ${21} ${-23} ${28} ${-19} ${33} ${-17} Z`;
    return { left, right, innerL, innerR };
  }
  if (p.earKind === 'erect') {
    const left = `M ${-36} ${-13}
      C ${-42 - 3 * s} ${-25} ${-44 - 5 * s} ${-42 - 6 * s} ${-36 - 4 * s} ${-52 - 7 * s}
      C ${-32 - 3 * s} ${-57 - 6 * s} ${-25 - 2 * s} ${-56 - 6 * s} ${-23 - 2 * s} ${-50 - 5 * s}
      C ${-17} ${-40} ${-12} ${-31} ${-10} ${-25}
      C ${-18} ${-19} ${-28} ${-15} ${-36} ${-13} Z`;
    const right = `M ${36} ${-13}
      C ${42 + 3 * s} ${-25} ${44 + 5 * s} ${-42 - 6 * s} ${36 + 4 * s} ${-52 - 7 * s}
      C ${32 + 3 * s} ${-57 - 6 * s} ${25 + 2 * s} ${-56 - 6 * s} ${23 + 2 * s} ${-50 - 5 * s}
      C ${17} ${-40} ${12} ${-31} ${10} ${-25}
      C ${18} ${-19} ${28} ${-15} ${36} ${-13} Z`;
    const innerL = `M ${-31} ${-18}
      C ${-35} ${-26} ${-36 - 2 * s} ${-37 - 4 * s} ${-31 - 2 * s} ${-44 - 4 * s}
      C ${-27 - 2 * s} ${-48 - 4 * s} ${-23 - 1 * s} ${-47 - 3 * s} ${-22 - 1 * s} ${-43 - 3 * s}
      C ${-18} ${-35} ${-15} ${-29} ${-13} ${-25}
      C ${-18} ${-22} ${-25} ${-19} ${-31} ${-18} Z`;
    return { left, right, innerL, innerR: '' };
  }
  // semi-fold (dog): left erect and rounded, right with a soft outward flop
  const left = `M ${-36} ${-13}
    C ${-42 - 3 * s} ${-24} ${-45 - 5 * s} ${-40 - 6 * s} ${-37 - 4 * s} ${-50 - 7 * s}
    C ${-34 - 3 * s} ${-56 - 7 * s} ${-26 - 2 * s} ${-56 - 6 * s} ${-24 - 2 * s} ${-49 - 5 * s}
    C ${-18} ${-39} ${-12} ${-30} ${-10} ${-24}
    C ${-18} ${-18} ${-28} ${-15} ${-36} ${-13} Z`;
  const right = `M ${38} ${-13}
    C ${46} ${-19} ${50 + 1 * s} ${-28} ${47 + 2 * s} ${-38 - 4 * s}
    C ${44 + 2 * s} ${-47 - 6 * s} ${35 + 2 * s} ${-50 - 5 * s} ${30 + 1 * s} ${-43 - 4 * s}
    C ${25 + 1 * s} ${-35} ${21} ${-25} ${12} ${-19}
    C ${20} ${-15} ${30} ${-13} ${38} ${-13} Z`;
  const innerL = `M ${-31} ${-18}
    C ${-35} ${-25} ${-37 - 2 * s} ${-36 - 4 * s} ${-32 - 2 * s} ${-43 - 4 * s}
    C ${-29 - 2 * s} ${-48 - 4 * s} ${-24 - 1 * s} ${-47 - 3 * s} ${-23 - 1 * s} ${-42 - 3 * s}
    C ${-19} ${-34} ${-15} ${-27} ${-13} ${-24}
    C ${-18} ${-21} ${-25} ${-19} ${-31} ${-18} Z`;
  return { left, right, innerL, innerR: '' };
}

function buildPetSvg(petId) {
  const p = PETS[petId] ?? PETS.dog;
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
    ? `<path id="mouth" d="M 0 13 Q -5 19 -10 15 M 0 13 Q 5 19 10 15" fill="none" style="stroke: var(--mouth)" stroke-width="2" stroke-linecap="round"/>
       <path id="mouthOpen" d="M -9 12 Q 0 28 9 12 Q 0 18 -9 12 Z" style="fill: var(--mouth)" opacity="0"/>`
    : `<path id="mouth" d="M 0 12 Q -6 18 -12 13 M 0 12 Q 6 18 12 13" fill="none" style="stroke: var(--mouth)" stroke-width="2.2" stroke-linecap="round"/>
       <g id="mouthOpen" opacity="0">
         <path d="M -10 11 Q 0 28 10 11 Q 0 18 -10 11 Z" style="fill: var(--mouth)"/>
         <path id="tongue" d="M -4 17 Q 0 31 4 17 Z" style="fill: var(--tongue)"/>
       </g>`;

  const nose = isCat
    ? `<path d="M -4.6 7 Q 0 6.2 4.6 7 Q 4.2 11.6 0 13.4 Q -4.2 11.6 -4.6 7 Z" style="fill: var(--nose)"/>
       <circle cx="-1.4" cy="8.4" r="1" style="fill: var(--pet-glint-2)" opacity="0.45"/>`
    : `<ellipse cx="0" cy="8.5" rx="6" ry="4.6" style="fill: var(--nose)"/>
       <ellipse cx="-1.8" cy="7" rx="1.7" ry="1" style="fill: var(--pet-glint-2)" opacity="0.4"/>`;

  const faceMask =
    p.mask === 'radial'
      ? `<ellipse cx="0" cy="16" rx="${R * 0.92}" ry="${R * 0.78}" fill="url(#coatMaskGrad)"/>`
      : p.mask === 'bridge'
        ? `<path d="M -6.5 8 L -14 -16 Q 0 -${R * 0.62} 14 -16 L 6.5 8 Z" style="fill: var(--point)" opacity="${p.pointSoft}" stroke="none"/>`
        : '';

  const whiskers = isCat
    ? `<g style="stroke: var(--whisker)" stroke-width="1" stroke-linecap="round" opacity="0.6" fill="none">
         <path d="M -15 12 Q -36 10 -48 4"/>
         <path d="M -15 16 Q -37 17 -50 15"/>
         <path d="M 15 12 Q 36 10 48 4"/>
         <path d="M 15 16 Q 37 17 50 15"/>
       </g>`
    : '';

  const browDots = p.browDots
    ? `<circle cx="${-EYE_DX}" cy="${EYE_DY - 13}" r="2.4" style="fill: var(--ear-tip)" opacity="0.85"/>
       <circle cx="${EYE_DX}" cy="${EYE_DY - 13}" r="2.4" style="fill: var(--ear-tip)" opacity="0.85"/>`
    : '';

  const muzzleLight = `<ellipse cx="0" cy="${isCat ? 11 : 11.5}" rx="${isCat ? 13 : 14}" ry="${isCat ? 9 : 9.5}" style="fill: var(--belly)" opacity="${isCat ? 0.55 : 0.6}"/>`;
  const blush = `<ellipse cx="${-EYE_DX - 8}" cy="13" rx="6" ry="3.2" style="fill: var(--blush)" opacity="0.5"/>
                 <ellipse cx="${EYE_DX + 8}" cy="13" rx="6" ry="3.2" style="fill: var(--blush)" opacity="0.5"/>`;
  const headShine = `<ellipse cx="${-R * 0.2}" cy="${-R * 0.52}" rx="${R * 0.46}" ry="${R * 0.24}" style="fill: var(--belly)" opacity="0.3"/>`;

  const tail = isCat
    ? `<path d="M 172 198 C 208 196 228 170 212 140" fill="none" style="stroke: var(--coat)" stroke-width="11" stroke-linecap="round"/>
       <path d="M 172 198 C 202 195 220 172 206 144" fill="none" style="stroke: var(--point)" stroke-width="6" stroke-linecap="round" opacity="${p.pointSoft}"/>`
    : `<path d="M 172 192 Q 208 192 210 160 Q 209 136 188 144" fill="none" style="stroke: var(--coat)" stroke-width="12" stroke-linecap="round"/>
       <path d="M 176 190 Q 202 187 203 162" fill="none" style="stroke: var(--ear-tip)" stroke-width="6" stroke-linecap="round" opacity="0.85"/>`;

  const socks = isCat
    ? `<ellipse cx="112" cy="211" rx="11.5" ry="7" style="fill: var(--point)" opacity="${p.pointSoft}"/>
       <ellipse cx="148" cy="211" rx="11.5" ry="7" style="fill: var(--point)" opacity="${p.pointSoft}"/>`
    : '';

  const toes = `<g style="stroke: var(--coat-shade)" stroke-width="1.2" stroke-linecap="round" opacity="0.55" fill="none">
      <path d="M 108.5 209 v3.4 M 115.5 209 v3.4"/>
      <path d="M 144.5 209 v3.4 M 151.5 209 v3.4"/>
    </g>`;

  const eye = (side, id) => `
    <g id="${id}" transform="translate(${side * EYE_DX}, ${EYE_DY})">
      <ellipse rx="${eyeRx}" ry="${eyeRy}" fill="url(#irisGrad)"/>
      <ellipse id="${id}Pupil" rx="${pupilRx}" ry="${pupilRy}" style="fill: var(--pupil)"/>
      <circle cx="${-eyeRx * 0.32}" cy="${-eyeRy * 0.38}" r="2.2" style="fill: var(--pet-glint)" opacity="0.95"/>
      <circle cx="${eyeRx * 0.26}" cy="${eyeRy * 0.3}" r="1" style="fill: var(--pet-glint)" opacity="0.45"/>
      <rect id="${id}Lid" x="${-eyeRx - 1}" y="${-eyeRy - 1.5}" width="${eyeRx * 2 + 2}" height="0" rx="3" style="fill: var(--coat)"/>
      <ellipse rx="${eyeRx + 0.6}" ry="${eyeRy + 0.6}" fill="none" style="stroke: var(--rim)" stroke-width="1.1" opacity="0.6"/>
    </g>`;

  return `
<svg id="petSvg" class="pet-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEW_W} ${VIEW_H}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" role="img">
  <defs>
    <radialGradient id="coatGrad" cx="38%" cy="28%" r="80%">
      <stop offset="0%" style="stop-color: var(--coat)"/>
      <stop offset="100%" style="stop-color: var(--coat-shade)"/>
    </radialGradient>
    <radialGradient id="irisGrad" cx="42%" cy="36%" r="72%">
      <stop offset="0%" style="stop-color: var(--iris)"/>
      <stop offset="100%" style="stop-color: var(--iris-deep)"/>
    </radialGradient>
    <radialGradient id="coatMaskGrad" cx="50%" cy="62%" r="55%">
      <stop offset="0%" style="stop-color: var(--point)" stop-opacity="${p.pointSoft}"/>
      <stop offset="62%" style="stop-color: var(--point)" stop-opacity="${p.pointSoft * 0.55}"/>
      <stop offset="100%" style="stop-color: var(--point)" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="shadowGrad" cx="50%" cy="50%" r="50%">
      <stop offset="0%" style="stop-color: var(--pet-shadow-ink)" stop-opacity="0.26"/>
      <stop offset="100%" style="stop-color: var(--pet-shadow-ink)" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <ellipse id="shadow" cx="${BODY_CX}" cy="${BODY_CY + ry * 0.62 + 6}" rx="${rx + 14}" ry="12" fill="url(#shadowGrad)"/>

  <g id="tail" transform-origin="174 194">${tail}</g>

  <g id="body">
    <ellipse cx="${BODY_CX}" cy="${BODY_CY}" rx="${rx}" ry="${ry}" fill="url(#coatGrad)"/>
    <ellipse cx="${BODY_CX - 8}" cy="${BODY_CY - ry * 0.42}" rx="${rx * 0.52}" ry="${ry * 0.42}" style="fill: var(--belly)" opacity="0.3"/>
    <ellipse cx="${BODY_CX}" cy="${BODY_CY + 6}" rx="${rx * 0.62}" ry="${ry * 0.66}" style="fill: var(--belly)" opacity="0.9"/>
    ${socks}
    <ellipse cx="112" cy="211" rx="11.5" ry="7" style="fill: var(--coat)"/>
    <ellipse cx="148" cy="211" rx="11.5" ry="7" style="fill: var(--coat)"/>
    ${toes}
  </g>

  <g id="head" transform="translate(${HEAD_CX}, ${HEAD_CY})">
    <g id="earL" transform-origin="-30 -22">
      <path d="${ears.left}" fill="url(#coatGrad)" style="stroke: var(--coat-shade)" stroke-width="1.1"/>
      ${ears.innerL ? `<path d="${ears.innerL}" style="fill: var(--inner-ear)" opacity="0.9"/>` : ''}
      ${isCat ? `<path d="${ears.left}" style="fill: var(--ear-tip)" opacity="0.3"/>` : ''}
    </g>
    <g id="earR" transform-origin="30 -22">
      <path d="${ears.right}" fill="url(#coatGrad)" style="stroke: var(--coat-shade)" stroke-width="1.1"/>
      ${ears.innerR ? `<path d="${ears.innerR}" style="fill: var(--inner-ear)" opacity="0.9"/>` : ''}
      ${!isCat && p.earKind === 'semi-fold' ? `<path d="${ears.right}" style="fill: var(--ear-tip)" opacity="0.25"/>` : ''}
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

  <g id="stateFx" aria-hidden="true">
    <g id="zzz" opacity="0" transform="translate(${HEAD_CX + 24}, ${HEAD_CY - 36})">
      <g class="pet-zz">
        <path d="M 3.2 -4.6 A 5.4 5.4 0 1 0 3.2 4.6 A 4.1 4.1 0 1 1 3.2 -4.6 Z" style="fill: var(--pet-zzz-1)"/>
      </g>
      <g class="pet-zz pet-zz-2" transform="translate(10 -8)">
        <path d="M 0 -2.2 L 0.62 -0.62 L 2.2 0 L 0.62 0.62 L 0 2.2 L -0.62 0.62 L -2.2 0 L -0.62 -0.62 Z" style="fill: var(--pet-zzz-2)"/>
      </g>
      <g class="pet-zz pet-zz-3" transform="translate(16 -15)">
        <path d="M 0 -1.5 L 0.42 -0.42 L 1.5 0 L 0.42 0.42 L 0 1.5 L -0.42 0.42 L -1.5 0 L -0.42 -0.42 Z" style="fill: var(--pet-zzz-3)"/>
      </g>
    </g>
    <g id="thinkDots" opacity="0" transform="translate(${HEAD_CX}, ${HEAD_CY - headR(p) - 16})">
      <circle class="pet-dot" r="2.6" cx="-10" cy="0" style="fill: var(--pet-think)"/>
      <circle class="pet-dot pet-dot-2" r="2.6" cx="0" cy="0" style="fill: var(--pet-think)"/>
      <circle class="pet-dot pet-dot-3" r="2.6" cx="10" cy="0" style="fill: var(--pet-think)"/>
    </g>
    <g id="badge" opacity="0" transform="translate(${HEAD_CX + headR(p) + 4}, ${HEAD_CY - headR(p) - 2})">
      <circle id="badgeBg" r="10" style="fill: var(--pet-badge-done)"/>
      <path id="badgeCheck" d="M -4 0.5 L -1.2 3.2 L 4.2 -3" fill="none" style="stroke: var(--pet-badge-check)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      <path id="badgeBang" d="M 0 -4.2 V 1 M 0 3.4 V 3.7" fill="none" style="stroke: var(--pet-badge-bang)" stroke-width="2.2" stroke-linecap="round" opacity="0"/>
    </g>
    <g id="bubble" opacity="0" transform="translate(${HEAD_CX - headR(p) - 6}, ${HEAD_CY - headR(p) - 10})">
      <rect x="-26" y="-30" width="52" height="24" rx="8" style="fill: var(--pet-bubble-bg); stroke: var(--pet-bubble-line)"/>
      <text id="bubbleText" x="0" y="-13" text-anchor="middle" font-size="11" style="fill: var(--pet-bubble-ink)">!</text>
      <path d="M -4 -6 L 2 -6 L 6 1 Z" style="fill: var(--pet-bubble-bg)"/>
    </g>
  </g>
</svg>`.trim();
}

/* ------------------------------------------------------------------ */
/* PetRig — the animated renderer (port of the SvgRig2DRenderer class) */
/* ------------------------------------------------------------------ */

class PetRig {
  constructor(mount, petId) {
    this.mount = mount;
    this.petId = petId in PETS ? petId : 'dog';
    this.state = 'idle';
    this.revertAt = null;
    this.streaming = false;

    this.lookX = new Spring(42, 11, 0);
    this.lookY = new Spring(42, 11, 0);
    this.lid = new Spring(320, 24, 0);
    this.squash = new Spring(170, 9, 0);
    this.mouth = new Spring(230, 15, 0);
    this.earLift = new Spring(120, 8, 0);
    this.tailAmp = new Spring(28, 6, 0);
    this.earTwL = new Spring(220, 7, 0);
    this.earTwR = new Spring(220, 7, 0);

    this.raf = 0;
    this.t = 0;
    this.lastFrame = 0;
    this.blinkAt = 2400;
    this.blinkUntil = 0;
    this.microAt = 7000;

    this.rebuild();
    this.tailAmp.snap(0.6);
    this.lastFrame = performance.now();
    this.loop(this.lastFrame);
  }

  rebuild() {
    this.mount.innerHTML = buildPetSvg(this.petId);
    this.svg = this.mount.querySelector('svg');
    this.svg.setAttribute('aria-label', PETS[this.petId].label);
    this.els = {};
    for (const id of [
      'head', 'earL', 'earR', 'eyeL', 'eyeR', 'eyeLPupil', 'eyeRPupil',
      'eyeLLid', 'eyeRLid', 'mouth', 'mouthOpen', 'body', 'tail', 'shadow',
      'zzz', 'thinkDots', 'badge', 'badgeBg', 'badgeCheck', 'badgeBang', 'bubble', 'bubbleText', 'tongue',
    ]) {
      const el = this.svg.querySelector(`#${id}`);
      if (el) this.els[id] = el;
    }
  }

  switchPet(petId) {
    if (!(petId in PETS) || petId === this.petId) return;
    this.petId = petId;
    this.rebuild();
    /* a little startle on the new arrival */
    this.squash.impulse(-5);
    this.tailAmp.impulse(1.6);
  }

  setLookTarget(nx, ny) {
    if (this.state === 'thinking') return;
    this.lookX.target = clamp(nx, -1, 1);
    this.lookY.target = clamp(ny, -1, 1);
  }

  transitionTo(state, payload) {
    this.state = state;
    if (state === 'thinking') this.streaming = true;
    if (state === 'idle') this.streaming = false;

    const durations = { done: 2600, error: 3000, remind: 4200 };
    this.revertAt = durations[state] ? performance.now() + durations[state] : null;

    if (state === 'done' || state === 'error' || state === 'remind') {
      this.squash.impulse(state === 'error' ? -4 : -7);
      this.tailAmp.impulse(1.4);
    }
    if (state === 'error') {
      this.earTwL.impulse(-9);
      this.earTwR.impulse(-9);
    }
    if (payload && typeof payload.text === 'string' && this.els.bubbleText) {
      this.els.bubbleText.textContent = String(payload.text).slice(0, 26);
    }
  }

  boop() {
    this.squash.impulse(-8);
    this.lid.target = 0;
    this.tailAmp.impulse(2.2);
    this.earTwL.impulse(7);
    this.earTwR.impulse(7);
  }

  nudge() {
    (Math.random() < 0.5 ? this.earTwL : this.earTwR).impulse(6);
  }

  currentPose() {
    const lx = this.lookX.value;
    const ly = this.lookY.value;
    const calm = REDUCED ? 0 : 1;
    return {
      lx,
      ly,
      headRot: lx * 7,
      headTx: lx * 3.5,
      headTy: ly * 2.6,
      breathe: Math.sin(this.t * 2.15) * 2.1 * calm,
      squash: this.squash.value,
      earLift: this.earLift.value + this.earTwL.value,
      earTwR: this.earTwR.value,
      tailAmp: this.tailAmp.value,
      tailSway: Math.sin(this.t * 3.1) * this.tailAmp.value * 9 * calm,
      lid: this.lid.value,
      mouth: this.mouth.value,
    };
  }

  applyStateTargets() {
    let lidTarget = 0;
    let mouthTarget = 0;
    let earTarget = 0;
    let tailTarget = 0.55;

    switch (this.state) {
      case 'drag_hover':
        earTarget = 1;
        mouthTarget = 0.9;
        tailTarget = 1.5;
        break;
      case 'thinking':
        earTarget = 0.45;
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
  }

  loop = (now) => {
    const dt = Math.min((now - this.lastFrame) / 1000, 0.05);
    this.lastFrame = now;
    this.t += dt;

    if (!REDUCED) {
      if (this.blinkUntil > 0 && now >= this.blinkUntil) {
        this.blinkUntil = 0;
        this.blinkAt = now + 2400 + Math.random() * 2800;
      }
      if (this.blinkUntil === 0 && now >= this.blinkAt) {
        this.blinkUntil = now + 110;
      }
      this.lid.target = this.blinkUntil > 0 ? 1 : this.lid.target;

      if (this.state === 'idle' && now >= this.microAt) {
        this.microAt = now + 8000 + Math.random() * 8000;
        if (Math.random() < 0.5) this.tailAmp.impulse(1.3);
        else (Math.random() < 0.5 ? this.earTwL : this.earTwR).impulse(6);
      }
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
    this.raf = requestAnimationFrame(this.loop);
  };

  render() {
    const e = this.els;
    const pose = this.currentPose();
    const isCat = PETS[this.petId].earKind === 'pointed';

    if (e.head) {
      e.head.setAttribute(
        'transform',
        `translate(${HEAD_CX + pose.headTx}, ${HEAD_CY + pose.headTy + pose.breathe * 0.35}) rotate(${pose.headRot})`,
      );
    }
    if (e.body) {
      const sq = 1 + pose.squash * 0.012;
      e.body.setAttribute(
        'transform',
        `translate(${BODY_CX}, ${BODY_CY}) scale(${sq}, ${1 / sq}) translate(${-BODY_CX}, ${-BODY_CY - pose.breathe * 0.4})`,
      );
    }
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
    for (const [group, pupil] of [['eyeL', 'eyeLPupil'], ['eyeR', 'eyeRPupil']]) {
      const g = e[group];
      if (!g) continue;
      const dx = -EYE_DX * (group === 'eyeL' ? 1 : -1);
      g.setAttribute('transform', `translate(${dx + pose.lx * 3.1}, ${EYE_DY + pose.ly * 2.3})`);
      const pu = e[pupil];
      if (pu) pu.setAttribute('transform', `translate(${pose.lx * 1.2}, ${pose.ly * 0.9})`);
    }
    const lidH = clamp(pose.lid, 0, 1) * (isCat ? 16.4 : 18.2);
    const lidY = isCat ? -9.2 : -9.8;
    for (const id of ['eyeLLid', 'eyeRLid']) {
      const el = e[id];
      if (el) {
        el.setAttribute('y', String(lidY));
        el.setAttribute('height', String(lidH));
      }
    }
    if (e.mouthOpen) {
      const open = clamp(pose.mouth, 0, 1);
      e.mouthOpen.setAttribute('opacity', String(open > 0.04 ? Math.min(1, open * 1.15) : 0));
      if (e.mouth) e.mouth.setAttribute('opacity', String(1 - open));
    }
    if (e.tail) e.tail.setAttribute('transform', `rotate(${pose.tailSway})`);
    if (e.zzz) e.zzz.setAttribute('opacity', this.state === 'sleep' ? '1' : '0');
    if (e.thinkDots) e.thinkDots.setAttribute('opacity', this.state === 'thinking' ? '1' : '0');
    if (e.badge) {
      const show = this.state === 'done' || this.state === 'error';
      e.badge.setAttribute('opacity', show ? '1' : '0');
      if (show) {
        const done = this.state === 'done';
        if (e.badgeBg) e.badgeBg.style.fill = done ? 'var(--pet-badge-done)' : 'var(--pet-badge-err)';
        if (e.badgeCheck) e.badgeCheck.setAttribute('opacity', done ? '1' : '0');
        if (e.badgeBang) e.badgeBang.setAttribute('opacity', done ? '0' : '1');
      }
    }
    if (e.bubble) e.bubble.setAttribute('opacity', this.state === 'remind' ? '1' : '0');
  }
}

/* ------------------------------------------------------------------ */
/* HUD demo — scripted presets, honestly labelled as demos             */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class HudDemo {
  constructor(root, rig) {
    this.root = root;
    this.rig = rig;
    this.lines = root.querySelector('#hudLines');
    this.cmd = root.querySelector('#hudCmdText');
    this.provider = root.querySelector('#hudProvider');
    this.runId = 0;
  }

  cancel() {
    this.runId++;
  }

  async typeCmd(text, cps = 26) {
    this.cmd.textContent = '';
    if (REDUCED) {
      this.cmd.textContent = text;
      return;
    }
    for (const ch of text) {
      this.cmd.textContent += ch;
      await sleep(1000 / cps);
    }
  }

  async typeInto(el, text, cps = 70) {
    if (REDUCED) {
      el.textContent = text;
      return;
    }
    const caret = document.createElement('span');
    caret.className = 'hud-caret';
    el.append(caret);
    for (const ch of text) {
      caret.before(document.createTextNode(ch));
      await sleep(1000 / cps);
    }
    caret.remove();
  }

  line(kind) {
    const el = document.createElement('div');
    el.className = `hud-line hud-line--${kind}`;
    this.lines.append(el);
    this.lines.scrollTop = this.lines.scrollHeight;
    return el;
  }

  async wait(ms) {
    await sleep(REDUCED ? Math.min(ms, 40) : ms);
  }

  async run(presetId) {
    const id = ++this.runId;
    const alive = () => id === this.runId;
    this.lines.innerHTML = '';
    this.cmd.textContent = '';
    const script = PRESETS[presetId];
    if (!script) return;
    for (const step of script) {
      if (!alive()) return;
      if (step.pet) this.rig.transitionTo(step.pet, step.payload);
      if (step.provider) this.provider.textContent = step.provider;
      if (step.wait) await this.wait(step.wait);
      else if (step.cmd !== undefined) await this.typeCmd(step.cmd);
      else if (step.kind) {
        const el = this.line(step.kind);
        if (step.text !== undefined) await this.typeInto(el, step.text);
        if (step.capsule) {
          const cap = document.createElement('span');
          cap.className = 'hud-capsule';
          cap.textContent = step.capsule;
          el.append(cap);
          if (step.meta) el.append(` ${step.meta}`);
        }
        if (step.items) {
          const list = document.createElement('span');
          list.className = 'hud-list';
          list.innerHTML = step.items
            .map((it) => `<span class="hud-item${it.done ? ' is-done' : ''}">[${it.done ? 'x' : ' '}] ${it.text}</span>`)
            .join('');
          el.append(list);
        }
        if (step.rows) {
          const rows = document.createElement('span');
          rows.className = 'hud-providers';
          rows.innerHTML = step.rows
            .map(
              (r) =>
                `<span class="hud-prov${r.current ? ' is-current' : ''}${r.dim ? ' is-dim' : ''}"><b>${r.name}</b>${r.model}</span>`,
            )
            .join('');
          el.append(rows);
          if (step.selectAfter !== undefined) {
            await this.wait(700);
            if (!alive()) return;
            const kids = rows.querySelectorAll('.hud-prov');
            kids[step.selectAfter]?.classList.add('is-current');
            kids[step.unselect]?.classList.remove('is-current');
          }
        }
      }
    }
  }
}

/* The four scripted presets. All content is a labelled simulation of the
 * real app's interactions; no real user data, no invented metrics. */
const PRESETS = {
  drop: [
    { pet: 'drag_hover' },
    { kind: 'file', capsule: 'error.log', meta: '1.8 KB 文本 已接收' },
    { wait: 350 },
    { cmd: '3 号服务为什么起不来' },
    { wait: 250 },
    { provider: 'cc 只读' },
    { pet: 'thinking' },
    { kind: 'meta', text: '以 Git 根目录为 cwd，只读分析' },
    { kind: 'stream', text: '定位到 EADDR_INUSE：端口 5173 被占用' },
    { kind: 'stream', text: '占用进程 node ./serve.js（pid 4182）' },
    { kind: 'stream', text: '建议 kill 4182，或改用 --port 5174' },
    { pet: 'done' },
    { kind: 'ok', text: '完成，未改动任何文件' },
  ],
  todo: [
    { cmd: '/t 给橘猫换皮肤' },
    { kind: 'list', items: [
      { done: false, text: '给橘猫换皮肤' },
      { done: true, text: '提交周报' },
      { done: true, text: '喂狗' },
    ] },
    { kind: 'meta', text: '↑↓ 选择  Space 勾选  D 删除' },
  ],
  remind: [
    { cmd: '/r 25m 喝水' },
    { kind: 'ok', text: '已设提醒，25 分钟后' },
    { wait: 900 },
    { kind: 'meta', text: '17:42 到点' },
    { pet: 'remind', payload: { text: '喝水' } },
    { kind: 'stream', text: 'Enter 知道了  S 延后 10m' },
  ],
  model: [
    { kind: 'meta', text: 'Ctrl+Tab 唤出切换器' },
    { pet: 'thinking' },
    { kind: 'providers', rows: [
      { name: 'cc', model: 'claude-sonnet-4-5', current: true },
      { name: 'codex', model: 'gpt-5-codex' },
      { name: 'antigravity', model: 'gemini-3-pro' },
      { name: 'workbuddy', model: '未安装', dim: true },
    ], selectAfter: 1, unselect: 0 },
    { provider: 'codex 只读' },
    { pet: 'done' },
    { kind: 'meta', text: '模型列表由本机探测并缓存' },
  ],
};

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

function initStage() {
  const scene = document.getElementById('petScene');
  const mount = document.getElementById('petMount');
  if (!scene || !mount) return;

  const rig = new PetRig(mount, scene.dataset.pet || 'dog');
  const hud = new HudDemo(document.getElementById('hudDemo'), rig);

  /* eyes follow the cursor anywhere on the page */
  window.addEventListener('pointermove', (e) => {
    const r = mount.getBoundingClientRect();
    const hx = r.left + (r.width * HEAD_CX) / VIEW_W;
    const hy = r.top + (r.height * HEAD_CY) / VIEW_H;
    rig.setLookTarget((e.clientX - hx) / 300, (e.clientY - hy) / 240);
  }, { passive: true });

  /* boop (head pat) */
  const boopEl = document.getElementById('petBoop');
  if (boopEl) {
    boopEl.addEventListener('click', () => rig.boop());
    boopEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        rig.boop();
      }
    });
  }

  /* pet switcher */
  for (const btn of document.querySelectorAll('[data-pet]')) {
    btn.addEventListener('click', () => {
      for (const b of document.querySelectorAll('[data-pet]')) b.setAttribute('aria-pressed', String(b === btn));
      scene.dataset.pet = btn.dataset.pet;
      rig.switchPet(btn.dataset.pet);
    });
  }

  /* state pills */
  for (const btn of document.querySelectorAll('[data-state]')) {
    btn.addEventListener('click', () => {
      for (const b of document.querySelectorAll('[data-state]')) b.setAttribute('aria-pressed', String(b === btn));
      rig.transitionTo(btn.dataset.state, btn.dataset.state === 'remind' ? { text: '喝水' } : undefined);
      if (btn.dataset.state === 'idle') hud.cancel();
    });
  }

  /* HUD presets */
  for (const btn of document.querySelectorAll('[data-preset]')) {
    btn.addEventListener('click', () => {
      for (const b of document.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed', String(b === btn));
      for (const b of document.querySelectorAll('[data-state]')) b.setAttribute('aria-pressed', 'false');
      hud.run(btn.dataset.preset);
    });
  }

  /* one opening run, so the first five seconds tell the story */
  setTimeout(() => {
    const first = document.querySelector('[data-preset="drop"]');
    if (first) first.click();
  }, 700);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initStage);
  else initStage();
}

/* exported for the static-markup generator (parity check) */
if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {
  module.exports = { buildPetSvg, PETS };
}
