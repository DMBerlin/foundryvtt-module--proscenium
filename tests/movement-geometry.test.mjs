import test from "node:test";
import assert from "node:assert/strict";

import {
  getAnchorFootprint, getFinalSegment, isWithinFinalSegment, resolveWaypoints, sameFootprint, sameSize
} from "../scripts/movement-geometry.mjs";

const GRID = 100;
const centerOf = ({ x, y, width, height }) => ({ x: x + (width * GRID / 2), y: y + (height * GRID / 2) });

test("getFinalSegment inherits omitted waypoint fields and keeps the pivot across a resize", () => {
  const origin = { x: 450, y: 450, width: 1, height: 1 };
  const segment = getFinalSegment(origin, [{ y: 650 }, { x: 400, y: 800, width: 2, height: 2 }], centerOf);
  assert.deepEqual(segment.from, { x: 500, y: 700 });
  assert.deepEqual(segment.to, { x: 500, y: 900 });
  assert.deepEqual(segment.end, { x: 400, y: 800 });
  assert.deepEqual(getFinalSegment(origin, [{ x: 450, y: 650, width: 2, height: 2 }], centerOf).from, { x: 500, y: 500 });
});

test("isWithinFinalSegment accepts the endpoint and interior points, and rejects the start and other legs", () => {
  const segment = getFinalSegment({ x: 450, y: 450, width: 1, height: 1 }, [{ y: 650 }, { x: 400, y: 800, width: 2, height: 2 }], centerOf);
  assert.equal(isWithinFinalSegment(segment, { x: 400, y: 800, width: 2, height: 2 }, centerOf), true);
  assert.equal(isWithinFinalSegment(segment, { x: 400, y: 700, width: 2, height: 2 }, centerOf), true);
  assert.equal(isWithinFinalSegment(segment, { x: 400, y: 600, width: 2, height: 2 }, centerOf), false);
  assert.equal(isWithinFinalSegment(segment, { x: 450, y: 550, width: 1, height: 1 }, centerOf), false);
  assert.equal(isWithinFinalSegment(segment, { x: 300, y: 700, width: 2, height: 2 }, centerOf), false);
  assert.equal(isWithinFinalSegment(null, { x: 0, y: 0, width: 1, height: 1 }, centerOf), true);
});

test("isWithinFinalSegment treats a resize in place as reached only at its endpoint", () => {
  const segment = getFinalSegment({ x: 450, y: 450, width: 1, height: 1 }, [{ x: 400, y: 400, width: 2, height: 2 }], centerOf);
  assert.equal(segment.from.x, segment.to.x);
  assert.equal(isWithinFinalSegment(segment, { x: 400, y: 400, width: 2, height: 2 }, centerOf), true);
});

test("sameFootprint compares positions exactly after rounding and sizes within epsilon", () => {
  const target = { x: 450, y: 150, width: 1, height: 1 };
  assert.equal(sameFootprint({ x: 450.2, y: 149.8, width: 1 + 1e-9, height: 1 }, target), true);
  assert.equal(sameFootprint({ x: 451, y: 150, width: 1, height: 1 }, target), false);
  assert.equal(sameSize({ width: 1.5, height: 1 }, { width: 1.5 }, { width: 9, height: 1 }), true);
});

test("resolveWaypoints inherits from the previous waypoint and getAnchorFootprint pins only position-less resizes", () => {
  const origin = { x: 450, y: 450, width: 1, height: 1, elevation: 0, level: null };
  const [a, b] = resolveWaypoints(origin, [{ x: 600, elevation: 5 }, { width: 2, height: 2 }]);
  assert.deepEqual(b, { x: 600, y: 450, width: 2, height: 2, elevation: 5, level: null });
  assert.deepEqual(getAnchorFootprint({ width: 2, height: 2 }, b, a), { ...b, width: 1, height: 1 });
  assert.equal(getAnchorFootprint({ x: 550, width: 2, height: 2 }, b, a), b);
});
