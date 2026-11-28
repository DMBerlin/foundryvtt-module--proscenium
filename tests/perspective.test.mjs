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

test("evaluateDepthWeight matches linear endpoints and perspective foreshortening", () => {
  assert.equal(evaluateDepthWeight(0, "perspective", 3), 0);
  assert.equal(evaluateDepthWeight(1, "perspective", 3), 1);
  assert.equal(evaluateDepthWeight(0.5, "linear", 3), 0.5);
  // Perspective at midpoint should be smaller than linear 0.5 (foreshortened toward horizon)
  const mid = evaluateDepthWeight(0.5, "perspective", 2);
  assert.ok(mid < 0.5 && mid > 0);
});

test("computeScaleAtY interpolates and clamps accurately", () => {
  const cfg = normalizeSceneConfig({
    enabled: true,
    horizonY: 0.2,
    foregroundY: 0.8,
    minScale: 0.4,
    maxScale: 1.6,
    curve: "linear",
    clamp: true
  });

  // Horizon = 100 + 200 = 300; Foreground = 100 + 800 = 900; Mid = 600
  assert.equal(computeScaleAtY(300, cfg, SCENE_DIMS).scale, 0.4);
  assert.equal(computeScaleAtY(900, cfg, SCENE_DIMS).scale, 1.6);
  assert.equal(computeScaleAtY(600, cfg, SCENE_DIMS).scale, 1.0);
  // Clamped above horizon and below foreground
  assert.equal(computeScaleAtY(50, cfg, SCENE_DIMS).scale, 0.4);
  assert.equal(computeScaleAtY(1500, cfg, SCENE_DIMS).scale, 1.6);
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

test("computeTokenPerspectiveTransform preserves center and feet without drift", () => {
  const base = { width: 1, height: 1, scaleX: -1, scaleY: 1 };
  const gridSize = { sizeX: 100, sizeY: 100 };

  // Center anchor in gridless dimensions mode
  const rect1 = { x: 450, y: 450, widthPx: 100, heightPx: 100 }; // center (500, 500)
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

  // Feet anchor keeps bottom-center pinned
  const feetRect = { x: 450, y: 400, widthPx: 100, heightPx: 100 }; // feet (500, 500)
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
  assert.equal(feetOut.y, 450); // 450 + 50 = 500 feet Y preserved
  assert.equal(feetOut.sort, 600);
  assert.deepEqual(getAnchorPoint({ x: feetOut.x, y: feetOut.y, widthPx: 50, heightPx: 50 }, "feet"), { x: 500, y: 500 });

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
