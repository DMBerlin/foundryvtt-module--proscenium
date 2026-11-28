import {
  ANCHOR_MODES,
  CURVE_TYPES,
  DEFAULT_SCENE_CONFIG,
  SCALE_BOUNDS,
  SCALING_MODES,
  ZONE_MODES
} from "./constants.mjs";

/**
 * Clamp a numeric value between min and max.
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clampNumber(value, min, max) {
  if ( !Number.isFinite(value) ) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Round a floating point number to a fixed number of decimals to avoid noisy diffs.
 * @param {number} value
 * @param {number} [decimals=4]
 * @returns {number}
 */
export function roundTo(value, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Merge raw scene flag data with defaults and sanitize ranges.
 * @param {Partial<typeof DEFAULT_SCENE_CONFIG>|null|undefined} raw
 * @returns {typeof DEFAULT_SCENE_CONFIG & Record<string, any>}
 */
export function normalizeSceneConfig(raw) {
  const merged = { ...DEFAULT_SCENE_CONFIG, ...(raw ?? {}) };
  merged.enabled = Boolean(merged.enabled);
  merged.horizonY = Number.isFinite(Number(merged.horizonY)) ? Number(merged.horizonY) : DEFAULT_SCENE_CONFIG.horizonY;
  merged.foregroundY = Number.isFinite(Number(merged.foregroundY)) ? Number(merged.foregroundY) : DEFAULT_SCENE_CONFIG.foregroundY;
  merged.minScale = clampNumber(Number(merged.minScale), SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
  merged.maxScale = clampNumber(Number(merged.maxScale), SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
  merged.depthStrength = clampNumber(Number(merged.depthStrength), 0, 20);
  merged.curve = Object.values(CURVE_TYPES).includes(merged.curve) ? merged.curve : DEFAULT_SCENE_CONFIG.curve;
  merged.scalingMode = Object.values(SCALING_MODES).includes(merged.scalingMode) ? merged.scalingMode : DEFAULT_SCENE_CONFIG.scalingMode;
  merged.anchorMode = Object.values(ANCHOR_MODES).includes(merged.anchorMode) ? merged.anchorMode : DEFAULT_SCENE_CONFIG.anchorMode;
  merged.autoSort = Boolean(merged.autoSort);
  merged.clamp = merged.clamp === undefined ? DEFAULT_SCENE_CONFIG.clamp : Boolean(merged.clamp);
  return merged;
}

/**
 * Convert normalized depth line positions (relative to sceneRect) into canvas pixel Y coordinates.
 * @param {ReturnType<typeof normalizeSceneConfig>} config
 * @param {{sceneY?: number, sceneHeight?: number, y?: number, height?: number}} dimensions
 * @returns {{horizonPx: number, foregroundPx: number, sceneTop: number, sceneHeight: number}}
 */
export function resolveDepthLinesPixels(config, dimensions) {
  const sceneTop = Number.isFinite(dimensions?.sceneY) ? dimensions.sceneY : (dimensions?.y ?? 0);
  const sceneHeight = Math.max(
    1,
    Number.isFinite(dimensions?.sceneHeight) ? dimensions.sceneHeight : (dimensions?.height ?? 1000)
  );
  return {
    horizonPx: sceneTop + (config.horizonY * sceneHeight),
    foregroundPx: sceneTop + (config.foregroundY * sceneHeight),
    sceneTop,
    sceneHeight
  };
}

/**
 * Convert a canvas pixel Y coordinate into a normalized Y position relative to sceneRect.
 * @param {number} pixelY
 * @param {{sceneY?: number, sceneHeight?: number, y?: number, height?: number}} dimensions
 * @returns {number}
 */
export function pixelYToNormalized(pixelY, dimensions) {
  const sceneTop = Number.isFinite(dimensions?.sceneY) ? dimensions.sceneY : (dimensions?.y ?? 0);
  const sceneHeight = Math.max(
    1,
    Number.isFinite(dimensions?.sceneHeight) ? dimensions.sceneHeight : (dimensions?.height ?? 1000)
  );
  return roundTo((pixelY - sceneTop) / sceneHeight, 4);
}

/**
 * Evaluate interpolation weight w(t) for a normalized depth progress t.
 * For perspective mode, uses rational foreshortening w(t) = t / (1 + k * (1 - t)) inside [0, 1],
 * with C1-continuous tangent extrapolation outside [0, 1] when unclamped.
 * @param {number} t
 * @param {"perspective"|"linear"} curve
 * @param {number} depthStrength
 * @returns {number}
 */
export function evaluateDepthWeight(t, curve, depthStrength) {
  if ( curve !== CURVE_TYPES.PERSPECTIVE || depthStrength <= 0 ) return t;
  if ( t < 0 ) return t / (1 + depthStrength);
  if ( t > 1 ) return 1 + ((1 + depthStrength) * (t - 1));
  const denominator = 1 + (depthStrength * (1 - t));
  if ( denominator <= 1e-6 ) return 0;
  return t / denominator;
}

/**
 * Compute the perspective scale factor at a canvas Y coordinate.
 * @param {number} y
 * @param {ReturnType<typeof normalizeSceneConfig>} config
 * @param {{sceneY?: number, sceneHeight?: number, y?: number, height?: number}} dimensions
 * @returns {{scale: number, t: number, weight: number, inverted: boolean}}
 */
export function computeScaleAtY(y, config, dimensions) {
  const { horizonPx, foregroundPx } = resolveDepthLinesPixels(config, dimensions);
  const span = foregroundPx - horizonPx;
  const inverted = span < 0;
  if ( Math.abs(span) < 1e-3 ) {
    const mid = roundTo(clampNumber((config.minScale + config.maxScale) / 2, SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX), 4);
    return { scale: mid, t: 0.5, weight: 0.5, inverted: false };
  }

  let t = (y - horizonPx) / span;
  if ( config.clamp ) t = clampNumber(t, 0, 1);

  const weight = evaluateDepthWeight(t, config.curve, config.depthStrength);
  const rawScale = config.minScale + ((config.maxScale - config.minScale) * weight);
  return {
    scale: roundTo(clampNumber(rawScale, SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX), 4),
    t: roundTo(t, 4),
    weight: roundTo(weight, 4),
    inverted
  };
}

/**
 * Compute scale and sort offset when a token sits inside a depth zone override.
 * @param {{
 *   mode: "fixed"|"gradient"|"multiplier",
 *   scale?: number,
 *   minScale?: number,
 *   maxScale?: number,
 *   curve?: "perspective"|"linear",
 *   depthStrength?: number,
 *   scaleMultiplier?: number,
 *   sortOffset?: number
 * }} zone
 * @param {number} baseSceneScale
 * @param {number} anchorY
 * @param {{y: number, height: number}|null|undefined} zoneBounds
 * @returns {{scale: number, sortOffset: number}}
 */
export function applyDepthZone(zone, baseSceneScale, anchorY, zoneBounds) {
  const sortOffset = Number.isFinite(Number(zone?.sortOffset)) ? Math.round(Number(zone.sortOffset)) : 0;
  if ( !zone ) return { scale: baseSceneScale, sortOffset: 0 };

  if ( zone.mode === ZONE_MODES.FIXED ) {
    const fixed = clampNumber(Number(zone.scale ?? 1), SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
    return { scale: roundTo(fixed, 4), sortOffset };
  }

  if ( zone.mode === ZONE_MODES.MULTIPLIER ) {
    const mult = clampNumber(Number(zone.scaleMultiplier ?? 1), SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
    return {
      scale: roundTo(clampNumber(baseSceneScale * mult, SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX), 4),
      sortOffset
    };
  }

  if ( zone.mode === ZONE_MODES.GRADIENT ) {
    const top = zoneBounds?.y ?? 0;
    const height = Math.max(1, zoneBounds?.height ?? 1);
    const t = clampNumber((anchorY - top) / height, 0, 1);
    const minScale = clampNumber(Number(zone.minScale ?? 0.5), SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
    const maxScale = clampNumber(Number(zone.maxScale ?? 1.25), SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
    const curve = Object.values(CURVE_TYPES).includes(zone.curve) ? zone.curve : CURVE_TYPES.PERSPECTIVE;
    const depthStrength = clampNumber(Number(zone.depthStrength ?? 1.5), 0, 20);
    const weight = evaluateDepthWeight(t, curve, depthStrength);
    const scale = minScale + ((maxScale - minScale) * weight);
    return {
      scale: roundTo(clampNumber(scale, SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX), 4),
      sortOffset
    };
  }

  return { scale: baseSceneScale, sortOffset };
}

/**
 * Resolve which concrete scaling target applies for the current scene grid.
 * @param {"auto"|"dimensions"|"texture"} scalingMode
 * @param {boolean} isGridless
 * @returns {"dimensions"|"texture"}
 */
export function resolveEffectiveScalingTarget(scalingMode, isGridless) {
  if ( scalingMode === SCALING_MODES.DIMENSIONS ) return SCALING_MODES.DIMENSIONS;
  if ( scalingMode === SCALING_MODES.TEXTURE ) return SCALING_MODES.TEXTURE;
  return isGridless ? SCALING_MODES.DIMENSIONS : SCALING_MODES.TEXTURE;
}

/**
 * Get the sampling anchor point in canvas pixels for a token rectangle.
 * @param {{x: number, y: number, widthPx: number, heightPx: number}} rect
 * @param {"center"|"feet"} anchorMode
 * @returns {{x: number, y: number}}
 */
export function getAnchorPoint(rect, anchorMode) {
  const x = rect.x + (rect.widthPx / 2);
  const y = anchorMode === ANCHOR_MODES.FEET ? rect.y + rect.heightPx : rect.y + (rect.heightPx / 2);
  return { x, y };
}

/**
 * Given a token's base metrics, current pixel rect, anchor mode, target scale, and grid dimensions,
 * compute the exact updated TokenDocument fields that preserve the anchor point without drift.
 * @param {{
 *   base: {width: number, height: number, scaleX: number, scaleY: number, sort?: number},
 *   currentRect: {x: number, y: number, widthPx: number, heightPx: number},
 *   gridSize: {sizeX: number, sizeY: number},
 *   getPixelSize?: (width: number, height: number) => {widthPx: number, heightPx: number},
 *   targetScale: number,
 *   scalingTarget: "dimensions"|"texture",
 *   anchorMode: "center"|"feet",
 *   autoSort: boolean,
 *   invertSort?: boolean,
 *   sortOffset?: number
 * }} params
 * @returns {{
 *   x: number,
 *   y: number,
 *   width: number,
 *   height: number,
 *   scaleX: number,
 *   scaleY: number,
 *   sort: number,
 *   anchor: {x: number, y: number}
 * }}
 */
export function computeTokenPerspectiveTransform({
  base,
  currentRect,
  gridSize,
  getPixelSize,
  targetScale,
  scalingTarget,
  anchorMode,
  autoSort,
  invertSort = false,
  sortOffset = 0
}) {
  const anchor = getAnchorPoint(currentRect, anchorMode);
  const signX = base.scaleX < 0 ? -1 : 1;
  const signY = base.scaleY < 0 ? -1 : 1;
  const absBaseScaleX = Math.max(SCALE_BOUNDS.MIN, Math.abs(base.scaleX || 1));
  const absBaseScaleY = Math.max(SCALE_BOUNDS.MIN, Math.abs(base.scaleY || 1));

  let width = base.width;
  let height = base.height;
  let scaleX = base.scaleX;
  let scaleY = base.scaleY;
  let x = currentRect.x;
  let y = currentRect.y;

  if ( scalingTarget === SCALING_MODES.DIMENSIONS ) {
    width = roundTo(Math.max(SCALE_BOUNDS.MIN, base.width * targetScale), 4);
    height = roundTo(Math.max(SCALE_BOUNDS.MIN, base.height * targetScale), 4);
    const { widthPx: newWidthPx, heightPx: newHeightPx } = typeof getPixelSize === "function"
      ? getPixelSize(width, height)
      : { widthPx: width * gridSize.sizeX, heightPx: height * gridSize.sizeY };
    x = Math.round(anchor.x - (newWidthPx / 2));
    y = anchorMode === ANCHOR_MODES.FEET
      ? Math.round(anchor.y - newHeightPx)
      : Math.round(anchor.y - (newHeightPx / 2));
  } else {
    scaleX = roundTo(signX * absBaseScaleX * targetScale, 4);
    scaleY = roundTo(signY * absBaseScaleY * targetScale, 4);
    // Coming back to the base size (for example after switching from Whole token mode) keeps the anchor in place
    const { widthPx: baseWidthPx, heightPx: baseHeightPx } = typeof getPixelSize === "function"
      ? getPixelSize(width, height)
      : { widthPx: width * gridSize.sizeX, heightPx: height * gridSize.sizeY };
    if ( Math.abs(baseWidthPx - currentRect.widthPx) > 0.5 || Math.abs(baseHeightPx - currentRect.heightPx) > 0.5 ) {
      x = Math.round(anchor.x - (baseWidthPx / 2));
      y = anchorMode === ANCHOR_MODES.FEET
        ? Math.round(anchor.y - baseHeightPx)
        : Math.round(anchor.y - (baseHeightPx / 2));
    }
  }

  const sortBase = invertSort ? -anchor.y : anchor.y;
  const sort = autoSort
    ? Math.round(sortBase) + Math.round(sortOffset)
    : (Number.isFinite(Number(base.sort)) ? Math.round(Number(base.sort)) : 0);

  return { x, y, width, height, scaleX, scaleY, sort, anchor };
}
