import test from "node:test";
import assert from "node:assert/strict";

import {
  applyPreviewPerspective,
  computeTokenTransformAt,
  createTransformContext,
  findActiveDepthZone,
  getBaseTokenMetrics,
  handlePasteTokenData,
  handlePreCreateToken,
  prepareTokenPerspectiveUpdate,
  reconcileTokenPerspectiveUpdate,
  releaseInjectedMovement,
  resolveScaleAtAnchor,
  stripMovementBookkeeping
} from "../scripts/token-depth.mjs";

const MOVEMENT_FIELDS = ["x", "y", "elevation", "width", "height", "depth", "shape", "level"];

function createMockScene({
  gridType = 0,
  size = 100,
  sceneY = 0,
  sceneHeight = 1000,
  proscenium = {},
  regions = []
} = {}) {
  return {
    id: "scene-1",
    grid: { type: gridType, size, sizeX: size, sizeY: size },
    dimensions: { sceneY, sceneHeight, y: sceneY, height: sceneHeight },
    initialLevel: { id: "level-ground" },
    flags: {
      proscenium: {
        enabled: true,
        horizonY: 0.2,
        foregroundY: 0.8,
        minScale: 0.5,
        maxScale: 1.5,
        curve: "linear",
        scalingMode: "auto",
        anchorMode: "center",
        autoSort: true,
        clamp: true,
        ...proscenium
      }
    },
    regions: new Set(regions)
  };
}

function createMockTokenDoc(scene, overrides = {}) {
  const source = {
    x: 450,
    y: 450,
    width: 1,
    height: 1,
    elevation: 0,
    level: "level-ground",
    sort: 5,
    texture: { scaleX: 1, scaleY: 1 },
    flags: {},
    ...overrides
  };
  const doc = {
    id: "tok-1",
    parent: scene,
    _source: source,
    get x() { return source.x; },
    set x(v) { source.x = v; },
    get y() { return source.y; },
    set y(v) { source.y = v; },
    get width() { return source.width; },
    set width(v) { source.width = v; },
    get height() { return source.height; },
    set height(v) { source.height = v; },
    get elevation() { return source.elevation; },
    get level() { return source.level; },
    get sort() { return source.sort; },
    set sort(v) { source.sort = v; },
    get texture() { return source.texture; },
    get flags() { return source.flags; },
    getFlag(ns, key) {
      return source.flags?.[ns]?.[key];
    },
    getSize(data = {}) {
      const w = data.width ?? source.width;
      const h = data.height ?? source.height;
      return { width: w * scene.grid.sizeX, height: h * scene.grid.sizeY };
    },
    updateSource(update) {
      for ( const [k, v] of Object.entries(update) ) {
        if ( k === "flags.proscenium.base" ) {
          source.flags.proscenium ??= {};
          source.flags.proscenium.base = v;
        } else if ( k === "texture" ) {
          Object.assign(source.texture, v);
        } else {
          source[k] = v;
        }
      }
    }
  };
  return doc;
}

/** Commit the Proscenium flags of an accepted update to a mock token, like the core would. */
function commitFlags(doc, changed) {
  const flags = doc._source.flags.proscenium ??= {};
  for ( const [k, v] of Object.entries(changed.flags?.proscenium ?? {}) ) {
    if ( v === null ) delete flags[k];
    else flags[k] = v;
  }
}

test("getBaseTokenMetrics reads source fallback and stored base including sort", () => {
  const scene = createMockScene();
  const doc = createMockTokenDoc(scene, { width: 2, height: 2, sort: 17, texture: { scaleX: -1, scaleY: 1 } });
  assert.deepEqual(getBaseTokenMetrics(doc), { width: 2, height: 2, scaleX: -1, scaleY: 1, sort: 17 });
});

test("findActiveDepthZone enforces level filtering and deterministic priority tie-breaking", () => {
  const regionOtherLevel = {
    id: "reg-z",
    includedInLevel: lvl => lvl === "level-upper",
    testPoint: () => true,
    behaviors: [{ id: "beh-1", type: "proscenium.depthZone", disabled: false, system: { mode: "fixed", scale: 0.3, priority: 10 } }]
  };
  const regionA = {
    id: "reg-a",
    includedInLevel: lvl => lvl === "level-ground",
    testPoint: () => true,
    behaviors: [{ id: "beh-1", type: "proscenium.depthZone", disabled: false, system: { mode: "fixed", scale: 0.6, priority: 5 } }]
  };
  const regionB = {
    id: "reg-b",
    includedInLevel: lvl => lvl === "level-ground",
    testPoint: () => true,
    behaviors: [{ id: "beh-1", type: "proscenium.depthZone", disabled: false, system: { mode: "fixed", scale: 0.8, priority: 5 } }]
  };

  const scene = createMockScene({ regions: [regionOtherLevel, regionA, regionB] });
  const match = findActiveDepthZone(scene, { x: 500, y: 500 }, 0, null);
  assert.equal(match?.region.id, "reg-b");
  assert.equal(match?.behavior.system.scale, 0.8);
});

test("handlePreCreateToken scales new tokens and restores dimensions on cross-mode paste", () => {
  // Gridless scene -> dimensions mode; at y=200 (horizon) scale=0.5
  const gridlessScene = createMockScene({ gridType: 0 });
  const doc = createMockTokenDoc(gridlessScene, { x: 450, y: 150, width: 1, height: 1 }); // center y=200
  handlePreCreateToken(doc, {}, {});
  assert.equal(doc.width, 0.5);
  assert.equal(doc.height, 0.5);
  assert.equal(doc.x, 475);
  assert.equal(doc.y, 175);
  assert.equal(doc.sort, 200);
  assert.equal(doc.flags.proscenium.base.width, 1);

  // Cross-mode copy & paste onto gridded scene (texture mode): restores base 1x1 footprint
  const griddedScene = createMockScene({ gridType: 1 });
  const pasteData = [{ flags: { proscenium: { base: { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 } } } }];
  handlePasteTokenData(pasteData, { cut: false });
  assert.equal(pasteData[0].flags.proscenium._pasted, true);

  const pastedDoc = createMockTokenDoc(griddedScene, {
    x: 475,
    y: 775,
    width: 0.5,
    height: 0.5,
    flags: pasteData[0].flags
  }); // center (500, 800) -> foreground scale=1.5
  handlePreCreateToken(pastedDoc, pasteData[0], {});
  assert.equal(pastedDoc.width, 1);
  assert.equal(pastedDoc.height, 1);
  assert.equal(pastedDoc.texture.scaleX, 1.5);
  assert.equal(pastedDoc.texture.scaleY, 1.5);
  assert.equal(pastedDoc.flags.proscenium._pasted, undefined);
});

test("prepareTokenPerspectiveUpdate updates waypoints, preserves feet on TokenConfig resize, and avoids movement on texture-only edit", () => {
  const scene = createMockScene({ gridType: 0, proscenium: { anchorMode: "feet" } });
  const doc = createMockTokenDoc(scene, {
    x: 450,
    y: 400, // feet at (500, 500) -> mid scale 1.0
    width: 1,
    height: 1,
    flags: { proscenium: { base: { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 } } }
  });

  // 1. TokenConfig submits only the edited fields as a waypoint; the resize keeps the feet pinned at (500, 500)
  const resizeChanges = {};
  const resizeOptions = {
    movement: {
      [doc.id]: {
        method: "config",
        waypoints: [{ width: 2, height: 2, action: "displace" }]
      }
    }
  };
  prepareTokenPerspectiveUpdate(doc, resizeChanges, resizeOptions);
  const wp = resizeOptions.movement[doc.id].waypoints[0];
  assert.equal(wp.width, 2);
  assert.equal(wp.height, 2);
  assert.equal(wp.x, 400); // center x = 500 - 100 = 400
  assert.equal(wp.y, 300); // feet y = 500 - 200 = 300
  assert.equal(resizeChanges.flags.proscenium.base.width, 2);

  // 2. Mirroring only texture.scaleX in dimensions mode must NOT inject x/y/width/height
  const mirrorChanges = { texture: { scaleX: -1 } };
  const mirrorOptions = {};
  prepareTokenPerspectiveUpdate(doc, mirrorChanges, mirrorOptions);
  assert.equal("x" in mirrorChanges, false);
  assert.equal("width" in mirrorChanges, false);
  assert.equal(mirrorChanges.texture.scaleX, -1);
  assert.equal(mirrorChanges.flags.proscenium.base.scaleX, -1);
});

test("applyPreviewPerspective ignores config previews and has zero drift on creation rotation ticks", () => {
  const scene = createMockScene({ gridType: 0 });
  const doc = createMockTokenDoc(scene, { x: 450, y: 150, width: 1, height: 1 }); // center (500, 200) -> scale 0.5

  // Config preview must be completely untouched
  const configPreview = { isPreview: true, _previewType: "config", document: doc };
  const configFlags = { refreshSize: true };
  applyPreviewPerspective(configPreview, configFlags);
  assert.equal(doc.width, 1);

  // Creation preview scales on first frame and stays rock-steady on subsequent rotation ticks
  const creationPreview = { isPreview: true, _previewType: "creation", document: doc };
  const flags1 = { refreshPosition: true };
  applyPreviewPerspective(creationPreview, flags1);
  assert.equal(doc.width, 0.5);
  assert.equal(doc.x, 475);
  assert.equal(doc.y, 175);
  assert.equal(flags1.refreshSize, true);

  const flags2 = { refreshRotation: true };
  applyPreviewPerspective(creationPreview, flags2);
  assert.equal(doc.width, 0.5);
  assert.equal(doc.x, 475);
  assert.equal(doc.y, 175);
  assert.equal(flags2.refreshSize, undefined);
});

test("prepareTokenPerspectiveUpdate scales every token in a shared-options batch move and preserves base on Cut & Paste", () => {
  const scene = createMockScene({ gridType: 0 });
  const docA = createMockTokenDoc(scene, {
    x: 450,
    y: 150,
    width: 0.5,
    height: 0.5,
    flags: { proscenium: { base: { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 } } }
  });
  docA.id = "tok-a";

  const docB = createMockTokenDoc(scene, {
    x: 250,
    y: 150,
    width: 0.5,
    height: 0.5,
    flags: { proscenium: { base: { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 } } }
  });
  docB.id = "tok-b";

  // 1. Batch move sharing a single `options` object must rescale BOTH tokens
  const sharedOptions = {
    movement: {
      "tok-a": { waypoints: [{ x: 475, y: 775, width: 0.5, height: 0.5 }] },
      "tok-b": { waypoints: [{ x: 275, y: 775, width: 0.5, height: 0.5 }] }
    }
  };
  const changesA = {};
  const changesB = {};
  prepareTokenPerspectiveUpdate(docA, changesA, sharedOptions);
  prepareTokenPerspectiveUpdate(docB, changesB, sharedOptions);
  assert.equal(sharedOptions.movement["tok-a"].waypoints[0].width, 1.5);
  assert.equal(sharedOptions.movement["tok-b"].waypoints[0].width, 1.5);

  // 2. Same-scene Cut & Paste (`isPaste: true`) carries old scaled width=0.5 to foreground y=800;
  // base must stay 1x1 and token must rescale to 1.5x1.5!
  const cutPasteChanges = { x: 475, y: 775, width: 0.5, height: 0.5, texture: { scaleX: 1, scaleY: 1 } };
  prepareTokenPerspectiveUpdate(docA, cutPasteChanges, { isPaste: true });
  assert.equal(cutPasteChanges.width, 1.5);
  assert.equal(cutPasteChanges.height, 1.5);
  assert.equal(cutPasteChanges.flags?.proscenium?.base, undefined);
});


test("reconcileTokenPerspectiveUpdate follows the destination the core actually accepted", () => {
  // Gridded scene -> texture mode. Token center at y=500 (scale 1.0).
  const scene = createMockScene({ gridType: 1 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });

  // 1. Requested move to the foreground (center y=800) is truncated by a wall at center y=600 (scale ~1.1667)
  const constrained = {};
  const constrainedOptions = { movement: { [doc.id]: { waypoints: [{ x: 450, y: 750 }] } } };
  const constrainedState = prepareTokenPerspectiveUpdate(doc, constrained, constrainedOptions);
  assert.equal(constrained.texture.scaleX, 1.5);
  constrained.x = 450;
  constrained.y = 550;
  reconcileTokenPerspectiveUpdate(doc, constrained, constrainedState);
  assert.equal(constrained.texture.scaleX, 1.1667);
  assert.equal(constrained.sort, 600);

  // 2. Planned (or fully blocked) move: the core strips every movement field
  const planned = {};
  const plannedOptions = { movement: { [doc.id]: { waypoints: [{ x: 450, y: 750 }] } } };
  const plannedState = prepareTokenPerspectiveUpdate(doc, planned, plannedOptions);
  for ( const k of MOVEMENT_FIELDS ) delete planned[k];
  reconcileTokenPerspectiveUpdate(doc, planned, plannedState);
  assert.equal(planned.texture.scaleX, 1);
  assert.equal(planned.sort, 500);
});

test("reconcileTokenPerspectiveUpdate keeps the base when the core drops a resize", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const changed = { width: 2, height: 2 };
  const state = prepareTokenPerspectiveUpdate(doc, changed, {});
  assert.equal(changed.flags.proscenium.base.width, 2);
  for ( const k of MOVEMENT_FIELDS ) delete changed[k];
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.base.width, 1);
  assert.equal(changed.flags.proscenium.base.height, 1);
});

test("TokenDocument#resize keeps the center it already computed and partial waypoints inherit from the previous one", () => {
  const scene = createMockScene({ gridType: 0 });
  const doc = createMockTokenDoc(scene, {
    x: 450,
    y: 450, // center (500, 500) -> scale 1.0
    flags: { proscenium: { base: { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 } } }
  });
  // The core re-centers a resize with the new footprint before the update (Scene#moveTokens)
  const resizeOptions = { movement: { [doc.id]: { waypoints: [{ x: 400, y: 400, width: 2, height: 2 }] } } };
  const resized = {};
  prepareTokenPerspectiveUpdate(doc, resized, resizeOptions);
  assert.deepEqual(resizeOptions.movement[doc.id].waypoints[0], { x: 400, y: 400, width: 2, height: 2 });
  assert.equal(resized.flags.proscenium.base.width, 2);

  // An omitted x is inherited from the previous waypoint, not from the token
  const doc2 = createMockTokenDoc(scene, { x: 450, y: 450 });
  const pathOptions = { movement: { [doc2.id]: { waypoints: [{ x: 600, y: 450 }, { y: 460 }] } } };
  prepareTokenPerspectiveUpdate(doc2, {}, pathOptions);
  const [first, last] = pathOptions.movement[doc2.id].waypoints;
  assert.ok(Math.abs(last.x - first.x) <= 1, `expected x near ${first.x}, got ${last.x}`);
});

test("a resize in the middle of a path applies from that waypoint on, and a one-axis resize keeps the other axis", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };

  // The first waypoint resizes in place (scale 1.0 there); the second inherits that size further down
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = { movement: { [doc.id]: { waypoints: [{ x: 400, y: 400, width: 2, height: 2 }, { y: 600 }] } } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  const [first, second] = options.movement[doc.id].waypoints;
  assert.deepEqual({ w: first.width, h: first.height }, { w: 2, h: 2 });
  assert.ok(second.width > 2, `expected the inherited resize to grow further down, got ${second.width}`);

  // The core stops at the first waypoint: its resize is already applied there and is kept
  Object.assign(changed, { x: first.x, y: first.y, width: first.width, height: first.height });
  const stopped = { ...state, options: { _movement: { [doc.id]: { id: "m", pending: { waypoints: [{ ...second }] } } } } };
  reconcileTokenPerspectiveUpdate(doc, changed, stopped);
  assert.equal(changed.flags.proscenium.base.width, 2);

  // The core refuses the whole path: nothing changes
  const refused = {};
  const refusedState = prepareTokenPerspectiveUpdate(doc, refused,
    { movement: { [doc.id]: { waypoints: [{ x: 400, y: 400, width: 2, height: 2 }, { y: 600 }] } } });
  for ( const k of ["x", "y", "width", "height"] ) delete refused[k];
  reconcileTokenPerspectiveUpdate(doc, refused, refusedState);
  assert.equal(refused.flags.proscenium.base.width, 1);

  // Only the width is edited: the base height is untouched
  const doc2 = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const oneAxis = {};
  const oneAxisOptions = { movement: { [doc2.id]: { waypoints: [{ x: 400, y: 600, width: 2 }] } } };
  prepareTokenPerspectiveUpdate(doc2, oneAxis, oneAxisOptions);
  assert.equal(oneAxis.flags.proscenium.base.height, 1);
  assert.ok(oneAxis.flags.proscenium.base.width > 1);
});

test("a resize on the final waypoint is committed only when the core reaches that waypoint", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const makeMove = () => ({ waypoints: [{ x: 450, y: 550 }, { x: 400, y: 600, width: 2, height: 2 }] });

  // The core stops at the first checkpoint: the original base still sizes that waypoint and is kept
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = { movement: { [doc.id]: makeMove() } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  const [first, last] = options.movement[doc.id].waypoints;
  assert.ok(first.width < last.width / 1.5);
  Object.assign(changed, { x: first.x, y: first.y, width: first.width, height: first.height });
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.base.width, 1);

  // The core reaches the final waypoint: the resized base is committed
  const doc2 = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options2 = { movement: { [doc2.id]: makeMove() } };
  const changed2 = {};
  const state2 = prepareTokenPerspectiveUpdate(doc2, changed2, options2);
  const final = options2.movement[doc2.id].waypoints.at(-1);
  Object.assign(changed2, { x: final.x, y: final.y, width: final.width, height: final.height });
  reconcileTokenPerspectiveUpdate(doc2, changed2, state2);
  // Dimensions mode reads the edit as an on-screen size: 2 cells at scale 1.3333 -> 1.5 base cells
  assert.equal(changed2.flags.proscenium.base.width, 1.5);
});

test("a checkpoint inside the resized final segment keeps the base matching the size the core applied", () => {
  // Texture mode: the core gives every point of the final segment that segment's width/height (foundry.mjs
  // region segmentizer), so a checkpoint there already carries the new size and the new base must follow it.
  const scene = createMockScene({ gridType: 1 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = { movement: { [doc.id]: { waypoints: [{ x: 450, y: 650, width: 2, height: 2 }] } } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  // Halfway along the center line (500, 500) -> (550, 750), carrying the final segment's 2x2 size
  Object.assign(changed, { x: 425, y: 525, width: 2, height: 2 });
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.base.width, 2);

  const stopped = {};
  const doc2 = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const state2 = prepareTokenPerspectiveUpdate(doc2, stopped, { movement: { [doc2.id]: { waypoints: [{ x: 450, y: 650, width: 2, height: 2 }] } } });
  Object.assign(stopped, { x: 450, y: 550, width: 1, height: 1 });
  reconcileTokenPerspectiveUpdate(doc2, stopped, state2);
  assert.equal(stopped.flags.proscenium.base.width, 1);
});

test("a stop at an earlier waypoint that happens to share the requested size does not commit the resize", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  // The first waypoint is at 1.5x, so the 1x1 base is 1.5 cells there; the final one asks for 1.5 cells at 1x
  const options = { movement: { [doc.id]: { waypoints: [{ x: 450, y: 850 }, { x: 450, y: 450, width: 1.5, height: 1.5 }] } } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  const [first, last] = options.movement[doc.id].waypoints;
  assert.equal(first.width, last.width);
  Object.assign(changed, { x: first.x, y: first.y, width: first.width, height: first.height });
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.base.width, 1);
  assert.equal(changed.texture.scaleX, 1);
});

test("an Undo that brings back a stored base is applied verbatim and clears a nested opt-out", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 7 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 150, width: 1, height: 1, flags: { proscenium: { exclude: true } } });
  // Core history of the opt-out: perspective fields and the old base, plus a displace back to the scaled origin,
  // but no deletion of the nested `exclude` flag (the core records flag deletions per namespace only)
  const makeOptions = () => ({ isUndo: true, movement: { [doc.id]: { waypoints: [{ x: 475, y: 175, width: 0.5, height: 0.5, action: "displace" }], method: "undo" } } });
  const snapshot = { sort: 3, texture: { scaleX: 1, scaleY: 1 }, flags: { proscenium: { base } } };
  const changed = structuredClone(snapshot);
  const options = makeOptions();
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  assert.deepEqual(changed.flags.proscenium.base, base);
  assert.equal(options.movement[doc.id].waypoints[0].x, 475);
  assert.equal("exclude" in changed.flags.proscenium, true);
  Object.assign(changed, { x: 475, y: 175, width: 0.5, height: 0.5 });
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.deepEqual(changed.flags.proscenium.base, base);

  // If the core vetoes the teleport, the token stays opted out instead of regaining a base it no longer matches
  const vetoed = structuredClone(snapshot);
  reconcileTokenPerspectiveUpdate(doc, vetoed, prepareTokenPerspectiveUpdate(doc, vetoed, makeOptions()));
  assert.equal("base" in vetoed.flags.proscenium, false);
  assert.equal("exclude" in vetoed.flags.proscenium, false);

  // A snapshot that names the previous `exclude` value is left as recorded
  const explicit = { ...structuredClone(snapshot), flags: { proscenium: { base, exclude: false } } };
  prepareTokenPerspectiveUpdate(doc, explicit, makeOptions());
  assert.equal(explicit.flags.proscenium.exclude, false);
});

test("an Undo of a rejoin restores the opt-out without leaving the base the rejoin stored", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 7 };
  const doc = createMockTokenDoc(scene, { x: 475, y: 175, width: 0.5, height: 0.5, flags: { proscenium: { base } } });
  const makeOptions = () => ({ isUndo: true, movement: { [doc.id]: { waypoints: [{ x: 450, y: 150, width: 1, height: 1, action: "displace" }], method: "undo" } } });
  // Core snapshot of the rejoin: the old `exclude` value, but no deletion of the nested base it did not see
  const snapshot = { sort: 3, texture: { scaleX: 1, scaleY: 1 }, flags: { proscenium: { exclude: true } } };
  const changed = structuredClone(snapshot);
  const state = prepareTokenPerspectiveUpdate(doc, changed, makeOptions());
  assert.equal("base" in changed.flags.proscenium, true);
  assert.equal(changed.flags.proscenium.base, null);
  Object.assign(changed, { x: 450, y: 150, width: 1, height: 1 });
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.exclude, true);

  // A vetoed teleport keeps the token included with its base
  const vetoed = structuredClone(snapshot);
  reconcileTokenPerspectiveUpdate(doc, vetoed, prepareTokenPerspectiveUpdate(doc, vetoed, makeOptions()));
  assert.equal("base" in vetoed.flags.proscenium, false);
  assert.equal("exclude" in vetoed.flags.proscenium, false);
});

test("a native Undo of a move teleports back verbatim and drops the snapshot if the core vetoes it", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 7 };
  const doc = createMockTokenDoc(scene, { x: 425, y: 725, width: 1.5, height: 1.5, flags: { proscenium: { base } } });
  // Core history: movement fields become a displace waypoint to the recorded origin (foundry.mjs TokenLayer#storeHistory)
  const origin = { x: 475, y: 175, width: 0.5, height: 0.5, elevation: 0, action: "displace" };
  const makeOptions = () => ({ isUndo: true, movement: { [doc.id]: { waypoints: [{ ...origin }], method: "undo" } } });
  const options = makeOptions();
  const changed = { sort: 3, texture: { scaleX: 1, scaleY: 1 } };
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  assert.deepEqual(options.movement[doc.id].waypoints[0], origin);
  assert.equal(changed.flags, undefined);
  Object.assign(changed, { x: 475, y: 175, width: 0.5, height: 0.5 });
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.sort, 3);
  assert.equal(changed.texture.scaleX, 1);

  // A snapshot taken before the namespace existed deletes it whole, and it also rewinds the movement history
  const namespaceDeletion = new (class ForcedDeletion {})();
  const vetoed = { sort: 3, texture: { scaleX: 1, scaleY: 1 }, flags: { proscenium: namespaceDeletion }, _movementHistory: [] };
  reconcileTokenPerspectiveUpdate(doc, vetoed, prepareTokenPerspectiveUpdate(doc, vetoed, makeOptions()));
  assert.equal("sort" in vetoed, false);
  assert.equal(vetoed.texture.scaleX, undefined);
  assert.equal("proscenium" in vetoed.flags, false);
  assert.equal("_movementHistory" in vetoed, false);
});

test("revertRecordedMovement keeps the recorded geometry and rescales the artwork for it", () => {
  const scene = createMockScene({ gridType: 1, proscenium: { autoSort: true } });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 750, texture: { scaleX: 1.4, scaleY: 1.4 }, flags: { proscenium: { base } } });
  // Core: direct movement fields plus the truncated history, flagged isUndo, with no explicit waypoint
  const rewind = () => ({ x: 450, y: 150, width: 1, height: 1, action: "displace", _movementHistory: [] });
  const changed = rewind();
  const state = prepareTokenPerspectiveUpdate(doc, changed, { isUndo: true, diff: false });
  assert.equal(changed.y, 150);
  assert.ok(changed.texture.scaleX < 1, `expected background scale, got ${changed.texture.scaleX}`);
  assert.ok(Number.isFinite(changed.sort));
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.ok(changed.texture.scaleX < 1);

  const vetoed = rewind();
  const vetoState = prepareTokenPerspectiveUpdate(doc, vetoed, { isUndo: true, diff: false });
  for ( const k of ["x", "y", "width", "height"] ) delete vetoed[k];
  reconcileTokenPerspectiveUpdate(doc, vetoed, vetoState);
  assert.equal(vetoed.texture.scaleX, undefined);
  assert.equal("_movementHistory" in vetoed, false);
  // Rewinding a movement that resized the token brings its earlier base back, unless the core vetoes it
  const resized = createMockTokenDoc(scene, { x: 400, y: 700, width: 2, height: 2,
    _movementHistory: [{ movementId: "walk" }, { movementId: "grow" }],
    flags: { proscenium: { base: { ...base, width: 2, height: 2 },
      baseHistory: [{ movementId: "grow", width: 1, height: 1 }] } } });
  const back = { x: 450, y: 750, width: 1, height: 1, action: "displace", _movementHistory: [{ movementId: "walk" }] };
  reconcileTokenPerspectiveUpdate(resized, back, prepareTokenPerspectiveUpdate(resized, back, { isUndo: true }));
  assert.deepEqual([back.flags.proscenium.base.width, back.flags.proscenium.base.height], [1, 1]);
  // An emptied history is deleted rather than left as an empty array
  assert.equal(back.flags.proscenium.baseHistory, null);
  // A recorded movement that resizes the token remembers the base it replaced, once
  const grower = createMockTokenDoc(scene, { x: 450, y: 450, _movementHistory: [], flags: { proscenium: { base } } });
  const grow = {};
  const growOptions = { movement: { [grower.id]: { waypoints: [{ x: 400, y: 400, width: 2, height: 2 }] } } };
  const growState = prepareTokenPerspectiveUpdate(grower, grow, growOptions);
  Object.assign(grow, growOptions.movement[grower.id].waypoints[0]);
  growOptions._movement = { [grower.id]: { id: "grow", recorded: true, pending: { waypoints: [] } } };
  reconcileTokenPerspectiveUpdate(grower, grow, growState);
  assert.deepEqual(grow.flags.proscenium.baseHistory, [{ movementId: "grow", width: 1, height: 1 }]);
  // Rewinding only a plain walk keeps the base, even when its recorded size differs from today's perspective
  const walkBack = { x: 400, y: 700, width: 1.5, height: 1.5, action: "displace", _movementHistory: [] };
  const plain = createMockTokenDoc(scene, { x: 400, y: 700, width: 2, height: 2, _movementHistory: [{ movementId: "walk" }],
    flags: { proscenium: { base: { ...base, width: 2, height: 2 } } } });
  reconcileTokenPerspectiveUpdate(plain, walkBack, prepareTokenPerspectiveUpdate(plain, walkBack, { isUndo: true }));
  assert.equal(walkBack.flags?.proscenium?.base, undefined);
  assert.equal(walkBack.width, 1.5);
  const blocked = { x: 450, y: 750, width: 1, height: 1, action: "displace", _movementHistory: [] };
  const blockedState = prepareTokenPerspectiveUpdate(resized, blocked, { isUndo: true });
  for ( const k of ["x", "y", "width", "height"] ) delete blocked[k];
  reconcileTokenPerspectiveUpdate(resized, blocked, blockedState);
  assert.equal(blocked.flags.proscenium.base, undefined);
  // The vetoed rewind keeps the history entry too, so retrying it still restores the base
  assert.equal(blocked.flags.proscenium.baseHistory, undefined);
});

test("a planned resize keeps its base until the movement starts, then commits it", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = { movement: { [doc.id]: { waypoints: [{ x: 400, y: 400, width: 2, height: 2 }] } } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  const planned = options.movement[doc.id].waypoints.map(w => ({ ...w }));
  // Core: a planned move keeps every waypoint pending and strips the movement fields
  for ( const k of ["x", "y", "width", "height"] ) delete changed[k];
  options._movement = { [doc.id]: { id: "plan-1", pending: { waypoints: planned.map(w => ({ ...w })) } } };
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.base.width, 1);
  // The intent lives on the token, so any owner who starts the plan finds it
  commitFlags(doc, changed);
  assert.equal(doc.getFlag("proscenium", "pendingResize").movementId, "plan-1");

  // startMovement() resubmits the planned waypoints under the same movement ID
  const started = {};
  const startOptions = { movement: { [doc.id]: { waypoints: planned.map(w => ({ ...w })) } },
    _movementArguments: { movementId: "plan-1", continuationId: "cont-1" } };
  const startState = prepareTokenPerspectiveUpdate(doc, started, startOptions);
  assert.deepEqual(startOptions.movement[doc.id].waypoints, planned);
  startOptions._movement = { [doc.id]: { id: "plan-1", pending: { waypoints: [] } } };
  Object.assign(started, { x: planned[0].x, y: planned[0].y, width: planned[0].width, height: planned[0].height });
  reconcileTokenPerspectiveUpdate(doc, started, startState);
  assert.equal(started.flags.proscenium.base.width, 2);

  // A plan made from direct fields gets an inferred waypoint from the core and keeps its resize the same way
  const doc2 = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const direct = { x: 400, y: 400, width: 2, height: 2 };
  const directOptions = { planned: true };
  const directState = prepareTokenPerspectiveUpdate(doc2, direct, directOptions);
  const inferred = { x: direct.x, y: direct.y, width: direct.width, height: direct.height };
  for ( const k of ["x", "y", "width", "height"] ) delete direct[k];
  directOptions._movement = { [doc2.id]: { id: "plan-2", pending: { waypoints: [{ ...inferred }] } } };
  reconcileTokenPerspectiveUpdate(doc2, direct, directState);
  commitFlags(doc2, direct);
  const start2 = {};
  const start2Options = { movement: { [doc2.id]: { waypoints: [{ ...inferred }] } },
    _movementArguments: { movementId: "plan-2", continuationId: "c2" } };
  const start2State = prepareTokenPerspectiveUpdate(doc2, start2, start2Options);
  start2Options._movement = { [doc2.id]: { id: "plan-2", pending: { waypoints: [] } } };
  Object.assign(start2, inferred);
  reconcileTokenPerspectiveUpdate(doc2, start2, start2State);
  assert.equal(start2.flags.proscenium.base.width, directState.base.width);
  assert.notEqual(directState.base.width, 1);
});

test("a wall that stops a resizing path keeps the base of the leg it stopped on", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = { movement: { [doc.id]: { waypoints: [
    { x: 450, y: 450, width: 2, height: 2 }, { x: 450, y: 450, width: 3, height: 3 }, { x: 750, y: 450, width: 4, height: 4 }
  ] } } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  // Core: a wall halfway along the last leg, empties pending and marks the move constrained
  Object.assign(changed, { x: 575, y: 425, width: 4, height: 4 });
  options._movement = { [doc.id]: { id: "m", constrained: true, pending: { waypoints: [] } } };
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.base.width, 3.2);
  // Stopped before reaching the last leg, the size of the leg it is on is kept
  const early = {};
  const earlyOptions = { movement: { [doc.id]: { waypoints: [
    { x: 450, y: 450, width: 2, height: 2 }, { x: 650, y: 450, width: 3, height: 3 }, { x: 750, y: 450, width: 4, height: 4 }
  ] } } };
  const earlyState = prepareTokenPerspectiveUpdate(doc, early, earlyOptions);
  const leg = earlyOptions.movement[doc.id].waypoints[1];
  Object.assign(early, { x: 525, y: 425, width: leg.width, height: leg.height });
  earlyOptions._movement = { [doc.id]: { id: "m2", constrained: true, pending: { waypoints: [] } } };
  reconcileTokenPerspectiveUpdate(doc, early, earlyState);
  assert.equal(early.flags.proscenium.base.width, earlyState.plan.bases[1].width);
  assert.ok(early.flags.proscenium.base.width > 2);
  // On a grid the core snaps the stop off the line; the accepted path still names the leg it stopped on
  const snapped = {};
  const snappedOptions = { movement: { [doc.id]: { waypoints: [{ x: 850, y: 450, width: 2, height: 2 }, { x: 950, y: 450 }] } } };
  const snappedState = prepareTokenPerspectiveUpdate(doc, snapped, snappedOptions);
  const firstLeg = snappedOptions.movement[doc.id].waypoints[0];
  const stop = { x: 600, y: 380, width: firstLeg.width, height: firstLeg.height };
  Object.assign(snapped, stop);
  snappedOptions._movement = { [doc.id]: { id: "m3", constrained: true, pending: { waypoints: [] },
    passed: { waypoints: [{ ...stop }] } } };
  reconcileTokenPerspectiveUpdate(doc, snapped, snappedState);
  assert.equal(snapped.flags.proscenium.base.width, snappedState.plan.bases[0].width);
  assert.ok(snapped.flags.proscenium.base.width > 1);
});

test("a recorded rewind keeps the base when the recorded size is what that base gives there, even when clamped", () => {
  const scene = createMockScene({ gridType: 0, proscenium: { minScale: 0.05 } });
  const base = { width: 0.5, height: 0.5, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 425, y: 725, width: 0.5, height: 0.5, flags: { proscenium: { base } } });
  const ctx = createTransformContext(doc);
  const far = computeTokenTransformAt(ctx, base, { x: 475, y: 175, width: 0.5, height: 0.5 });
  assert.equal(far.width, 0.05);
  const changed = { x: far.x, y: far.y, width: far.width, height: far.height, action: "displace", _movementHistory: [] };
  reconcileTokenPerspectiveUpdate(doc, changed, prepareTokenPerspectiveUpdate(doc, changed, { isUndo: true }));
  assert.equal(changed.flags?.proscenium?.base, undefined);
  assert.equal(changed.width, 0.05);
});

test("switching to Artwork only brings the base size back around the same anchor", () => {
  const scene = createMockScene({ gridType: 1 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 425, y: 725, width: 1.5, height: 1.5, flags: { proscenium: { base } } });
  const transform = computeTokenTransformAt(createTransformContext(doc), base,
    { x: 425, y: 725, width: 1.5, height: 1.5 });
  assert.deepEqual([transform.x, transform.y, transform.width, transform.height], [450, 750, 1, 1]);
  assert.deepEqual(transform.anchor, { x: 500, y: 800 });
});

test("movement bookkeeping flags follow the core movement history and never reach new tokens", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  // Every resize still in the core history keeps its entry, however many there are
  const ids = Array.from({ length: 25 }, (_, i) => `m${i}`);
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, _movementHistory: ids.map(movementId => ({ movementId })),
    flags: { proscenium: { base, baseHistory: ids.map(movementId => ({ movementId, width: 1, height: 1 })),
      pendingResize: { movementId: "old-plan", sizes: [{ width: 3, height: 3 }] } } } });
  const grow = {};
  const growOptions = { movement: { [doc.id]: { waypoints: [{ x: 400, y: 400, width: 2, height: 2 }] } } };
  const growState = prepareTokenPerspectiveUpdate(doc, grow, growOptions);
  Object.assign(grow, growOptions.movement[doc.id].waypoints[0]);
  growOptions._movement = { [doc.id]: { id: "m25", recorded: true, pending: { waypoints: [] } } };
  reconcileTokenPerspectiveUpdate(doc, grow, growState);
  assert.equal(grow.flags.proscenium.baseHistory.length, 26);
  assert.equal(grow.flags.proscenium.baseHistory[0].movementId, "m0");

  // Ctrl+Z restores an older core history; entries of the movements it drops are pruned
  const undo = { _movementHistory: [{ movementId: "m0" }] };
  const undoOptions = { isUndo: true, movement: { [doc.id]: { waypoints: [{ x: 450, y: 450, width: 1, height: 1 }] } } };
  prepareTokenPerspectiveUpdate(doc, undo, undoOptions);
  assert.deepEqual(undo.flags.proscenium.baseHistory.map(e => e.movementId), ["m0"]);

  // A combat turn clears the core history and stops plans, so both bookkeeping flags go with it
  const cleared = {};
  assert.equal(prepareTokenPerspectiveUpdate(doc, cleared, { diff: false, noHook: true, _clearMovementHistory: true }), null);
  commitFlags(doc, cleared);
  assert.equal(doc.getFlag("proscenium", "baseHistory"), undefined);
  assert.deepEqual(doc.getFlag("proscenium", "base"), base);
  assert.equal(doc.getFlag("proscenium", "pendingResize"), undefined);

  // A copied or prototype token keeps its base but not another token's movement bookkeeping
  const copy = createMockTokenDoc(scene, { flags: { proscenium: { base, baseHistory: [{ movementId: "m0", width: 1, height: 1 }],
    pendingResize: { movementId: "p", sizes: [{ width: 2, height: 2 }] } } } });
  handlePreCreateToken(copy, {}, {});
  assert.deepEqual(Object.keys(copy._source.flags.proscenium).sort(), ["base"]);
});

test("a Whole token movement resumed without perspective replays the unscaled geometry it was planned with", () => {
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  // Plan (or stop at a checkpoint before) waypoints toward the front, where Whole token mode enlarges them
  const begin = (proscenium, waypoints, stopAt = null) => {
    const scene = createMockScene({ gridType: 0, proscenium });
    const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
    const options = { movement: { [doc.id]: { waypoints } } };
    const changed = {};
    const state = prepareTokenPerspectiveUpdate(doc, changed, options);
    const scaled = options.movement[doc.id].waypoints.map(w => ({ ...w }));
    for ( const k of ["x", "y", "width", "height"] ) delete changed[k];
    if ( stopAt !== null ) Object.assign(changed, scaled[stopAt]);
    const pending = scaled.slice(stopAt === null ? 0 : stopAt + 1);
    options._movement = { [doc.id]: { id: "m-1", pending: { waypoints: pending.map(w => ({ ...w })) } } };
    reconcileTokenPerspectiveUpdate(doc, changed, state);
    commitFlags(doc, changed);
    return { scene, doc, pending };
  };
  // The core hands its frozen pending waypoints to the continuation
  const resume = (doc, pending) => {
    const changed = {};
    const options = { movement: { [doc.id]: { waypoints: pending.map(w => Object.freeze({ ...w })) } },
      _movementArguments: { movementId: "m-1", continuationId: "c" } };
    const state = prepareTokenPerspectiveUpdate(doc, changed, options);
    commitFlags(doc, changed);
    return { state, changed, waypoints: options.movement[doc.id].waypoints };
  };
  const centerX = w => w.x + ((w.width ?? 1) * 50);
  const bottom = w => w.y + (w.height * 100);

  // Opting out where the footprint already matches the base moves nothing, so the core keeps the plan
  const optOut = begin({}, [{ x: 450, y: 650 }]);
  assert.ok(optOut.pending[0].width > 1);
  optOut.doc._source.flags.proscenium.exclude = true;
  delete optOut.doc._source.flags.proscenium.base;
  const unscaled = resume(optOut.doc, optOut.pending);
  assert.equal(unscaled.state, null);
  assert.deepEqual([unscaled.waypoints[0].width, unscaled.waypoints[0].height], [1, 1]);
  assert.ok(Math.abs(centerX(unscaled.waypoints[0]) - centerX(optOut.pending[0])) <= 1);
  assert.equal(optOut.doc.getFlag("proscenium", "pendingResize"), undefined);

  // A disabled scene keeps the anchor the plan was drawn with, even if the anchor setting changed since
  const disabled = begin({ anchorMode: "feet" }, [{ x: 450, y: 650 }]);
  Object.assign(disabled.scene.flags.proscenium, { enabled: false, anchorMode: "center" });
  const [feet] = resume(disabled.doc, disabled.pending).waypoints;
  assert.ok(Math.abs(bottom(feet) - bottom(disabled.pending[0])) <= 1);

  // A movement stopped at a checkpoint resumes its remaining leg unscaled too
  const checkpoint = begin({}, [{ x: 450, y: 550 }, { x: 450, y: 700 }], 0);
  checkpoint.doc._source.flags.proscenium.exclude = true;
  const [rest] = resume(checkpoint.doc, checkpoint.pending).waypoints;
  assert.deepEqual([rest.width, rest.height], [1, 1]);

  // Switching to Artwork only resizes the artwork instead, from the unscaled footprint
  const artwork = begin({}, [{ x: 450, y: 650 }]);
  artwork.scene.flags.proscenium.scalingMode = "texture";
  const switched = resume(artwork.doc, artwork.pending);
  assert.deepEqual([switched.waypoints[0].width, switched.waypoints[0].height], [1, 1]);
  assert.ok(switched.changed.texture.scaleX > 1);

  // and a plan drawn in Artwork only gets Whole token sizes when it starts after switching to Whole token
  const drawn = begin({ scalingMode: "texture" }, [{ x: 450, y: 650 }]);
  assert.equal(drawn.doc.getFlag("proscenium", "pendingResize").scaled, false);
  drawn.scene.flags.proscenium.scalingMode = "dimensions";
  const [grown] = resume(drawn.doc, drawn.pending).waypoints;
  assert.ok(grown.width > 1);
  assert.ok(Math.abs(centerX(grown) - centerX(drawn.pending[0])) <= 1);

  // A checkpoint after the start keeps the geometry recorded with the plan, not one recomputed with a newer anchor
  const chained = begin({ anchorMode: "feet" }, [{ x: 450, y: 550 }, { x: 450, y: 700 }]);
  const recorded = chained.doc.getFlag("proscenium", "pendingResize").restore.at(-1);
  chained.scene.flags.proscenium.anchorMode = "center";
  const started = resume(chained.doc, chained.pending);
  const stopped = {};
  Object.assign(stopped, started.waypoints[0]);
  started.state.options._movement = { [chained.doc.id]: { id: "m-2", pending: { waypoints: [{ ...started.waypoints[1] }] } } };
  reconcileTokenPerspectiveUpdate(chained.doc, stopped, started.state);
  commitFlags(chained.doc, stopped);
  assert.deepEqual(chained.doc.getFlag("proscenium", "pendingResize").restore, [recorded]);

  // Stopping the movement drops its intent in the core's own stop update; another movement's intent stays
  const stop = begin({}, [{ x: 450, y: 650 }]);
  const other = {};
  assert.equal(prepareTokenPerspectiveUpdate(stop.doc, other, { diff: false, noHook: true, _stopMovement: "x" }), null);
  assert.equal(other.flags, undefined);
  const stopping = {};
  prepareTokenPerspectiveUpdate(stop.doc, stopping, { diff: false, noHook: true, _stopMovement: "m-1" });
  commitFlags(stop.doc, stopping);
  assert.equal(stop.doc.getFlag("proscenium", "pendingResize"), undefined);

  // Ctrl+Z never replays another plan's intent; an undo movement replaces the active plan
  const undone = begin({}, [{ x: 450, y: 650 }]);
  const snapshot = () => ({ flags: { proscenium: { pendingResize: { movementId: "old", sizes: [], scaled: true } } } });
  const keep = snapshot();
  prepareTokenPerspectiveUpdate(undone.doc, keep, { isUndo: true });
  assert.equal("pendingResize" in keep.flags.proscenium, false);
  const replace = snapshot();
  prepareTokenPerspectiveUpdate(undone.doc, replace, { isUndo: true,
    movement: { [undone.doc.id]: { waypoints: [{ x: 450, y: 450, width: 1, height: 1, action: "displace" }] } } });
  assert.equal(replace.flags.proscenium.pendingResize, null);
  // Undoing the update that created the namespace deletes what it added, but not the bookkeeping of a live plan
  const NamespaceDeletion = class ForcedDeletion {};
  const created = { flags: { proscenium: new NamespaceDeletion() } };
  prepareTokenPerspectiveUpdate(undone.doc, created, { isUndo: true });
  assert.deepEqual(created.flags.proscenium, { base: null });
  const moved = { flags: { proscenium: new NamespaceDeletion() } };
  prepareTokenPerspectiveUpdate(undone.doc, moved, { isUndo: true,
    movement: { [undone.doc.id]: { waypoints: [{ x: 450, y: 450, width: 1, height: 1, action: "displace" }] } } });
  assert.ok(moved.flags.proscenium instanceof NamespaceDeletion);
});

test("Undo history leaves out movement bookkeeping, and drops an entry that only changed it", () => {
  const planOnly = stripMovementBookkeeping({ _id: "t", flags: { proscenium: { pendingResize: { movementId: "a" } } } });
  assert.deepEqual(planOnly, { _id: "t" });
  const withBase = stripMovementBookkeeping({ _id: "t", flags: { proscenium: { base: { width: 1 }, baseHistory: [] },
    other: { kept: true } } });
  assert.deepEqual(withBase, { _id: "t", flags: { proscenium: { base: { width: 1 } }, other: { kept: true } } });
  const deletion = new (class ForcedDeletion {})();
  assert.equal(stripMovementBookkeeping({ _id: "t", flags: { proscenium: deletion } }).flags.proscenium, deletion);
});

test("starting a planned resize keeps appearance edits made after planning it", () => {
  const scene = createMockScene({ gridType: 1 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = { movement: { [doc.id]: { waypoints: [{ x: 400, y: 400, width: 2, height: 2 }] } } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  const planned = options.movement[doc.id].waypoints.map(w => ({ ...w }));
  for ( const k of ["x", "y", "width", "height"] ) delete changed[k];
  options._movement = { [doc.id]: { id: "plan-1", pending: { waypoints: planned.map(w => ({ ...w })) } } };
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  commitFlags(doc, changed);
  // The artwork is mirrored before the plan starts
  doc._source.flags.proscenium.base = { ...doc._source.flags.proscenium.base, scaleX: -1.5 };
  const started = {};
  const startOptions = { movement: { [doc.id]: { waypoints: planned.map(w => ({ ...w })) } },
    _movementArguments: { movementId: "plan-1", continuationId: "c" } };
  const startState = prepareTokenPerspectiveUpdate(doc, started, startOptions);
  startOptions._movement = { [doc.id]: { id: "plan-1", pending: { waypoints: [] } } };
  Object.assign(started, planned[0]);
  reconcileTokenPerspectiveUpdate(doc, started, startState);
  assert.equal(started.flags.proscenium.base.width, 2);
  assert.equal(started.flags.proscenium.base.scaleX, -1.5);
  assert.ok(started.texture.scaleX < 0);
});

test("a movement resumed after a Region checkpoint is not rescaled and carries its pending resize", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = { movement: { [doc.id]: { waypoints: [{ x: 450, y: 550 }, { x: 400, y: 600, width: 2, height: 2 }] } } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  const [first, final] = options.movement[doc.id].waypoints.map(w => ({ ...w }));
  // The core stops at the first waypoint and keeps the final one pending
  options._movement = { [doc.id]: { id: "move-1", pending: { waypoints: [{ ...final }] } } };
  Object.assign(changed, { x: first.x, y: first.y, width: first.width, height: first.height });
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.base.width, 1);
  commitFlags(doc, changed);

  // The core resubmits the pending, already adjusted waypoints under the same movement ID
  Object.assign(doc._source, { x: first.x, y: first.y, width: first.width, height: first.height });
  const resumed = {};
  const resumeOptions = {
    movement: { [doc.id]: { waypoints: [{ ...final }] } },
    _movementArguments: { movementId: "move-1", continuationId: "cont-1" }
  };
  const resumeState = prepareTokenPerspectiveUpdate(doc, resumed, resumeOptions);
  assert.deepEqual(resumeOptions.movement[doc.id].waypoints[0], final);
  resumeOptions._movement = { [doc.id]: { id: "move-2", pending: { waypoints: [] } } };
  Object.assign(resumed, { x: final.x, y: final.y, width: final.width, height: final.height });
  reconcileTokenPerspectiveUpdate(doc, resumed, resumeState);
  assert.equal(resumed.flags.proscenium.base.width, 1.5);
  assert.equal(resumed.flags.proscenium.pendingResize, null);

  // A plain continuation (no resize) keeps the base and does not shift the waypoints
  const doc2 = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const plain = {};
  const plainWaypoint = { x: 440, y: 640, width: 1.2, height: 1.2 };
  const plainOptions = { movement: { [doc2.id]: { waypoints: [{ ...plainWaypoint }] } }, _movementArguments: { movementId: "other", continuationId: "c" } };
  const plainState = prepareTokenPerspectiveUpdate(doc2, plain, plainOptions);
  assert.deepEqual(plainOptions.movement[doc2.id].waypoints[0], plainWaypoint);
  Object.assign(plain, plainWaypoint);
  reconcileTokenPerspectiveUpdate(doc2, plain, plainState);
  assert.equal(plain.flags, undefined);
});

test("a resize is not committed while explicit waypoints before the final one are still pending", () => {
  const scene = createMockScene({ gridType: 1 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = { movement: { [doc.id]: { waypoints: [{ x: 450, y: 550 }, { x: 450, y: 650 }, { x: 450, y: 750, width: 2, height: 2 }] } } };
  const changed = {};
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  options._movement = { [doc.id]: { id: "m", pending: { waypoints: [{ x: 450, y: 650 }, { x: 450, y: 750 }] } } };
  // An overlapping earlier leg can stop on the final segment's line with the same size; pending proves it is earlier
  Object.assign(changed, { x: 425, y: 675, width: 2, height: 2 });
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal(changed.flags.proscenium.base.width, 1);
});

test("an opt-out overridden by a caller-supplied movement keeps the base and the injected entry is released", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 7 };
  const scaled = createMockTokenDoc(scene, { x: 475, y: 175, width: 0.5, height: 0.5, flags: { proscenium: { base } } });
  const callerMove = { waypoints: [{ x: 600, y: 175 }] };
  const options = { movement: { [scaled.id]: callerMove } };
  const optOut = { flags: { proscenium: { exclude: true } } };
  const state = prepareTokenPerspectiveUpdate(scaled, optOut, options);
  assert.equal(options.movement[scaled.id], callerMove);
  Object.assign(optOut, { x: 600, y: 175, width: 0.5, height: 0.5 });
  reconcileTokenPerspectiveUpdate(scaled, optOut, state);
  assert.equal("base" in optOut.flags.proscenium, false);
  assert.equal("exclude" in optOut.flags.proscenium, false);
  releaseInjectedMovement(options, scaled.id, state);
  assert.equal(options.movement[scaled.id], callerMove);

  const own = {};
  const scaled2 = createMockTokenDoc(scene, { x: 475, y: 175, width: 0.5, height: 0.5, flags: { proscenium: { base } } });
  const state2 = prepareTokenPerspectiveUpdate(scaled2, { flags: { proscenium: { exclude: true } } }, own);
  assert.ok(own.movement[scaled2.id]);
  releaseInjectedMovement(own, scaled2.id, state2);
  assert.equal(scaled2.id in own.movement, false);
});

test("repeated entries for the same token in one batch each get their own perspective state", () => {
  const scene = createMockScene({ gridType: 1 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 0 };
  const doc = createMockTokenDoc(scene, { x: 450, y: 450, flags: { proscenium: { base } } });
  const options = {};
  const moveA = { y: 650 };
  const moveB = { y: 150 };
  const stateA = prepareTokenPerspectiveUpdate(doc, moveA, options);
  const stateB = prepareTokenPerspectiveUpdate(doc, moveB, options);
  assert.ok(stateA && stateB && (stateA !== stateB));
  reconcileTokenPerspectiveUpdate(doc, moveB, stateB);
  assert.equal(moveB.texture.scaleX, 0.5);
  assert.equal(prepareTokenPerspectiveUpdate(doc, moveB, options), null);
});

test("handlePreCreateToken restores the stored base when pasting into a scene without Proscenium", () => {
  const scene = createMockScene({ gridType: 0, proscenium: { enabled: false } });
  const flags = { proscenium: { base: { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 3 }, _pasted: true } };
  const doc = createMockTokenDoc(scene, {
    x: 475, y: 775, width: 0.5, height: 0.5, sort: 800, texture: { scaleX: 1, scaleY: 1 }, flags
  }); // center (500, 800)
  handlePreCreateToken(doc, { flags }, {});
  assert.equal(doc.width, 1);
  assert.equal(doc.height, 1);
  assert.equal(doc.x, 450);
  assert.equal(doc.y, 750);
  assert.equal(doc.sort, 3);
  assert.equal(doc.flags.proscenium.base, undefined);
  assert.equal(doc.flags.proscenium._pasted, undefined);
});

test("excluded tokens are left untouched and opting out restores the base", () => {
  const scene = createMockScene({ gridType: 0 });
  const created = createMockTokenDoc(scene, { x: 450, y: 150, flags: { proscenium: { exclude: true } } });
  handlePreCreateToken(created, {}, {});
  assert.equal(created.width, 1);
  assert.equal(created.flags.proscenium.base, undefined);

  const moved = {};
  prepareTokenPerspectiveUpdate(created, moved, { movement: { [created.id]: { waypoints: [{ x: 450, y: 750 }] } } });
  assert.deepEqual(moved, {});

  // Opting out a scaled token (0.5x at the horizon) restores its 1x1 base around the same center
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 7 };
  const scaled = createMockTokenDoc(scene, { x: 475, y: 175, width: 0.5, height: 0.5, flags: { proscenium: { base } } });
  const optOut = { flags: { proscenium: { exclude: true } } };
  prepareTokenPerspectiveUpdate(scaled, optOut, {});
  assert.equal(optOut.width, 1);
  assert.equal(optOut.x, 450);
  assert.equal(optOut.y, 150);
  assert.equal(optOut.sort, 7);
  assert.equal("base" in optOut.flags.proscenium, true);
});

test("an opt-out or a resync that displaces a token drops the plan the core cancels", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 7 };
  const pendingResize = { movementId: "plan", sizes: [{ width: 1, height: 1 }], scaled: true, restore: [] };
  const makeDoc = () => createMockTokenDoc(scene, { x: 475, y: 175, width: 0.5, height: 0.5, flags: { proscenium: { base, pendingResize } } });

  const planned = makeDoc();
  const optOut = { flags: { proscenium: { exclude: true } } };
  const state = prepareTokenPerspectiveUpdate(planned, optOut, {});
  reconcileTokenPerspectiveUpdate(planned, optOut, state);
  assert.equal("pendingResize" in optOut.flags.proscenium, true);
  assert.equal(optOut.flags.proscenium.pendingResize, null);

  // A restore that leaves the token in place leaves the plan running, so its data is kept
  const still = makeDoc();
  const recalc = { texture: { scaleX: 1, scaleY: 1 } };
  reconcileTokenPerspectiveUpdate(still, recalc, prepareTokenPerspectiveUpdate(still, recalc, { prosceniumRecalculate: true }));
  assert.equal(recalc.flags?.proscenium?.pendingResize, undefined);
});

test("an opt-out whose restored footprint is rejected by the core keeps the token included and its base", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 7 };
  const scaled = createMockTokenDoc(scene, { x: 475, y: 175, width: 0.5, height: 0.5, flags: { proscenium: { base } } });
  const optOut = { flags: { proscenium: { exclude: true } } };
  const options = {};
  const state = prepareTokenPerspectiveUpdate(scaled, optOut, options);
  // The restore is one instant displacement, so the core accepts or vetoes it as a whole
  assert.deepEqual(options.movement[scaled.id].waypoints, [{ x: 450, y: 150, width: 1, height: 1, action: "displace" }]);
  for ( const k of MOVEMENT_FIELDS ) delete optOut[k];
  reconcileTokenPerspectiveUpdate(scaled, optOut, state);
  assert.equal("exclude" in optOut.flags.proscenium, false);
  assert.equal("base" in optOut.flags.proscenium, false);
  assert.equal("sort" in optOut, false);
  assert.equal(optOut.texture.scaleX, undefined);
});

test("a vetoed scene reset or recalculation keeps the token's previous perspective", () => {
  const scene = createMockScene({ gridType: 0 });
  const base = { width: 1, height: 1, scaleX: 1, scaleY: 1, sort: 7 };
  const doc = createMockTokenDoc(scene, { x: 475, y: 175, width: 0.5, height: 0.5, flags: { proscenium: { base } } });
  const options = { prosceniumSkip: true, prosceniumRestore: true };
  const changed = { x: 450, y: 150, width: 1, height: 1, sort: 7, texture: { scaleX: 1, scaleY: 1 }, flags: { proscenium: { base: null } } };
  const state = prepareTokenPerspectiveUpdate(doc, changed, options);
  for ( const k of MOVEMENT_FIELDS ) delete changed[k];
  reconcileTokenPerspectiveUpdate(doc, changed, state);
  assert.equal("base" in changed.flags.proscenium, false);
  assert.equal("sort" in changed, false);
  assert.equal(changed.texture.scaleX, undefined);

  // A recalculation whose footprint is vetoed does not keep the paired artwork scale and sort either
  const recalc = { x: 425, y: 125, width: 1.5, height: 1.5, sort: 2, texture: { scaleX: 1.5, scaleY: 1.5 } };
  const recalcState = prepareTokenPerspectiveUpdate(doc, recalc, { prosceniumSkip: true, prosceniumRecalculate: true });
  for ( const k of MOVEMENT_FIELDS ) delete recalc[k];
  reconcileTokenPerspectiveUpdate(doc, recalc, recalcState);
  assert.equal("sort" in recalc, false);
  assert.equal(recalc.texture.scaleX, undefined);

  // Other module-originated batches are left to the core untouched
  assert.equal(prepareTokenPerspectiveUpdate(doc, { x: 1 }, { prosceniumSkip: true }), null);
});

test("handlePasteTokenData marks copies and cross-scene cuts but not same-scene cuts", () => {
  const make = () => [{ flags: { proscenium: { base: { width: 1 } } } }];
  const copy = make();
  handlePasteTokenData(copy, { cut: false });
  assert.equal(copy[0].flags.proscenium._pasted, true);
  const crossScene = make();
  handlePasteTokenData(crossScene, { cut: true, sameScene: false });
  assert.equal(crossScene[0].flags.proscenium._pasted, true);
  const sameScene = make();
  handlePasteTokenData(sameScene, { cut: true, sameScene: true });
  assert.equal(sameScene[0].flags.proscenium._pasted, undefined);
});

test("resolveScaleAtAnchor lets proscenium.resolveScale listeners adjust and clamps the result", () => {
  const scene = createMockScene();
  const listeners = [];
  globalThis.Hooks = { callAll: (name, data) => listeners.forEach(fn => fn(name, data)) };
  try {
    listeners.push((name, data) => {
      if ( name === "proscenium.resolveScale" ) data.result.scale *= 2;
    });
    assert.equal(resolveScaleAtAnchor(scene, { x: 500, y: 500 }).scale, 2);
    listeners.push((name, data) => { data.result.scale = Infinity; });
    assert.equal(resolveScaleAtAnchor(scene, { x: 500, y: 500 }).scale, 1);
    listeners.length = 0;
    listeners.push((name, data) => { data.result.scale = 50; });
    assert.equal(resolveScaleAtAnchor(scene, { x: 500, y: 500 }).scale, 10);

    // Invalid output falls back to the Depth Zone scale, not the scene curve
    const zoneScene = createMockScene({
      regions: [{
        id: "r1",
        includedInLevel: () => true,
        testPoint: () => true,
        behaviors: [{ id: "b1", type: "proscenium.depthZone", disabled: false, system: { mode: "fixed", scale: 2, priority: 0 } }]
      }]
    });
    listeners.length = 0;
    listeners.push((name, data) => { data.result.scale = Symbol("bad"); data.result.sortOffset = "x"; });
    const zoned = resolveScaleAtAnchor(zoneScene, { x: 500, y: 500 });
    assert.equal(zoned.scale, 2);
  } finally {
    delete globalThis.Hooks;
  }
});
