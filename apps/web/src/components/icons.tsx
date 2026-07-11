import type { ReactNode, SVGProps } from 'react';

/*
 * Layer Studio icon set — hand-drawn on a 20×20 grid.
 * 1.6px rounded strokes to sit next to SF Pro text the way SF Symbols do.
 */

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 20, children, ...props }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

/* ---- generic ---- */

export function SparkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10 3.4c.58 3.6 1.86 4.88 5.46 5.46-3.6.58-4.88 1.86-5.46 5.46-.58-3.6-1.86-4.88-5.46-5.46 3.6-.58 4.88-1.86 5.46-5.46Z" fill="currentColor" stroke="none" />
      <path d="M15.2 12.9c.3 1.86.96 2.52 2.82 2.82-1.86.3-2.52.96-2.82 2.82-.3-1.86-.96-2.52-2.82-2.82 1.86-.3 2.52-.96 2.82-2.82Z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function PlusIcon(props: IconProps) {
  return <Icon {...props}><path d="M10 4.4v11.2M4.4 10h11.2" /></Icon>;
}

export function MinusIcon(props: IconProps) {
  return <Icon {...props}><path d="M4.4 10h11.2" /></Icon>;
}

export function CloseIcon(props: IconProps) {
  return <Icon {...props}><path d="m5.7 5.7 8.6 8.6M14.3 5.7l-8.6 8.6" /></Icon>;
}

export function ArrowRightIcon(props: IconProps) {
  return <Icon {...props}><path d="M4.2 10h11.4M11 5.4l4.6 4.6-4.6 4.6" /></Icon>;
}

export function ArrowLeftIcon(props: IconProps) {
  return <Icon {...props}><path d="M15.8 10H4.4M9 5.4 4.4 10 9 14.6" /></Icon>;
}

export function ArchiveIcon(props: IconProps) {
  return <Icon {...props}><path d="M3.4 6.1h13.2v10.1H3.4zM2.7 3.8h14.6v2.3H2.7zM7.4 9.3h5.2" /></Icon>;
}

export function RestoreIcon(props: IconProps) {
  return <Icon {...props}><path d="M4.1 7.1V3.9M4.1 3.9h3.2M4.3 4.2A6.4 6.4 0 1 1 3.8 13M10 6.5v4l2.7 1.6" /></Icon>;
}

export function ChevronDownIcon(props: IconProps) {
  return <Icon {...props}><path d="m5.6 7.9 4.4 4.4 4.4-4.4" /></Icon>;
}

/* ---- appearance ---- */

export function SunIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="3.1" />
      <path d="M10 2.9v1.6M10 15.5v1.6M2.9 10h1.6M15.5 10h1.6M5 5l1.1 1.1M13.9 13.9 15 15M15 5l-1.1 1.1M6.1 13.9 5 15" />
    </Icon>
  );
}

export function MoonIcon(props: IconProps) {
  return <Icon {...props}><path d="M16.4 12.2A6.9 6.9 0 0 1 7.8 3.6a6.9 6.9 0 1 0 8.6 8.6Z" /></Icon>;
}

export function AutoThemeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="6.6" />
      <path d="M10 3.4a6.6 6.6 0 0 1 0 13.2Z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function SlidersIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.2 6.7h1.6M8.6 6.7h8.2M3.2 13.3h8.2M15 13.3h1.8" />
      <circle cx="6.7" cy="6.7" r="1.9" />
      <circle cx="13.1" cy="13.3" r="1.9" />
    </Icon>
  );
}

/* ---- files ---- */

export function ImportIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10 11.6V3.8M6.9 6.9 10 3.8l3.1 3.1" />
      <path d="M3.8 12.4v2a2.3 2.3 0 0 0 2.3 2.3h7.8a2.3 2.3 0 0 0 2.3-2.3v-2" />
    </Icon>
  );
}

export function ExportIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10 3.8v7.8M6.9 8.5l3.1 3.1 3.1-3.1" />
      <path d="M3.8 12.4v2a2.3 2.3 0 0 0 2.3 2.3h7.8a2.3 2.3 0 0 0 2.3-2.3v-2" />
    </Icon>
  );
}

/* ---- editing chrome ---- */

export function UndoIcon(props: IconProps) {
  return <Icon {...props}><path d="M6.9 4.7 3.5 8.1l3.4 3.4" /><path d="M3.5 8.1h8.1a4.3 4.3 0 0 1 0 8.6H8.3" /></Icon>;
}

export function RedoIcon(props: IconProps) {
  return <Icon {...props}><path d="m13.1 4.7 3.4 3.4-3.4 3.4" /><path d="M16.5 8.1H8.4a4.3 4.3 0 0 0 0 8.6h3.3" /></Icon>;
}

export function SidebarIcon(props: IconProps) {
  return <Icon {...props}><rect x="3" y="4.2" width="14" height="11.6" rx="2.4" /><path d="M12.5 4.4v11.2" /></Icon>;
}

export function FitIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 3.5H5.6a2.1 2.1 0 0 0-2.1 2.1V7M13 3.5h1.4a2.1 2.1 0 0 1 2.1 2.1V7M7 16.5H5.6a2.1 2.1 0 0 1-2.1-2.1V13M13 16.5h1.4a2.1 2.1 0 0 0 2.1-2.1V13" />
      <circle cx="10" cy="10" r="1.7" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/* ---- tools ---- */

export function CursorIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.4 3.1v12.4l3-2.9 1.9 4.3 2.2-1-1.9-4.2 4.2-.4Z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function HandIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7.1 10.8V5.3a1.1 1.1 0 0 1 2.2 0V9M9.3 9V4.3a1.1 1.1 0 0 1 2.2 0V9M11.5 9V5.4a1.1 1.1 0 0 1 2.2 0v5.9c0 3.1-2.2 5.4-5.4 5.4-2.6 0-4-1.3-5-3.4l-1.7-3.4c-.4-.9.6-1.8 1.4-1.1l2.1 1.9" />
    </Icon>
  );
}

export function TextIcon(props: IconProps) {
  return <Icon {...props}><path d="M5 5.7V4.4h10v1.3M10 4.4v11.2M7.6 15.6h4.8" /></Icon>;
}

export function RectIcon(props: IconProps) {
  return <Icon {...props}><rect x="3" y="5.8" width="14" height="8.4" rx="2" /></Icon>;
}

export function EllipseIcon(props: IconProps) {
  return <Icon {...props}><ellipse cx="10" cy="10" rx="6.9" ry="5.5" /></Icon>;
}

export function LineIcon(props: IconProps) {
  return <Icon {...props}><path d="M4.2 15.8 15.8 4.2" /></Icon>;
}

export function PencilIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m12.4 4.1 3.5 3.5-8.3 8.3-4.1.6.6-4.1Z" />
      <path d="m10.9 5.6 3.5 3.5" />
    </Icon>
  );
}

export function BrushIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m12.9 3.2 3.9 3.9-7.2 7.2-4.4.9.9-4.4Z" />
      <path d="M5.2 15.2c-.8 1.4-1.9 1.7-3 1.5.8-.8 1-1.8 1.3-2.7.3-.9 1.1-1.4 2-1.4" />
    </Icon>
  );
}

export function ImageIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4.4" width="14" height="11.2" rx="2.2" />
      <circle cx="7.1" cy="8.2" r="1.25" fill="currentColor" stroke="none" />
      <path d="m3.6 14.3 3.3-3.6a1.3 1.3 0 0 1 1.9 0l4.5 4.9M11.6 12.4l1.4-1.5a1.3 1.3 0 0 1 1.9 0l1.7 1.8" />
    </Icon>
  );
}

/* ---- panels ---- */

export function LayersIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m10 3.3 6.8 3.9L10 11.1 3.2 7.2Z" />
      <path d="m4.7 10.7-1.5.9 6.8 3.9 6.8-3.9-1.5-.9" />
    </Icon>
  );
}

export function EyeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.9 10c1.7-3.2 4.2-4.9 7.1-4.9s5.4 1.7 7.1 4.9c-1.7 3.2-4.2 4.9-7.1 4.9S4.6 13.2 2.9 10Z" />
      <circle cx="10" cy="10" r="2.1" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.9 10c1.7-3.2 4.2-4.9 7.1-4.9s5.4 1.7 7.1 4.9c-1.7 3.2-4.2 4.9-7.1 4.9S4.6 13.2 2.9 10Z" />
      <path d="m4.6 4.6 10.8 10.8" />
    </Icon>
  );
}

export function LockIcon(props: IconProps) {
  return <Icon {...props}><rect x="4.8" y="8.9" width="10.4" height="7.4" rx="2.2" /><path d="M6.9 8.9V6.8a3.1 3.1 0 0 1 6.2 0v2.1" /></Icon>;
}

export function UnlockIcon(props: IconProps) {
  return <Icon {...props}><rect x="4.8" y="8.9" width="10.4" height="7.4" rx="2.2" /><path d="M6.9 8.9V6.8a3.1 3.1 0 0 1 6-1.1" /></Icon>;
}

export function GripIcon(props: IconProps) {
  return (
    <Icon {...props}>
      {[4.9, 10, 15.1].flatMap((y) => [7.3, 12.7].map((x) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="1.15" fill="currentColor" stroke="none" />
      )))}
    </Icon>
  );
}

export function ScissorsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="5.2" cy="5.8" r="1.9" />
      <circle cx="5.2" cy="14.2" r="1.9" />
      <path d="M6.8 6.9 16.6 14M6.8 13.1 16.6 6" />
    </Icon>
  );
}

/* ---- arrange ---- */

export function BringFrontIcon(props: IconProps) {
  return <Icon {...props}><path d="M4.5 3.6h11M10 16.4V7.2M6.6 10.6 10 7.2l3.4 3.4" /></Icon>;
}

export function SendBackIcon(props: IconProps) {
  return <Icon {...props}><path d="M4.5 16.4h11M10 3.6v9.2M6.6 9.4l3.4 3.4 3.4-3.4" /></Icon>;
}

export function CopyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="6.9" y="3.2" width="9.9" height="9.9" rx="2.2" />
      <path d="M13 13.1v1.5a2.2 2.2 0 0 1-2.2 2.2H5.4a2.2 2.2 0 0 1-2.2-2.2V9.2A2.2 2.2 0 0 1 5.4 7h1.5" />
    </Icon>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.8 5.9h12.4M8 5.9V4.7c0-.72.58-1.3 1.3-1.3h1.4c.72 0 1.3.58 1.3 1.3v1.2" />
      <path d="m5.4 5.9.66 9.2a2.1 2.1 0 0 0 2.1 1.95h3.68a2.1 2.1 0 0 0 2.1-1.95l.66-9.2M8.5 9.1v4.3M11.5 9.1v4.3" />
    </Icon>
  );
}

/* ---- alignment ---- */

function AlignBars({ line, bars }: { line: string; bars: Array<{ x: number; y: number; w: number; h: number }> }) {
  return (
    <>
      <path d={line} />
      {bars.map((bar, index) => (
        <rect key={index} x={bar.x} y={bar.y} width={bar.w} height={bar.h} rx={1.45} fill="currentColor" stroke="none" />
      ))}
    </>
  );
}

export function AlignLeftIcon(props: IconProps) {
  return <Icon {...props}><AlignBars line="M4 3.2v13.6" bars={[{ x: 5.7, y: 5.6, w: 9.2, h: 2.9 }, { x: 5.7, y: 11.5, w: 5.6, h: 2.9 }]} /></Icon>;
}

export function AlignCenterXIcon(props: IconProps) {
  return <Icon {...props}><AlignBars line="M10 3.2v13.6" bars={[{ x: 4.4, y: 5.6, w: 11.2, h: 2.9 }, { x: 6.7, y: 11.5, w: 6.6, h: 2.9 }]} /></Icon>;
}

export function AlignRightIcon(props: IconProps) {
  return <Icon {...props}><AlignBars line="M16 3.2v13.6" bars={[{ x: 5.1, y: 5.6, w: 9.2, h: 2.9 }, { x: 8.7, y: 11.5, w: 5.6, h: 2.9 }]} /></Icon>;
}

export function AlignTopIcon(props: IconProps) {
  return <Icon {...props}><AlignBars line="M3.2 4h13.6" bars={[{ x: 5.6, y: 5.7, w: 2.9, h: 9.2 }, { x: 11.5, y: 5.7, w: 2.9, h: 5.6 }]} /></Icon>;
}

export function AlignCenterYIcon(props: IconProps) {
  return <Icon {...props}><AlignBars line="M3.2 10h13.6" bars={[{ x: 5.6, y: 4.4, w: 2.9, h: 11.2 }, { x: 11.5, y: 6.7, w: 2.9, h: 6.6 }]} /></Icon>;
}

export function AlignBottomIcon(props: IconProps) {
  return <Icon {...props}><AlignBars line="M3.2 16h13.6" bars={[{ x: 5.6, y: 5.1, w: 2.9, h: 9.2 }, { x: 11.5, y: 8.7, w: 2.9, h: 5.6 }]} /></Icon>;
}

export function DistributeHorizontalIcon(props: IconProps) {
  return <Icon {...props}><AlignBars line="M4 3.2v13.6M16 3.2v13.6" bars={[{ x: 8.55, y: 5.9, w: 2.9, h: 8.2 }]} /></Icon>;
}

export function DistributeVerticalIcon(props: IconProps) {
  return <Icon {...props}><AlignBars line="M3.2 4h13.6M3.2 16h13.6" bars={[{ x: 5.9, y: 8.55, w: 8.2, h: 2.9 }]} /></Icon>;
}

export function ShapesIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m7.4 3.4 3.6 6.2H3.8Z" />
      <circle cx="14.6" cy="7.1" r="3.1" />
      <rect x="9.6" y="11.9" width="6.6" height="6.6" rx="1.5" />
    </Icon>
  );
}

export function EyedropperIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m12.1 7.9-6.9 6.9c-.5.5-.83 1.13-.95 1.82l-.15.98.98-.15a3.4 3.4 0 0 0 1.82-.95l6.9-6.9" />
      <path d="m11.2 5.3 1.75-1.75a2.44 2.44 0 0 1 3.45 0 2.44 2.44 0 0 1 0 3.45L14.65 8.75" />
      <path d="m10.3 6.2 3.5 3.5" />
    </Icon>
  );
}
