/**
 * Inline linear icon set for the HUD — 16px grid, stroke 1.6, currentColor.
 * One library, no emoji: every icon is decorative (`aria-hidden`) and sits
 * beside a text label or an accessible control that carries the name.
 */
import type { JSX } from 'preact';

export interface IconProps {
  size?: number;
}

function Svg({ size = 14, children }: IconProps & { children: JSX.Element | JSX.Element[] }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      {children}
    </svg>
  );
}

export const IconX = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Svg>
);

export const IconCheck = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 8.5l3 3 6-6.5" />
  </Svg>
);

export const IconBell = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6.5a4 4 0 0 1 8 0c0 3 1 4 1 4H3s1-1 1-4Z" />
    <path d="M6.5 13a1.6 1.6 0 0 0 3 0" />
  </Svg>
);

export const IconClock = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M8 4.8V8l2.2 1.4" />
  </Svg>
);

export const IconZap = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8.8 1.8 3.6 8.8h3.3l-.7 5.4 5.2-7H8.1l.7-5.4Z" />
  </Svg>
);

export const IconAlert = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 2.4 14.2 13H1.8L8 2.4Z" />
    <path d="M8 6.4v3" />
    <path d="M8 11.6v.2" />
  </Svg>
);

export const IconInfo = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M8 7.4v3.4" />
    <path d="M8 5.2v.2" />
  </Svg>
);

export const IconPackage = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 1.8 13.8 4.6v6.8L8 14.2 2.2 11.4V4.6L8 1.8Z" />
    <path d="M2.2 4.6 8 7.4l5.8-2.8M8 7.4v6.8" />
  </Svg>
);

export const IconPaw = (p: IconProps) => (
  <Svg {...p}>
    <ellipse cx="8" cy="10.6" rx="2.7" ry="2.2" />
    <circle cx="3.9" cy="7.6" r="1.2" />
    <circle cx="6.4" cy="5" r="1.2" />
    <circle cx="9.6" cy="5" r="1.2" />
    <circle cx="12.1" cy="7.6" r="1.2" />
  </Svg>
);

export const IconLock = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
    <path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7" />
  </Svg>
);

export const IconFile = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 1.8h5L12.2 5v9.2H4V1.8Z" />
    <path d="M9 1.8V5h3.2" />
  </Svg>
);

export const IconImage = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1.5" />
    <circle cx="5.8" cy="6.6" r="1" />
    <path d="M2.6 11.6l3.4-3 2.4 2 2.2-2.4 3 3.4" />
  </Svg>
);

export const IconFolder = (p: IconProps) => (
  <Svg {...p}>
    <path d="M1.8 3.4h4.4l1.4 1.8h6.6v7.4H1.8V3.4Z" />
  </Svg>
);

export const IconCube = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 1.8 13.6 4.8v6.4L8 14.2 2.4 11.2V4.8L8 1.8Z" />
    <path d="M2.4 4.8 8 7.8l5.6-3M8 7.8v6.4" />
  </Svg>
);

export const IconScaleLarge = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6.4 3H3v3.4M9.6 13H13V9.6" />
    <path d="M6.6 6.6 3.2 3.2M9.4 9.4l3.4 3.4" />
  </Svg>
);

export const IconCopy = (p: IconProps) => (
  <Svg {...p}>
    <rect x="5.4" y="5.4" width="8.2" height="8.8" rx="1.5" />
    <path d="M10.6 2.6H3.6a1.2 1.2 0 0 0-1.2 1.2v7" />
  </Svg>
);

export const IconStop = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.6" y="3.6" width="8.8" height="8.8" rx="1.5" />
  </Svg>
);

export const IconRotate = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.8 8a5.2 5.2 0 1 0 1.6-3.8" />
    <path d="M2.6 2.6v2.8h2.8" />
  </Svg>
);

export const IconRefresh = (p: IconProps) => (
  <Svg {...p}>
    <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.8" />
    <path d="M13.4 2.6v2.8h-2.8" />
  </Svg>
);

export const IconArrowUp = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 13V3" />
    <path d="M4 7l4-4 4 4" />
  </Svg>
);

export const IconChevronDown = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6.2 8 10l4-3.8" />
  </Svg>
);

export const IconPrompt = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.6 3.6 7 8l-4.4 4.4" />
    <path d="M8.6 12.4h4.8" />
  </Svg>
);

export const IconActivity = (p: IconProps) => (
  <Svg {...p}>
    <path d="M1.8 8h2.6L6 4l2.8 8L11 8h3.2" />
  </Svg>
);

/** Attachment kind → icon component. */
export const KIND_ICON = {
  text: IconFile,
  image: IconImage,
  binary: IconCube,
  large: IconScaleLarge,
  dir: IconFolder,
} as const;
