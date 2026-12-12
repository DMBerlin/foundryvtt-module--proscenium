import test from "node:test";
import assert from "node:assert/strict";

import {
  computeHoloGridGeometry,
  computeResizeScaleFromDelta,
  getEffectiveDepthStrength,
  getStandInHandleLayout,
  invertDepthWeight,
  MID_CLAMP_STATES,
  resolveMidCurveTag,
  solveDepthStrengthFromMidScale
} from "../scripts/calibration-geometry.mjs";
import { ANCHOR_MODES, CURVE_TYPES, SCALE_BOUNDS } from "../scripts/constants.mjs";
import { computeScaleAtY, evaluateDepthWeight } from "../scripts/perspective.mjs";

const DIMS = { sceneX: 0, sceneY: 0, sceneWidth: 2000, sceneHeight: 1000 };

test("getEffectiveDepthStrength treats linear curve as 0 even when depthStrength is non-zero", () => {
  assert.equal(getEffectiveDepthStrength({ curve: CURVE_TYPES.LINEAR, depthStrength: 4.5 }), 0);
  assert.equal(getEffectiveDepthStrength({ curve: CURVE_TYPES.PERSPECTIVE, depthStrength: 2.5 }), 2.5);
  assert.equal(getEffectiveDepthStrength({ curve: CURVE_TYPES.PERSPECTIVE, depthStrength: 99 }), 20);
});

test("invertDepthWeight round-trips evaluateDepthWeight across k values", () => {
  for ( const k of [0, 0.5, 2, 6, 20] ) {
    for ( const t of [0, 0.2, 0.5, 0.8, 1] ) {
      const w = evaluateDepthWeight(t, CURVE_TYPES.PERSPECTIVE, k);
      const tBack = invertDepthWeight(w, k);
      assert.ok(Math.abs(tBack - t) < 1e-9, `k=${k} t=${t} back=${tBack}`);
    }
  }
});

test("computeHoloGridGeometry compresses rungs near Far (smaller scale) and inverts when minScale > maxScale", () => {
  const normal = computeHoloGridGeometry({
    horizonY: 0.2, foregroundY: 0.9, minScale: 0.35, maxScale: 1.35,
    curve: CURVE_TYPES.PERSPECTIVE, depthStrength: 2
  }, DIMS, { rows: 6, columns: 6 });

  assert.ok(normal);
  assert.equal(normal.rungs.length, 7);
  assert.equal(normal.columns.length, 7);

  // Gaps strictly increase from Far (t=0) toward Near (t=1)
  const gaps = [];
  for ( let i = 1; i < normal.rungs.length; i++ ) {
    gaps.push(normal.rungs[i].t - normal.rungs[i - 1].t);
  }
  for ( let i = 1; i < gaps.length; i++ ) {
    assert.ok(gaps[i] > gaps[i - 1], `expected rung gap ${i} (${gaps[i]}) > gap ${i - 1} (${gaps[i - 1]})`);
  }

  // Inverted scales (minScale > maxScale): gaps strictly decrease toward Near (smaller scale)
  const inverted = computeHoloGridGeometry({
    horizonY: 0.2, foregroundY: 0.9, minScale: 1.35, maxScale: 0.35,
    curve: CURVE_TYPES.PERSPECTIVE, depthStrength: 2
  }, DIMS, { rows: 6, columns: 6 });
  const invGaps = [];
  for ( let i = 1; i < inverted.rungs.length; i++ ) {
    invGaps.push(inverted.rungs[i].t - inverted.rungs[i - 1].t);
  }
  for ( let i = 1; i < invGaps.length; i++ ) {
    assert.ok(invGaps[i] < invGaps[i - 1], `expected inverted rung gap ${i} (${invGaps[i]}) < gap ${i - 1} (${invGaps[i - 1]})`);
  }
});

test("computeHoloGridGeometry columns match actual s(t) scale at midpoint and handle equal or coincident planes", () => {
  const cfg = {
    horizonY: 0.2, foregroundY: 0.8, minScale: 0.35, maxScale: 1.35,
    curve: CURVE_TYPES.PERSPECTIVE, depthStrength: 2
  };
  const grid = computeHoloGridGeometry(cfg, DIMS, { rows: 6, columns: 6, columnSamples: 16 });
  const midY = 500;
  const leftEdge = grid.columns[0].points.find(p => Math.abs(p.y - midY) < 1e-6);
  const rightEdge = grid.columns[6].points.find(p => Math.abs(p.y - midY) < 1e-6);
  const nearWidth = grid.rungs[6].x2 - grid.rungs[6].x1;
  const midWidth = rightEdge.x - leftEdge.x;
  const expectedRatio = computeScaleAtY(midY, cfg, DIMS).scale / cfg.maxScale;
  assert.ok(Math.abs((midWidth / nearWidth) - expectedRatio) < 1e-4);

  // Equal scales produce uniform rung spacing
  const flat = computeHoloGridGeometry({
    horizonY: 0.2, foregroundY: 0.8, minScale: 1, maxScale: 1,
    curve: CURVE_TYPES.PERSPECTIVE, depthStrength: 4
  }, DIMS, { rows: 4 });
  assert.deepEqual(flat.rungs.map(r => r.t), [0, 0.25, 0.5, 0.75, 1]);

  // Coincident planes return null
  assert.equal(computeHoloGridGeometry({
    horizonY: 0.5, foregroundY: 0.5, minScale: 0.5, maxScale: 1.5,
    curve: CURVE_TYPES.PERSPECTIVE, depthStrength: 2
  }, DIMS), null);
});

test("solveDepthStrengthFromMidScale round-trips and never jumps to linear at minScale or below", () => {
  for ( const k of [0.5, 2, 5.5, 12, 20] ) {
    const midScale = 0.35 + ((1.35 - 0.35) * evaluateDepthWeight(0.5, CURVE_TYPES.PERSPECTIVE, k));
    const solved = solveDepthStrengthFromMidScale(midScale, 0.35, 1.35);
    assert.equal(solved.curve, CURVE_TYPES.PERSPECTIVE);
    assert.ok(Math.abs(solved.depthStrength - k) < 0.02, `expected ${k}, got ${solved.depthStrength}`);
  }

  // Shrinking to or past minScale (w <= 0) must clamp at max compression (k = 20), NEVER jump to k = 0
  assert.deepEqual(solveDepthStrengthFromMidScale(0.35, 0.35, 1.35), {
    depthStrength: 20, curve: CURVE_TYPES.PERSPECTIVE, clampedAt: "max"
  });
  assert.deepEqual(solveDepthStrengthFromMidScale(0.1, 0.35, 1.35), {
    depthStrength: 20, curve: CURVE_TYPES.PERSPECTIVE, clampedAt: "max"
  });

  // Expanding to or past average (w >= 0.5) clamps cleanly to Linear (k = 0)
  assert.deepEqual(solveDepthStrengthFromMidScale(0.85, 0.35, 1.35), {
    depthStrength: 0, curve: CURVE_TYPES.LINEAR, clampedAt: "linear"
  });
  assert.deepEqual(solveDepthStrengthFromMidScale(1.2, 0.35, 1.35), {
    depthStrength: 0, curve: CURVE_TYPES.LINEAR, clampedAt: "linear"
  });

  // Inverted scales (minScale > maxScale) work symmetrically
  const invAtMin = solveDepthStrengthFromMidScale(1.35, 1.35, 0.35);
  assert.equal(invAtMin.depthStrength, 20);
  const invAtLinear = solveDepthStrengthFromMidScale(0.85, 1.35, 0.35);
  assert.equal(invAtLinear.depthStrength, 0);
  assert.equal(invAtLinear.curve, CURVE_TYPES.LINEAR);

  // Equal scales return null
  assert.equal(solveDepthStrengthFromMidScale(1, 1, 1), null);
});

test("computeResizeScaleFromDelta is jump-free, respects hex linearAxis, and clamps bounds", () => {
  // Zero delta keeps startScale verbatim
  assert.equal(computeResizeScaleFromDelta({
    startScale: 0.75, anchorToCornerX: 50, anchorToCornerY: -50, deltaX: 0, deltaY: 0
  }), 0.75);

  // Doubling the corner vector doubles the scale
  assert.equal(computeResizeScaleFromDelta({
    startScale: 0.5, anchorToCornerX: 50, anchorToCornerY: -50, deltaX: 50, deltaY: -50
  }), 1);

  // Hex linearAxis ignores the non-linear packed axis
  assert.equal(computeResizeScaleFromDelta({
    startScale: 1, anchorToCornerX: 50, anchorToCornerY: -100, deltaX: 999, deltaY: -50, linearAxis: "y"
  }), 1.5);
  assert.equal(computeResizeScaleFromDelta({
    startScale: 1, anchorToCornerX: 50, anchorToCornerY: -100, deltaX: 25, deltaY: -999, linearAxis: "x"
  }), 1.5);

  // Clamps to SCALE_BOUNDS and supports unrounded continuous output for Midway
  assert.equal(computeResizeScaleFromDelta({
    startScale: 0.5, anchorToCornerX: 50, anchorToCornerY: -50, deltaX: -200, deltaY: 200
  }), SCALE_BOUNDS.MIN);
  assert.equal(computeResizeScaleFromDelta({
    startScale: 5, anchorToCornerX: 50, anchorToCornerY: -50, deltaX: 500, deltaY: -500
  }), SCALE_BOUNDS.MAX);
  const unrounded = computeResizeScaleFromDelta({
    startScale: 0.5, anchorToCornerX: 100, anchorToCornerY: 0, deltaX: 1, deltaY: 0, roundDecimals: null
  });
  assert.ok(Math.abs(unrounded - 0.505) < 1e-9);
});

test("getStandInHandleLayout adapts to CENTER, FEET, and compact zoomed-out tokens", () => {
  const center = getStandInHandleLayout({ widthPx: 100, heightPx: 100, anchorMode: ANCHOR_MODES.CENTER, zoom: 1 });
  assert.deepEqual(center.map(h => h.id), ["tl", "tr", "bl", "br"]);

  // FEET places handles only at the top corners (never on the floor line y = 0)
  const feet = getStandInHandleLayout({ widthPx: 100, heightPx: 100, anchorMode: ANCHOR_MODES.FEET, zoom: 1 });
  assert.deepEqual(feet.map(h => h.id), ["tl", "tr"]);
  assert.ok(feet.every(h => h.y < -100));

  // Small on-screen token (< 24px) collapses to a single external top-right handle
  const compact = getStandInHandleLayout({ widthPx: 40, heightPx: 40, anchorMode: ANCHOR_MODES.CENTER, zoom: 0.4 });
  assert.deepEqual(compact.map(h => h.id), ["tr"]);
  assert.ok(compact[0].x > 20);
  assert.ok(compact[0].y < -20);
});

test("unrounded Midway seed stays drift-free at zero delta even when Far and Near are close", () => {
  const minScale = 0.35;
  const maxScale = 0.37;
  const k = 17;
  const exactMid = minScale + ((maxScale - minScale) / (2 + k));
  const targetAtZeroDelta = computeResizeScaleFromDelta({
    startScale: exactMid,
    anchorToCornerX: 50,
    anchorToCornerY: -50,
    deltaX: 0,
    deltaY: 0,
    roundDecimals: null
  });
  const solved = solveDepthStrengthFromMidScale(targetAtZeroDelta, minScale, maxScale);
  assert.equal(solved.depthStrength, 17);
  assert.equal(solved.curve, CURVE_TYPES.PERSPECTIVE);
  assert.equal(solved.clampedAt, null);
});

test("applyCalibrationToSceneConfig hands off high depthStrength (20) cleanly to RANGE-PICKER", async () => {
  const { applyCalibrationToSceneConfig } = await import("../scripts/scene-config.mjs");
  const fields = new Map();
  const makeControl = (name, tagName = "INPUT", type = "number") => {
    const ctrl = {
      name,
      tagName,
      type,
      value: "",
      checked: false,
      events: [],
      dispatchEvent(ev) {
        this.events.push(ev.type);
      }
    };
    fields.set(name, ctrl);
    return ctrl;
  };
  const minCtrl = makeControl("flags.proscenium.minScale");
  const maxCtrl = makeControl("flags.proscenium.maxScale");
  const growthCtrl = makeControl("flags.proscenium.depthStrength", "RANGE-PICKER", undefined);
  const curveCtrl = makeControl("flags.proscenium.curve", "INPUT", "hidden");

  const fieldset = {
    querySelector: sel => {
      const m = sel.match(/\[name="([^"]+)"\]/);
      return m ? (fields.get(m[1]) ?? null) : null;
    }
  };
  const app = {
    element: {
      querySelector: sel => (sel === "fieldset.proscenium-scene-config" ? fieldset : null)
    }
  };

  applyCalibrationToSceneConfig(app, {
    minScale: 0.35,
    maxScale: 2.5,
    depthStrength: 20,
    curve: CURVE_TYPES.PERSPECTIVE
  });

  assert.equal(minCtrl.value, "0.35");
  assert.equal(maxCtrl.value, "2.5");
  assert.equal(growthCtrl.value, "20");
  assert.equal(curveCtrl.value, CURVE_TYPES.PERSPECTIVE);
});

test("resolveMidCurveTag maps locked, max clamp, linear clamp, linear, and normal states accurately", () => {
  assert.deepEqual(
    resolveMidCurveTag({ canResize: false, clampedAt: null, kEff: 2 }),
    { key: "PROSCENIUM.Canvas.MidResizeLockedTag" }
  );
  assert.deepEqual(
    resolveMidCurveTag({ canResize: true, clampedAt: MID_CLAMP_STATES.MAX, kEff: 20 }),
    { key: "PROSCENIUM.Canvas.CurveMaxLimitTag", formatValue: "20.0" }
  );
  assert.deepEqual(
    resolveMidCurveTag({ canResize: true, clampedAt: MID_CLAMP_STATES.LINEAR, kEff: 0 }),
    { key: "PROSCENIUM.Canvas.CurveLinearLimitTag" }
  );
  assert.deepEqual(
    resolveMidCurveTag({ canResize: true, clampedAt: null, kEff: 0 }),
    { key: "PROSCENIUM.Canvas.CurveLinearTag" }
  );
  assert.deepEqual(
    resolveMidCurveTag({ canResize: true, clampedAt: null, kEff: 3.5 }),
    { key: "PROSCENIUM.Canvas.CurveTag", formatValue: "3.5" }
  );
});


