/**
 * Pure geometry used to tell which part of a requested movement the core actually accepted.
 * No Foundry globals: every function is testable in Node.
 */

/** Tolerance for comparing grid-unit sizes. */
export const DIMENSION_EPSILON = 1e-6;

/** Pixel tolerance for points the core interpolates along a segment (it rounds x/y to integers). */
export const POSITION_TOLERANCE_PX = 2;

/**
 * @typedef {{x: number, y: number, width: number, height: number}} Footprint
 * @typedef {(placement: Footprint) => {x: number, y: number}} CenterFn
 */

/**
 * Whether two sizes match. Omitted expected fields fall back to `fallback`.
 * @param {{width: number, height: number}} actual
 * @param {{width?: number, height?: number}} expected
 * @param {{width: number, height: number}} [fallback]
 */
export function sameSize(actual, expected, fallback = actual) {
  return (Math.abs(actual.width - (expected.width ?? fallback.width)) < DIMENSION_EPSILON)
    && (Math.abs(actual.height - (expected.height ?? fallback.height)) < DIMENSION_EPSILON);
}

/**
 * Whether an accepted footprint is exactly an expected displacement target.
 * @param {Footprint} a
 * @param {Footprint} b
 */
export function sameFootprint(a, b) {
  return (Math.round(a.x) === Math.round(b.x)) && (Math.round(a.y) === Math.round(b.y)) && sameSize(a, b);
}

/**
 * Resolve partial waypoints the way the core does: every omitted field is inherited from the previous waypoint,
 * and the first one inherits from the token's current placement (foundry.mjs, TokenDocument movement cleaning).
 * @template {Footprint & {elevation: number, level: string|null}} P
 * @param {P} origin
 * @param {Partial<P>[]} waypoints
 * @returns {P[]}
 */
export function resolveWaypoints(origin, waypoints) {
  let previous = origin;
  return waypoints.map(wp => {
    const resolved = { ...previous };
    for ( const key of Object.keys(origin) ) {
      if ( wp[key] !== undefined ) resolved[key] = wp[key];
    }
    previous = resolved;
    return resolved;
  });
}

/**
 * The footprint whose anchor a resolved waypoint keeps. A waypoint that changes size without giving a position
 * (Token Configuration submits only the edited fields) inherits the previous top-left, so its anchor is pinned with
 * the previous size; a waypoint with an explicit position (`TokenDocument#resize` re-centers it) already places
 * its own footprint.
 * @template {Footprint} P
 * @param {Partial<P>} raw        The waypoint as requested
 * @param {P} resolved            The same waypoint after {@link resolveWaypoints}
 * @param {P} previous            The resolved waypoint before it, or the token's placement
 * @returns {P}
 */
export function getAnchorFootprint(raw, resolved, previous) {
  if ( (raw.x !== undefined) || (raw.y !== undefined) ) return resolved;
  return { ...resolved, width: previous.width, height: previous.height };
}

/**
 * The size each waypoint asks for, per axis: only fields a waypoint sets to a value different from the size it
 * inherits count as a resize, so a one-axis edit never rewrites the other axis.
 * @param {Partial<Footprint>[]} waypoints  The waypoints as requested
 * @param {Footprint[]} resolved            The same waypoints after {@link resolveWaypoints}
 * @param {Footprint} origin
 * @returns {({width?: number, height?: number}|null)[]}
 */
export function getSizeEdits(waypoints, resolved, origin) {
  return waypoints.map((raw, i) => {
    const previous = resolved[i - 1] ?? origin;
    const edit = {};
    if ( (raw.width !== undefined) && (raw.width !== previous.width) ) edit.width = raw.width;
    if ( (raw.height !== undefined) && (raw.height !== previous.height) ) edit.height = raw.height;
    return Object.keys(edit).length ? edit : null;
  });
}

/**
 * The segments of a waypoint path, resolving omitted waypoint fields from the previous point like the core does.
 * `from` and `to` are pivot centers in pixels; `end` is the waypoint's rounded top-left position.
 * @param {Footprint} origin       The token's current placement
 * @param {Partial<Footprint>[]} waypoints
 * @param {CenterFn} centerOf      Pivot of a placement (the core uses `TokenDocument#getCenterPoint`)
 */
export function getSegments(origin, waypoints, centerOf) {
  let previous = { x: origin.x, y: origin.y, width: origin.width, height: origin.height };
  return waypoints.map(wp => {
    const current = {
      x: wp.x ?? previous.x,
      y: wp.y ?? previous.y,
      width: wp.width ?? previous.width,
      height: wp.height ?? previous.height
    };
    const segment = {
      from: centerOf(previous),
      to: centerOf(current),
      end: { x: Math.round(current.x), y: Math.round(current.y) },
      size: { width: current.width, height: current.height }
    };
    previous = current;
    return segment;
  });
}

/**
 * Whether an accepted placement lies past the start of a movement segment. The core region segmenter moves the
 * token's pivot along a straight line and gives every point of a segment that segment's size (foundry.mjs,
 * TokenDocument#segmentizeRegionMovementPath), so only points beyond the previous waypoint carry the size
 * requested by the segment's waypoint.
 * @param {ReturnType<typeof getSegments>[number]|null} segment
 * @param {Footprint} placement
 * @param {CenterFn} centerOf
 */
export function isWithinSegment(segment, placement, centerOf) {
  if ( !segment ) return true;
  const { from, to, end } = segment;
  if ( (Math.round(placement.x) === end.x) && (Math.round(placement.y) === end.y) ) return true;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if ( length < POSITION_TOLERANCE_PX ) return true;
  const p = centerOf(placement);
  const along = (((p.x - from.x) * dx) + ((p.y - from.y) * dy)) / length;
  const across = Math.abs(((p.x - from.x) * dy) - ((p.y - from.y) * dx)) / length;
  return (across <= POSITION_TOLERANCE_PX) && (along > POSITION_TOLERANCE_PX)
    && (along <= length + POSITION_TOLERANCE_PX);
}

/**
 * @typedef {object} MovementOutcome
 * @property {"vetoed"|"planned"|"constrained"|"checkpoint"|"completed"|"unknown"} kind
 *   - vetoed: no movement fields were committed and the core recorded no movement
 *   - planned: the core kept every waypoint pending and committed no movement fields
 *   - constrained: a wall stopped the path somewhere along it and `pending` was emptied
 *   - checkpoint: the core stopped at a Region checkpoint and will resubmit the pending waypoints
 *   - completed: every waypoint was reached
 *   - unknown: movement fields were committed without a core movement record
 * @property {number} pendingCount  Explicit waypoints the core has not reached (the ones it resubmits on continuation)
 * @property {Footprint[]} [passed]   For a constrained or checkpoint move, the non-intermediate waypoints the core
 *   accepted, in order
 */

/**
 * Interpret the movement the core recorded for a token in `options._movement[id]` after `TokenDocument#_preUpdate`.
 * This is the only place that reads the core's movement operation, so prepare and reconcile agree on its meaning.
 * @param {object|undefined} move  The core movement operation, if any
 * @param {boolean} moved           Whether any movement field is still in the update
 * @returns {MovementOutcome}
 */
export function getMovementOutcome(move, moved) {
  const pendingCount = move?.pending?.waypoints?.filter(w => !w.intermediate).length ?? 0;
  if ( !move ) return { kind: moved ? "unknown" : "vetoed", pendingCount };
  if ( !moved ) return { kind: "planned", pendingCount };
  const passed = move.passed?.waypoints?.filter(w => !w.intermediate);
  const withPassed = passed ? { passed } : {};
  if ( move.constrained ) return { kind: "constrained", pendingCount: 0, ...withPassed };
  if ( pendingCount ) return { kind: "checkpoint", pendingCount, ...withPassed };
  return { kind: "completed", pendingCount };
}

/**
 * The index of the waypoint whose segment the core stopped in, or -1 when it stopped before the first one.
 * After a checkpoint with `p` of `n` explicit waypoints still pending, the token is on segment `n - p` or exactly at
 * the waypoint before it. A constrained move can stop anywhere, even off the line once the core snaps the stop to the
 * grid, and a checkpoint can share its position with the next waypoint, so whenever the core reports the accepted
 * path it is located by matching that path to the submitted waypoints in order.
 * @param {ReturnType<typeof getSegments>} segments
 * @param {MovementOutcome} outcome
 * @param {Footprint} placement  The accepted placement
 * @param {CenterFn} centerOf
 */
export function selectReachedWaypoint(segments, outcome, placement, centerOf) {
  const n = segments.length;
  switch ( outcome.kind ) {
    case "vetoed":
    case "planned":
      return -1;
    case "completed":
      return n - 1;
    case "constrained":
      if ( outcome.passed ) return matchAcceptedPath(segments, outcome.passed);
      for ( let k = n - 1; k >= 0; k-- ) if ( isWithinSegment(segments[k], placement, centerOf) ) return k;
      return -1;
  }
  if ( outcome.passed ) return matchAcceptedPath(segments, outcome.passed);
  const k = Math.min(Math.max(n - (outcome.pendingCount || 1), 0), n - 1);
  return isWithinSegment(segments[k], placement, centerOf) ? k : k - 1;
}

/**
 * Walk the accepted path in order: each waypoint that lands on the next submitted waypoint (same position and size)
 * reaches it, and a final one that does not is a stop the core inserted on the following leg, with that leg's size.
 * @param {ReturnType<typeof getSegments>} segments
 * @param {Footprint[]} passed
 */
function matchAcceptedPath(segments, passed) {
  let reached = 0;
  let atWaypoint = false;
  for ( const wp of passed ) {
    const segment = segments[reached];
    atWaypoint = Boolean(segment) && (Math.abs(wp.x - segment.end.x) <= 1) && (Math.abs(wp.y - segment.end.y) <= 1)
      && sameSize(wp, segment.size);
    if ( atWaypoint ) reached++;
  }
  if ( passed.length === 0 ) return -1;
  return atWaypoint ? reached - 1 : Math.min(reached, segments.length - 1);
}
