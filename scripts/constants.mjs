export const MODULE_ID = "proscenium";

export const CURVE_TYPES = Object.freeze({
  PERSPECTIVE: "perspective",
  LINEAR: "linear"
});

export const SCALING_MODES = Object.freeze({
  AUTO: "auto",
  DIMENSIONS: "dimensions",
  TEXTURE: "texture"
});

export const ANCHOR_MODES = Object.freeze({
  CENTER: "center",
  FEET: "feet"
});

export const ZONE_MODES = Object.freeze({
  FIXED: "fixed",
  GRADIENT: "gradient",
  MULTIPLIER: "multiplier"
});

export const DEFAULT_SCENE_CONFIG = Object.freeze({
  enabled: false,
  horizonY: 0.25,
  foregroundY: 0.9,
  minScale: 0.35,
  maxScale: 1.35,
  curve: CURVE_TYPES.PERSPECTIVE,
  depthStrength: 2.0,
  scalingMode: SCALING_MODES.AUTO,
  anchorMode: ANCHOR_MODES.CENTER,
  autoSort: true,
  clamp: true
});

export const SCALE_BOUNDS = Object.freeze({
  MIN: 0.05,
  MAX: 10
});

/** Normalized Y range the calibration UI allows for Far/Near planes (may extend beyond the scene). */
export const PLANE_Y_BOUNDS = Object.freeze({
  MIN: -2,
  MAX: 3
});

/** Shapes available for the optional calibration stand-in token. */
export const STAND_IN_SHAPES = Object.freeze({
  CIRCLE: "circle",
  SQUARE: "square",
  RECTANGLE: "rectangle"
});
