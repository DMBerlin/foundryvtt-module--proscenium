import { ANCHOR_MODES, MODULE_ID, SCALE_BOUNDS, SCALING_MODES } from "./constants.mjs";
import {
  applyDepthZone,
  clampNumber,
  computeScaleAtY,
  computeTokenPerspectiveTransform,
  getAnchorPoint,
  normalizeSceneConfig,
  resolveEffectiveScalingTarget,
  roundTo
} from "./perspective.mjs";
import {
  getAnchorFootprint,
  getSegments,
  getSizeEdits,
  resolveWaypoints,
  sameFootprint,
  sameSize,
  getMovementOutcome,
  selectReachedWaypoint
} from "./movement-geometry.mjs";

const DEPTH_ZONE_TYPE = `${MODULE_ID}.depthZone`;

/** Fallback for `TokenDocument.MOVEMENT_FIELDS` outside Foundry (unit tests). */
const FALLBACK_MOVEMENT_FIELDS = Object.freeze(["x", "y", "elevation", "width", "height", "depth", "shape", "level"]);

/**
 * `changed` objects already rewritten by {@link prepareTokenPerspectiveUpdate}, so a re-entrant call
 * on the same update entry never applies perspective twice.
 * @type {WeakSet<object>}
 */
const preparedChanges = new WeakSet();
/**
 * Token flag holding the resize intent of a movement the core split at a Region checkpoint or kept as planned:
 * `{movementId, sizes}`, the base width and height from each remaining waypoint on. The core resubmits the remaining (already perspective-adjusted) waypoints with
 * that ID as `_movementArguments.movementId`, possibly from another owner's client, so the intent lives on the token.
 */
const PENDING_RESIZE_FLAG = "pendingResize";
/**
 * Token flag listing `{movementId, width, height}`: the base size in effect before a recorded movement changed it,
 * so rewinding that movement with `TokenDocument#revertRecordedMovement` brings the base back with it. Entries live
 * exactly as long as their movement stays in the core's `_movementHistory`.
 */
const BASE_HISTORY_FLAG = "baseHistory";
/** Internal movement bookkeeping flags; never part of the public flag contract and never copied to new tokens. */
const MOVEMENT_FLAGS = Object.freeze([PENDING_RESIZE_FLAG, BASE_HISTORY_FLAG]);

const RESTORE_VETOED_KEY = "PROSCENIUM.Notifications.RestoreVetoed";
const UNDO_VETOED_KEY = "PROSCENIUM.Notifications.UndoVetoed";

/** Batch update options used for every Proscenium-originated scene sync. */
const SCENE_SYNC_OPTIONS = Object.freeze({
  prosceniumSkip: true,
  method: "config",
  autoRotate: false,
  showRuler: false,
  constrainOptions: { ignoreWalls: true, ignoreCost: true }
});

/**
 * Read normalized Proscenium config from a Scene document.
 * @param {Scene|null|undefined} scene
 */
export function getSceneConfig(scene) {
  return normalizeSceneConfig(scene?.flags?.[MODULE_ID]);
}

/**
 * Whether a token has opted out of Proscenium via `flags.proscenium.exclude`.
 * @param {TokenDocument|object} tokenDoc
 * @returns {boolean}
 */
export function isTokenExcluded(tokenDoc) {
  const source = tokenDoc?._source ?? tokenDoc;
  return source?.flags?.[MODULE_ID]?.exclude === true;
}

/**
 * Read a TokenDocument's unscaled base dimensions, texture scale, and sort order.
 * @param {TokenDocument} tokenDoc
 * @returns {{width: number, height: number, scaleX: number, scaleY: number, sort: number}}
 */
export function getBaseTokenMetrics(tokenDoc) {
  const stored = tokenDoc.getFlag?.(MODULE_ID, "base") ?? tokenDoc.flags?.[MODULE_ID]?.base;
  const source = tokenDoc._source ?? tokenDoc;
  const fallbackSort = Number.isFinite(Number(source.sort)) ? Math.round(Number(source.sort)) : 0;

  if ( stored && Number.isFinite(Number(stored.width)) && Number.isFinite(Number(stored.height)) ) {
    return {
      width: Math.max(SCALE_BOUNDS.MIN, Number(stored.width)),
      height: Math.max(SCALE_BOUNDS.MIN, Number(stored.height)),
      scaleX: Number.isFinite(Number(stored.scaleX)) ? Number(stored.scaleX) : 1,
      scaleY: Number.isFinite(Number(stored.scaleY)) ? Number(stored.scaleY) : 1,
      sort: Number.isFinite(Number(stored.sort)) ? Math.round(Number(stored.sort)) : fallbackSort
    };
  }

  return {
    width: Math.max(SCALE_BOUNDS.MIN, Number(source.width ?? 1)),
    height: Math.max(SCALE_BOUNDS.MIN, Number(source.height ?? 1)),
    scaleX: Number.isFinite(Number(source.texture?.scaleX)) ? Number(source.texture.scaleX) : 1,
    scaleY: Number.isFinite(Number(source.texture?.scaleY)) ? Number(source.texture.scaleY) : 1,
    sort: fallbackSort
  };
}

/**
 * Find the highest-priority active Proscenium Depth Zone RegionBehavior containing a point.
 * Ties are broken deterministically by region/behavior ID.
 * @param {Scene} scene
 * @param {{x: number, y: number}} point
 * @param {number} [elevation=0]
 * @param {string|null} [levelId=null]
 * @returns {{behavior: RegionBehavior, region: RegionDocument}|null}
 */
export function findActiveDepthZone(scene, point, elevation = 0, levelId = null) {
  if ( !scene?.regions?.size ) return null;
  const activeCanvas = globalThis.canvas;
  const effectiveLevelId = levelId
    ?? (activeCanvas?.scene?.id === scene.id ? activeCanvas.level?.id : null)
    ?? scene.initialLevel?.id
    ?? null;

  let best = null;
  let bestPriority = -Infinity;
  let bestTieKey = "";

  for ( const region of scene.regions ) {
    if ( effectiveLevelId ) {
      const inLevel = typeof region.includedInLevel === "function"
        ? region.includedInLevel(effectiveLevelId)
        : (!region.levels?.size || region.levels.has(effectiveLevelId));
      if ( !inLevel ) continue;
    }

    const behaviors = region.behaviors?.filter(b => (b.type === DEPTH_ZONE_TYPE) && !b.disabled) ?? [];
    if ( !behaviors.length ) continue;

    let inside = false;
    try {
      inside = region.testPoint({ x: point.x, y: point.y, elevation });
    } catch {
      inside = false;
    }
    if ( !inside ) continue;

    for ( const behavior of behaviors ) {
      const priority = Number(behavior.system?.priority ?? 0);
      const tieKey = `${region.id ?? ""}:${behavior.id ?? ""}`;
      if ( (priority > bestPriority) || ((priority === bestPriority) && (tieKey > bestTieKey)) ) {
        bestPriority = priority;
        bestTieKey = tieKey;
        best = { behavior, region };
      }
    }
  }

  return best;
}

/**
 * Resolve final perspective scale, sort direction, and sort offset for a given scene point.
 *
 * Fires the mutable `proscenium.resolveScale` hook so other packages can adjust the result
 * (e.g. scale flying tokens by elevation). Listeners must be synchronous and side-effect free.
 * @param {Scene} scene
 * @param {{x: number, y: number}} anchor
 * @param {number} [elevation=0]
 * @param {string|null} [levelId=null]
 * @param {ReturnType<typeof normalizeSceneConfig>} [config]
 * @returns {{scale: number, sortOffset: number, inverted: boolean, zone: RegionBehavior|null}}
 */
export function resolveScaleAtAnchor(scene, anchor, elevation = 0, levelId = null, config = getSceneConfig(scene)) {
  const base = computeScaleAtY(anchor.y, config, scene.dimensions);
  const match = findActiveDepthZone(scene, anchor, elevation, levelId);
  let result;
  if ( match ) {
    const bounds = match.region.bounds
      ? { y: match.region.bounds.y, height: match.region.bounds.height }
      : null;
    const zoned = applyDepthZone(match.behavior.system, base.scale, anchor.y, bounds);
    result = { scale: zoned.scale, sortOffset: zoned.sortOffset, inverted: base.inverted, zone: match.behavior };
  } else {
    result = { scale: base.scale, sortOffset: 0, inverted: base.inverted, zone: null };
  }

  const resolved = { scale: result.scale, sortOffset: result.sortOffset };
  globalThis.Hooks?.callAll?.(`${MODULE_ID}.resolveScale`, { scene, anchor, elevation, levelId, config, result });
  const isValid = value => (typeof value === "number") && Number.isFinite(value);
  result.scale = clampNumber(isValid(result.scale) ? result.scale : resolved.scale, SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX);
  result.sortOffset = isValid(result.sortOffset) ? result.sortOffset : resolved.sortOffset;
  return result;
}

/**
 * Compute target grid pixel size from scene.
 * @param {Scene} scene
 * @returns {{sizeX: number, sizeY: number, isGridless: boolean}}
 */
function getSceneGridMetrics(scene) {
  const sizeX = Math.max(1, Number(scene?.grid?.sizeX ?? scene?.grid?.size ?? 100));
  const sizeY = Math.max(1, Number(scene?.grid?.sizeY ?? scene?.grid?.size ?? 100));
  const gridlessType = globalThis.CONST?.GRID_TYPES?.GRIDLESS ?? 0;
  const isGridless = scene?.grid?.type === gridlessType;
  return { sizeX, sizeY, isGridless };
}

/**
 * Compute pixel width/height for a token rect using TokenDocument#getSize if available.
 * @param {TokenDocument} tokenDoc
 * @param {number} width
 * @param {number} height
 * @param {{sizeX: number, sizeY: number}} gridMetrics
 * @returns {{widthPx: number, heightPx: number}}
 */
function getPixelSizeForDimensions(tokenDoc, width, height, gridMetrics) {
  if ( typeof tokenDoc.getSize === "function" ) {
    const size = tokenDoc.getSize({ width, height });
    return { widthPx: size.width, heightPx: size.height };
  }
  return { widthPx: width * gridMetrics.sizeX, heightPx: height * gridMetrics.sizeY };
}

/**
 * Build the scene/grid context needed to compute perspective transforms for one token.
 * @param {TokenDocument} tokenDoc
 * @param {Scene} [scene]
 * @param {ReturnType<typeof normalizeSceneConfig>} [config]
 */
export function createTransformContext(tokenDoc, scene = tokenDoc.parent, config = getSceneConfig(scene)) {
  const grid = getSceneGridMetrics(scene);
  return {
    scene,
    config,
    grid,
    scalingTarget: resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless),
    getPixelSize: (w, h) => getPixelSizeForDimensions(tokenDoc, w, h, grid),
    getCenterPoint: ({ x, y, width, height }) => {
      if ( typeof tokenDoc.getCenterPoint === "function" ) return tokenDoc.getCenterPoint({ x, y, width, height });
      const { widthPx, heightPx } = getPixelSizeForDimensions(tokenDoc, width, height, grid);
      return { x: x + (widthPx / 2), y: y + (heightPx / 2) };
    }
  };
}

/**
 * Compute the perspective transform for a token placed at a given grid-unit rect.
 * @param {ReturnType<typeof createTransformContext>} ctx
 * @param {{width: number, height: number, scaleX: number, scaleY: number, sort?: number}} base
 * @param {{x: number, y: number, width: number, height: number, elevation?: number, level?: string|null}} placement
 * @param {"center"|"feet"} [anchorMode]
 */
export function computeTokenTransformAt(ctx, base, placement, anchorMode = ctx.config.anchorMode) {
  const { widthPx, heightPx } = ctx.getPixelSize(placement.width, placement.height);
  const currentRect = { x: placement.x, y: placement.y, widthPx, heightPx };
  const anchor = getAnchorPoint(currentRect, anchorMode);
  const { scale, sortOffset, inverted } = resolveScaleAtAnchor(
    ctx.scene,
    anchor,
    placement.elevation ?? 0,
    placement.level ?? null,
    ctx.config
  );
  return computeTokenPerspectiveTransform({
    base,
    currentRect,
    gridSize: ctx.grid,
    getPixelSize: ctx.getPixelSize,
    targetScale: scale,
    scalingTarget: ctx.scalingTarget,
    anchorMode,
    autoSort: ctx.config.autoSort,
    invertSort: inverted,
    sortOffset
  });
}

/**
 * Read a token's current placement from its source data.
 * @param {TokenDocument} tokenDoc
 */
function getSourcePlacement(tokenDoc) {
  const src = tokenDoc._source;
  return {
    x: src.x,
    y: src.y,
    width: src.width,
    height: src.height,
    elevation: src.elevation ?? 0,
    level: src.level ?? null
  };
}

/**
 * Compute the fields that restore a token to its stored unscaled base, keeping its anchor in place.
 * @param {ReturnType<typeof createTransformContext>} ctx
 * @param {{x: number, y: number, width: number, height: number}} placement   Current (scaled) placement
 * @param {{width: number, height: number, scaleX: number, scaleY: number, sort: number}} base
 * @param {"center"|"feet"} [anchorMode]
 * @returns {{x: number, y: number, width: number, height: number, texture: object, sort: number}}
 */
function computeRestoreFields(ctx, placement, base, anchorMode = ctx.config.anchorMode) {
  const { widthPx: curW, heightPx: curH } = ctx.getPixelSize(placement.width, placement.height);
  const anchor = getAnchorPoint({ x: placement.x, y: placement.y, widthPx: curW, heightPx: curH }, anchorMode);
  const { widthPx: baseW, heightPx: baseH } = ctx.getPixelSize(base.width, base.height);
  return {
    x: Math.round(anchor.x - (baseW / 2)),
    y: anchorMode === ANCHOR_MODES.FEET ? Math.round(anchor.y - baseH) : Math.round(anchor.y - (baseH / 2)),
    width: base.width,
    height: base.height,
    texture: { scaleX: base.scaleX, scaleY: base.scaleY },
    sort: Number.isFinite(Number(base.sort)) ? Math.round(Number(base.sort)) : 0
  };
}

/**
 * Whether a value is a plain data object rather than an update operator such as ForcedDeletion.
 * @param {unknown} value
 */
function isPlainObject(value) {
  return Boolean(value) && (Object.getPrototypeOf(value) === Object.prototype);
}

/**
 * Remove Proscenium's movement bookkeeping from an Undo history entry of a token update. It follows the core
 * movement state rather than the token's appearance, so Ctrl+Z must neither restore it nor spend a step on an update
 * that only changed it (such as planning a movement).
 * @param {object} entry  A `{_id, ...}` entry of the original values the core recorded for Undo
 * @returns {object}      The same entry, without the bookkeeping and the objects left empty by its removal
 */
export function stripMovementBookkeeping(entry) {
  const flags = entry.flags;
  const ours = flags?.[MODULE_ID];
  if ( !isPlainObject(ours) ) return entry;
  for ( const key of MOVEMENT_FLAGS ) delete ours[key];
  if ( Object.keys(ours).length === 0 ) delete flags[MODULE_ID];
  if ( Object.keys(flags).length === 0 ) delete entry.flags;
  return entry;
}

/**
 * Build a ForcedDeletion operator (Foundry v14+) or fallback null for unsetting a flag.
 */
function createForcedDeletion() {
  if ( globalThis.foundry?.data?.operators?.ForcedDeletion ) {
    return new globalThis.foundry.data.operators.ForcedDeletion();
  }
  return null;
}

/**
 * Request that a restore of `fields` be applied as a single instant `displace` waypoint.
 * Displacement teleports (no walls, no path, no region checkpoints along the way), so the core either
 * applies the restored footprint as a whole or vetoes it as a whole; it can never stop halfway.
 * An existing movement request for the token is left untouched.
 * @returns {object|null} The injected movement entry, or null when the caller already supplied one
 * @param {object} options
 * @param {string} tokenId
 * @param {{x: number, y: number, width: number, height: number}} fields
 */
function requestDisplacement(options, tokenId, { x, y, width, height }) {
  options.movement ??= {};
  if ( options.movement[tokenId] ) return null;
  const entry = { waypoints: [{ x, y, width, height, action: "displace" }] };
  options.movement[tokenId] = entry;
  return entry;
}

/**
 * Remove a movement request this module injected into the shared batch options once the core has consumed it,
 * so a later update of the same token in the same batch cannot replay it.
 * @param {object} options
 * @param {string} tokenId
 * @param {ReturnType<typeof prepareTokenPerspectiveUpdate>} state
 */
export function releaseInjectedMovement(options, tokenId, state) {
  const entry = state?.injectedMovement;
  if ( entry && (options?.movement?.[tokenId] === entry) ) delete options.movement[tokenId];
}

/**
 * Undo a restore (opt-out or reset) whose footprint the core vetoed, keeping the stored base so the
 * token's original size is never lost.
 * @param {object} changed
 */
function revertRestoreTransition(changed) {
  const flags = changed.flags?.[MODULE_ID];
  // An Undo snapshot deletes the whole namespace (a ForcedDeletion) when the forward update created it
  if ( flags && (Object.getPrototypeOf(flags) !== Object.prototype) ) delete changed.flags[MODULE_ID];
  else if ( flags ) {
    delete flags.exclude;
    delete flags.base;
    for ( const key of MOVEMENT_FLAGS ) delete flags[key];
  }
  delete changed[`flags.${MODULE_ID}.base`];
  for ( const key of MOVEMENT_FLAGS ) delete changed[`flags.${MODULE_ID}.${key}`];
  // A rewound movement history must not outlive the movement it rewinds
  delete changed._movementHistory;
  if ( changed.texture ) {
    delete changed.texture.scaleX;
    delete changed.texture.scaleY;
  }
  delete changed.sort;
}

/**
 * Safely set a nested property on a plain object (works in both Foundry and Node tests).
 * @param {object} obj
 * @param {string} path
 * @param {any} value
 */
function setNestedProperty(obj, path, value) {
  if ( globalThis.foundry?.utils?.setProperty ) {
    globalThis.foundry.utils.setProperty(obj, path, value);
    return;
  }
  const parts = path.split(".");
  let cur = obj;
  for ( let i = 0; i < parts.length - 1; i++ ) {
    const key = parts[i];
    if ( !cur[key] || typeof cur[key] !== "object" ) cur[key] = {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}

/**
 * Get the movement field names the core may strip or rewrite in `TokenDocument#_preUpdate`.
 * @returns {readonly string[]}
 */
function getMovementFields() {
  return globalThis.foundry?.documents?.TokenDocument?.MOVEMENT_FIELDS ?? FALLBACK_MOVEMENT_FIELDS;
}

/**
 * Mark pasted token data during `pasteToken` so `preCreateToken` knows the token was created by a paste.
 * A cut within the same scene is an update flagged `isPaste` by the core, so only that case is skipped;
 * copies and cross-scene cuts create new documents and need the marker.
 * @param {object[]} data
 * @param {{cut?: boolean, sameScene?: boolean}} [options]
 */
export function handlePasteTokenData(data, { cut = false, sameScene = true } = {}) {
  if ( (cut && sameScene) || !Array.isArray(data) ) return;
  for ( const item of data ) {
    if ( item?.flags?.[MODULE_ID]?.base ) {
      setNestedProperty(item, `flags.${MODULE_ID}._pasted`, true);
    }
  }
}

/**
 * Apply Proscenium perspective when a TokenDocument is first created on an enabled scene.
 * Tokens arriving with a stored base (copy & paste, token-to-prototype assignment) into a scene where
 * Proscenium does not apply are restored to that base so no stale scaling leaks across scenes.
 * @param {TokenDocument} tokenDoc
 * @param {object} data
 * @param {object} options
 */
export function handlePreCreateToken(tokenDoc, data, options) {
  const isPasted = Boolean(
    options?.isPaste
    || tokenDoc.getFlag?.(MODULE_ID, "_pasted")
    || data?.flags?.[MODULE_ID]?._pasted
  );
  if ( isPasted && tokenDoc._source?.flags?.[MODULE_ID] ) {
    delete tokenDoc._source.flags[MODULE_ID]._pasted;
  }
  // A new token starts with an empty movement history, so bookkeeping copied from another token is meaningless
  if ( tokenDoc._source?.flags?.[MODULE_ID] ) {
    for ( const key of MOVEMENT_FLAGS ) delete tokenDoc._source.flags[MODULE_ID][key];
  }

  if ( options?.prosceniumSkip ) return;
  const scene = tokenDoc.parent;
  const config = getSceneConfig(scene);
  const storedBase = tokenDoc.getFlag?.(MODULE_ID, "base") ?? data?.flags?.[MODULE_ID]?.base;
  const hadStoredBase = Boolean(storedBase);
  const ctx = createTransformContext(tokenDoc, scene, config);

  // When pasting an already-scaled token, Foundry centers the paste at the cursor;
  // use center for initial placement so the pasted token lands at the cursor.
  const effectiveAnchorMode = (hadStoredBase && isPasted) ? ANCHOR_MODES.CENTER : config.anchorMode;

  if ( !config.enabled || isTokenExcluded(tokenDoc) ) {
    if ( hadStoredBase ) restoreCreatedTokenBase(tokenDoc, ctx, effectiveAnchorMode);
    return;
  }

  const base = getBaseTokenMetrics(tokenDoc);
  const placement = getSourcePlacement(tokenDoc);
  const transform = computeTokenTransformAt(ctx, base, placement, effectiveAnchorMode);

  const update = {
    [`flags.${MODULE_ID}.base`]: base,
    texture: {
      scaleX: transform.scaleX,
      scaleY: transform.scaleY
    }
  };

  if ( ctx.scalingTarget === SCALING_MODES.DIMENSIONS ) {
    update.x = transform.x;
    update.y = transform.y;
    update.width = transform.width;
    update.height = transform.height;
  } else if ( hadStoredBase && (placement.width !== base.width || placement.height !== base.height) ) {
    // Cross-mode paste (e.g., copied in dimensions mode, pasted into texture mode):
    // restore base token footprint centered at the anchor.
    const restored = computeRestoreFields(ctx, placement, base, effectiveAnchorMode);
    update.x = restored.x;
    update.y = restored.y;
    update.width = restored.width;
    update.height = restored.height;
  }

  if ( config.autoSort ) update.sort = transform.sort;
  try {
    tokenDoc.updateSource(update);
  } catch(err) {
    console.warn(`${MODULE_ID} | Failed to apply initial perspective on Token creation:`, err);
  }
}

/**
 * Restore a token being created to its stored base and drop the base flag.
 * @param {TokenDocument} tokenDoc
 * @param {ReturnType<typeof createTransformContext>} ctx
 * @param {"center"|"feet"} anchorMode
 */
function restoreCreatedTokenBase(tokenDoc, ctx, anchorMode) {
  const base = getBaseTokenMetrics(tokenDoc);
  const restored = computeRestoreFields(ctx, getSourcePlacement(tokenDoc), base, anchorMode);
  try {
    tokenDoc.updateSource(restored);
    delete tokenDoc._source.flags?.[MODULE_ID]?.base;
  } catch(err) {
    console.warn(`${MODULE_ID} | Failed to restore base metrics on Token creation:`, err);
  }
}

/**
 * Apply the restore fields for a token that just opted out of Proscenium.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {object} options
 * @returns {{kind: "restore", requiresGeometry: boolean}}
 */
function restoreExcludedTokenUpdate(tokenDoc, changed, options) {
  const ctx = createTransformContext(tokenDoc);
  const src = tokenDoc._source;
  const placement = {
    x: changed.x ?? src.x,
    y: changed.y ?? src.y,
    width: changed.width ?? src.width,
    height: changed.height ?? src.height
  };
  const restored = computeRestoreFields(ctx, placement, getBaseTokenMetrics(tokenDoc));
  let injectedMovement = null;
  if (
    restored.x !== placement.x || restored.y !== placement.y
    || restored.width !== placement.width || restored.height !== placement.height
  ) {
    changed.x = restored.x;
    changed.y = restored.y;
    changed.width = restored.width;
    changed.height = restored.height;
    injectedMovement = requestDisplacement(options, tokenDoc.id, restored);
  }
  setNestedProperty(changed, "texture.scaleX", restored.texture.scaleX);
  setNestedProperty(changed, "texture.scaleY", restored.texture.scaleY);
  changed.sort = restored.sort;
  setNestedProperty(changed, `flags.${MODULE_ID}.base`, createForcedDeletion());
  return createRestoreState(tokenDoc, changed, { injectedMovement });
}

/**
 * Build the reconcile state of a restore: the footprint it must land on for its flag changes to be kept.
 * @param {TokenDocument} tokenDoc
 * @param {object} geometry  The requested geometry; omitted fields keep their source values
 * @param {{injectedMovement?: object|null, notifyKey?: string|null}} [options]
 */
function createRestoreState(tokenDoc, geometry, { injectedMovement = null, notifyKey = RESTORE_VETOED_KEY } = {}) {
  const src = tokenDoc._source;
  const requiresGeometry = ["x", "y", "width", "height"].some(k => k in geometry);
  const expected = requiresGeometry
    ? {
      x: geometry.x ?? src.x,
      y: geometry.y ?? src.y,
      width: geometry.width ?? src.width,
      height: geometry.height ?? src.height
    }
    : null;
  return { kind: "restore", requiresGeometry, expected, injectedMovement, notifyKey };
}

/**
 * Prepare a native Undo. The core replays the exact texture scale, sort, and flags the forward update touched and
 * teleports the token back to its recorded origin, so the snapshot is applied verbatim. If the core vetoes that
 * teleport, the snapshot's perspective fields are dropped so they never disagree with the geometry kept.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {object} options
 */
function prepareUndo(tokenDoc, changed, options) {
  const origin = options.movement?.[tokenDoc.id]?.waypoints?.at(-1);
  const live = tokenDoc._source.flags?.[MODULE_ID];
  const namespaceDeletion = changed.flags?.[MODULE_ID];
  if ( namespaceDeletion && !isPlainObject(namespaceDeletion) && !origin && live
    && MOVEMENT_FLAGS.some(key => key in live) ) {
    // Deleting the namespace would also drop the bookkeeping of a movement this Undo leaves in place
    changed.flags[MODULE_ID] = Object.fromEntries(Object.keys(live).filter(key => !MOVEMENT_FLAGS.includes(key))
      .map(key => [key, createForcedDeletion()]));
  }
  const flagChanges = changed.flags?.[MODULE_ID];
  const restoredBase = flagChanges?.base ?? changed[`flags.${MODULE_ID}.base`];
  const restoresBase = Boolean(restoredBase) && (typeof restoredBase === "object")
    && Number.isFinite(restoredBase.width);
  // A stored base and an opt-out never coexist: the core only records flag deletions per namespace, so an
  // opt-out that set `exclude` on a token without it is not reverted by the replayed snapshot.
  if ( restoresBase && isTokenExcluded(tokenDoc) && !(flagChanges && ("exclude" in flagChanges)) ) {
    setNestedProperty(changed, `flags.${MODULE_ID}.exclude`, createForcedDeletion());
  }
  // Likewise, undoing a rejoin restores the opt-out but not the absence of the base the rejoin stored
  if ( isPlainObject(flagChanges) && (flagChanges.exclude === true) && !("base" in flagChanges) && live?.base ) {
    flagChanges.base = createForcedDeletion();
  }
  // Bookkeeping is kept out of the history (see stripMovementBookkeeping), but a snapshot taken before is not
  if ( isPlainObject(flagChanges) ) delete flagChanges[PENDING_RESIZE_FLAG];
  delete changed[`flags.${MODULE_ID}.${PENDING_RESIZE_FLAG}`];
  if ( origin && tokenDoc.getFlag?.(MODULE_ID, PENDING_RESIZE_FLAG) ) {
    // The undo movement replaces the active plan
    setNestedProperty(changed, `flags.${MODULE_ID}.${PENDING_RESIZE_FLAG}`, createForcedDeletion());
  }
  if ( origin ) {
    // The core snapshot cannot delete a nested flag it did not see before, so stale entries are pruned here
    if ( Array.isArray(changed._movementHistory) ) pruneBaseHistory(tokenDoc, changed, changed._movementHistory);
    return createRestoreState(tokenDoc, origin, { notifyKey: restoresBase ? UNDO_VETOED_KEY : null });
  }
  if ( "_movementHistory" in changed ) return prepareRecordedRewind(tokenDoc, changed);
  return null;
}

/**
 * Prepare `TokenDocument#revertRecordedMovement`, which sends the recorded geometry and history but no texture
 * scale or sort. The recorded geometry is already perspective-adjusted and is kept; the artwork scale and sort
 * are derived from it so they match the position the token returns to.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 */
function prepareRecordedRewind(tokenDoc, changed) {
  const scene = tokenDoc.parent;
  const config = getSceneConfig(scene);
  if ( !config.enabled || isTokenExcluded(tokenDoc) || !tokenDoc.getFlag?.(MODULE_ID, "base") ) return null;
  const ctx = createTransformContext(tokenDoc, scene, config);
  const src = tokenDoc._source;
  const placement = {
    x: changed.x ?? src.x,
    y: changed.y ?? src.y,
    width: changed.width ?? src.width,
    height: changed.height ?? src.height,
    elevation: changed.elevation ?? src.elevation ?? 0,
    level: changed.level ?? src.level ?? null
  };
  let base = getBaseTokenMetrics(tokenDoc);
  // Only a rewound movement that changed the base brings an earlier base back; the recorded footprint alone may
  // come from other settings or a clamp, so it is replayed as is
  const kept = new Set((changed._movementHistory ?? []).map(w => w.movementId));
  const removed = (src._movementHistory ?? []).map(w => w.movementId).filter(id => !kept.has(id));
  const history = tokenDoc.getFlag?.(MODULE_ID, BASE_HISTORY_FLAG) ?? [];
  const restored = removed.map(id => history.find(entry => entry.movementId === id)).find(Boolean);
  if ( restored ) {
    base = { ...base, width: restored.width, height: restored.height };
    setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
  }
  pruneBaseHistory(tokenDoc, changed, changed._movementHistory ?? []);
  const transform = computeTokenTransformAt(ctx, base, placement);
  setNestedProperty(changed, "texture.scaleX", transform.scaleX);
  setNestedProperty(changed, "texture.scaleY", transform.scaleY);
  if ( config.autoSort ) changed.sort = transform.sort;
  return createRestoreState(tokenDoc, changed, { notifyKey: null });
}

/**
 * Perspective scale at the anchor of a footprint, never below the minimum scale.
 * @param {ReturnType<typeof createTransformContext>} ctx
 * @param {{x: number, y: number, width: number, height: number, elevation: number, level: string|null}} footprint
 */
function getScaleAtFootprint(ctx, footprint) {
  const { widthPx, heightPx } = ctx.getPixelSize(footprint.width, footprint.height);
  const anchor = getAnchorPoint({ x: footprint.x, y: footprint.y, widthPx, heightPx }, ctx.config.anchorMode);
  const { scale } = resolveScaleAtAnchor(ctx.scene, anchor, footprint.elevation, footprint.level, ctx.config);
  return Math.max(SCALE_BOUNDS.MIN, scale);
}

/**
 * Translate an on-screen size into the unscaled base size (Whole Token mode) or keep it (Artwork Only mode).
 * @param {ReturnType<typeof createTransformContext>} ctx
 * @param {number} edited
 * @param {number} scale
 */
function unscaleTokenDimension(ctx, edited, scale) {
  return ctx.scalingTarget === SCALING_MODES.DIMENSIONS
    ? roundTo(clampNumber(Number(edited) / scale, SCALE_BOUNDS.MIN, 100), 4)
    : Math.max(SCALE_BOUNDS.MIN, Number(edited));
}

/**
 * Prepare the continuation of a movement the core split at a Region checkpoint or executed from a plan.
 * Its waypoints were already perspective-adjusted when first submitted, so they are not rewritten again and
 * their sizes are not mistaken for a new resize; a resize still pending from that movement is carried over.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {object} options
 * @param {ReturnType<typeof createTransformContext>} ctx
 */
function prepareContinuation(tokenDoc, changed, options, ctx) {
  const movementId = options._movementArguments.movementId;
  const flagged = tokenDoc.getFlag?.(MODULE_ID, PENDING_RESIZE_FLAG);
  const stored = ((flagged?.movementId === movementId) && Array.isArray(flagged.sizes)) ? flagged : null;
  if ( flagged ) setNestedProperty(changed, `flags.${MODULE_ID}.${PENDING_RESIZE_FLAG}`, createForcedDeletion());
  const wholeToken = ctx.scalingTarget === SCALING_MODES.DIMENSIONS;
  const rescale = Boolean(stored) && (Boolean(stored.scaled) !== wholeToken);
  if ( rescale ) restorePendingWaypoints(tokenDoc, options, stored);
  // Only the pending sizes are carried over, so appearance edits made since the plan (texture scale, sort) stay
  const originalBase = getBaseTokenMetrics(tokenDoc);
  const origin = getSourcePlacement(tokenDoc);
  // The core resubmits only the explicit waypoints it has not finished, which are the last ones of the plan
  const count = options.movement[tokenDoc.id].waypoints.length;
  const storedBases = stored?.sizes.map(({ width, height }) => ({ ...originalBase, width, height }));
  const bases = storedBases
    ? [...Array(Math.max(count - storedBases.length, 0)).fill(originalBase), ...storedBases].slice(-count)
    : null;
  if ( rescale && wholeToken ) {
    // Waypoints planned unscaled get the Whole token geometry of their spot, as a new movement would
    const entry = options.movement[tokenDoc.id];
    const unscaled = resolveWaypoints(origin, entry.waypoints);
    entry.waypoints = entry.waypoints.map((wp, i) => {
      const { x, y, width, height } = computeTokenTransformAt(ctx, bases[i], unscaled[i]);
      return { ...wp, x, y, width, height };
    });
  }
  const waypoints = options.movement[tokenDoc.id].waypoints;
  const resolved = resolveWaypoints(origin, waypoints);
  const base = bases?.at(-1) ?? originalBase;
  if ( stored || !tokenDoc.getFlag?.(MODULE_ID, "base") ) setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);

  const transform = computeTokenTransformAt(ctx, base, resolved.at(-1) ?? origin);
  setNestedProperty(changed, "texture.scaleX", transform.scaleX);
  setNestedProperty(changed, "texture.scaleY", transform.scaleY);
  if ( ctx.config.autoSort ) changed.sort = transform.sort;
  if ( ctx.scalingTarget === SCALING_MODES.TEXTURE ) {
    options.animation = { ...(options.animation ?? {}), linkToMovement: true };
  }
  return {
    kind: "perspective", ctx, options, base, originalBase,
    dimensionEdited: Boolean(stored),
    target: null,
    // The unscaled geometry recorded when the movement was planned, kept for the waypoints still to come
    restore: stored?.restore ?? null,
    plan: bases ? createResizePlan(ctx, origin, waypoints, bases) : null
  };
}

/**
 * Put back the unscaled geometry of a movement Whole token mode rewrote, when the token it continues has since
 * opted out or its scene was disabled: the core replays the stored waypoints verbatim (foundry.mjs
 * TokenDocument##continueMovement), so they would otherwise apply perspective sizes to an unscaled token.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {object} options
 */
function unscaleContinuation(tokenDoc, changed, options) {
  const flagged = tokenDoc.getFlag?.(MODULE_ID, PENDING_RESIZE_FLAG);
  if ( !flagged ) return;
  setNestedProperty(changed, `flags.${MODULE_ID}.${PENDING_RESIZE_FLAG}`, createForcedDeletion());
  if ( flagged.scaled && (flagged.movementId === options._movementArguments.movementId) ) {
    restorePendingWaypoints(tokenDoc, options, flagged);
  }
}

/**
 * Replace the resubmitted waypoints with the unscaled geometry recorded for them. The core hands over its frozen
 * pending waypoints, so they are copied rather than edited.
 * @param {TokenDocument} tokenDoc
 * @param {object} options
 * @param {{restore?: object[]}} intent  The pending resize intent of the movement
 */
function restorePendingWaypoints(tokenDoc, options, intent) {
  const entry = options.movement?.[tokenDoc.id];
  if ( !Array.isArray(intent.restore) || !Array.isArray(entry?.waypoints) ) return;
  // The core resubmits the last waypoints of the movement, so both lists are aligned on their ends
  const offset = entry.waypoints.length - intent.restore.length;
  entry.waypoints = entry.waypoints.map((wp, i) => ({ ...wp, ...(intent.restore[i - offset] ?? {}) }));
}

/**
 * The unscaled geometry of the waypoints the core left pending, as an opt-out would restore each of them with the
 * anchor in use now.
 * @param {object} state         The reconcile state
 * @param {object} move          The core movement operation
 * @param {{width: number, height: number}[]} sizes  The base size intended at each pending waypoint
 */
function getUnscaledPendingWaypoints(state, move, sizes) {
  const pending = move.pending?.waypoints?.filter(w => !w.intermediate) ?? [];
  const n = Math.min(pending.length, sizes.length);
  return pending.slice(pending.length - n).map((wp, i) => {
    const { x, y, width, height } = computeRestoreFields(state.ctx, wp, { ...state.base, ...sizes[sizes.length - n + i] });
    return { x, y, width, height };
  });
}

/**
 * What a movement that resizes along the way needs for its reconciliation: the base in effect from each
 * waypoint on, the size the core applies there, and the segment leading to it.
 * @param {ReturnType<typeof createTransformContext>} ctx
 * @param {object} origin            The token's current placement
 * @param {object[]} waypoints       The perspective-adjusted waypoints submitted to the core
 * @param {object[]} bases           The base in effect at each waypoint
 */
function createResizePlan(ctx, origin, waypoints, bases) {
  const resolved = resolveWaypoints(origin, waypoints);
  return {
    bases,
    sizes: resolved.map(({ width, height }) => ({ width, height })),
    segments: getSegments(origin, resolved, ctx.getCenterPoint)
  };
}

/**
 * Record, once per recorded movement, the base in effect before that movement changed it.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {object} move     The core movement operation
 * @param {object} base     The base committed with this update
 */
function recordBaseHistory(tokenDoc, changed, move, base) {
  const before = getBaseTokenMetrics(tokenDoc);
  if ( !move?.recorded || sameSize(before, base) ) return;
  const history = tokenDoc.getFlag?.(MODULE_ID, BASE_HISTORY_FLAG) ?? [];
  if ( history.some(entry => entry.movementId === move.id) ) return;
  pruneBaseHistory(tokenDoc, changed, tokenDoc._source._movementHistory ?? [],
    { movementId: move.id, width: before.width, height: before.height });
}

/**
 * Keep only the base history entries whose movement is still in the given core movement history.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {{movementId: string}[]} movementHistory  The core movement history the update leaves in place
 * @param {object} [added]                           A new entry to append
 */
function pruneBaseHistory(tokenDoc, changed, movementHistory, added = null) {
  // An Undo that deletes the whole namespace (an operator, not a plain object) already removes the history
  const pending = changed.flags?.[MODULE_ID];
  if ( pending && !isPlainObject(pending) ) return;
  const history = tokenDoc.getFlag?.(MODULE_ID, BASE_HISTORY_FLAG) ?? [];
  const live = new Set(movementHistory.map(w => w.movementId));
  const next = history.filter(entry => live.has(entry.movementId));
  if ( added ) next.push(added);
  if ( next.length !== history.length || added ) {
    setNestedProperty(changed, `flags.${MODULE_ID}.${BASE_HISTORY_FLAG}`, next.length ? next : createForcedDeletion());
  }
}

/**
 * Phase 1 of the Proscenium update pipeline, run BEFORE the core `TokenDocument#_preUpdate`.
 * Rewrites waypoints and explicit dimensions so Foundry v14 pathfinding, wall constraints, measurements,
 * movement history, and waypoint animations all operate on perspective-adjusted coordinates.
 * Texture scale and sort are provisional here and are finalized by {@link reconcileTokenPerspectiveUpdate}
 * once the core has accepted, constrained, or rejected the movement.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {object} options
 */
export function prepareTokenPerspectiveUpdate(tokenDoc, changed, options) {
  if ( !options || preparedChanges.has(changed) ) return null;
  if ( options.prosceniumSkip ) {
    // Scene resets and recalculations are atomic displacements; remember whether this entry depends on its footprint
    if ( options.prosceniumRestore ) return createRestoreState(tokenDoc, changed);
    if ( options.prosceniumRecalculate ) return createRestoreState(tokenDoc, changed, { notifyKey: null });
    return null;
  }
  preparedChanges.add(changed);
  if ( options.isUndo ) return prepareUndo(tokenDoc, changed, options);
  if ( options._stopMovement && (tokenDoc.getFlag?.(MODULE_ID, PENDING_RESIZE_FLAG)?.movementId === options._stopMovement) ) {
    // A stopped movement cannot be continued (foundry.mjs TokenDocument##stopMovement)
    setNestedProperty(changed, `flags.${MODULE_ID}.${PENDING_RESIZE_FLAG}`, createForcedDeletion());
    return null;
  }
  if ( options._clearMovementHistory ) {
    // Combat turns clear the core movement history and stop any planned movement (foundry.mjs Combat#clearMovementHistories)
    for ( const key of MOVEMENT_FLAGS ) {
      if ( tokenDoc.getFlag?.(MODULE_ID, key) ) setNestedProperty(changed, `flags.${MODULE_ID}.${key}`, createForcedDeletion());
    }
    return null;
  }

  const flagChanges = changed.flags?.[MODULE_ID];
  const wasExcluded = isTokenExcluded(tokenDoc);
  const willBeExcluded = (flagChanges && ("exclude" in flagChanges)) ? flagChanges.exclude === true : wasExcluded;
  const scene = tokenDoc.parent;
  const config = getSceneConfig(scene);
  if ( (willBeExcluded || !config.enabled) && options._movementArguments?.continuationId ) {
    unscaleContinuation(tokenDoc, changed, options);
  }
  if ( willBeExcluded ) {
    if ( !wasExcluded && tokenDoc.getFlag?.(MODULE_ID, "base") ) return restoreExcludedTokenUpdate(tokenDoc, changed, options);
    return null;
  }

  if ( !config.enabled ) return null;

  const ctx = createTransformContext(tokenDoc, scene, config);
  if ( options._movementArguments?.continuationId && Array.isArray(options.movement?.[tokenDoc.id]?.waypoints) ) {
    return prepareContinuation(tokenDoc, changed, options, ctx);
  }
  const { scalingTarget } = ctx;
  const originalBase = getBaseTokenMetrics(tokenDoc);
  let base = originalBase;

  const movementEntry = options.movement?.[tokenDoc.id];
  const hasWaypoints = Array.isArray(movementEntry?.waypoints) && movementEntry.waypoints.length > 0;
  const isPaste = Boolean(options.isPaste);
  const rejoining = wasExcluded;
  const src = tokenDoc._source;
  const origin = getSourcePlacement(tokenDoc);
  // Waypoints may omit fields, which the core inherits from the previous waypoint, not from the token
  const resolvedWaypoints = hasWaypoints ? resolveWaypoints(origin, movementEntry.waypoints) : [];
  const anchorFootprints = resolvedWaypoints.map((resolved, i) => getAnchorFootprint(movementEntry.waypoints[i],
    resolved, resolvedWaypoints[i - 1] ?? origin));
  const sizeEdits = (hasWaypoints && !isPaste) ? getSizeEdits(movementEntry.waypoints, resolvedWaypoints, origin) : [];

  const positionChanged = rejoining
    || hasWaypoints
    || ("x" in changed)
    || ("y" in changed)
    || ("elevation" in changed)
    || ("level" in changed);

  const directDimEdited = !hasWaypoints && !isPaste && (
    (("width" in changed) && changed.width !== src.width)
    || (("height" in changed) && changed.height !== src.height)
  );
  const waypointDimEdited = sizeEdits.some(Boolean);
  const dimensionEdited = directDimEdited || waypointDimEdited;
  const textureScaleEdited = Boolean(
    !isPaste && changed.texture && (
      (("scaleX" in changed.texture) && changed.texture.scaleX !== src.texture?.scaleX)
      || (("scaleY" in changed.texture) && changed.texture.scaleY !== src.texture?.scaleY)
    )
  );
  const sortEdited = ("sort" in changed) && !config.autoSort;

  if ( sortEdited ) {
    base = { ...base, sort: Math.round(Number(changed.sort)) };
    setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
  }

  // Translate explicit GM/API size or texture-scale edits into updated unscaled base metrics
  const scaleAt = footprint => getScaleAtFootprint(ctx, footprint);
  const unscaleDimension = (edited, scale) => unscaleTokenDimension(ctx, edited, scale);

  if ( directDimEdited || textureScaleEdited ) {
    // A direct edit keeps the old position, so its anchor is pinned with the pre-resize size
    const scale = scaleAt(anchorFootprints.at(-1) ?? {
      x: changed.x ?? src.x,
      y: changed.y ?? src.y,
      width: src.width,
      height: src.height,
      elevation: changed.elevation ?? src.elevation ?? 0,
      level: changed.level ?? src.level ?? null
    });
    const unscaleTexture = raw => {
      const value = Number(raw);
      if ( scalingTarget !== SCALING_MODES.TEXTURE ) return value;
      const sign = value < 0 ? -1 : 1;
      return roundTo(sign * clampNumber(Math.abs(value) / scale, SCALE_BOUNDS.MIN, 100), 4);
    };
    base = { ...base };
    if ( directDimEdited && ("width" in changed) ) base.width = unscaleDimension(changed.width, scale);
    if ( directDimEdited && ("height" in changed) ) base.height = unscaleDimension(changed.height, scale);
    if ( changed.texture && ("scaleX" in changed.texture) ) base.scaleX = unscaleTexture(changed.texture.scaleX);
    if ( changed.texture && ("scaleY" in changed.texture) ) base.scaleY = unscaleTexture(changed.texture.scaleY);
  }

  // A waypoint that resizes an axis rebases that axis from there on; the other axis keeps its base
  const waypointBases = sizeEdits.map((edit, i) => {
    if ( !edit ) return base;
    const scale = scaleAt(anchorFootprints[i]);
    base = { ...base };
    if ( edit.width !== undefined ) base.width = unscaleDimension(edit.width, scale);
    if ( edit.height !== undefined ) base.height = unscaleDimension(edit.height, scale);
    return base;
  });

  if ( dimensionEdited || textureScaleEdited ) setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
  else if ( positionChanged && !tokenDoc.getFlag?.(MODULE_ID, "base") ) {
    setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
  }

  if ( !positionChanged && !dimensionEdited && !textureScaleEdited ) return null;

  let finalTransform = null;
  let target = null;
  let plan = null;
  if ( hasWaypoints ) {
    for ( const [i, wp] of movementEntry.waypoints.entries() ) {
      finalTransform = computeTokenTransformAt(ctx, waypointBases[i] ?? base, anchorFootprints[i]);
      if ( scalingTarget === SCALING_MODES.DIMENSIONS ) {
        wp.x = finalTransform.x;
        wp.y = finalTransform.y;
        wp.width = finalTransform.width;
        wp.height = finalTransform.height;
      }
    }
    if ( waypointDimEdited ) plan = createResizePlan(ctx, origin, movementEntry.waypoints, waypointBases);
  } else {
    // Use pre-resize _source dimensions when resizing so feet/center anchor remains pinned
    finalTransform = computeTokenTransformAt(ctx, base, {
      x: changed.x ?? src.x,
      y: changed.y ?? src.y,
      width: directDimEdited ? src.width : (changed.width ?? src.width),
      height: directDimEdited ? src.height : (changed.height ?? src.height),
      elevation: changed.elevation ?? src.elevation ?? 0,
      level: changed.level ?? src.level ?? null
    });

    // Only write movement fields when position or dimensions actually changed (prevents texture-only edits from triggering movement)
    if ( scalingTarget === SCALING_MODES.DIMENSIONS && (positionChanged || dimensionEdited) ) {
      changed.x = finalTransform.x;
      changed.y = finalTransform.y;
      changed.width = finalTransform.width;
      changed.height = finalTransform.height;
    }
    target = { width: changed.width, height: changed.height };
  }

  setNestedProperty(changed, "texture.scaleX", finalTransform.scaleX);
  setNestedProperty(changed, "texture.scaleY", finalTransform.scaleY);
  if ( config.autoSort ) changed.sort = finalTransform.sort;

  // Ensure texture scale animates in sync with token movement in v14
  if ( positionChanged && scalingTarget === SCALING_MODES.TEXTURE ) {
    options.animation = { ...(options.animation ?? {}), linkToMovement: true };
  }

  if ( !positionChanged && !dimensionEdited ) return null;
  return { kind: "perspective", ctx, options, base, originalBase, dimensionEdited, target, plan };
}

/**
 * Phase 2 of the Proscenium update pipeline, run AFTER the core `TokenDocument#_preUpdate`.
 * The core may truncate a move at a wall or region checkpoint, keep it as a planned (unexecuted) move,
 * or drop it entirely. Texture scale and sort are recomputed from the placement the core actually accepted,
 * so the token never persists perspective (or a resized base) for a destination it did not reach.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {ReturnType<typeof prepareTokenPerspectiveUpdate>} state  The value returned by the prepare phase
 */
export function reconcileTokenPerspectiveUpdate(tokenDoc, changed, state) {
  if ( !state ) return;
  const src = tokenDoc._source;
  const moved = getMovementFields().some(k => k in changed);

  if ( state.kind === "restore" ) {
    const accepted = {
      x: changed.x ?? src.x,
      y: changed.y ?? src.y,
      width: changed.width ?? src.width,
      height: changed.height ?? src.height
    };
    // Also catches a caller-supplied movement for the same token that took precedence over the restore
    if ( state.requiresGeometry && (!moved || !sameFootprint(accepted, state.expected)) ) {
      revertRestoreTransition(changed);
      console.warn(`${MODULE_ID} | The size change of Token [${tokenDoc.id}] was blocked; its perspective data is kept.`);
      if ( state.notifyKey ) {
        globalThis.ui?.notifications?.warn?.(globalThis.game?.i18n?.format?.(state.notifyKey,
          { name: tokenDoc.name ?? tokenDoc.id }));
      }
    }
    // The core ends a planned movement on any other displacement without an update the module sees
    else if ( moved && tokenDoc.getFlag?.(MODULE_ID, PENDING_RESIZE_FLAG) ) {
      setNestedProperty(changed, `flags.${MODULE_ID}.${PENDING_RESIZE_FLAG}`, createForcedDeletion());
    }
    return;
  }

  let base = state.base;
  const accepted = {
    x: changed.x ?? src.x,
    y: changed.y ?? src.y,
    width: changed.width ?? src.width,
    height: changed.height ?? src.height
  };
  const move = state.options?._movement?.[tokenDoc.id];
  const outcome = getMovementOutcome(move, moved);
  let pendingIntent = null;

  if ( state.plan ) {
    // Keep the base of the waypoint whose segment the core stopped in, and carry the rest over to a continuation
    const { bases, sizes, segments } = state.plan;
    const reached = selectReachedWaypoint(segments, outcome, accepted, state.ctx.getCenterPoint);
    const reachedBase = ((reached >= 0) && sameSize(accepted, sizes[reached])) ? bases[reached] : state.originalBase;
    base = { ...base, width: reachedBase.width, height: reachedBase.height };
    setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
    const remaining = outcome.pendingCount ? bases.slice(-outcome.pendingCount) : [];
    // A planned move keeps every waypoint pending, and starting it later resubmits them as a continuation
    if ( move?.id && remaining.some(b => !sameSize(b, base)) ) {
      pendingIntent = { movementId: move.id, sizes: remaining.map(({ width, height }) => ({ width, height })) };
    }
  } else if ( state.dimensionEdited && !(moved && state.target && sameSize(accepted, state.target, src)) ) {
    // A resize the core refused must not leave a rescaled base behind, but a planned one is kept for its start
    if ( (outcome.kind === "planned") && move?.id ) {
      pendingIntent = { movementId: move.id, sizes: [{ width: state.base.width, height: state.base.height }] };
    }
    base = { ...base, width: state.originalBase.width, height: state.originalBase.height };
    setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
  }

  const scaled = state.ctx.scalingTarget === SCALING_MODES.DIMENSIONS;
  if ( move?.id && outcome.pendingCount && (scaled || pendingIntent || (outcome.kind === "planned")) ) {
    // Keep the unscaled geometry of the waypoints still to come, so a start or resume can redo or undo Whole token
    // sizing if the token opts out, the scene is disabled, or the scaling mode changes in between
    const sizes = pendingIntent?.sizes
      ?? (state.plan?.bases.slice(-outcome.pendingCount) ?? Array(outcome.pendingCount).fill(base))
        .map(({ width, height }) => ({ width, height }));
    const carried = state.restore?.length >= sizes.length ? state.restore.slice(-sizes.length) : null;
    pendingIntent = { movementId: move.id, sizes, scaled,
      restore: carried ?? getUnscaledPendingWaypoints(state, move, sizes) };
  }
  if ( pendingIntent ) setNestedProperty(changed, `flags.${MODULE_ID}.${PENDING_RESIZE_FLAG}`, pendingIntent);
  else if ( (outcome.kind !== "vetoed") && tokenDoc.getFlag?.(MODULE_ID, PENDING_RESIZE_FLAG) ) {
    // A new movement replaces any plan whose resize was never started
    setNestedProperty(changed, `flags.${MODULE_ID}.${PENDING_RESIZE_FLAG}`, createForcedDeletion());
  }
  if ( moved ) recordBaseHistory(tokenDoc, changed, move, base);

  const placement = moved
    ? {
      x: changed.x ?? src.x,
      y: changed.y ?? src.y,
      width: changed.width ?? src.width,
      height: changed.height ?? src.height,
      elevation: changed.elevation ?? src.elevation ?? 0,
      level: changed.level ?? src.level ?? null
    }
    : getSourcePlacement(tokenDoc);

  const transform = computeTokenTransformAt(state.ctx, base, placement);
  setNestedProperty(changed, "texture.scaleX", transform.scaleX);
  setNestedProperty(changed, "texture.scaleY", transform.scaleY);
  if ( state.ctx.config.autoSort ) changed.sort = transform.sort;
}

/**
 * Apply live perspective to dragging or creation preview tokens BEFORE Token#_applyRenderFlags runs,
 * so Foundry's native render pass updates mesh, bars, effects, nameplate, tooltip, border, and sort together.
 * Never touches TokenConfig live previews (`_previewType === "config"`).
 * @param {Token} token
 * @param {Record<string, boolean>} flags
 */
export function applyPreviewPerspective(token, flags) {
  if ( !token?.isPreview ) return;
  const previewType = token._previewType;
  if ( previewType !== "dragging" && previewType !== "creation" ) return;
  if ( isTokenExcluded(token.document) ) return;

  const scene = token.document?.parent;
  const config = getSceneConfig(scene);
  if ( !config.enabled ) return;

  const ctx = createTransformContext(token.document, scene, config);
  const doc = token.document;
  let base;
  let placement;

  if ( previewType === "dragging" ) {
    const origDoc = token._original?.document;
    if ( !origDoc ) return;
    base = getBaseTokenMetrics(origDoc);
    const dragContext = token.layer?._draggedToken?.mouseInteractionManager?.interactionData?.contexts?.[doc.id];
    const dest = dragContext?.destination;
    placement = dest
      ? {
        x: dest.x,
        y: dest.y,
        width: dest.width ?? origDoc._source.width,
        height: dest.height ?? origDoc._source.height,
        elevation: dest.elevation ?? origDoc._source.elevation ?? 0,
        level: dest.level ?? origDoc._source.level ?? null
      }
      // Keep x/y and w/h in the same coordinate frame to prevent drift on non-move refreshes
      : { x: doc.x, y: doc.y, width: doc.width, height: doc.height, elevation: doc.elevation ?? 0, level: doc.level ?? null };
  } else {
    // Creation preview (e.g., TokenLayer#placeTokens): capture unscaled base once, then read matching x/y/w/h
    token._prosceniumCreationBase ??= getBaseTokenMetrics(doc);
    base = token._prosceniumCreationBase;
    placement = { x: doc.x, y: doc.y, width: doc.width, height: doc.height, elevation: doc.elevation ?? 0, level: doc.level ?? null };
  }

  const transform = computeTokenTransformAt(ctx, base, placement);
  const isDimensions = ctx.scalingTarget === SCALING_MODES.DIMENSIONS;

  const posChanged = isDimensions && (doc.x !== transform.x || doc.y !== transform.y);
  const sizeChanged = isDimensions && (doc.width !== transform.width || doc.height !== transform.height);
  const texChanged = doc.texture.scaleX !== transform.scaleX || doc.texture.scaleY !== transform.scaleY;
  const sortChanged = config.autoSort && doc.sort !== transform.sort;

  if ( isDimensions ) {
    doc.x = transform.x;
    doc.y = transform.y;
    doc.width = transform.width;
    doc.height = transform.height;
  }
  doc.texture.scaleX = transform.scaleX;
  doc.texture.scaleY = transform.scaleY;
  if ( config.autoSort ) doc.sort = transform.sort;

  // Only set dependent render flags when geometry/scale/sort actually changed
  if ( posChanged || sizeChanged ) {
    flags.refreshPosition = true;
    flags.refreshSize = true;
    flags.refreshShape = true;
    flags.refreshBorder = true;
    flags.refreshBars = true;
    flags.refreshEffects = true;
    flags.refreshNameplate = true;
    flags.refreshTarget = true;
    flags.refreshTooltip = true;
    flags.refreshVisibility = true;
  } else if ( texChanged ) {
    flags.refreshSize = true;
  }
  if ( sortChanged ) flags.refreshState = true;
}

/**
 * Commit a batch of Proscenium-originated token updates.
 * @param {Scene} scene
 * @param {object[]} updates
 * @param {number} duration
 * @param {object} [extraOptions]  Additional update options merged over {@link SCENE_SYNC_OPTIONS}
 * @returns {Promise<TokenDocument[]>} The tokens the server actually updated
 */
async function commitSceneTokenUpdates(scene, updates, duration, extraOptions = {}) {
  if ( !updates.length ) return [];
  const options = { ...SCENE_SYNC_OPTIONS, animation: { duration }, ...extraOptions };
  const updated = await scene.updateEmbeddedDocuments("Token", updates, options);
  return Array.isArray(updated) ? updated : [];
}

/**
 * Recalculate perspective for all tokens on a Scene.
 * @param {Scene} scene
 * @param {{duration?: number, configOverride?: object}} [options]
 * @returns {Promise<number>} Number of tokens whose new perspective was applied (vetoed footprints are not counted)
 */
export async function recalculateSceneTokens(scene, { duration = 200, configOverride = null } = {}) {
  if ( !scene || !game.user?.isGM ) return 0;
  const config = configOverride ? normalizeSceneConfig(configOverride) : getSceneConfig(scene);
  if ( !config.enabled ) return 0;

  const updates = [];
  const movement = {};
  const expected = new Map();
  for ( const tokenDoc of scene.tokens ) {
    if ( isTokenExcluded(tokenDoc) ) continue;
    const ctx = createTransformContext(tokenDoc, scene, config);
    const base = getBaseTokenMetrics(tokenDoc);
    const transform = computeTokenTransformAt(ctx, base, getSourcePlacement(tokenDoc));

    const entryUpdate = {
      _id: tokenDoc.id,
      [`flags.${MODULE_ID}.base`]: base,
      texture: {
        scaleX: transform.scaleX,
        scaleY: transform.scaleY
      }
    };

    // Only include movement fields if they actually changed (avoids spurious movement workflows in texture mode)
    const src = tokenDoc._source;
    if (
      transform.x !== src.x || transform.y !== src.y
      || transform.width !== src.width || transform.height !== src.height
    ) {
      entryUpdate.x = transform.x;
      entryUpdate.y = transform.y;
      entryUpdate.width = transform.width;
      entryUpdate.height = transform.height;
      requestDisplacement({ movement }, tokenDoc.id, transform);
      expected.set(tokenDoc.id, transform);
    }

    if ( config.autoSort || src.sort !== transform.sort ) entryUpdate.sort = transform.sort;
    updates.push(entryUpdate);
  }

  // A token whose new footprint is vetoed keeps its previous perspective entirely and is not counted
  const updated = await commitSceneTokenUpdates(scene, updates, duration, { movement, prosceniumRecalculate: true });
  return updated.filter(doc => !expected.has(doc.id) || sameFootprint(doc._source, expected.get(doc.id))).length;
}

/**
 * Restore all tokens on a Scene back to their saved base dimensions, texture scale, and sort order.
 * Tokens whose restore the core vetoes keep their stored base and can be retried.
 * @param {Scene} scene
 * @param {{duration?: number}} [options]
 * @returns {Promise<number>} Number of tokens whose stored base was actually released
 */
export async function resetSceneTokens(scene, { duration = 200 } = {}) {
  if ( !scene || !game.user?.isGM ) return 0;
  const config = getSceneConfig(scene);
  const updates = [];
  const movement = {};

  for ( const tokenDoc of scene.tokens ) {
    if ( !tokenDoc.getFlag?.(MODULE_ID, "base") ) continue;
    const ctx = createTransformContext(tokenDoc, scene, config);
    const src = tokenDoc._source;
    const restored = computeRestoreFields(ctx, getSourcePlacement(tokenDoc), getBaseTokenMetrics(tokenDoc));

    const entryUpdate = {
      _id: tokenDoc.id,
      texture: restored.texture,
      sort: restored.sort,
      [`flags.${MODULE_ID}.base`]: createForcedDeletion()
    };

    if (
      restored.x !== src.x || restored.y !== src.y
      || restored.width !== src.width || restored.height !== src.height
    ) {
      entryUpdate.x = restored.x;
      entryUpdate.y = restored.y;
      entryUpdate.width = restored.width;
      entryUpdate.height = restored.height;
      requestDisplacement({ movement }, tokenDoc.id, restored);
    }

    updates.push(entryUpdate);
  }

  const updated = await commitSceneTokenUpdates(scene, updates, duration, { movement, prosceniumRestore: true });
  return updated.filter(doc => !doc.getFlag?.(MODULE_ID, "base")).length;
}
