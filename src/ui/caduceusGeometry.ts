/**
 * Precision vector geometry for the Escritório JN Golden Caduceus brand emblem.
 * Coordinate space: 128 x 128 (symmetric across x = 64).
 *
 * Shared across React UI (`BrandEmblem`), `favicon.svg`, `offline.html`,
 * and rasterized PWA icons (`app-192.png`, `app-512.png`, `apple-touch-icon.png`)
 * so every surface presents the exact same brand mark.
 */

export const CADUCEUS_VIEWBOX = '0 0 128 128';

/** Circular top finial ring centered above the staff */
export const CADUCEUS_ORB = {
  cx: 64,
  cy: 19.5,
  r: 6.2,
} as const;

/**
 * Central staff contour: flared classical collar below the orb,
 * gently tapering vertical column, and oval/teardrop base finial.
 */
export const CADUCEUS_STAFF_PATH = [
  'M 59.4 25.0',
  'C 59.4 27.2, 61.1 28.8, 61.5 32.0',
  'L 62.4 113.2',
  'C 60.6 115.0, 61.0 119.2, 64.0 121.4',
  'C 67.0 119.2, 67.4 115.0, 65.6 113.2',
  'L 66.5 32.0',
  'C 66.9 28.8, 68.6 27.2, 68.6 25.0',
  'C 66.8 25.9, 61.2 25.9, 59.4 25.0',
  'Z',
].join(' ');

/**
 * Left outstretched feathered wing (mirrored across x = 64 for the right wing).
 * Sweeps upward above the shoulder arch, stretches cleanly to a sharp outer tip,
 * and returns along crisp scalloped feathers with clean separation above the serpents.
 */
export const CADUCEUS_LEFT_WING_PATH = [
  'M 61.4 33.6',
  'C 55.6 33.4, 52.8 29.4, 51.4 23.8',
  'C 49.8 17.4, 44.2 15.6, 37.6 18.0',
  'C 28.6 21.2, 18.2 26.2, 6.4 29.6',
  'C 11.2 31.8, 16.4 32.8, 22.0 32.0',
  'C 17.6 33.8, 14.2 35.4, 13.6 37.0',
  'C 16.2 39.2, 22.0 39.0, 29.0 36.2',
  'C 24.4 38.6, 21.0 40.4, 20.8 42.2',
  'C 23.6 44.2, 29.2 43.4, 35.8 40.2',
  'C 31.6 42.6, 28.8 44.4, 28.8 46.0',
  'C 31.6 47.6, 36.6 46.4, 42.4 43.0',
  'C 39.0 45.6, 37.2 47.2, 37.8 48.2',
  'C 41.2 49.2, 45.6 47.4, 49.6 43.4',
  'C 48.0 46.6, 47.6 48.4, 49.4 49.0',
  'C 54.4 48.0, 59.0 43.8, 61.5 37.8',
].join(' ');

/**
 * Serpent A centerline: starts at left head facing the staff,
 * loops outward through the wide upper collar, then weaves downward
 * through three progressively narrower crossings and converges cleanly at the base finial.
 * Serpent B is the exact horizontal mirror across x = 64.
 */
export const CADUCEUS_SERPENT_LEFT_PATH = [
  'M 54.4 58.6',
  'C 57.6 58.4, 59.4 57.2, 58.8 55.6',
  'C 58.2 53.8, 54.4 52.8, 49.2 53.2',
  'C 42.8 53.8, 39.8 56.8, 40.8 60.6',
  'C 42.0 65.2, 50.4 67.4, 64.0 71.0',
  'C 74.6 73.8, 79.6 76.2, 79.4 80.2',
  'C 79.2 84.2, 72.8 86.8, 64.0 90.0',
  'C 56.2 92.8, 52.8 95.4, 53.2 98.8',
  'C 53.6 102.0, 58.2 103.8, 64.0 106.0',
  'C 69.2 108.0, 71.0 109.6, 69.2 111.6',
  'C 68.0 113.0, 66.2 113.8, 64.8 114.6',
].join(' ');

/**
 * Geometric stroke metrics tuned for crisp legibility from 24px UI badges up to 512px icons.
 */
export const CADUCEUS_METRICS = {
  /** Base outline thickness for orb, staff, and wings */
  lineStroke: 2.35,
  /** Outer ribbon width of each double-lined serpent */
  ribbonOuter: 5.4,
  /** Inner transparent hollow channel knocked out from each ribbon */
  ribbonInner: 2.0,
  /** Clearance width around an overlapping ribbon crossing */
  crossingKnockout: 7.2,
  /** Horizontal bands where Serpent B crosses OVER Serpent A */
  serpentBOverBands: [
    { y: 66, height: 10 },
    { y: 100, height: 10 },
  ],
  /** Horizontal band where Serpent A crosses OVER Serpent B */
  serpentAOverBands: [{ y: 84, height: 11 }],
} as const;

export interface StandaloneCaduceusOptions {
  /** Optional square background fill (e.g. '#112236'). Omit for transparent. */
  background?: string;
  /** Corner radius in 0..128 coordinate space (e.g. 24 for favicon, 0 for maskable PNG). */
  borderRadius?: number;
  /** Safe-zone inner padding in 0..128 coordinate space (e.g. 10 for favicon, 16 for maskable PNG). */
  padding?: number;
  /** Output width/height attributes on root <svg> (optional). */
  size?: number;
  /** Prefix for internal SVG defs IDs to avoid collisions. */
  idPrefix?: string;
}

/**
 * Generates a self-contained, CSP-safe SVG string of the Escritório JN Caduceus emblem
 * using the exact same geometry and stroke metrics as `<BrandEmblem />`.
 */
export function buildCaduceusSvg(options: StandaloneCaduceusOptions = {}): string {
  const {
    background,
    borderRadius = 0,
    padding = 0,
    size,
    idPrefix = 'jn',
  } = options;

  const {
    lineStroke,
    ribbonOuter,
    ribbonInner,
    crossingKnockout,
    serpentAOverBands,
    serpentBOverBands,
  } = CADUCEUS_METRICS;

  const scale = (128 - padding * 2) / 128;
  const transformAttr = padding > 0 ? ` transform="translate(${padding} ${padding}) scale(${scale.toFixed(6)})"` : '';
  const sizeAttrs = size ? ` width="${size}" height="${size}"` : '';
  const bgRect = background
    ? `<rect width="128" height="128"${borderRadius > 0 ? ` rx="${borderRadius}"` : ''} fill="${background}"/>`
    : '';

  const bOverRects = serpentBOverBands
    .map(band => `<rect x="0" y="${band.y}" width="128" height="${band.height}"/>`)
    .join('');
  const aOverRects = serpentAOverBands
    .map(band => `<rect x="0" y="${band.y}" width="128" height="${band.height}"/>`)
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CADUCEUS_VIEWBOX}"${sizeAttrs} fill="none">`,
    '<defs>',
    `<linearGradient id="${idPrefix}-gold" x1="16" y1="12" x2="112" y2="120" gradientUnits="userSpaceOnUse">`,
    '<stop offset="0%" stop-color="#f5d27a"/>',
    '<stop offset="48%" stop-color="#dca948"/>',
    '<stop offset="100%" stop-color="#c48e2c"/>',
    '</linearGradient>',
    `<path id="${idPrefix}-sa" d="${CADUCEUS_SERPENT_LEFT_PATH}"/>`,
    `<g id="${idPrefix}-sb" transform="translate(128 0) scale(-1 1)"><path d="${CADUCEUS_SERPENT_LEFT_PATH}"/></g>`,
    `<clipPath id="${idPrefix}-b-over">${bOverRects}</clipPath>`,
    `<clipPath id="${idPrefix}-a-over">${aOverRects}</clipPath>`,
    `<mask id="${idPrefix}-staff-m" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">`,
    '<rect x="0" y="0" width="128" height="128" fill="#fff"/>',
    `<use href="#${idPrefix}-sa" stroke="#000" stroke-width="${crossingKnockout}" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<use href="#${idPrefix}-sb" stroke="#000" stroke-width="${crossingKnockout}" stroke-linecap="round" stroke-linejoin="round"/>`,
    '</mask>',
    `<mask id="${idPrefix}-sa-m" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">`,
    '<rect x="0" y="0" width="128" height="128" fill="#fff"/>',
    `<use href="#${idPrefix}-sa" stroke="#000" stroke-width="${ribbonInner}" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<g clip-path="url(#${idPrefix}-b-over)"><use href="#${idPrefix}-sb" stroke="#000" stroke-width="${crossingKnockout}" stroke-linecap="round" stroke-linejoin="round"/></g>`,
    '</mask>',
    `<mask id="${idPrefix}-sb-m" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">`,
    '<rect x="0" y="0" width="128" height="128" fill="#fff"/>',
    `<use href="#${idPrefix}-sb" stroke="#000" stroke-width="${ribbonInner}" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<g clip-path="url(#${idPrefix}-a-over)"><use href="#${idPrefix}-sa" stroke="#000" stroke-width="${crossingKnockout}" stroke-linecap="round" stroke-linejoin="round"/></g>`,
    '</mask>',
    '</defs>',
    bgRect,
    `<g${transformAttr}>`,
    `<circle cx="${CADUCEUS_ORB.cx}" cy="${CADUCEUS_ORB.cy}" r="${CADUCEUS_ORB.r}" stroke="url(#${idPrefix}-gold)" stroke-width="${lineStroke}"/>`,
    `<path d="${CADUCEUS_STAFF_PATH}" stroke="url(#${idPrefix}-gold)" stroke-width="${lineStroke}" stroke-linecap="round" stroke-linejoin="round" mask="url(#${idPrefix}-staff-m)"/>`,
    `<path d="${CADUCEUS_LEFT_WING_PATH}" stroke="url(#${idPrefix}-gold)" stroke-width="${lineStroke}" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<g transform="translate(128 0) scale(-1 1)"><path d="${CADUCEUS_LEFT_WING_PATH}" stroke="url(#${idPrefix}-gold)" stroke-width="${lineStroke}" stroke-linecap="round" stroke-linejoin="round"/></g>`,
    `<use href="#${idPrefix}-sa" stroke="url(#${idPrefix}-gold)" stroke-width="${ribbonOuter}" stroke-linecap="round" stroke-linejoin="round" mask="url(#${idPrefix}-sa-m)"/>`,
    `<use href="#${idPrefix}-sb" stroke="url(#${idPrefix}-gold)" stroke-width="${ribbonOuter}" stroke-linecap="round" stroke-linejoin="round" mask="url(#${idPrefix}-sb-m)"/>`,
    '</g>',
    '</svg>',
  ].join('');
}

