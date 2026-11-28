import test from "node:test";
import assert from "node:assert/strict";

import {
  getAnchorFootprint, getSegments, getSizeEdits, isWithinSegment, resolveWaypoints, sameFootprint, sameSize,
  getMovementOutcome, selectReachedWaypoint
} from "../scripts/movement-geometry.mjs";

const GRID = 100;
const getFinalSegment = (origin, waypoints, center) => getSegments(origin, waypoints, center).at(-1);
const centerOf = ({ x, y, width, height }) => ({ x: x + (width * GRID / 2), y: y + (height * GRID / 2) });

test("getFinalSegment inherits omitted waypoint fields and keeps the pivot across a resize", () => {
  const origin = { x: 450, y: 450, width: 1, height: 1 };
  const segment = getFinalSegment(origin, [{ y: 650 }, { x: 400, y: 800, width: 2, height: 2 }], centerOf);
  assert.deepEqual(segment.from, { x: 500, y: 700 });
  assert.deepEqual(segment.to, { x: 500, y: 900 });
  assert.deepEqual(segment.end, { x: 400, y: 800 });
  assert.deepEqual(getFinalSegment(origin, [{ x: 450, y: 650, width: 2, height: 2 }], centerOf).from, { x: 500, y: 500 });
});

test("isWithinSegment accepts the endpoint and interior points, and rejects the start and other legs", () => {
  const segment = getFinalSegment({ x: 450, y: 450, width: 1, height: 1 }, [{ y: 650 }, { x: 400, y: 800, width: 2, height: 2 }], centerOf);
  assert.equal(isWithinSegment(segment, { x: 400, y: 800, width: 2, height: 2 }, centerOf), true);
  assert.equal(isWithinSegment(segment, { x: 400, y: 700, width: 2, height: 2 }, centerOf), true);
  assert.equal(isWithinSegment(segment, { x: 400, y: 600, width: 2, height: 2 }, centerOf), false);
  assert.equal(isWithinSegment(segment, { x: 450, y: 550, width: 1, height: 1 }, centerOf), false);
  assert.equal(isWithinSegment(segment, { x: 300, y: 700, width: 2, height: 2 }, centerOf), false);
  assert.equal(isWithinSegment(null, { x: 0, y: 0, width: 1, height: 1 }, centerOf), true);
});

test("isWithinSegment treats a resize in place as reached only at its endpoint", () => {
  const segment = getFinalSegment({ x: 450, y: 450, width: 1, height: 1 }, [{ x: 400, y: 400, width: 2, height: 2 }], centerOf);
  assert.equal(segment.from.x, segment.to.x);
  assert.equal(isWithinSegment(segment, { x: 400, y: 400, width: 2, height: 2 }, centerOf), true);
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

test("getSizeEdits reports only the axes a waypoint changes, and selectReachedWaypoint finds the segment the core stopped in", () => {
  const origin = { x: 450, y: 450, width: 1, height: 1, elevation: 0, level: null };
  const raw = [{ x: 450, y: 550, width: 2 }, { y: 650, width: 2, height: 1 }, { y: 750, height: 3 }];
  const resolved = resolveWaypoints(origin, raw);
  assert.deepEqual(getSizeEdits(raw, resolved, origin), [{ width: 2 }, null, { height: 3 }]);

  const segments = getSegments(origin, resolved, centerOf);
  const at = (y, width, height) => ({ x: 450, y, width, height });
  const pending = count => ({ pending: { waypoints: Array.from({ length: count }, () => ({})) } });
  const reached = (move, moved, placement) => selectReachedWaypoint(segments, getMovementOutcome(move, moved),
    placement, centerOf);
  assert.equal(reached(pending(0), true, at(750, 2, 3)), 2);
  assert.equal(reached(pending(2), true, at(580, 2, 1)), 1);
  assert.equal(reached(pending(2), true, at(550, 2, 1)), 0);
  assert.equal(reached(pending(3), true, at(450, 1, 1)), -1);
  assert.equal(reached(undefined, true, at(750, 2, 3)), 2);
  // A wall empties `pending`, so a constrained stop is located by its position alone
  const wall = { constrained: true, pending: { waypoints: [] } };
  assert.equal(reached(wall, true, at(580, 2, 1)), 1);
  assert.equal(reached(wall, true, at(550, 2, 1)), 0);
  assert.equal(reached(wall, true, at(450, 1, 1)), -1);
  // With the accepted path, a stop the core snapped off the line is matched to the leg that produced it
  const snapped = (...passed) => ({ constrained: true, pending: { waypoints: [] }, passed: { waypoints: passed } });
  assert.equal(reached(snapped(at(550, 2, 1), { ...at(600, 2, 1), x: 430 }), true, at(600, 2, 1)), 1);
  assert.equal(reached(snapped({ ...at(500, 2, 1), x: 470 }), true, at(500, 2, 1)), 0);
  assert.equal(reached(snapped(at(550, 2, 1), { ...at(560, 1, 1), intermediate: true }), true, at(550, 2, 1)), 0);
  // At a checkpoint the accepted path tells an endpoint from a next waypoint that only changes size or elevation
  const inPlace = getSegments(origin, resolveWaypoints(origin, [{ x: 500, y: 500, width: 2, height: 2 },
    { elevation: 10, width: 3, height: 3 }]), centerOf);
  const checkpoint = (...passed) => ({ pending: { waypoints: [{}] }, passed: { waypoints: passed } });
  const stop = { x: 500, y: 500, width: 2, height: 2 };
  assert.equal(selectReachedWaypoint(inPlace, getMovementOutcome(checkpoint(stop), true), stop, centerOf), 0);
  // A Region checkpoint one pixel into a leg already carries that leg's size
  assert.equal(reached({ ...checkpoint(at(550, 2, 1), at(551, 2, 1)), pending: { waypoints: [{}, {}] } }, true,
    at(551, 2, 1)), 1);
  // Planned and vetoed moves reach nothing; intermediate waypoints are not counted as pending
  assert.deepEqual(getMovementOutcome(pending(3), false), { kind: "planned", pendingCount: 3 });
  assert.deepEqual(getMovementOutcome(undefined, false), { kind: "vetoed", pendingCount: 0 });
  assert.equal(getMovementOutcome({ pending: { waypoints: [{ intermediate: true }, {}] } }, true).pendingCount, 1);
});
