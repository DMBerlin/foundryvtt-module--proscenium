import test from "node:test";
import assert from "node:assert/strict";

import {
  applyDepthZone,
  computeScaleAtY,
  computeTokenPerspectiveTransform,
  evaluateDepthWeight,
  getAnchorPoint,
  normalizeSceneConfig,
  pixelYToNormalized,
  resolveDepthLinesPixels,
  resolveEffectiveScalingTarget
} from "../scripts/perspective.mjs";

const SCENE_DIMS = {
  sceneY: 100,
  sceneHeight: 1000
};

test("normalizeSceneConfig applies defaults and clamps out-of-range values", () => {
  const cfg = normalizeSceneConfig({
    enabled: 1,
    minScale: 0.001,
    maxScale: 999,
    depthStrength: -5,
    curve: "invalid"
  });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.minScale, 0.05);
  assert.equal(cfg.maxScale, 10);
  assert.equal(cfg.depthStrength, 0);
  assert.equal(cfg.curve, "perspective");
});

test("resolveDepthLinesPixels and pixelYToNormalized round-trip cleanly", () => {
  const cfg = normalizeSceneConfig({ horizonY: 0.2, foregroundY: 0.85 });
  const lines = resolveDepthLinesPixels(cfg, SCENE_DIMS);
  assert.equal(lines.horizonPx, 300);
  assert.equal(lines.foregroundPx, 950);
  assert.equal(pixelYToNormalized(300, SCENE_DIMS), 0.2);
  assert.equal(pixelYToNormalized(950, SCENE_DIMS), 0.85);
});

test("evaluateDepthWeight matches linear endpoints, perspective foreshortening, and C1 tangent extrapolation", () => {
  assert.equal(evaluateDepthWeight(0, "perspective", 3), 0);
  assert.equal(evaluateDepthWeight(1, "perspective", 3), 1);
  assert.equal(evaluateDepthWeight(0.5, "linear", 3), 0.5);

  const mid = evaluateDepthWeight(0.5, "perspective", 2);
  assert.ok(mid < 0.5 && mid > 0);

  // Tangent continuity at t=0: slope is 1/(1+k) = 1/3 for k=2
  const eps = 1e-4;
  const slopeLeft0 = (evaluateDepthWeight(0, "perspective", 2) - evaluateDepthWeight(-eps, "perspective", 2)) / eps;
  const slopeRight0 = (evaluateDepthWeight(eps, "perspective", 2) - evaluateDepthWeight(0, "perspective", 2)) / eps;
  assert.ok(Math.abs(slopeLeft0 - slopeRight0) < 1e-3);

  // Tangent continuity at t=1: slope is 1+k = 3 for k=2
  const slopeLeft1 = (evaluateDepthWeight(1, "perspective", 2) - evaluateDepthWeight(1 - eps, "perspective", 2)) / eps;
  const slopeRight1 = (evaluateDepthWeight(1 + eps, "perspective", 2) - evaluateDepthWeight(1, "perspective", 2)) / eps;
  assert.ok(Math.abs(slopeLeft1 - slopeRight1) < 1e-2);
});

test("computeScaleAtY handles linear, unclamped perspective, zero-span, and inverted planes", () => {
  const cfg = normalizeSceneConfig({
    enabled: true,
    horizonY: 0.2,
    foregroundY: 0.8,
    minScale: 0.4,
    maxScale: 1.6,
    curve: "linear",
    clamp: true
  });

  // Horizon = 300; Foreground = 900; Mid = 600
  assert.equal(computeScaleAtY(300, cfg, SCENE_DIMS).scale, 0.4);
  assert.equal(computeScaleAtY(900, cfg, SCENE_DIMS).scale, 1.6);
  assert.equal(computeScaleAtY(600, cfg, SCENE_DIMS).scale, 1.0);
  assert.equal(computeScaleAtY(50, cfg, SCENE_DIMS).scale, 0.4);
  assert.equal(computeScaleAtY(1500, cfg, SCENE_DIMS).scale, 1.6);

  // Unclamped perspective extrapolates smoothly past foreground
  const unclamped = normalizeSceneConfig({
    enabled: true,
    horizonY: 0.2,
    foregroundY: 0.8,
    minScale: 0.5,
    maxScale: 1.5,
    curve: "perspective",
    depthStrength: 2,
    clamp: false
  });
  const beyondFg = computeScaleAtY(960, unclamped, SCENE_DIMS); // t = 1.1 -> weight = 1 + 3*0.1 = 1.3 -> scale = 1.8
  assert.equal(beyondFg.scale, 1.8);

  // Zero-span rounds cleanly
  const zeroSpan = normalizeSceneConfig({
    enabled: true,
    horizonY: 0.5,
    foregroundY: 0.5,
    minScale: 0.33333,
    maxScale: 1.0
  });
  assert.equal(computeScaleAtY(600, zeroSpan, SCENE_DIMS).scale, 0.6667);

  // Inverted planes (horizon below foreground) flag inverted=true
  const invertedCfg = normalizeSceneConfig({
    enabled: true,
    horizonY: 0.8,
    foregroundY: 0.2,
    minScale: 0.4,
    maxScale: 1.4,
    curve: "linear"
  });
  const nearTop = computeScaleAtY(300, invertedCfg, SCENE_DIMS);
  assert.equal(nearTop.inverted, true);
  assert.equal(nearTop.scale, 1.4);
});

test("applyDepthZone handles fixed, multiplier, and gradient zones", () => {
  assert.deepEqual(
    applyDepthZone({ mode: "fixed", scale: 0.6, sortOffset: 500 }, 1.2, 500, null),
    { scale: 0.6, sortOffset: 500 }
  );

  assert.deepEqual(
    applyDepthZone({ mode: "multiplier", scaleMultiplier: 0.5, sortOffset: -200 }, 1.2, 500, null),
    { scale: 0.6, sortOffset: -200 }
  );

  const gradMid = applyDepthZone(
    { mode: "gradient", minScale: 0.5, maxScale: 1.5, curve: "linear", sortOffset: 10 },
    1.0,
    300,
    { y: 200, height: 200 }
  );
  assert.deepEqual(gradMid, { scale: 1.0, sortOffset: 10 });
});

test("resolveEffectiveScalingTarget respects auto hybrid mode", () => {
  assert.equal(resolveEffectiveScalingTarget("auto", true), "dimensions");
  assert.equal(resolveEffectiveScalingTarget("auto", false), "texture");
  assert.equal(resolveEffectiveScalingTarget("dimensions", false), "dimensions");
  assert.equal(resolveEffectiveScalingTarget("texture", true), "texture");
});

test("computeTokenPerspectiveTransform preserves center, feet, hex sizing, mirroring, and sort", () => {
  const base = { width: 1, height: 1, scaleX: -1, scaleY: 1, sort: 42 };
  const gridSize = { sizeX: 100, sizeY: 100 };

  // Center anchor in gridless dimensions mode
  const rect1 = { x: 450, y: 450, widthPx: 100, heightPx: 100 };
  const first = computeTokenPerspectiveTransform({
    base,
    currentRect: rect1,
    gridSize,
    targetScale: 1.5,
    scalingTarget: "dimensions",
    anchorMode: "center",
    autoSort: true
  });
  assert.equal(first.width, 1.5);
  assert.equal(first.height, 1.5);
  assert.equal(first.x, 425);
  assert.equal(first.y, 425);
  assert.equal(first.sort, 500);

  // Re-applying at the new rect must produce identical coordinates (zero drift)
  const rect2 = { x: first.x, y: first.y, widthPx: first.width * 100, heightPx: first.height * 100 };
  const second = computeTokenPerspectiveTransform({
    base,
    currentRect: rect2,
    gridSize,
    targetScale: 1.5,
    scalingTarget: "dimensions",
    anchorMode: "center",
    autoSort: true
  });
  assert.equal(second.x, first.x);
  assert.equal(second.y, first.y);

  // Disabling autoSort preserves base.sort
  const noSort = computeTokenPerspectiveTransform({
    base,
    currentRect: rect1,
    gridSize,
    targetScale: 1.0,
    scalingTarget: "dimensions",
    anchorMode: "center",
    autoSort: false
  });
  assert.equal(noSort.sort, 42);

  // Inverted planes invert sort so foreground (smaller Y) renders in front of horizon (larger Y)
  const invertedTop = computeTokenPerspectiveTransform({
    base,
    currentRect: { x: 450, y: 200, widthPx: 100, heightPx: 100 },
    gridSize,
    targetScale: 1.4,
    scalingTarget: "dimensions",
    anchorMode: "center",
    autoSort: true,
    invertSort: true
  });
  const invertedBottom = computeTokenPerspectiveTransform({
    base,
    currentRect: { x: 450, y: 800, widthPx: 100, heightPx: 100 },
    gridSize,
    targetScale: 0.4,
    scalingTarget: "dimensions",
    anchorMode: "center",
    autoSort: true,
    invertSort: true
  });
  assert.ok(invertedTop.sort > invertedBottom.sort);

  // Custom getPixelSize (e.g., hexagonal grid packing) preserves center without drift
  const hexPixelSize = (w, h) => ({
    widthPx: ((0.75 * Math.floor(w)) + (0.5 * (w % 1)) + 0.25) * 100,
    heightPx: h * 100
  });
  const hexInitial = hexPixelSize(1, 1);
  const hexRect = { x: 450, y: 450, widthPx: hexInitial.widthPx, heightPx: hexInitial.heightPx };
  const hexFirst = computeTokenPerspectiveTransform({
    base,
    currentRect: hexRect,
    gridSize,
    getPixelSize: hexPixelSize,
    targetScale: 1.5,
    scalingTarget: "dimensions",
    anchorMode: "center",
    autoSort: true
  });
  const hexScaledPx = hexPixelSize(hexFirst.width, hexFirst.height);
  const hexSecond = computeTokenPerspectiveTransform({
    base,
    currentRect: { x: hexFirst.x, y: hexFirst.y, widthPx: hexScaledPx.widthPx, heightPx: hexScaledPx.heightPx },
    gridSize,
    getPixelSize: hexPixelSize,
    targetScale: 1.5,
    scalingTarget: "dimensions",
    anchorMode: "center",
    autoSort: true
  });
  assert.equal(hexSecond.x, hexFirst.x);
  assert.equal(hexSecond.y, hexFirst.y);

  // Feet anchor keeps bottom-center pinned
  const feetRect = { x: 450, y: 400, widthPx: 100, heightPx: 100 };
  const feetOut = computeTokenPerspectiveTransform({
    base,
    currentRect: feetRect,
    gridSize,
    targetScale: 0.5,
    scalingTarget: "dimensions",
    anchorMode: "feet",
    autoSort: true,
    sortOffset: 100
  });
  assert.equal(feetOut.x, 475);
  assert.equal(feetOut.y, 450);
  assert.equal(feetOut.sort, 600);
  assert.deepEqual(getAnchorPoint({ x: feetOut.x, y: feetOut.y, widthPx: 50, heightPx: 50 }, "feet"), { x: 500, y: 500 });

  // Fractional scale factors must always emit integer x and y (Foundry v14 BaseToken schema requirement)
  const fractional = computeTokenPerspectiveTransform({
    base,
    currentRect: { x: 451, y: 317, widthPx: 100, heightPx: 100 },
    gridSize,
    targetScale: 0.7342,
    scalingTarget: "dimensions",
    anchorMode: "center",
    autoSort: true
  });
  assert.equal(Number.isInteger(fractional.x), true);
  assert.equal(Number.isInteger(fractional.y), true);
  assert.equal(Number.isInteger(fractional.sort), true);

  // Texture mode preserves negative scaleX mirroring
  const texOut = computeTokenPerspectiveTransform({
    base,
    currentRect: rect1,
    gridSize,
    targetScale: 0.8,
    scalingTarget: "texture",
    anchorMode: "center",
    autoSort: true
  });
  assert.equal(texOut.scaleX, -0.8);
  assert.equal(texOut.scaleY, 0.8);
  assert.equal(texOut.width, 1);
  assert.equal(texOut.height, 1);
});
