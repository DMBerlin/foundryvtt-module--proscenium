import { ANCHOR_MODES, CURVE_TYPES, SCALE_BOUNDS } from "./constants.mjs";
import { clampNumber, evaluateDepthWeight, resolveDepthLinesPixels, roundTo } from "./perspective.mjs";

export const MAX_DEPTH_STRENGTH = 20;

/**
 * Return the active perspective strength `k`, treating `curve === "linear"` as `0`.
 * @param {{curve?: string, depthStrength?: number}} config
 * @returns {number}
 */
export function getEffectiveDepthStrength(config) {
  if ( !config || config.curve !== CURVE_TYPES.PERSPECTIVE ) return 0;
  return clampNumber(Number(config.depthStrength ?? 0), 0, MAX_DEPTH_STRENGTH);
}

/**
 * Invert the rational perspective weight `w(t) = t / (1 + k * (1 - t))` for `w` in `[0, 1]`.
 * @param {number} w
 * @param {number} k
 * @returns {number}
 */
export function invertDepthWeight(w, k) {
  const clampedW = clampNumber(w, 0, 1);
  if ( !Number.isFinite(k) || k <= 0 ) return clampedW;
  return (clampedW * (1 + k)) / (1 + (k * clampedW));
}

export const MID_CLAMP_STATES = Object.freeze({
  LINEAR: "linear",
  MAX: "max"
});

/**
 * Pure tag resolver for the Midway stand-in label so clamp feedback stays consistent and testable.
 * @param {{canResize: boolean, clampedAt: "linear"|"max"|null, kEff: number}} params
 * @returns {{key: string, formatValue?: string}}
 */
export function resolveMidCurveTag({ canResize, clampedAt, kEff }) {
  if ( !canResize ) return { key: "PROSCENIUM.Canvas.MidResizeLockedTag" };
  if ( clampedAt === MID_CLAMP_STATES.MAX ) {
    return { key: "PROSCENIUM.Canvas.CurveMaxLimitTag", formatValue: kEff.toFixed(1) };
  }
  if ( clampedAt === MID_CLAMP_STATES.LINEAR ) {
    return { key: "PROSCENIUM.Canvas.CurveLinearLimitTag" };
  }
  if ( kEff <= 0 ) return { key: "PROSCENIUM.Canvas.CurveLinearTag" };
  return { key: "PROSCENIUM.Canvas.CurveTag", formatValue: kEff.toFixed(1) };
}

/**
 * Solve `depthStrength` (and `curve`) from a desired scale at the Midway line (`t = 0.5`).
 * Because `w(0.5) = 1 / (2 + k)` for `k >= 0`, `w` is clamped to `[1 / (2 + maxStrength), 0.5]`
 * BEFORE inverting so extreme drags never jump from max compression to Linear.
 * Returns `null` when Far and Near scales are equal (growth has no effect).
 *
 * @param {number} targetScale
 * @param {number} minScale
 * @param {number} maxScale
 * @param {number} [maxStrength=20]
 * @returns {{depthStrength: number, curve: "perspective"|"linear", clampedAt: "linear"|"max"|null}|null}
 */
export function solveDepthStrengthFromMidScale(targetScale, minScale, maxScale, maxStrength = MAX_DEPTH_STRENGTH) {
  const diff = maxScale - minScale;
  if ( !Number.isFinite(targetScale) || !Number.isFinite(diff) || Math.abs(diff) < 1e-4 ) return null;

  const minW = 1 / (2 + maxStrength);
  const rawW = (targetScale - minScale) / diff;

  if ( rawW <= minW ) {
    return { depthStrength: maxStrength, curve: CURVE_TYPES.PERSPECTIVE, clampedAt: MID_CLAMP_STATES.MAX };
  }
  if ( rawW >= 0.5 ) {
    return { depthStrength: 0, curve: CURVE_TYPES.LINEAR, clampedAt: MID_CLAMP_STATES.LINEAR };
  }

  const k = roundTo(clampNumber((1 / rawW) - 2, 0, maxStrength), 2);
  if ( k <= 0 ) {
    return { depthStrength: 0, curve: CURVE_TYPES.LINEAR, clampedAt: MID_CLAMP_STATES.LINEAR };
  }
  return { depthStrength: k, curve: CURVE_TYPES.PERSPECTIVE, clampedAt: null };
}

/**
 * Compute the virtual perspective Holo-Grid geometry between the Far and Near depth planes.
 * - Rungs are spaced at uniform 3D world depth (`z = 1/scale`), compressing naturally near the smaller-scale plane.
 * - Longitudinal columns are polylines sampled along `s(t)` so each cell width stays faithful to real token scale.
 * Returns `null` when the planes coincide (`bandHeight < 1`).
 *
 * @param {{horizonY: number, foregroundY: number, minScale: number, maxScale: number, curve: string, depthStrength: number}} config
 * @param {{sceneX?: number, sceneY?: number, sceneWidth?: number, sceneHeight?: number, width?: number, height?: number}} dimensions
 * @param {{columns?: number, rows?: number, widthFraction?: number, columnSamples?: number, gridSizeX?: number|null}} [options]
 * @returns {{
 *   rungs: Array<{t: number, y: number, x1: number, x2: number, isEdge: boolean}>,
 *   columns: Array<{u: number, isEdge: boolean, points: Array<{x: number, y: number}>}>,
 *   centerX: number,
 *   horizonPx: number,
 *   foregroundPx: number
 * }|null}
 */
export function computeHoloGridGeometry(config, dimensions, {
  columns = 6,
  rows = 6,
  widthFraction = 0.5,
  columnSamples = 16
} = {}) {
  const { horizonPx, foregroundPx } = resolveDepthLinesPixels(config, dimensions);
  const span = foregroundPx - horizonPx;
  if ( Math.abs(span) < 1 ) return null;

  const left = Number.isFinite(dimensions?.sceneX) ? dimensions.sceneX : 0;
  const sceneWidth = Math.max(
    1,
    Number.isFinite(dimensions?.sceneWidth) ? dimensions.sceneWidth : (dimensions?.width ?? 1000)
  );
  const centerX = left + (sceneWidth / 2);

  const minScale = clampNumber(Number(config.minScale), SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
  const maxScale = clampNumber(Number(config.maxScale), SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
  const scaleDiff = maxScale - minScale;
  const kEff = getEffectiveDepthStrength(config);
  const refScale = Math.max(minScale, maxScale, SCALE_BOUNDS.MIN);
  const baseWidth = sceneWidth * widthFraction;

  const scaleAtT = t => {
    const w = evaluateDepthWeight(t, CURVE_TYPES.PERSPECTIVE, kEff);
    return minScale + (scaleDiff * w);
  };
  const halfWidthAtT = t => (baseWidth * (scaleAtT(t) / refScale)) / 2;

  const rungTs = [];
  if ( Math.abs(scaleDiff) < 1e-4 ) {
    for ( let i = 0; i <= rows; i++ ) rungTs.push(i / rows);
  } else {
    const zFar = 1 / minScale;
    const zNear = 1 / maxScale;
    for ( let i = 0; i <= rows; i++ ) {
      if ( i === 0 ) {
        rungTs.push(0);
      } else if ( i === rows ) {
        rungTs.push(1);
      } else {
        const z = zFar + ((zNear - zFar) * (i / rows));
        const s = 1 / z;
        const w = clampNumber((s - minScale) / scaleDiff, 0, 1);
        rungTs.push(invertDepthWeight(w, kEff));
      }
    }
  }

  const rungs = rungTs.map((t, idx) => {
    const y = horizonPx + (t * span);
    const halfW = halfWidthAtT(t);
    return {
      t,
      y,
      x1: centerX - halfW,
      x2: centerX + halfW,
      isEdge: idx === 0 || idx === rungTs.length - 1
    };
  });

  // Merge uniform samples with rung t values so column polylines pass cleanly through every rung
  const sampleSet = new Set(rungTs);
  for ( let i = 0; i <= columnSamples; i++ ) sampleSet.add(i / columnSamples);
  const sampleTs = [...sampleSet].sort((a, b) => a - b);

  const columnLines = [];
  for ( let c = 0; c <= columns; c++ ) {
    const u = (c / columns) - 0.5;
    const points = sampleTs.map(t => {
      const y = horizonPx + (t * span);
      const halfW = halfWidthAtT(t);
      return { x: centerX + (u * 2 * halfW), y };
    });
    columnLines.push({
      u,
      isEdge: c === 0 || c === columns,
      points
    });
  }

  return { rungs, columns: columnLines, centerX, horizonPx, foregroundPx };
}

/**
 * Compute a new token scale from a resize-handle pointer drag using projected delta along the
 * handle's geometric anchor-to-corner axis (prevents jumps on off-center clicks and zero-distance blowups).
 *
 * @param {{
 *   startScale: number,
 *   anchorToCornerX: number,
 *   anchorToCornerY: number,
 *   deltaX: number,
 *   deltaY: number,
 *   linearAxis?: "x"|"y"|null,
 *   minScale?: number,
 *   maxScale?: number,
 *   roundDecimals?: number|null
 * }} params
 * @returns {number}
 */
export function computeResizeScaleFromDelta({
  startScale,
  anchorToCornerX,
  anchorToCornerY,
  deltaX,
  deltaY,
  linearAxis = null,
  minScale = SCALE_BOUNDS.MIN,
  maxScale = SCALE_BOUNDS.MAX,
  roundDecimals = 2
}) {
  if ( !Number.isFinite(startScale) || startScale <= 0 ) return minScale;

  let ratio = 1;
  if ( linearAxis === "x" ) {
    const baseLen = Math.abs(anchorToCornerX);
    if ( baseLen < 1e-4 ) return startScale;
    const sign = Math.sign(anchorToCornerX) || 1;
    ratio = Math.max(0, (baseLen + (deltaX * sign)) / baseLen);
  } else if ( linearAxis === "y" ) {
    const baseLen = Math.abs(anchorToCornerY);
    if ( baseLen < 1e-4 ) return startScale;
    const sign = Math.sign(anchorToCornerY) || -1;
    ratio = Math.max(0, (baseLen + (deltaY * sign)) / baseLen);
  } else {
    const len = Math.hypot(anchorToCornerX, anchorToCornerY);
    if ( len < 1e-4 ) return startScale;
    const ux = anchorToCornerX / len;
    const uy = anchorToCornerY / len;
    const projDelta = (deltaX * ux) + (deltaY * uy);
    ratio = Math.max(0, (len + projDelta) / len);
  }

  const clamped = clampNumber(startScale * ratio, minScale, maxScale);
  return roundDecimals === null ? clamped : roundTo(clamped, roundDecimals);
}

/**
 * Compute resize handle positions for a reference stand-in token.
 * - Switches to a single external top-right handle when the token is smaller than `compactThresholdPx` on screen.
 * - In `FEET` mode, places handles only on the top two corners so no handle sits on the floor plane line.
 * - In `CENTER` mode, places handles on all four corners pushed slightly outward so the body stays easy to drag.
 *
 * @param {{widthPx: number, heightPx: number, anchorMode: string, zoom: number, compactThresholdPx?: number}} params
 * @returns {Array<{id: string, x: number, y: number, cornerX: number, cornerY: number, cursor: string}>}
 */
export function getStandInHandleLayout({
  widthPx,
  heightPx,
  anchorMode,
  zoom,
  compactThresholdPx = 24
}) {
  const safeZoom = Math.max(0.05, Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
  const isFeet = anchorMode === ANCHOR_MODES.FEET;
  const halfW = widthPx / 2;
  const topY = isFeet ? -heightPx : -(heightPx / 2);
  const bottomY = topY + heightPx;
  const outset = 6 / safeZoom;

  if ( (Math.min(widthPx, heightPx) * safeZoom) < compactThresholdPx ) {
    return [{
      id: "tr",
      x: halfW + outset,
      y: topY - outset,
      cornerX: halfW,
      cornerY: topY,
      cursor: "nesw-resize"
    }];
  }

  const handles = [
    { id: "tl", x: -halfW - outset, y: topY - outset, cornerX: -halfW, cornerY: topY, cursor: "nwse-resize" },
    { id: "tr", x: halfW + outset, y: topY - outset, cornerX: halfW, cornerY: topY, cursor: "nesw-resize" }
  ];
  if ( !isFeet ) {
    handles.push(
      { id: "bl", x: -halfW - outset, y: bottomY + outset, cornerX: -halfW, cornerY: bottomY, cursor: "nesw-resize" },
      { id: "br", x: halfW + outset, y: bottomY + outset, cornerX: halfW, cornerY: bottomY, cursor: "nwse-resize" }
    );
  }
  return handles;
}
