import { useId } from 'react';
import {
  CADUCEUS_LEFT_WING_PATH,
  CADUCEUS_METRICS,
  CADUCEUS_ORB,
  CADUCEUS_SERPENT_LEFT_PATH,
  CADUCEUS_STAFF_PATH,
  CADUCEUS_VIEWBOX,
} from './caduceusGeometry';

export interface AnimatedBrandEmblemProps {
  size?: number;
  className?: string;
}

/**
 * Animated Golden Caduceus brand emblem used during system loading and
 * database synchronization screens.
 *
 * Keeps exact fidelity to the official Escritório JN emblem (`caduceusGeometry.ts`)
 * while bringing both lateral serpents to life with opposing harmonic undulation
 * and a traveling molten-gold highlight pulse, paired with gentle wing hover.
 */
export function AnimatedBrandEmblem({ size = 104, className }: AnimatedBrandEmblemProps) {
  const uid = useId().replace(/:/g, '');
  const gradId = `jn-anim-gold-${uid}`;
  const pulseGradId = `jn-anim-pulse-${uid}`;
  const glowId = `jn-anim-glow-${uid}`;
  const staffMaskId = `jn-anim-staff-m-${uid}`;
  const serpentAMaskId = `jn-anim-sa-m-${uid}`;
  const serpentBMaskId = `jn-anim-sb-m-${uid}`;
  const serpentAPathId = `jn-anim-sa-p-${uid}`;
  const serpentBPathId = `jn-anim-sb-p-${uid}`;
  const serpentBOverClipId = `jn-anim-b-over-${uid}`;
  const serpentAOverClipId = `jn-anim-a-over-${uid}`;

  const {
    lineStroke,
    ribbonOuter,
    ribbonInner,
    crossingKnockout,
    serpentAOverBands,
    serpentBOverBands,
  } = CADUCEUS_METRICS;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={CADUCEUS_VIEWBOX}
      width={size}
      height={size}
      fill="none"
      className={className ? `jn-caduceus-animated ${className}` : 'jn-caduceus-animated'}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradId} x1="16" y1="12" x2="112" y2="120" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fbe094" />
          <stop offset="48%" stopColor="#e3b14f" />
          <stop offset="100%" stopColor="#c48e2c" />
        </linearGradient>

        <linearGradient id={pulseGradId} x1="40" y1="52" x2="88" y2="116" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff7d6" />
          <stop offset="50%" stopColor="#ffe184" />
          <stop offset="100%" stopColor="#f5c95c" />
        </linearGradient>

        <filter id={glowId} x="-18%" y="-18%" width="136%" height="136%">
          <feDropShadow dx="0" dy="0" stdDeviation="1.8" floodColor="#f4ce6a" floodOpacity="0.45" />
        </filter>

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

        {/* Hollow double-line masks applied in local space so CSS serpent motion stays razor-crisp */}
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

      <g filter={`url(#${glowId})`}>
        {/* Top orb finial with gentle luminous pulse */}
        <circle
          className="jn-caduceus-orb"
          cx={CADUCEUS_ORB.cx}
          cy={CADUCEUS_ORB.cy}
          r={CADUCEUS_ORB.r}
          stroke={`url(#${gradId})`}
          strokeWidth={lineStroke}
        />

        {/* Central vertical staff */}
        <path
          d={CADUCEUS_STAFF_PATH}
          stroke={`url(#${gradId})`}
          strokeWidth={lineStroke}
          strokeLinecap="round"
          strokeLinejoin="round"
          mask={`url(#${staffMaskId})`}
        />

        {/* Symmetrical feathered wings with subtle majestic hover breath */}
        <g className="jn-caduceus-wing jn-caduceus-wing-left">
          <path
            d={CADUCEUS_LEFT_WING_PATH}
            stroke={`url(#${gradId})`}
            strokeWidth={lineStroke}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        <g className="jn-caduceus-wing jn-caduceus-wing-right">
          <g transform="translate(128 0) scale(-1 1)">
            <path
              d={CADUCEUS_LEFT_WING_PATH}
              stroke={`url(#${gradId})`}
              strokeWidth={lineStroke}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        </g>

        {/* Left-originating serpent: organic harmonic slither + traveling golden wave */}
        <g className="jn-caduceus-serpent jn-caduceus-serpent-left">
          <use
            href={`#${serpentAPathId}`}
            stroke={`url(#${gradId})`}
            strokeWidth={ribbonOuter}
            strokeLinecap="round"
            strokeLinejoin="round"
            mask={`url(#${serpentAMaskId})`}
          />
          <use
            className="jn-caduceus-serpent-pulse jn-caduceus-serpent-pulse-left"
            href={`#${serpentAPathId}`}
            stroke={`url(#${pulseGradId})`}
            strokeWidth={ribbonOuter}
            strokeLinecap="round"
            strokeLinejoin="round"
            mask={`url(#${serpentAMaskId})`}
          />
        </g>

        {/* Right-originating serpent: opposing harmonic slither + traveling golden wave */}
        <g className="jn-caduceus-serpent jn-caduceus-serpent-right">
          <use
            href={`#${serpentBPathId}`}
            stroke={`url(#${gradId})`}
            strokeWidth={ribbonOuter}
            strokeLinecap="round"
            strokeLinejoin="round"
            mask={`url(#${serpentBMaskId})`}
          />
          <use
            className="jn-caduceus-serpent-pulse jn-caduceus-serpent-pulse-right"
            href={`#${serpentBPathId}`}
            stroke={`url(#${pulseGradId})`}
            strokeWidth={ribbonOuter}
            strokeLinecap="round"
            strokeLinejoin="round"
            mask={`url(#${serpentBMaskId})`}
          />
        </g>
      </g>
    </svg>
  );
}
