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
 * The last segment of a waypoint path, resolving omitted waypoint fields from the previous point like the core does.
 * `from` and `to` are pivot centers in pixels; `end` is the final waypoint's rounded top-left position.
 * @param {Footprint} origin       The token's current placement
 * @param {Partial<Footprint>[]} waypoints
 * @param {CenterFn} centerOf      Pivot of a placement (the core uses `TokenDocument#getCenterPoint`)
 */
export function getFinalSegment(origin, waypoints, centerOf) {
  let previous = { x: origin.x, y: origin.y, width: origin.width, height: origin.height };
  let from = previous;
  for ( const wp of waypoints ) {
    from = previous;
    previous = {
      x: wp.x ?? previous.x,
      y: wp.y ?? previous.y,
      width: wp.width ?? previous.width,
      height: wp.height ?? previous.height
    };
  }
  return {
    from: centerOf(from),
    to: centerOf(previous),
    end: { x: Math.round(previous.x), y: Math.round(previous.y) }
  };
}

/**
 * Whether an accepted placement lies past the start of the final movement segment. The core region segmenter
 * moves the token's pivot along a straight line and gives every point of a segment that segment's size
 * (foundry.mjs, TokenDocument#segmentizeRegionMovementPath), so only points beyond the previous waypoint carry
 * the size requested by the final waypoint.
 * @param {ReturnType<typeof getFinalSegment>|null} segment
 * @param {Footprint} placement
 * @param {CenterFn} centerOf
 */
export function isWithinFinalSegment(segment, placement, centerOf) {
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
