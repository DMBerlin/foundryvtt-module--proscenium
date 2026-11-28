import { CalibrationHud } from "./calibration-hud.mjs";
import {
  ANCHOR_MODES,
  CURVE_TYPES,
  MODULE_ID,
  PLANE_Y_BOUNDS,
  SCALE_BOUNDS,
  SCALING_MODES,
  STAND_IN_SHAPES
} from "./constants.mjs";
import {
  clampNumber,
  computeScaleAtY,
  normalizeSceneConfig,
  pixelYToNormalized,
  resolveDepthLinesPixels,
  resolveEffectiveScalingTarget,
  roundTo
} from "./perspective.mjs";
import {
  computeTokenTransformAt,
  createTransformContext,
  getBaseTokenMetrics,
  getSceneConfig,
  isTokenExcluded,
  resolveScaleAtAnchor
} from "./token-depth.mjs";

const COLOR_FAR = 0x38bdf8;
const COLOR_NEAR = 0xf59e0b;
const COLOR_MID = 0xe2e8f0;
const COLOR_PROBE = 0x34d399;
const COLOR_EXTRA = 0xc084fc;

function createCanvasText(text, style) {
  const TextClass = foundry?.canvas?.containers?.PreciseText ?? PIXI.Text;
  return new TextClass(text, style);
}

/**
 * Compute visual pixel size for a synthetic 1x1 token at a given scale,
 * matching Foundry's hexagonal packing when in `dimensions` mode on a hex grid.
 * @param {Scene} scene
 * @param {number} scale
 * @param {"dimensions"|"texture"} scalingTarget
 */
function computeReferencePixelSize(scene, scale, scalingTarget, baseW = 1, baseH = 1) {
  const grid = scene?.grid;
  const sizeX = Math.max(20, Number(grid?.sizeX ?? grid?.size ?? 100));
  const sizeY = Math.max(20, Number(grid?.sizeY ?? grid?.size ?? 100));
  let w = baseW * scale;
  let h = baseH * scale;
  if ( scalingTarget === SCALING_MODES.DIMENSIONS && grid?.isHexagonal ) {
    if ( grid.columns ) w = (0.75 * Math.floor(w)) + (0.5 * (w % 1)) + 0.25;
    else h = (0.75 * Math.floor(h)) + (0.5 * (h % 1)) + 0.25;
  }
  return { widthPx: w * sizeX, heightPx: h * sizeY };
}

/**
 * Transactional Canvas Calibration Session for Proscenium.
 * Edits a local draft with zero DB writes until the GM clicks Apply (SceneConfig handoff)
 * or Save (direct Scene Controls mode). Cancels cleanly on Cancel, Esc, sheet close,
 * tool switch, or canvas teardown.
 *
 * Includes:
 * - Vertically draggable Far & Near plane lines
 * - Horizontally slidable 1x1 reference tokens locked onto the Far & Near lines
 * - A 3rd free-roaming Test Token that scales live anywhere on the scene (including Depth Zones)
 */
class DepthCalibrationSession {
  #active = false;
  #scene = null;
  #ownerSheet = null;
  /** @type {Promise<void>} Tail of the owner sheet's queued minimize/maximize transitions */
  #sheetTransition = Promise.resolve();
  #onApply = null;
  #initial = null;
  #draft = null;
  #growthEdited = false;

  #container = null;
  #graphics = null;
  #farHandle = null;
  #nearHandle = null;
  #midLabel = null;
  #farRef = null;
  #nearRef = null;
  #probeRef = null;
  #extraRef = null;

  // Normalized positions for the interactive calibration stand-ins (never persisted)
  #farRefX = 0.25;
  #nearRefX = 0.75;
  #probeX = 0.5;
  #probeY = 0.55;
  #extraEnabled = false;
  #extraShape = STAND_IN_SHAPES.RECTANGLE;
  #extraX = 0.62;
  #extraY = 0.55;

  /** @type {CalibrationHud|null} */
  #hud = null;
  #redrawFrame = null;
  #dragging = null;
  #saving = false;
  #sessionId = 0;
  #tokenPreviewContainer = null;
  #tokenPreviewSprites = new Map();
  /** @type {Map<string, PIXI.DisplayObject>} Original token meshes hidden by the preview, keyed by token id. */
  #hiddenTokenMeshes = new Map();
  /** @type {[string, number][]} Token lifecycle hooks registered for the open session. */
  #tokenHooks = [];

  /** Token lifecycle hooks that can add, remove, or change a token preview while the HUD is idle. */
  static #TOKEN_HOOKS = ["createToken", "updateToken", "deleteToken", "drawToken", "destroyToken"];

  get active() {
    return this.#active;
  }

  get ownerSheet() {
    return this.#ownerSheet;
  }

  /**
   * Start a calibration session on the currently viewed canvas.
   * @param {{
   *   scene: Scene,
   *   seedConfig?: object,
   *   ownerSheet?: foundry.applications.sheets.SceneConfig|null,
   *   onApply?: (changes: Record<string, any>) => void
   * }} options
   * @returns {boolean}
   */
  open({ scene, seedConfig = null, ownerSheet = null, onApply = null } = {}) {
    if ( !game.user?.isGM || !canvas?.ready || !canvas.scene ) return false;
    const targetScene = scene ?? canvas.scene;
    if ( targetScene.id !== canvas.scene.id ) {
      ui.notifications.warn(game.i18n.localize("PROSCENIUM.Notifications.NoActiveCanvas"));
      return false;
    }

    // Remember the launcher before a prior session or the owner sheet moves focus away
    const launcher = document.activeElement;

    // Close any prior session cleanly (restoring its sheet if minimized) before opening a new one
    this.close({ restoreSheet: true });

    const baseCfg = normalizeSceneConfig(seedConfig ?? getSceneConfig(targetScene));
    this.#sessionId += 1;
    this.#active = true;
    this.#scene = targetScene;
    this.#ownerSheet = ownerSheet ?? null;
    this.#onApply = typeof onApply === "function" ? onApply : null;
    this.#initial = { ...baseCfg };
    this.#draft = { ...baseCfg };
    this.#growthEdited = false;
    this.#saving = false;
    this.#extraEnabled = false;
    this.#extraShape = STAND_IN_SHAPES.RECTANGLE;

    this.#resetStandInPositions();

    if ( this.#ownerSheet && typeof this.#ownerSheet.minimize === "function" ) {
      const sheet = this.#ownerSheet;
      this.#queueSheetTransition(() => sheet.minimize());
    }

    this.#buildCanvasOverlay();
    this.#buildHud(launcher);
    window.addEventListener("keydown", this.#onKeyDown, true);
    this.#registerTokenHooks();
    this.#redrawAll();
    return true;
  }

  /**
   * Keep token previews in sync with tokens created, changed, opted out, or deleted while calibrating.
   */
  #registerTokenHooks() {
    this.#unregisterTokenHooks();
    const onTokenChange = tokenOrDoc => {
      const doc = tokenOrDoc?.document ?? tokenOrDoc;
      if ( this.#active && (doc?.parent === this.#scene) ) this.#scheduleRedraw();
    };
    this.#tokenHooks = DepthCalibrationSession.#TOKEN_HOOKS.map(name => [name, Hooks.on(name, onTokenChange)]);
  }

  #unregisterTokenHooks() {
    for ( const [name, id] of this.#tokenHooks ) Hooks.off(name, id);
    this.#tokenHooks = [];
  }

  /**
   * Reset the 3 transient stand-in tokens back into centered positions without altering plane settings.
   */
  #resetStandInPositions() {
    this.#farRefX = 0.25;
    this.#nearRefX = 0.75;
    this.#probeX = 0.5;
    const midY = this.#draft ? (this.#draft.horizonY + this.#draft.foregroundY) / 2 : 0.55;
    this.#probeY = clampNumber(midY, 0.05, 0.95);
    this.#extraX = 0.62;
    this.#extraY = this.#probeY;
  }

  /**
   * Close the calibration session if it is owned by the given SceneConfig sheet.
   * @param {foundry.applications.sheets.SceneConfig} sheet
   */
  closeForSheet(sheet) {
    if ( this.#active && this.#ownerSheet === sheet ) {
      this.close({ restoreSheet: false });
    }
  }

  /**
   * Close and tear down all PIXI graphics, preview sprites, DOM HUD, and event listeners.
   * @param {{restoreSheet?: boolean}} [options]
   */
  close({ restoreSheet = true } = {}) {
    const sheetToRestore = restoreSheet ? this.#ownerSheet : null;

    this.#endDrag();
    window.removeEventListener("keydown", this.#onKeyDown, true);
    this.#unregisterTokenHooks();
    if ( this.#redrawFrame !== null ) {
      cancelAnimationFrame(this.#redrawFrame);
      this.#redrawFrame = null;
    }
    this.#clearTokenPreviews();

    if ( this.#container ) {
      this.#container.destroy({ children: true });
      this.#container = null;
    }
    this.#tokenPreviewContainer = null;
    this.#graphics = null;
    this.#farHandle = null;
    this.#nearHandle = null;
    this.#midLabel = null;
    this.#farRef = null;
    this.#nearRef = null;
    this.#probeRef = null;
    this.#extraRef = null;
    this.#extraEnabled = false;

    // A minimized sheet hides its content, so focus can only return once it has been maximized again
    const focusTarget = this.#hud?.destroy({ restoreFocus: !sheetToRestore }) ?? null;
    this.#hud = null;

    this.#active = false;
    this.#scene = null;
    this.#ownerSheet = null;
    this.#onApply = null;
    this.#initial = null;
    this.#draft = null;
    this.#growthEdited = false;
    this.#saving = false;

    if ( sheetToRestore && typeof sheetToRestore.maximize === "function" ) {
      this.#queueSheetTransition(() => sheetToRestore.maximize()).then(() => {
        // A session opened in the meantime owns focus now
        if ( !focusTarget || this.#active ) return;
        const target = focusTarget.isConnected ? focusTarget
          : sheetToRestore.element?.querySelector?.('[data-proscenium-action="calibrate"]');
        target?.focus({ preventScroll: true });
      });
    }
  }

  /**
   * Run a sheet minimize or maximize only after the previous one has finished, since the core animates both and
   * a maximize started during a pending minimize can be undone by it.
   * @param {() => any} transition
   * @returns {Promise<void>}
   */
  #queueSheetTransition(transition) {
    this.#sheetTransition = this.#sheetTransition.then(transition).catch(err => {
      console.error(`${MODULE_ID} | Sheet transition failed`, err);
    });
    return this.#sheetTransition;
  }

  /**
   * Compute only the calibration fields that changed relative to the session seed.
   * @returns {Record<string, any>}
   */
  #getChangedFields() {
    const changed = {};
    if ( !this.#draft || !this.#initial ) return changed;

    for ( const key of ["horizonY", "foregroundY", "minScale", "maxScale"] ) {
      if ( this.#draft[key] !== this.#initial[key] ) {
        changed[key] = this.#draft[key];
      }
    }
    if ( this.#growthEdited ) {
      changed.depthStrength = this.#draft.depthStrength;
      changed.curve = this.#draft.depthStrength <= 0 ? CURVE_TYPES.LINEAR : CURVE_TYPES.PERSPECTIVE;
    }
    return changed;
  }

  async #confirm() {
    if ( !this.#active || this.#saving ) return;
    const changed = this.#getChangedFields();

    // Sheet-owned calibration: hand off changes to SceneConfig without writing to DB
    if ( this.#ownerSheet ) {
      const callback = this.#onApply;
      this.close({ restoreSheet: true });
      if ( callback && Object.keys(changed).length > 0 ) {
        callback(changed);
      }
      return;
    }

    // Direct mode (launched from Scene Controls): single transactional scene.update
    if ( !this.#scene || Object.keys(changed).length === 0 ) {
      this.close({ restoreSheet: false });
      return;
    }

    const updateData = {};
    for ( const [key, value] of Object.entries(changed) ) {
      updateData[`flags.${MODULE_ID}.${key}`] = value;
    }

    this.#saving = true;
    const sessionId = this.#sessionId;
    this.#hud?.setSaving(true);

    try {
      const updated = await this.#scene.update(updateData);
      // Guard against a session that was closed/reopened while awaiting persistence
      if ( this.#sessionId !== sessionId || !this.#active ) return;
      if ( updated ) {
        ui.notifications.info(game.i18n.localize("PROSCENIUM.Notifications.SavedCalibration"));
      }
      this.close({ restoreSheet: false });
    } catch(err) {
      console.error(`${MODULE_ID} | Calibration save failed:`, err);
      if ( this.#sessionId !== sessionId || !this.#active ) return;
      ui.notifications.error(game.i18n.localize("PROSCENIUM.Notifications.SaveFailed"));
      this.#saving = false;
      this.#hud?.setSaving(false);
    }
  }

  #onKeyDown = event => {
    if ( !this.#active ) return;
    if ( event.key === "Escape" ) {
      // Allow a focused native <select> dropdown in the HUD to close itself on Escape
      if ( document.activeElement?.tagName === "SELECT" && this.#hud?.contains(document.activeElement) ) return;
      event.preventDefault();
      event.stopPropagation();
      this.close({ restoreSheet: true });
    }
  };

  #buildCanvasOverlay() {
    const parent = canvas.interface ?? canvas.controls ?? canvas.stage;
    if ( !parent ) return;

    this.#container = new PIXI.Container();
    this.#container.name = "proscenium-depth-calibration";
    this.#container.zIndex = 9999;
    this.#container.sortableChildren = true;

    this.#graphics = new PIXI.Graphics();
    this.#graphics.zIndex = 0;
    this.#container.addChild(this.#graphics);

    this.#tokenPreviewContainer = new PIXI.Container();
    this.#tokenPreviewContainer.zIndex = 5;
    this.#tokenPreviewContainer.sortableChildren = false;
    this.#tokenPreviewContainer.eventMode = "none";
    this.#tokenPreviewContainer.interactiveChildren = false;
    this.#container.addChild(this.#tokenPreviewContainer);

    this.#midLabel = createCanvasText("", {
      fontFamily: "Signika, sans-serif",
      fontSize: 13,
      fontWeight: "600",
      fill: 0xf8fafc,
      stroke: 0x0f172a,
      strokeThickness: 3
    });
    this.#midLabel.anchor.set(0, 0.5);
    this.#midLabel.zIndex = 10;

    // Interactive reference tokens: Far & Near slide horizontally; Probe & optional Extra move freely
    this.#farRef = this.#createStandInToken("farRef", COLOR_FAR, 0xbae6fd, "ew-resize", 15);
    this.#nearRef = this.#createStandInToken("nearRef", COLOR_NEAR, 0xfde68a, "ew-resize", 16);
    this.#probeRef = this.#createStandInToken("probe", COLOR_PROBE, 0xa7f3d0, "grab", 18);
    this.#extraRef = this.#createStandInToken("extra", COLOR_EXTRA, 0xe9d5ff, "grab", 19);
    this.#extraRef.visible = false;

    this.#farHandle = this.#createHandle("horizonY", COLOR_FAR);
    this.#nearHandle = this.#createHandle("foregroundY", COLOR_NEAR);

    this.#container.addChild(
      this.#midLabel,
      this.#farRef,
      this.#nearRef,
      this.#probeRef,
      this.#extraRef,
      this.#farHandle,
      this.#nearHandle
    );
    parent.addChild(this.#container);
  }

  #createStandInToken(kind, color, labelColor, cursor, zIndex) {
    const token = new PIXI.Container();
    token.eventMode = "static";
    token.cursor = cursor;
    token.zIndex = zIndex;

    const graphic = new PIXI.Graphics();
    const label = createCanvasText("", {
      fontFamily: "Signika, sans-serif",
      fontSize: 12,
      fontWeight: "600",
      fill: labelColor,
      stroke: 0x0f172a,
      strokeThickness: 3
    });
    label.anchor.set(0.5, 0);

    token.addChild(graphic, label);
    token._graphic = graphic;
    token._label = label;
    token._color = color;
    token._defaultCursor = cursor;

    token.on("pointerdown", event => {
      // Allow right-click / middle-click to bubble cleanly to Foundry's canvas pan
      if ( event.button !== 0 || this.#dragging ) return;
      event.stopPropagation();
      const local = event.getLocalPosition(this.#container);
      this.#dragging = {
        type: kind,
        pointerId: event.pointerId,
        offsetX: token.position.x - local.x,
        offsetY: token.position.y - local.y
      };
      if ( kind === "probe" || kind === "extra" ) token.cursor = "grabbing";
      this.#attachStageDragListeners();
    });

    return token;
  }

  #createHandle(key, color) {
    const handle = new PIXI.Container();
    handle.eventMode = "static";
    handle.cursor = "ns-resize";
    handle.zIndex = 20;

    const pill = new PIXI.Graphics();
    pill.beginFill(0x0f172a, 0.94);
    pill.lineStyle(2, color, 1);
    pill.drawRoundedRect(-120, -16, 240, 32, 16);
    pill.endFill();

    const text = createCanvasText("", {
      fontFamily: "Signika, sans-serif",
      fontSize: 14,
      fontWeight: "600",
      fill: 0xffffff
    });
    text.anchor.set(0.5, 0.5);

    handle.addChild(pill, text);
    handle._label = text;
    handle.on("pointerdown", event => {
      // Allow right-click / middle-click to bubble cleanly to Foundry's canvas pan
      if ( event.button !== 0 || this.#dragging ) return;
      event.stopPropagation();
      const local = event.getLocalPosition(this.#container);
      this.#dragging = {
        type: "plane",
        key,
        pointerId: event.pointerId,
        offsetY: handle.position.y - local.y
      };
      this.#attachStageDragListeners();
    });
    return handle;
  }

  #onPointerMove = event => {
    if ( !this.#dragging || !this.#active || !this.#draft || !canvas?.ready ) return;
    if ( this.#dragging.pointerId !== undefined && event.pointerId !== this.#dragging.pointerId ) return;

    const local = event.getLocalPosition(this.#container);
    const dims = canvas.dimensions;
    const left = dims.sceneX ?? 0;
    const width = Math.max(1, dims.sceneWidth ?? dims.width);

    if ( this.#dragging.type === "plane" ) {
      const targetY = local.y + (this.#dragging.offsetY ?? 0);
      this.#draft[this.#dragging.key] = clampNumber(pixelYToNormalized(targetY, dims), PLANE_Y_BOUNDS.MIN, PLANE_Y_BOUNDS.MAX);
    } else if ( this.#dragging.type === "farRef" ) {
      const targetX = local.x + this.#dragging.offsetX;
      this.#farRefX = clampNumber((targetX - left) / width, 0, 1);
    } else if ( this.#dragging.type === "nearRef" ) {
      const targetX = local.x + this.#dragging.offsetX;
      this.#nearRefX = clampNumber((targetX - left) / width, 0, 1);
    } else if ( this.#dragging.type === "probe" ) {
      const targetX = local.x + this.#dragging.offsetX;
      const targetY = local.y + this.#dragging.offsetY;
      this.#probeX = clampNumber((targetX - left) / width, -0.25, 1.25);
      this.#probeY = clampNumber(pixelYToNormalized(targetY, dims), -0.5, 1.5);
    } else if ( this.#dragging.type === "extra" ) {
      const targetX = local.x + this.#dragging.offsetX;
      const targetY = local.y + this.#dragging.offsetY;
      this.#extraX = clampNumber((targetX - left) / width, -0.25, 1.25);
      this.#extraY = clampNumber(pixelYToNormalized(targetY, dims), -0.5, 1.5);
    }

    this.#scheduleRedraw();
  };

  #onPointerEnd = event => {
    if ( !this.#dragging ) return;
    if ( event?.type === "pointerup" && event.button !== 0 ) return;
    if ( event?.pointerId !== undefined && this.#dragging.pointerId !== undefined
      && event.pointerId !== this.#dragging.pointerId ) return;
    this.#endDrag();
  };

  #endDrag() {
    if ( this.#probeRef && !this.#probeRef.destroyed ) {
      this.#probeRef.cursor = this.#probeRef._defaultCursor;
    }
    if ( this.#extraRef && !this.#extraRef.destroyed ) {
      this.#extraRef.cursor = this.#extraRef._defaultCursor;
    }
    this.#dragging = null;
    this.#detachStageDragListeners();

    // Reset PIXI DOM cursor if a drag ended mid-gesture (e.g., Esc, cancel, blur)
    const view = canvas?.app?.view;
    if ( view?.style && ["grabbing", "ns-resize", "ew-resize"].includes(view.style.cursor) ) {
      view.style.cursor = "";
    }
  }

  #attachStageDragListeners() {
    if ( canvas?.stage ) {
      canvas.stage.on("pointermove", this.#onPointerMove);
      canvas.stage.on("pointerup", this.#onPointerEnd);
      canvas.stage.on("pointerupoutside", this.#onPointerEnd);
    }
    window.addEventListener("pointercancel", this.#onPointerEnd);
    window.addEventListener("blur", this.#onPointerEnd);
  }

  #detachStageDragListeners() {
    if ( canvas?.stage ) {
      canvas.stage.off("pointermove", this.#onPointerMove);
      canvas.stage.off("pointerup", this.#onPointerEnd);
      canvas.stage.off("pointerupoutside", this.#onPointerEnd);
    }
    window.removeEventListener("pointercancel", this.#onPointerEnd);
    window.removeEventListener("blur", this.#onPointerEnd);
  }

  /** @param {Element|null} launcher  Element to return focus to when the session closes */
  #buildHud(launcher) {
    this.#hud = new CalibrationHud({
      onField: (field, value) => this.#setDraftField(field, value),
      onNudge: (field, delta) => {
        if ( !this.#draft ) return;
        this.#setDraftField(field, (this.#draft[field] ?? 1) + delta);
      },
      onToggleExtra: () => {
        this.#extraEnabled = !this.#extraEnabled;
        if ( !this.#extraEnabled && this.#dragging?.type === "extra" ) this.#endDrag();
        this.#scheduleRedraw();
      },
      onExtraShape: shape => {
        this.#extraShape = shape;
        this.#scheduleRedraw();
      },
      onResetStandIns: () => {
        this.#resetStandInPositions();
        this.#scheduleRedraw();
      },
      onCancel: () => this.close({ restoreSheet: true }),
      onConfirm: () => this.#confirm()
    });
    this.#hud.render({
      draft: this.#draft,
      isSheetMode: Boolean(this.#ownerSheet),
      returnFocus: launcher instanceof HTMLElement ? launcher : null
    });
  }

  /**
   * Clamp and store a HUD-edited calibration field in the draft.
   * @param {string} field
   * @param {number} value
   */
  #setDraftField(field, value) {
    if ( !this.#draft || !Number.isFinite(value) ) return;
    if ( field === "minScale" || field === "maxScale" ) {
      this.#draft[field] = roundTo(clampNumber(value, SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX), 2);
    } else if ( field === "depthStrength" ) {
      this.#draft.depthStrength = roundTo(clampNumber(value, 0, 20), 2);
      this.#draft.curve = this.#draft.depthStrength <= 0 ? CURVE_TYPES.LINEAR : CURVE_TYPES.PERSPECTIVE;
      this.#growthEdited = true;
    } else if ( field === "horizonY" || field === "foregroundY" ) {
      this.#draft[field] = roundTo(clampNumber(value, PLANE_Y_BOUNDS.MIN, PLANE_Y_BOUNDS.MAX), 4);
    } else {
      return;
    }
    this.#scheduleRedraw();
  }

  /**
   * Coalesce redraw requests (pointer moves, HUD input) into at most one redraw per animation frame.
   */
  #scheduleRedraw() {
    if ( this.#redrawFrame !== null ) return;
    this.#redrawFrame = requestAnimationFrame(() => {
      this.#redrawFrame = null;
      this.#redrawAll();
    });
  }

  #redrawAll() {
    if ( !this.#active || !this.#graphics || !this.#draft || !canvas?.ready ) return;

    const dims = canvas.dimensions;
    const uiScale = Math.max(1, Number(dims?.uiScale ?? 1));
    const zoom = Math.max(0.15, Number(canvas.stage?.scale?.x ?? 1));
    const isGridless = this.#scene?.grid?.type === (globalThis.CONST?.GRID_TYPES?.GRIDLESS ?? 0);
    const scalingTarget = resolveEffectiveScalingTarget(this.#draft.scalingMode, isGridless);

    const { horizonPx, foregroundPx, sceneTop, sceneHeight } = resolveDepthLinesPixels(this.#draft, dims);
    const bandHeight = Math.abs(foregroundPx - horizonPx);
    const planesAveraged = bandHeight < 1;
    this.#hud?.sync({
      draft: this.#draft,
      planesAveraged,
      extraEnabled: this.#extraEnabled,
      extraShape: this.#extraShape
    });

    const left = dims.sceneX ?? 0;
    const width = dims.sceneWidth ?? dims.width;
    const right = left + width;
    const centerX = left + (width / 2);

    const g = this.#graphics;
    g.clear();

    // Subtle shaded depth band between Far and Near planes
    const bandTop = Math.min(horizonPx, foregroundPx);
    if ( bandHeight > 1 ) {
      g.beginFill(COLOR_FAR, 0.05);
      g.drawRect(left, bandTop, width, bandHeight);
      g.endFill();
    }

    // Read-only halfway (50%) indicator showing Growth curve effect live
    const midY = (horizonPx + foregroundPx) / 2;
    const midScale = computeScaleAtY(midY, this.#draft, dims).scale;
    const handlesClose = bandHeight < (40 * uiScale);
    if ( !handlesClose ) {
      this.#drawDashedLine(g, left, midY, right, midY, COLOR_MID, 0.45, 1.5 * uiScale, 10 * uiScale, 10 * uiScale);
      const midText = game.i18n.localize("PROSCENIUM.Canvas.MidLabel");
      this.#midLabel.visible = true;
      this.#midLabel.text = `${midText} — ${midScale.toFixed(2)}×`;
      this.#midLabel.style.fontSize = Math.round(13 * uiScale);
      this.#midLabel.position.set(left + (14 * uiScale), midY);
    } else {
      this.#midLabel.visible = false;
    }

    // Far & Near dashed plane lines
    this.#drawDashedLine(g, left, horizonPx, right, horizonPx, COLOR_FAR, 0.95, 3 * uiScale, 18 * uiScale, 10 * uiScale);
    this.#drawDashedLine(g, left, foregroundPx, right, foregroundPx, COLOR_NEAR, 0.95, 3 * uiScale, 18 * uiScale, 10 * uiScale);

    // 1. Far & Near slidable 1x1 reference tokens (locked vertically to their plane)
    const farDisplayScale = computeScaleAtY(horizonPx, this.#draft, dims).scale;
    const nearDisplayScale = computeScaleAtY(foregroundPx, this.#draft, dims).scale;
    const farSize = computeReferencePixelSize(this.#scene, farDisplayScale, scalingTarget);
    const nearSize = computeReferencePixelSize(this.#scene, nearDisplayScale, scalingTarget);
    const farRefPxX = left + (this.#farRefX * width);
    const nearRefPxX = left + (this.#nearRefX * width);
    const refCaption = game.i18n.localize("PROSCENIUM.Canvas.RefCaption");

    this.#updateStandInToken(
      this.#farRef,
      farRefPxX,
      horizonPx,
      farSize.widthPx,
      farSize.heightPx,
      `${refCaption} (${farDisplayScale.toFixed(2)}×)`,
      uiScale,
      zoom
    );

    this.#updateStandInToken(
      this.#nearRef,
      nearRefPxX,
      foregroundPx,
      nearSize.widthPx,
      nearSize.heightPx,
      `${refCaption} (${nearDisplayScale.toFixed(2)}×)`,
      uiScale,
      zoom
    );

    // 2. 3rd free-roaming Test Token (scales live anywhere on canvas, matching active level elevation & Depth Zones)
    const probePxX = left + (this.#probeX * width);
    const probePxY = sceneTop + (this.#probeY * sceneHeight);
    const probeElevation = Number(canvas.level?.elevation?.base ?? 0);
    const probeResolved = resolveScaleAtAnchor(
      this.#scene,
      { x: probePxX, y: probePxY },
      probeElevation,
      canvas.level?.id ?? null,
      this.#draft
    );
    const probeSize = computeReferencePixelSize(this.#scene, probeResolved.scale, scalingTarget);
    const probeTitle = game.i18n.localize("PROSCENIUM.Canvas.ProbeLabel");
    const zoneTag = probeResolved.zone ? ` [${game.i18n.localize("PROSCENIUM.Canvas.ProbeZoneTag")}]` : "";
    this.#updateStandInToken(
      this.#probeRef,
      probePxX,
      probePxY,
      probeSize.widthPx,
      probeSize.heightPx,
      `${probeTitle} — ${probeResolved.scale.toFixed(2)}×${zoneTag}`,
      uiScale,
      zoom
    );

    // 3. Optional Extra Token with selectable shape (circle 1x1, square 1x1, or tall full-body 1x2)
    if ( this.#extraRef ) {
      this.#extraRef.visible = this.#extraEnabled;
      if ( this.#extraEnabled ) {
        const extraPxX = left + (this.#extraX * width);
        const extraPxY = sceneTop + (this.#extraY * sceneHeight);
        const extraResolved = resolveScaleAtAnchor(
          this.#scene,
          { x: extraPxX, y: extraPxY },
          probeElevation,
          canvas.level?.id ?? null,
          this.#draft
        );
        const baseH = this.#extraShape === STAND_IN_SHAPES.RECTANGLE ? 2 : 1;
        const extraSize = computeReferencePixelSize(this.#scene, extraResolved.scale, scalingTarget, 1, baseH);
        const extraTitle = game.i18n.localize("PROSCENIUM.Canvas.ExtraTokenLabel");
        const extraZoneTag = extraResolved.zone ? ` [${game.i18n.localize("PROSCENIUM.Canvas.ProbeZoneTag")}]` : "";
        this.#updateStandInToken(
          this.#extraRef,
          extraPxX,
          extraPxY,
          extraSize.widthPx,
          extraSize.heightPx,
          `${extraTitle} — ${extraResolved.scale.toFixed(2)}×${extraZoneTag}`,
          uiScale,
          zoom,
          this.#extraShape
        );
      }
    }

    // Separate plane grab handles horizontally if planes are close
    const handleOffset = handlesClose ? (135 * uiScale) : 0;
    const farText = game.i18n.localize("PROSCENIUM.Canvas.FarLabel");
    const nearText = game.i18n.localize("PROSCENIUM.Canvas.NearLabel");

    this.#farHandle.scale.set(uiScale);
    this.#farHandle.position.set(centerX - handleOffset, horizonPx);
    this.#farHandle._label.text = `${farText} — ${farDisplayScale.toFixed(2)}×`;

    this.#nearHandle.scale.set(uiScale);
    this.#nearHandle.position.set(centerX + handleOffset, foregroundPx);
    this.#nearHandle._label.text = `${nearText} — ${nearDisplayScale.toFixed(2)}×`;

    // Live isolated sprite preview of real tokens placed on the canvas (zero TokenDocument mutation)
    this.#previewSceneTokens(scalingTarget);
  }

  /**
   * Render non-interactive PIXI.Sprite previews for all placed tokens on the viewed scene.
   * Reads live `doc._source` each frame without mutating any live TokenDocument, quadtree,
   * light/vision source, or in-flight animation.
   * @param {"dimensions"|"texture"} scalingTarget
   */
  #previewSceneTokens(scalingTarget) {
    if ( !this.#tokenPreviewContainer || this.#tokenPreviewContainer.destroyed ) return;
    const placeables = canvas?.tokens?.placeables;
    if ( !Array.isArray(placeables) || !this.#scene || !this.#draft ) return;

    const seenIds = new Set();

    for ( const token of placeables ) {
      if ( !token || token.isPreview || token.destroyed || !token.document || !token.mesh?.texture ) continue;
      if ( !token.visible ) continue;
      const doc = token.document;
      if ( isTokenExcluded(doc) ) continue;
      const src = doc._source;
      seenIds.add(doc.id);

      const ctx = createTransformContext(doc, this.#scene, this.#draft);
      const transform = computeTokenTransformAt(ctx, getBaseTokenMetrics(doc), {
        x: src.x,
        y: src.y,
        width: src.width,
        height: src.height,
        elevation: src.elevation ?? 0,
        level: src.level ?? null
      });
      const targetSize = ctx.getPixelSize(transform.width, transform.height);
      const centerX = transform.x + (targetSize.widthPx / 2);
      const centerY = transform.y + (targetSize.heightPx / 2);

      let sprite = this.#tokenPreviewSprites.get(doc.id);
      if ( !sprite || sprite.destroyed ) {
        sprite = new PIXI.Sprite(token.mesh.texture);
        sprite.anchor.set(src.texture?.anchorX ?? 0.5, src.texture?.anchorY ?? 0.5);
        this.#tokenPreviewContainer.addChild(sprite);
        this.#tokenPreviewSprites.set(doc.id, sprite);
      } else if ( sprite.texture !== token.mesh.texture ) {
        sprite.texture = token.mesh.texture;
      }

      // Compute fitted sprite dimensions matching TokenMesh contain/scaleX/scaleY
      const texW = Math.max(1, sprite.texture.width || 1);
      const texH = Math.max(1, sprite.texture.height || 1);
      const fitScale = Math.min(targetSize.widthPx / texW, targetSize.heightPx / texH);
      sprite.position.set(centerX, centerY);
      sprite.scale.set(fitScale * transform.scaleX, fitScale * transform.scaleY);
      sprite.angle = src.lockRotation ? 0 : (src.rotation ?? 0);
      sprite.alpha = (src.hidden ? 0.5 : 1) * (src.alpha ?? 1);
      sprite.tint = token.mesh.tint ?? 0xffffff;
      sprite.zIndex = transform.sort;
      sprite.prosceniumElevation = Number(src.elevation ?? 0);

      // Temporarily hide the unscaled original mesh without touching mesh.visible or document fields
      if ( token.mesh.renderable ) {
        token.mesh.renderable = false;
        this.#hiddenTokenMeshes.set(doc.id, token.mesh);
      }
    }

    // Drop previews of tokens that were deleted, hidden, or opted out during calibration and show their mesh again
    for ( const [id, sprite] of this.#tokenPreviewSprites.entries() ) {
      if ( seenIds.has(id) ) continue;
      if ( !sprite.destroyed ) sprite.destroy();
      this.#tokenPreviewSprites.delete(id);
      this.#restoreTokenMesh(id);
    }

    // Mirror the token layer: higher elevation always draws above, then perspective sort decides
    this.#tokenPreviewContainer.children.sort((a, b) => {
      return ((a.prosceniumElevation ?? 0) - (b.prosceniumElevation ?? 0)) || (a.zIndex - b.zIndex);
    });
  }

  /**
   * Restore original token meshes and dispose isolated preview sprites (zero document mutation).
   */
  #clearTokenPreviews() {
    for ( const id of [...this.#hiddenTokenMeshes.keys()] ) this.#restoreTokenMesh(id);

    for ( const sprite of this.#tokenPreviewSprites.values() ) {
      if ( sprite && !sprite.destroyed ) sprite.destroy();
    }
    this.#tokenPreviewSprites.clear();
  }

  /**
   * Make a token mesh hidden by the calibration preview renderable again.
   * @param {string} id
   */
  #restoreTokenMesh(id) {
    const mesh = this.#hiddenTokenMeshes.get(id);
    if ( mesh && !mesh.destroyed ) mesh.renderable = true;
    this.#hiddenTokenMeshes.delete(id);
  }

  #updateStandInToken(token, x, y, w, h, labelText, uiScale, zoom, shape = "rounded") {
    if ( !token ) return;
    const isFeet = this.#draft?.anchorMode === ANCHOR_MODES.FEET;
    const topY = isFeet ? -h : -(h / 2);
    const bottomY = topY + h;
    const centerY = topY + (h / 2);
    const halfW = w / 2;
    const color = token._color;

    token.position.set(x, y);

    const g = token._graphic;
    g.clear();

    // Reference bounding frame according to shape
    g.beginFill(color, 0.18);
    g.lineStyle(2 * uiScale, color, 0.9);
    if ( shape === STAND_IN_SHAPES.CIRCLE ) {
      const radius = Math.min(w, h) / 2;
      const circleCenterY = isFeet ? -radius : centerY;
      g.drawCircle(0, circleCenterY, radius);
    } else {
      g.drawRoundedRect(-halfW, topY, w, h, Math.min(w, h) * 0.12);
    }
    g.endFill();

    // Standing figure silhouette inside frame
    const headR = Math.min(w, h) * (shape === STAND_IN_SHAPES.RECTANGLE ? 0.18 : 0.16);
    const headY = shape === STAND_IN_SHAPES.RECTANGLE ? topY + (h * 0.2) : centerY - (h * 0.22);
    g.beginFill(color, 0.65);
    g.lineStyle(0);
    g.drawCircle(0, headY, headR);
    if ( shape === STAND_IN_SHAPES.RECTANGLE ) {
      // Full-body torso + legs proportions for tall 1x2 standee
      const torsoTop = headY + headR + (h * 0.02);
      g.drawRoundedRect(-(w * 0.24), torsoTop, w * 0.48, h * 0.34, headR * 0.5);
      const legTop = torsoTop + (h * 0.32);
      const legW = w * 0.18;
      const legH = h * 0.32;
      g.drawRoundedRect(-(w * 0.21), legTop, legW, legH, legW * 0.35);
      g.drawRoundedRect((w * 0.21) - legW, legTop, legW, legH, legW * 0.35);
    } else {
      g.drawRoundedRect(-(w * 0.22), headY + headR + (h * 0.04), w * 0.44, h * 0.42, headR * 0.7);
    }
    g.endFill();

    // Small anchor dot right on the sampling point (0, 0)
    g.beginFill(0xffffff, 0.95);
    g.drawCircle(0, 0, Math.max(3, 3.5 * uiScale));
    g.endFill();

    const labelY = bottomY + (5 * uiScale);
    token._label.text = labelText;
    token._label.style.fontSize = Math.round(11 * uiScale);
    token._label.position.set(0, labelY);

    // Zoom-compensated hitArea that also covers the caption so tiny/zoomed-out tokens stay easy to grab
    const minScreenHit = 44 / zoom;
    const hitW = Math.max(w, 40 * uiScale, minScreenHit, token._label.width + (12 * uiScale));
    const hitTop = Math.min(topY, -(minScreenHit / 2));
    const hitBottom = Math.max(bottomY, labelY + token._label.height + (4 * uiScale), minScreenHit / 2);
    token.hitArea = new PIXI.Rectangle(-(hitW / 2), hitTop, hitW, hitBottom - hitTop);
  }

  #drawDashedLine(graphics, x1, y1, x2, y2, color, alpha, thickness, dash, gap) {
    graphics.lineStyle(thickness, color, alpha);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    if ( length <= 0 ) return;
    const ux = dx / length;
    const uy = dy / length;
    let dist = 0;
    while ( dist < length ) {
      const end = Math.min(dist + dash, length);
      graphics.moveTo(x1 + (ux * dist), y1 + (uy * dist));
      graphics.lineTo(x1 + (ux * end), y1 + (uy * end));
      dist += dash + gap;
    }
  }
}

export const depthCalibration = new DepthCalibrationSession();
