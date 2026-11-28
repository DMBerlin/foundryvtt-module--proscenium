import { MODULE_ID, SCALE_BOUNDS } from "./constants.mjs";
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

const DEPTH_ZONE_TYPE = `${MODULE_ID}.depthZone`;

/**
 * Read normalized Proscenium config from a Scene document.
 * @param {Scene|null|undefined} scene
 */
export function getSceneConfig(scene) {
  return normalizeSceneConfig(scene?.flags?.[MODULE_ID]);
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
  if ( !match ) return { scale: base.scale, sortOffset: 0, inverted: base.inverted, zone: null };

  const bounds = match.region.bounds
    ? { y: match.region.bounds.y, height: match.region.bounds.height }
    : null;
  const zoned = applyDepthZone(match.behavior.system, base.scale, anchor.y, bounds);
  return { scale: zoned.scale, sortOffset: zoned.sortOffset, inverted: base.inverted, zone: match.behavior };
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
 * Build a ForcedDeletion operator (Foundry v14+) or fallback null for unsetting a flag.
 */
function createForcedDeletion() {
  if ( globalThis.foundry?.data?.operators?.ForcedDeletion ) {
    return new globalThis.foundry.data.operators.ForcedDeletion();
  }
  return null;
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
 * Mark pasted token data during `pasteToken` so `preCreateToken` knows the token came from Copy & Paste.
 * @param {object[]} data
 * @param {{cut?: boolean}} [options]
 */
export function handlePasteTokenData(data, { cut = false } = {}) {
  if ( cut || !Array.isArray(data) ) return;
  for ( const item of data ) {
    if ( item?.flags?.[MODULE_ID]?.base ) {
      setNestedProperty(item, `flags.${MODULE_ID}._pasted`, true);
    }
  }
}

/**
 * Apply Proscenium perspective when a TokenDocument is first created on an enabled scene.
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

  if ( options?.prosceniumSkip ) return;
  const scene = tokenDoc.parent;
  const config = getSceneConfig(scene);
  if ( !config.enabled ) return;

  const hadStoredBase = Boolean(tokenDoc.getFlag?.(MODULE_ID, "base") ?? data?.flags?.[MODULE_ID]?.base);
  const base = getBaseTokenMetrics(tokenDoc);
  const grid = getSceneGridMetrics(scene);
  const scalingTarget = resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless);
  const getPixelSize = (w, h) => getPixelSizeForDimensions(tokenDoc, w, h, grid);

  const { widthPx, heightPx } = getPixelSize(tokenDoc._source.width, tokenDoc._source.height);
  const currentRect = { x: tokenDoc._source.x, y: tokenDoc._source.y, widthPx, heightPx };

  // When pasting an already-scaled token in feet mode, Foundry centers the paste at the cursor;
  // use center for initial placement so the pasted token lands at the cursor.
  const effectiveAnchorMode = (hadStoredBase && isPasted && config.anchorMode === "feet")
    ? "center"
    : config.anchorMode;

  const anchor = getAnchorPoint(currentRect, effectiveAnchorMode);
  const { scale, sortOffset, inverted } = resolveScaleAtAnchor(
    scene,
    anchor,
    tokenDoc._source.elevation ?? 0,
    tokenDoc._source.level ?? null,
    config
  );

  const transform = computeTokenPerspectiveTransform({
    base,
    currentRect,
    gridSize: grid,
    getPixelSize,
    targetScale: scale,
    scalingTarget,
    anchorMode: effectiveAnchorMode,
    autoSort: config.autoSort,
    invertSort: inverted,
    sortOffset
  });

  const update = {
    [`flags.${MODULE_ID}.base`]: base,
    texture: {
      scaleX: transform.scaleX,
      scaleY: transform.scaleY
    }
  };

  if ( scalingTarget === "dimensions" ) {
    update.x = transform.x;
    update.y = transform.y;
    update.width = transform.width;
    update.height = transform.height;
  } else if (
    hadStoredBase
    && (tokenDoc._source.width !== base.width || tokenDoc._source.height !== base.height)
  ) {
    // Cross-mode paste (e.g., copied in dimensions mode, pasted into texture mode):
    // restore base token footprint centered at the anchor.
    const { widthPx: baseW, heightPx: baseH } = getPixelSize(base.width, base.height);
    update.width = base.width;
    update.height = base.height;
    update.x = Math.round(anchor.x - (baseW / 2));
    update.y = effectiveAnchorMode === "feet"
      ? Math.round(anchor.y - baseH)
      : Math.round(anchor.y - (baseH / 2));
  }

  if ( config.autoSort ) update.sort = transform.sort;
  try {
    tokenDoc.updateSource(update);
  } catch(err) {
    console.warn(`${MODULE_ID} | Failed to apply initial perspective on Token creation:`, err);
  }
}

/**
 * Prepare Proscenium perspective changes BEFORE TokenDocument#_preUpdate runs #preUpdateMovement.
 * This ensures Foundry v14 pathfinding, wall constraints, measurements, movement history,
 * and waypoint animations all operate on perspective-adjusted coordinates and dimensions.
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {object} options
 */
export function prepareTokenPerspectiveUpdate(tokenDoc, changed, options) {
  if ( options?.prosceniumSkip ) return;
  if ( options?.prosceniumAppliedIds?.has(tokenDoc.id) ) return;
  const scene = tokenDoc.parent;
  const config = getSceneConfig(scene);
  if ( !config.enabled ) return;

  const grid = getSceneGridMetrics(scene);
  const scalingTarget = resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless);
  const getPixelSize = (w, h) => getPixelSizeForDimensions(tokenDoc, w, h, grid);
  let base = getBaseTokenMetrics(tokenDoc);

  const movementEntry = options?.movement?.[tokenDoc.id];
  const hasWaypoints = Array.isArray(movementEntry?.waypoints) && movementEntry.waypoints.length > 0;
  const lastWaypoint = hasWaypoints ? movementEntry.waypoints.at(-1) : null;
  const isPaste = Boolean(options?.isPaste);

  const positionChanged = hasWaypoints
    || ("x" in changed)
    || ("y" in changed)
    || ("elevation" in changed)
    || ("level" in changed);

  const directDimEdited = !isPaste && (
    (("width" in changed) && changed.width !== tokenDoc._source.width)
    || (("height" in changed) && changed.height !== tokenDoc._source.height)
  );
  const waypointDimEdited = Boolean(
    !isPaste && lastWaypoint && (
      (lastWaypoint.width !== undefined && lastWaypoint.width !== tokenDoc._source.width)
      || (lastWaypoint.height !== undefined && lastWaypoint.height !== tokenDoc._source.height)
    )
  );
  const dimensionEdited = directDimEdited || waypointDimEdited;
  const textureScaleEdited = Boolean(
    !isPaste && changed.texture && (
      (("scaleX" in changed.texture) && changed.texture.scaleX !== tokenDoc._source.texture?.scaleX)
      || (("scaleY" in changed.texture) && changed.texture.scaleY !== tokenDoc._source.texture?.scaleY)
    )
  );
  const sortEdited = ("sort" in changed) && !config.autoSort;

  if ( sortEdited ) {
    base = { ...base, sort: Math.round(Number(changed.sort)) };
    setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
  }

  // Translate explicit GM/API size or texture-scale edits into updated unscaled base metrics
  if ( dimensionEdited || textureScaleEdited ) {
    const refX = lastWaypoint?.x ?? changed.x ?? tokenDoc._source.x;
    const refY = lastWaypoint?.y ?? changed.y ?? tokenDoc._source.y;
    const refW = tokenDoc._source.width;
    const refH = tokenDoc._source.height;
    const refElev = lastWaypoint?.elevation ?? changed.elevation ?? tokenDoc._source.elevation ?? 0;
    const refLevel = lastWaypoint?.level ?? changed.level ?? tokenDoc._source.level ?? null;
    const { widthPx, heightPx } = getPixelSize(refW, refH);
    const anchor = getAnchorPoint({ x: refX, y: refY, widthPx, heightPx }, config.anchorMode);
    const { scale } = resolveScaleAtAnchor(scene, anchor, refElev, refLevel, config);
    const safeScale = Math.max(SCALE_BOUNDS.MIN, scale);

    base = { ...base };
    const editedW = waypointDimEdited && lastWaypoint.width !== undefined
      ? lastWaypoint.width
      : ("width" in changed ? changed.width : undefined);
    const editedH = waypointDimEdited && lastWaypoint.height !== undefined
      ? lastWaypoint.height
      : ("height" in changed ? changed.height : undefined);

    if ( editedW !== undefined ) {
      base.width = scalingTarget === "dimensions"
        ? roundTo(clampNumber(Number(editedW) / safeScale, SCALE_BOUNDS.MIN, 100), 4)
        : Math.max(SCALE_BOUNDS.MIN, Number(editedW));
    }
    if ( editedH !== undefined ) {
      base.height = scalingTarget === "dimensions"
        ? roundTo(clampNumber(Number(editedH) / safeScale, SCALE_BOUNDS.MIN, 100), 4)
        : Math.max(SCALE_BOUNDS.MIN, Number(editedH));
    }
    if ( changed.texture && ("scaleX" in changed.texture) ) {
      const raw = Number(changed.texture.scaleX);
      const sign = raw < 0 ? -1 : 1;
      base.scaleX = scalingTarget === "texture"
        ? roundTo(sign * clampNumber(Math.abs(raw) / safeScale, SCALE_BOUNDS.MIN, 100), 4)
        : raw;
    }
    if ( changed.texture && ("scaleY" in changed.texture) ) {
      const raw = Number(changed.texture.scaleY);
      const sign = raw < 0 ? -1 : 1;
      base.scaleY = scalingTarget === "texture"
        ? roundTo(sign * clampNumber(Math.abs(raw) / safeScale, SCALE_BOUNDS.MIN, 100), 4)
        : raw;
    }
    setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
  } else if ( positionChanged && !tokenDoc.getFlag?.(MODULE_ID, "base") ) {
    setNestedProperty(changed, `flags.${MODULE_ID}.base`, base);
  }

  if ( !positionChanged && !dimensionEdited && !textureScaleEdited ) return;

  let finalTransform = null;
  if ( hasWaypoints ) {
    for ( const wp of movementEntry.waypoints ) {
      // On resize waypoints, use the pre-resize _source width/height to preserve the token's anchor (especially feet)
      const wpW = waypointDimEdited ? tokenDoc._source.width : (wp.width ?? tokenDoc._source.width);
      const wpH = waypointDimEdited ? tokenDoc._source.height : (wp.height ?? tokenDoc._source.height);
      const { widthPx, heightPx } = getPixelSize(wpW, wpH);
      const rect = {
        x: wp.x ?? tokenDoc._source.x,
        y: wp.y ?? tokenDoc._source.y,
        widthPx,
        heightPx
      };
      const anchor = getAnchorPoint(rect, config.anchorMode);
      const { scale, sortOffset, inverted } = resolveScaleAtAnchor(
        scene,
        anchor,
        wp.elevation ?? tokenDoc._source.elevation ?? 0,
        wp.level ?? tokenDoc._source.level ?? null,
        config
      );
      const transform = computeTokenPerspectiveTransform({
        base,
        currentRect: rect,
        gridSize: grid,
        getPixelSize,
        targetScale: scale,
        scalingTarget,
        anchorMode: config.anchorMode,
        autoSort: config.autoSort,
        invertSort: inverted,
        sortOffset
      });
      if ( scalingTarget === "dimensions" ) {
        wp.x = transform.x;
        wp.y = transform.y;
        wp.width = transform.width;
        wp.height = transform.height;
      }
      finalTransform = transform;
    }
  } else {
    const targetX = changed.x ?? tokenDoc._source.x;
    const targetY = changed.y ?? tokenDoc._source.y;
    // Use pre-resize _source dimensions when resizing so feet/center anchor remains pinned
    const targetW = directDimEdited ? tokenDoc._source.width : (changed.width ?? tokenDoc._source.width);
    const targetH = directDimEdited ? tokenDoc._source.height : (changed.height ?? tokenDoc._source.height);
    const targetElev = changed.elevation ?? tokenDoc._source.elevation ?? 0;
    const targetLevel = changed.level ?? tokenDoc._source.level ?? null;
    const { widthPx, heightPx } = getPixelSize(targetW, targetH);
    const rect = { x: targetX, y: targetY, widthPx, heightPx };
    const anchor = getAnchorPoint(rect, config.anchorMode);
    const { scale, sortOffset, inverted } = resolveScaleAtAnchor(scene, anchor, targetElev, targetLevel, config);
    finalTransform = computeTokenPerspectiveTransform({
      base,
      currentRect: rect,
      gridSize: grid,
      getPixelSize,
      targetScale: scale,
      scalingTarget,
      anchorMode: config.anchorMode,
      autoSort: config.autoSort,
      invertSort: inverted,
      sortOffset
    });

    // Only write movement fields when position or dimensions actually changed (prevents texture-only edits from triggering movement)
    if ( scalingTarget === "dimensions" && (positionChanged || dimensionEdited) ) {
      changed.x = finalTransform.x;
      changed.y = finalTransform.y;
      changed.width = finalTransform.width;
      changed.height = finalTransform.height;
    }
  }

  setNestedProperty(changed, "texture.scaleX", finalTransform.scaleX);
  setNestedProperty(changed, "texture.scaleY", finalTransform.scaleY);
  if ( config.autoSort ) changed.sort = finalTransform.sort;

  // Ensure texture scale animates in sync with token movement in v14
  if ( positionChanged && scalingTarget === "texture" ) {
    options.animation = { ...(options.animation ?? {}), linkToMovement: true };
  }
  options.prosceniumAppliedIds ??= new Set();
  options.prosceniumAppliedIds.add(tokenDoc.id);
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

  const scene = token.document?.parent;
  const config = getSceneConfig(scene);
  if ( !config.enabled ) return;

  const grid = getSceneGridMetrics(scene);
  const scalingTarget = resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless);
  const getPixelSize = (w, h) => getPixelSizeForDimensions(token.document, w, h, grid);

  let base;
  let rawX;
  let rawY;
  let rawW;
  let rawH;
  let rawElev;
  let rawLevel;

  if ( previewType === "dragging" ) {
    const origDoc = token._original?.document;
    if ( !origDoc ) return;
    base = getBaseTokenMetrics(origDoc);
    const dragContext = token.layer?._draggedToken?.mouseInteractionManager?.interactionData?.contexts?.[token.document.id];
    const dest = dragContext?.destination;
    if ( dest ) {
      rawX = dest.x;
      rawY = dest.y;
      rawW = dest.width ?? origDoc._source.width;
      rawH = dest.height ?? origDoc._source.height;
      rawElev = dest.elevation ?? origDoc._source.elevation ?? 0;
      rawLevel = dest.level ?? origDoc._source.level ?? null;
    } else {
      // Keep x/y and w/h in the same coordinate frame to prevent drift on non-move refreshes
      rawX = token.document.x;
      rawY = token.document.y;
      rawW = token.document.width;
      rawH = token.document.height;
      rawElev = token.document.elevation ?? 0;
      rawLevel = token.document.level ?? null;
    }
  } else {
    // Creation preview (e.g., TokenLayer#placeTokens): capture unscaled base once, then read matching x/y/w/h
    token._prosceniumCreationBase ??= getBaseTokenMetrics(token.document);
    base = token._prosceniumCreationBase;
    rawX = token.document.x;
    rawY = token.document.y;
    rawW = token.document.width;
    rawH = token.document.height;
    rawElev = token.document.elevation ?? 0;
    rawLevel = token.document.level ?? null;
  }

  const { widthPx, heightPx } = getPixelSize(rawW, rawH);
  const currentRect = { x: rawX, y: rawY, widthPx, heightPx };
  const anchor = getAnchorPoint(currentRect, config.anchorMode);
  const { scale, sortOffset, inverted } = resolveScaleAtAnchor(scene, anchor, rawElev, rawLevel, config);

  const transform = computeTokenPerspectiveTransform({
    base,
    currentRect,
    gridSize: grid,
    getPixelSize,
    targetScale: scale,
    scalingTarget,
    anchorMode: config.anchorMode,
    autoSort: config.autoSort,
    invertSort: inverted,
    sortOffset
  });

  const posChanged = scalingTarget === "dimensions"
    && (token.document.x !== transform.x || token.document.y !== transform.y);
  const sizeChanged = scalingTarget === "dimensions"
    && (token.document.width !== transform.width || token.document.height !== transform.height);
  const texChanged = token.document.texture.scaleX !== transform.scaleX
    || token.document.texture.scaleY !== transform.scaleY;
  const sortChanged = config.autoSort && token.document.sort !== transform.sort;

  if ( scalingTarget === "dimensions" ) {
    token.document.x = transform.x;
    token.document.y = transform.y;
    token.document.width = transform.width;
    token.document.height = transform.height;
  }
  token.document.texture.scaleX = transform.scaleX;
  token.document.texture.scaleY = transform.scaleY;
  if ( config.autoSort ) {
    token.document.sort = transform.sort;
  }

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
  if ( sortChanged ) {
    flags.refreshState = true;
  }
}

/**
 * Recalculate perspective for all tokens on a Scene.
 * @param {Scene} scene
 * @param {{duration?: number, configOverride?: object}} [options]
 * @returns {Promise<number>} Number of updated tokens
 */
export async function recalculateSceneTokens(scene, { duration = 200, configOverride = null } = {}) {
  if ( !scene || !game.user?.isGM ) return 0;
  const config = configOverride ? normalizeSceneConfig(configOverride) : getSceneConfig(scene);
  if ( !config.enabled ) return 0;

  const grid = getSceneGridMetrics(scene);
  const scalingTarget = resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless);
  const updates = [];

  for ( const tokenDoc of scene.tokens ) {
    const base = getBaseTokenMetrics(tokenDoc);
    const getPixelSize = (w, h) => getPixelSizeForDimensions(tokenDoc, w, h, grid);
    const { widthPx, heightPx } = getPixelSize(tokenDoc._source.width, tokenDoc._source.height);
    const currentRect = {
      x: tokenDoc._source.x,
      y: tokenDoc._source.y,
      widthPx,
      heightPx
    };
    const anchor = getAnchorPoint(currentRect, config.anchorMode);
    const { scale, sortOffset, inverted } = resolveScaleAtAnchor(
      scene,
      anchor,
      tokenDoc._source.elevation ?? 0,
      tokenDoc._source.level ?? null,
      config
    );
    const transform = computeTokenPerspectiveTransform({
      base,
      currentRect,
      gridSize: grid,
      getPixelSize,
      targetScale: scale,
      scalingTarget,
      anchorMode: config.anchorMode,
      autoSort: config.autoSort,
      invertSort: inverted,
      sortOffset
    });

    const entryUpdate = {
      _id: tokenDoc.id,
      [`flags.${MODULE_ID}.base`]: base,
      texture: {
        scaleX: transform.scaleX,
        scaleY: transform.scaleY
      }
    };

    // Only include movement fields if they actually changed (avoids spurious movement workflows in texture mode)
    if (
      transform.x !== tokenDoc._source.x
      || transform.y !== tokenDoc._source.y
      || transform.width !== tokenDoc._source.width
      || transform.height !== tokenDoc._source.height
    ) {
      entryUpdate.x = transform.x;
      entryUpdate.y = transform.y;
      entryUpdate.width = transform.width;
      entryUpdate.height = transform.height;
    }

    if ( config.autoSort || tokenDoc._source.sort !== transform.sort ) {
      entryUpdate.sort = transform.sort;
    }
    updates.push(entryUpdate);
  }

  if ( !updates.length ) return 0;
  await scene.updateEmbeddedDocuments("Token", updates, {
    prosceniumSkip: true,
    action: "displace",
    method: "config",
    autoRotate: false,
    showRuler: false,
    constrainOptions: { ignoreWalls: true, ignoreCost: true },
    animation: { duration }
  });
  return updates.length;
}

/**
 * Restore all tokens on a Scene back to their saved base dimensions, texture scale, and sort order.
 * @param {Scene} scene
 * @param {{duration?: number}} [options]
 * @returns {Promise<number>} Number of restored tokens
 */
export async function resetSceneTokens(scene, { duration = 200 } = {}) {
  if ( !scene || !game.user?.isGM ) return 0;
  const config = getSceneConfig(scene);
  const grid = getSceneGridMetrics(scene);
  const updates = [];

  for ( const tokenDoc of scene.tokens ) {
    const stored = tokenDoc.getFlag?.(MODULE_ID, "base");
    if ( !stored ) continue;

    const getPixelSize = (w, h) => getPixelSizeForDimensions(tokenDoc, w, h, grid);
    const { widthPx: curW, heightPx: curH } = getPixelSize(tokenDoc._source.width, tokenDoc._source.height);
    const anchor = getAnchorPoint(
      { x: tokenDoc._source.x, y: tokenDoc._source.y, widthPx: curW, heightPx: curH },
      config.anchorMode
    );
    const { widthPx: baseW, heightPx: baseH } = getPixelSize(stored.width, stored.height);
    const x = Math.round(anchor.x - (baseW / 2));
    const y = config.anchorMode === "feet"
      ? Math.round(anchor.y - baseH)
      : Math.round(anchor.y - (baseH / 2));

    const entryUpdate = {
      _id: tokenDoc.id,
      texture: {
        scaleX: stored.scaleX,
        scaleY: stored.scaleY
      },
      sort: Number.isFinite(Number(stored.sort)) ? Math.round(Number(stored.sort)) : 0,
      [`flags.${MODULE_ID}.base`]: createForcedDeletion()
    };

    if (
      x !== tokenDoc._source.x
      || y !== tokenDoc._source.y
      || stored.width !== tokenDoc._source.width
      || stored.height !== tokenDoc._source.height
    ) {
      entryUpdate.x = x;
      entryUpdate.y = y;
      entryUpdate.width = stored.width;
      entryUpdate.height = stored.height;
    }

    updates.push(entryUpdate);
  }

  if ( !updates.length ) return 0;
  await scene.updateEmbeddedDocuments("Token", updates, {
    prosceniumSkip: true,
    action: "displace",
    method: "config",
    autoRotate: false,
    showRuler: false,
    constrainOptions: { ignoreWalls: true, ignoreCost: true },
    animation: { duration }
  });
  return updates.length;
}
