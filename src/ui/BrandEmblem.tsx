import { useId } from 'react';
import {
  CADUCEUS_LEFT_WING_PATH,
  CADUCEUS_METRICS,
  CADUCEUS_ORB,
  CADUCEUS_SERPENT_LEFT_PATH,
  CADUCEUS_STAFF_PATH,
  CADUCEUS_VIEWBOX,
} from './caduceusGeometry';

export interface BrandEmblemProps {
  /** Rendered square size in pixels (width & height). */
  size?: number;
  className?: string;
  /**
   * Use the rich metallic gold gradient by default for faithful reproduction
   * of the official Escritório JN Caduceus mark; pass `false` to inherit `currentColor`.
   */
  metallic?: boolean;
  /** Decorative by default (aria-hidden) when paired next to the text brand label. */
  decorative?: boolean;
  title?: string;
}

export function BrandEmblem({
  size = 32,
  className,
  metallic = true,
  decorative = true,
  title = 'Emblema do Escritório JN',
}: BrandEmblemProps) {
  const uid = useId().replace(/:/g, '');
  const gradId = `jn-gold-${uid}`;
  const staffMaskId = `jn-staff-mask-${uid}`;
  const serpentAMaskId = `jn-serpent-a-mask-${uid}`;
  const serpentBMaskId = `jn-serpent-b-mask-${uid}`;
  const serpentAPathId = `jn-serpent-a-path-${uid}`;
  const serpentBPathId = `jn-serpent-b-path-${uid}`;
  const serpentBOverClipId = `jn-serpent-b-over-${uid}`;
  const serpentAOverClipId = `jn-serpent-a-over-${uid}`;

  const strokePaint = metallic ? `url(#${gradId})` : 'currentColor';
  const { lineStroke, ribbonOuter, ribbonInner, crossingKnockout, serpentAOverBands, serpentBOverBands } =
    CADUCEUS_METRICS;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={CADUCEUS_VIEWBOX}
      width={size}
      height={size}
      fill="none"
      className={className}
      aria-hidden={decorative ? true : undefined}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : title}
      focusable="false"
    >
      {!decorative && <title>{title}</title>}
      <defs>
        {metallic && (
          <linearGradient id={gradId} x1="16" y1="12" x2="112" y2="120" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#f5d27a" />
            <stop offset="48%" stopColor="#dca948" />
            <stop offset="100%" stopColor="#c48e2c" />
          </linearGradient>
        )}

        <path id={serpentAPathId} d={CADUCEUS_SERPENT_LEFT_PATH} />
        <g id={serpentBPathId} transform="translate(128 0) scale(-1 1)">
          <path d={CADUCEUS_SERPENT_LEFT_PATH} />
        </g>

        <clipPath id={serpentBOverClipId}>
          {serpentBOverBands.map((band, index) => (
            <rect key={index} x="0" y={band.y} width="128" height={band.height} />
          ))}
        </clipPath>

        <clipPath id={serpentAOverClipId}>
          {serpentAOverBands.map((band, index) => (
            <rect key={index} x="0" y={band.y} width="128" height={band.height} />
          ))}
        </clipPath>

        {/* Staff passes cleanly behind both intertwined serpents */}
        <mask id={staffMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">
          <rect x="0" y="0" width="128" height="128" fill="#ffffff" />
          <use
            href={`#${serpentAPathId}`}
            stroke="#000000"
            strokeWidth={crossingKnockout}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <use
            href={`#${serpentBPathId}`}
            stroke="#000000"
            strokeWidth={crossingKnockout}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </mask>

        {/* Serpent A: hollow double-line ribbon, passing under Serpent B at crossings 1 & 3 */}
        <mask id={serpentAMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">
          <rect x="0" y="0" width="128" height="128" fill="#ffffff" />
          <use
            href={`#${serpentAPathId}`}
            stroke="#000000"
            strokeWidth={ribbonInner}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <g clipPath={`url(#${serpentBOverClipId})`}>
            <use
              href={`#${serpentBPathId}`}
              stroke="#000000"
              strokeWidth={crossingKnockout}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        </mask>

        {/* Serpent B: hollow double-line ribbon, passing under Serpent A at crossing 2 */}
        <mask id={serpentBMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">
          <rect x="0" y="0" width="128" height="128" fill="#ffffff" />
          <use
            href={`#${serpentBPathId}`}
            stroke="#000000"
            strokeWidth={ribbonInner}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <g clipPath={`url(#${serpentAOverClipId})`}>
            <use
              href={`#${serpentAPathId}`}
              stroke="#000000"
              strokeWidth={crossingKnockout}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        </mask>
      </defs>

      {/* Top orb finial */}
      <circle
        cx={CADUCEUS_ORB.cx}
        cy={CADUCEUS_ORB.cy}
        r={CADUCEUS_ORB.r}
        stroke={strokePaint}
        strokeWidth={lineStroke}
      />

      {/* Central vertical staff & base finial (masked behind serpents) */}
      <path
        d={CADUCEUS_STAFF_PATH}
        stroke={strokePaint}
        strokeWidth={lineStroke}
        strokeLinecap="round"
        strokeLinejoin="round"
        mask={`url(#${staffMaskId})`}
      />

      {/* Left & mirrored right feathered wings */}
      <path
        d={CADUCEUS_LEFT_WING_PATH}
        stroke={strokePaint}
        strokeWidth={lineStroke}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <g transform="translate(128 0) scale(-1 1)">
        <path
          d={CADUCEUS_LEFT_WING_PATH}
          stroke={strokePaint}
          strokeWidth={lineStroke}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      {/* Intertwined double-line twin serpents */}
      <use
        href={`#${serpentAPathId}`}
        stroke={strokePaint}
        strokeWidth={ribbonOuter}
        strokeLinecap="round"
        strokeLinejoin="round"
        mask={`url(#${serpentAMaskId})`}
      />
      <use
        href={`#${serpentBPathId}`}
        stroke={strokePaint}
        strokeWidth={ribbonOuter}
        strokeLinecap="round"
        strokeLinejoin="round"
        mask={`url(#${serpentBMaskId})`}
      />
    </svg>
  );
}
