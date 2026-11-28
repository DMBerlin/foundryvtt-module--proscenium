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
const refreshingPreviews = new WeakSet();

/**
 * Read normalized Proscenium config from a Scene document.
 * @param {Scene|null|undefined} scene
 */
export function getSceneConfig(scene) {
  return normalizeSceneConfig(scene?.flags?.[MODULE_ID]);
}

/**
 * Read a TokenDocument's unscaled base dimensions & texture scale.
 * @param {TokenDocument} tokenDoc
 * @returns {{width: number, height: number, scaleX: number, scaleY: number}}
 */
export function getBaseTokenMetrics(tokenDoc) {
  const stored = tokenDoc.getFlag?.(MODULE_ID, "base") ?? tokenDoc.flags?.[MODULE_ID]?.base;
  if ( stored && Number.isFinite(stored.width) && Number.isFinite(stored.height) ) {
    return {
      width: Math.max(SCALE_BOUNDS.MIN, Number(stored.width)),
      height: Math.max(SCALE_BOUNDS.MIN, Number(stored.height)),
      scaleX: Number.isFinite(Number(stored.scaleX)) ? Number(stored.scaleX) : 1,
      scaleY: Number.isFinite(Number(stored.scaleY)) ? Number(stored.scaleY) : 1
    };
  }
  const source = tokenDoc._source ?? tokenDoc;
  return {
    width: Math.max(SCALE_BOUNDS.MIN, Number(source.width ?? 1)),
    height: Math.max(SCALE_BOUNDS.MIN, Number(source.height ?? 1)),
    scaleX: Number.isFinite(Number(source.texture?.scaleX)) ? Number(source.texture.scaleX) : 1,
    scaleY: Number.isFinite(Number(source.texture?.scaleY)) ? Number(source.texture.scaleY) : 1
  };
}

/**
 * Find the highest-priority active Proscenium Depth Zone RegionBehavior containing a point.
 * @param {Scene} scene
 * @param {{x: number, y: number}} point
 * @param {number} [elevation=0]
 * @param {string|null} [levelId=null]
 * @returns {{behavior: RegionBehavior, region: RegionDocument}|null}
 */
export function findActiveDepthZone(scene, point, elevation = 0, levelId = null) {
  if ( !scene?.regions?.size ) return null;
  let best = null;
  let bestPriority = -Infinity;

  for ( const region of scene.regions ) {
    if ( levelId && region.levels?.size && !region.levels.has(levelId) ) continue;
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
      if ( priority >= bestPriority ) {
        bestPriority = priority;
        best = { behavior, region };
      }
    }
  }

  return best;
}

/**
 * Resolve final perspective scale & sort offset for a given scene point.
 * @param {Scene} scene
 * @param {{x: number, y: number}} anchor
 * @param {number} [elevation=0]
 * @param {string|null} [levelId=null]
 * @param {ReturnType<typeof normalizeSceneConfig>} [config]
 * @returns {{scale: number, sortOffset: number, zone: RegionBehavior|null}}
 */
export function resolveScaleAtAnchor(scene, anchor, elevation = 0, levelId = null, config = getSceneConfig(scene)) {
  const base = computeScaleAtY(anchor.y, config, scene.dimensions);
  const match = findActiveDepthZone(scene, anchor, elevation, levelId);
  if ( !match ) return { scale: base.scale, sortOffset: 0, zone: null };

  const bounds = match.region.bounds
    ? { y: match.region.bounds.y, height: match.region.bounds.height }
    : null;
  const zoned = applyDepthZone(match.behavior.system, base.scale, anchor.y, bounds);
  return { scale: zoned.scale, sortOffset: zoned.sortOffset, zone: match.behavior };
}

/**
 * Compute target grid pixel size from scene.
 * @param {Scene} scene
 * @returns {{sizeX: number, sizeY: number, isGridless: boolean}}
 */
function getSceneGridMetrics(scene) {
  const sizeX = Math.max(1, Number(scene?.grid?.sizeX ?? scene?.grid?.size ?? 100));
  const sizeY = Math.max(1, Number(scene?.grid?.sizeY ?? scene?.grid?.size ?? 100));
  const isGridless = scene?.grid?.type === CONST.GRID_TYPES.GRIDLESS;
  return { sizeX, sizeY, isGridless };
}

/**
 * Compute pixel width/height for a token rect using TokenDocument#getSize if available.
 * @param {TokenDocument} tokenDoc
 * @param {number} width
 * @param {number} height
 * @param {{sizeX: number, sizeY: number}} gridMetrics
 */
function getPixelSizeForDimensions(tokenDoc, width, height, gridMetrics) {
  if ( typeof tokenDoc.getSize === "function" ) {
    const size = tokenDoc.getSize({ width, height });
    return { widthPx: size.width, heightPx: size.height };
  }
  return { widthPx: width * gridMetrics.sizeX, heightPx: height * gridMetrics.sizeY };
}

/**
 * Apply Proscenium perspective when a TokenDocument is first created on an enabled scene.
 * @param {TokenDocument} tokenDoc
 * @param {object} _data
 * @param {object} options
 */
export function handlePreCreateToken(tokenDoc, _data, options) {
  if ( options?.prosceniumSkip ) return;
  const scene = tokenDoc.parent;
  const config = getSceneConfig(scene);
  if ( !config.enabled ) return;

  const base = getBaseTokenMetrics(tokenDoc);
  const grid = getSceneGridMetrics(scene);
  const scalingTarget = resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless);
  const { widthPx, heightPx } = getPixelSizeForDimensions(tokenDoc, tokenDoc._source.width, tokenDoc._source.height, grid);
  const currentRect = { x: tokenDoc._source.x, y: tokenDoc._source.y, widthPx, heightPx };
  const anchor = getAnchorPoint(currentRect, config.anchorMode);
  const { scale, sortOffset } = resolveScaleAtAnchor(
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
    targetScale: scale,
    scalingTarget,
    anchorMode: config.anchorMode,
    autoSort: config.autoSort,
    sortOffset
  });

  const update = {
    [`flags.${MODULE_ID}.base`]: base,
    x: transform.x,
    y: transform.y,
    width: transform.width,
    height: transform.height,
    texture: {
      scaleX: transform.scaleX,
      scaleY: transform.scaleY
    }
  };
  if ( config.autoSort ) update.sort = transform.sort;
  tokenDoc.updateSource(update);
}

/**
 * Apply Proscenium perspective during Token updates (dragging, keyboard movement, API, or TokenConfig edits).
 * @param {TokenDocument} tokenDoc
 * @param {object} changed
 * @param {object} options
 */
export function handlePreUpdateToken(tokenDoc, changed, options) {
  if ( options?.prosceniumSkip || options?.prosceniumApplied ) return;
  const scene = tokenDoc.parent;
  const config = getSceneConfig(scene);
  if ( !config.enabled ) return;

  const grid = getSceneGridMetrics(scene);
  const scalingTarget = resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless);
  let base = getBaseTokenMetrics(tokenDoc);

  const movementEntry = options?.movement?.[tokenDoc.id];
  const hasWaypoints = Array.isArray(movementEntry?.waypoints) && movementEntry.waypoints.length > 0;
  const positionChanged = hasWaypoints
    || ("x" in changed)
    || ("y" in changed)
    || ("elevation" in changed)
    || ("level" in changed);

  const dimensionEdited = ("width" in changed) || ("height" in changed);
  const textureScaleEdited = Boolean(
    changed.texture && (("scaleX" in changed.texture) || ("scaleY" in changed.texture))
  );

  // If the user explicitly edited width/height/scaleX/scaleY (e.g., via TokenConfig),
  // translate that edit into updated unscaled base metrics before re-applying perspective.
  if ( (dimensionEdited || textureScaleEdited) && !hasWaypoints ) {
    const refX = changed.x ?? tokenDoc._source.x;
    const refY = changed.y ?? tokenDoc._source.y;
    const refW = changed.width ?? tokenDoc._source.width;
    const refH = changed.height ?? tokenDoc._source.height;
    const refElev = changed.elevation ?? tokenDoc._source.elevation ?? 0;
    const refLevel = changed.level ?? tokenDoc._source.level ?? null;
    const { widthPx, heightPx } = getPixelSizeForDimensions(tokenDoc, refW, refH, grid);
    const anchor = getAnchorPoint({ x: refX, y: refY, widthPx, heightPx }, config.anchorMode);
    const { scale } = resolveScaleAtAnchor(scene, anchor, refElev, refLevel, config);
    const safeScale = Math.max(SCALE_BOUNDS.MIN, scale);

    base = { ...base };
    if ( "width" in changed ) {
      base.width = scalingTarget === "dimensions"
        ? roundTo(clampNumber(Number(changed.width) / safeScale, SCALE_BOUNDS.MIN, 100), 4)
        : Math.max(SCALE_BOUNDS.MIN, Number(changed.width));
    }
    if ( "height" in changed ) {
      base.height = scalingTarget === "dimensions"
        ? roundTo(clampNumber(Number(changed.height) / safeScale, SCALE_BOUNDS.MIN, 100), 4)
        : Math.max(SCALE_BOUNDS.MIN, Number(changed.height));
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
    foundry.utils.setProperty(changed, `flags.${MODULE_ID}.base`, base);
  } else if ( !tokenDoc.getFlag?.(MODULE_ID, "base") ) {
    foundry.utils.setProperty(changed, `flags.${MODULE_ID}.base`, base);
  }

  if ( !positionChanged && !dimensionEdited && !textureScaleEdited ) return;

  // Update each waypoint if Foundry v14 drag/path movement waypoints were provided
  let finalTransform = null;
  if ( hasWaypoints ) {
    for ( const wp of movementEntry.waypoints ) {
      const wpW = wp.width ?? tokenDoc._source.width;
      const wpH = wp.height ?? tokenDoc._source.height;
      const { widthPx, heightPx } = getPixelSizeForDimensions(tokenDoc, wpW, wpH, grid);
      const rect = {
        x: wp.x ?? tokenDoc._source.x,
        y: wp.y ?? tokenDoc._source.y,
        widthPx,
        heightPx
      };
      const anchor = getAnchorPoint(rect, config.anchorMode);
      const { scale, sortOffset } = resolveScaleAtAnchor(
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
        targetScale: scale,
        scalingTarget,
        anchorMode: config.anchorMode,
        autoSort: config.autoSort,
        sortOffset
      });
      wp.x = transform.x;
      wp.y = transform.y;
      wp.width = transform.width;
      wp.height = transform.height;
      finalTransform = transform;
    }
  }

  if ( !finalTransform ) {
    const targetX = changed.x ?? tokenDoc._source.x;
    const targetY = changed.y ?? tokenDoc._source.y;
    const targetW = changed.width ?? tokenDoc._source.width;
    const targetH = changed.height ?? tokenDoc._source.height;
    const targetElev = changed.elevation ?? tokenDoc._source.elevation ?? 0;
    const targetLevel = changed.level ?? tokenDoc._source.level ?? null;
    const { widthPx, heightPx } = getPixelSizeForDimensions(tokenDoc, targetW, targetH, grid);
    const rect = { x: targetX, y: targetY, widthPx, heightPx };
    const anchor = getAnchorPoint(rect, config.anchorMode);
    const { scale, sortOffset } = resolveScaleAtAnchor(scene, anchor, targetElev, targetLevel, config);
    finalTransform = computeTokenPerspectiveTransform({
      base,
      currentRect: rect,
      gridSize: grid,
      targetScale: scale,
      scalingTarget,
      anchorMode: config.anchorMode,
      autoSort: config.autoSort,
      sortOffset
    });
  }

  changed.x = finalTransform.x;
  changed.y = finalTransform.y;
  changed.width = finalTransform.width;
  changed.height = finalTransform.height;
  foundry.utils.setProperty(changed, "texture.scaleX", finalTransform.scaleX);
  foundry.utils.setProperty(changed, "texture.scaleY", finalTransform.scaleY);
  if ( config.autoSort ) changed.sort = finalTransform.sort;

  // Ensure texture scale animates in sync with token movement in v14
  if ( positionChanged && scalingTarget === "texture" ) {
    options.animation = { ...(options.animation ?? {}), linkToMovement: true };
  }
  options.prosceniumApplied = true;
}

/**
 * Live drag-preview perspective update during `refreshToken`.
 * Runs synchronously for preview clones so tokens shrink/grow smoothly under the cursor while dragging.
 * @param {Token} token
 */
export function handleRefreshToken(token) {
  if ( !token?.isPreview || !token._original?.document ) return;
  if ( refreshingPreviews.has(token) ) return;

  const scene = token.document.parent;
  const config = getSceneConfig(scene);
  if ( !config.enabled ) return;

  const base = getBaseTokenMetrics(token._original.document);
  const grid = getSceneGridMetrics(scene);
  const scalingTarget = resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless);
  const { widthPx, heightPx } = getPixelSizeForDimensions(
    token.document,
    token.document.width,
    token.document.height,
    grid
  );
  const currentRect = {
    x: token.document.x,
    y: token.document.y,
    widthPx,
    heightPx
  };
  const anchor = getAnchorPoint(currentRect, config.anchorMode);
  const { scale, sortOffset } = resolveScaleAtAnchor(
    scene,
    anchor,
    token.document.elevation ?? 0,
    token.document.level ?? null,
    config
  );

  const transform = computeTokenPerspectiveTransform({
    base,
    currentRect,
    gridSize: grid,
    targetScale: scale,
    scalingTarget,
    anchorMode: config.anchorMode,
    autoSort: config.autoSort,
    sortOffset
  });

  refreshingPreviews.add(token);
  try {
    token.document.x = transform.x;
    token.document.y = transform.y;
    token.document.width = transform.width;
    token.document.height = transform.height;
    token.document.texture.scaleX = transform.scaleX;
    token.document.texture.scaleY = transform.scaleY;
    if ( config.autoSort ) {
      token.document.sort = transform.sort;
      if ( token.mesh ) token.mesh.sort = transform.sort;
    }
    token._refreshPosition?.();
    token._refreshSize?.();
    token._refreshShape?.();
    token._refreshBorder?.();
  } finally {
    refreshingPreviews.delete(token);
  }
}

/**
 * Recalculate perspective for all tokens on a Scene.
 * @param {Scene} scene
 * @param {{duration?: number}} [options]
 * @returns {Promise<number>} Number of updated tokens
 */
export async function recalculateSceneTokens(scene, { duration = 200 } = {}) {
  if ( !scene || !game.user?.isGM ) return 0;
  const config = getSceneConfig(scene);
  if ( !config.enabled ) return 0;

  const grid = getSceneGridMetrics(scene);
  const scalingTarget = resolveEffectiveScalingTarget(config.scalingMode, grid.isGridless);
  const updates = [];

  for ( const tokenDoc of scene.tokens ) {
    const base = getBaseTokenMetrics(tokenDoc);
    const { widthPx, heightPx } = getPixelSizeForDimensions(
      tokenDoc,
      tokenDoc._source.width,
      tokenDoc._source.height,
      grid
    );
    const currentRect = {
      x: tokenDoc._source.x,
      y: tokenDoc._source.y,
      widthPx,
      heightPx
    };
    const anchor = getAnchorPoint(currentRect, config.anchorMode);
    const { scale, sortOffset } = resolveScaleAtAnchor(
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
      targetScale: scale,
      scalingTarget,
      anchorMode: config.anchorMode,
      autoSort: config.autoSort,
      sortOffset
    });

    const entryUpdate = {
      _id: tokenDoc.id,
      [`flags.${MODULE_ID}.base`]: base,
      x: transform.x,
      y: transform.y,
      width: transform.width,
      height: transform.height,
      texture: {
        scaleX: transform.scaleX,
        scaleY: transform.scaleY
      }
    };
    if ( config.autoSort ) entryUpdate.sort = transform.sort;
    updates.push(entryUpdate);
  }

  if ( !updates.length ) return 0;
  await scene.updateEmbeddedDocuments("Token", updates, {
    prosceniumSkip: true,
    animation: { duration }
  });
  return updates.length;
}

/**
 * Restore all tokens on a Scene back to their saved base dimensions & texture scale.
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

    const { widthPx: curW, heightPx: curH } = getPixelSizeForDimensions(
      tokenDoc,
      tokenDoc._source.width,
      tokenDoc._source.height,
      grid
    );
    const anchor = getAnchorPoint(
      { x: tokenDoc._source.x, y: tokenDoc._source.y, widthPx: curW, heightPx: curH },
      config.anchorMode
    );
    const { widthPx: baseW, heightPx: baseH } = getPixelSizeForDimensions(
      tokenDoc,
      stored.width,
      stored.height,
      grid
    );
    const x = roundTo(anchor.x - (baseW / 2), 2);
    const y = config.anchorMode === "feet"
      ? roundTo(anchor.y - baseH, 2)
      : roundTo(anchor.y - (baseH / 2), 2);

    updates.push({
      _id: tokenDoc.id,
      x,
      y,
      width: stored.width,
      height: stored.height,
      texture: {
        scaleX: stored.scaleX,
        scaleY: stored.scaleY
      },
      [`flags.${MODULE_ID}.-=base`]: null
    });
  }

  if ( !updates.length ) return 0;
  await scene.updateEmbeddedDocuments("Token", updates, {
    prosceniumSkip: true,
    animation: { duration }
  });
  return updates.length;
}
