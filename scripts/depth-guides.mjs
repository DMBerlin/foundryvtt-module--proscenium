import { ANCHOR_MODES, CURVE_TYPES, MODULE_ID, SCALE_BOUNDS } from "./constants.mjs";
import {
  clampNumber,
  computeScaleAtY,
  normalizeSceneConfig,
  pixelYToNormalized,
  resolveDepthLinesPixels,
  roundTo
} from "./perspective.mjs";
import { getSceneConfig, resolveScaleAtAnchor } from "./token-depth.mjs";

const COLOR_FAR = 0x38bdf8;
const COLOR_NEAR = 0xf59e0b;
const COLOR_MID = 0xe2e8f0;
const COLOR_PROBE = 0x34d399;

function createCanvasText(text, style) {
  const TextClass = foundry?.canvas?.containers?.PreciseText ?? PIXI.Text;
  return new TextClass(text, style);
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

  // Normalized positions for the interactive calibration stand-ins (never persisted)
  #farRefX = 0.25;
  #nearRefX = 0.75;
  #probeX = 0.5;
  #probeY = 0.55;

  #hud = null;
  #dragging = null;
  #saving = false;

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

    // Close any prior session cleanly (restoring its sheet if minimized) before opening a new one
    this.close({ restoreSheet: true });

    const baseCfg = normalizeSceneConfig(seedConfig ?? getSceneConfig(targetScene));
    this.#active = true;
    this.#scene = targetScene;
    this.#ownerSheet = ownerSheet ?? null;
    this.#onApply = typeof onApply === "function" ? onApply : null;
    this.#initial = { ...baseCfg };
    this.#draft = { ...baseCfg };
    this.#growthEdited = false;
    this.#saving = false;

    // Position initial stand-ins nicely spaced across the scene
    this.#farRefX = 0.25;
    this.#nearRefX = 0.75;
    this.#probeX = 0.5;
    this.#probeY = (baseCfg.horizonY + baseCfg.foregroundY) / 2;

    if ( this.#ownerSheet && typeof this.#ownerSheet.minimize === "function" ) {
      this.#ownerSheet.minimize();
    }

    this.#buildCanvasOverlay();
    this.#buildHud();
    window.addEventListener("keydown", this.#onKeyDown, true);
    this.#redrawAll();
    return true;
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
   * Close and tear down all PIXI graphics, DOM HUD, and event listeners.
   * @param {{restoreSheet?: boolean}} [options]
   */
  close({ restoreSheet = true } = {}) {
    const sheetToRestore = restoreSheet ? this.#ownerSheet : null;

    this.#detachStageDragListeners();
    window.removeEventListener("keydown", this.#onKeyDown, true);

    if ( this.#container ) {
      this.#container.destroy({ children: true });
      this.#container = null;
    }
    this.#graphics = null;
    this.#farHandle = null;
    this.#nearHandle = null;
    this.#midLabel = null;
    this.#farRef = null;
    this.#nearRef = null;
    this.#probeRef = null;

    if ( this.#hud ) {
      this.#hud.remove();
      this.#hud = null;
    }

    this.#active = false;
    this.#scene = null;
    this.#ownerSheet = null;
    this.#onApply = null;
    this.#initial = null;
    this.#draft = null;
    this.#growthEdited = false;
    this.#dragging = null;
    this.#saving = false;

    if ( sheetToRestore && typeof sheetToRestore.maximize === "function" ) {
      sheetToRestore.maximize();
    }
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
    const saveBtn = this.#hud?.querySelector('[data-action="confirm"]');
    if ( saveBtn ) saveBtn.disabled = true;

    try {
      await this.#scene.update(updateData);
      ui.notifications.info(game.i18n.localize("PROSCENIUM.Notifications.SavedCalibration"));
      this.close({ restoreSheet: false });
    } catch(err) {
      console.error(`${MODULE_ID} | Calibration save failed:`, err);
      ui.notifications.error(game.i18n.localize("PROSCENIUM.Notifications.SaveFailed"));
      this.#saving = false;
      if ( saveBtn ) saveBtn.disabled = false;
    }
  }

  #onKeyDown = event => {
    if ( !this.#active ) return;
    if ( event.key === "Escape" ) {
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

    // Interactive reference tokens: Far & Near slide horizontally on their lines; Probe moves freely
    this.#farRef = this.#createStandInToken("farRef", COLOR_FAR, 0xbae6fd, "ew-resize", 15);
    this.#nearRef = this.#createStandInToken("nearRef", COLOR_NEAR, 0xfde68a, "ew-resize", 16);
    this.#probeRef = this.#createStandInToken("probe", COLOR_PROBE, 0xa7f3d0, "grab", 18);

    this.#farHandle = this.#createHandle("horizonY", COLOR_FAR);
    this.#nearHandle = this.#createHandle("foregroundY", COLOR_NEAR);

    this.#container.addChild(
      this.#midLabel,
      this.#farRef,
      this.#nearRef,
      this.#probeRef,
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
      event.stopPropagation();
      const local = event.getLocalPosition(this.#container);
      this.#dragging = {
        type: kind,
        offsetX: token.position.x - local.x,
        offsetY: token.position.y - local.y
      };
      if ( kind === "probe" ) token.cursor = "grabbing";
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
      event.stopPropagation();
      this.#dragging = { type: "plane", key };
      this.#attachStageDragListeners();
    });
    return handle;
  }

  #onPointerMove = event => {
    if ( !this.#dragging || !this.#active || !this.#draft || !canvas?.ready ) return;
    const local = event.getLocalPosition(this.#container);
    const dims = canvas.dimensions;
    const left = dims.sceneX ?? 0;
    const width = Math.max(1, dims.sceneWidth ?? dims.width);

    if ( this.#dragging.type === "plane" ) {
      this.#draft[this.#dragging.key] = pixelYToNormalized(local.y, dims);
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
    }

    this.#redrawAll();
  };

  #onPointerUp = () => {
    if ( this.#probeRef ) this.#probeRef.cursor = this.#probeRef._defaultCursor;
    this.#dragging = null;
    this.#detachStageDragListeners();
  };

  #attachStageDragListeners() {
    if ( !canvas?.stage ) return;
    canvas.stage.on("pointermove", this.#onPointerMove);
    canvas.stage.on("pointerup", this.#onPointerUp);
    canvas.stage.on("pointerupoutside", this.#onPointerUp);
  }

  #detachStageDragListeners() {
    if ( !canvas?.stage ) return;
    canvas.stage.off("pointermove", this.#onPointerMove);
    canvas.stage.off("pointerup", this.#onPointerUp);
    canvas.stage.off("pointerupoutside", this.#onPointerUp);
  }

  #buildHud() {
    const isSheetMode = Boolean(this.#ownerSheet);
    const displayGrowth = this.#draft.curve === CURVE_TYPES.LINEAR ? 0 : this.#draft.depthStrength;
    const growthMax = Math.max(6, Math.ceil(displayGrowth));
    const loc = key => game.i18n.localize(key);

    const hud = document.createElement("aside");
    hud.className = "proscenium-calibration-hud";
    hud.setAttribute("role", "dialog");
    hud.setAttribute("aria-label", loc("PROSCENIUM.Canvas.CalibrationTitle"));

    hud.innerHTML = `
      <div class="proscenium-calibration-hud__header">
        <span class="proscenium-calibration-hud__title">
          <i class="fa-solid fa-layer-group" inert></i>
          ${loc("PROSCENIUM.Canvas.CalibrationTitle")}
        </span>
      </div>
      <p class="proscenium-calibration-hud__hint">${loc("PROSCENIUM.Canvas.CalibrationHint")}</p>
      <p class="proscenium-calibration-hud__warning" data-warning hidden>${loc("PROSCENIUM.Canvas.CoincidentWarning")}</p>

      <div class="proscenium-calibration-hud__grid">
        <div class="proscenium-calibration-hud__field">
          <label for="proscenium-hud-minScale">${loc("PROSCENIUM.Canvas.FarLabel")}</label>
          <div class="proscenium-calibration-hud__stepper">
            <button type="button" data-nudge="minScale" data-delta="-0.05" aria-label="-">−</button>
            <input type="number" id="proscenium-hud-minScale" data-field="minScale" min="${SCALE_BOUNDS.MIN}" max="${SCALE_BOUNDS.MAX}" step="0.05" value="${this.#draft.minScale}" />
            <button type="button" data-nudge="minScale" data-delta="0.05" aria-label="+">+</button>
          </div>
        </div>

        <div class="proscenium-calibration-hud__field">
          <label for="proscenium-hud-maxScale">${loc("PROSCENIUM.Canvas.NearLabel")}</label>
          <div class="proscenium-calibration-hud__stepper">
            <button type="button" data-nudge="maxScale" data-delta="-0.05" aria-label="-">−</button>
            <input type="number" id="proscenium-hud-maxScale" data-field="maxScale" min="${SCALE_BOUNDS.MIN}" max="${SCALE_BOUNDS.MAX}" step="0.05" value="${this.#draft.maxScale}" />
            <button type="button" data-nudge="maxScale" data-delta="0.05" aria-label="+">+</button>
          </div>
        </div>

        <div class="proscenium-calibration-hud__field proscenium-calibration-hud__field--full">
          <label for="proscenium-hud-growth">
            <span>${loc("PROSCENIUM.SceneConfig.Growth.Label")}</span>
            <span class="proscenium-calibration-hud__range-val" data-growth-val>${displayGrowth.toFixed(1)}</span>
          </label>
          <div class="proscenium-calibration-hud__range-row">
            <input type="range" id="proscenium-hud-growth" data-field="depthStrength" min="0" max="${growthMax}" step="0.1" value="${displayGrowth}" />
          </div>
        </div>
      </div>

      <details class="proscenium-calibration-hud__exact">
        <summary>${loc("PROSCENIUM.Canvas.ExactYToggle")}</summary>
        <div class="proscenium-calibration-hud__grid">
          <div class="proscenium-calibration-hud__field">
            <label for="proscenium-hud-horizonY">${loc("PROSCENIUM.SceneConfig.PlanesY.Far")}</label>
            <input type="number" id="proscenium-hud-horizonY" data-field="horizonY" step="0.01" value="${this.#draft.horizonY}" />
          </div>
          <div class="proscenium-calibration-hud__field">
            <label for="proscenium-hud-foregroundY">${loc("PROSCENIUM.SceneConfig.PlanesY.Near")}</label>
            <input type="number" id="proscenium-hud-foregroundY" data-field="foregroundY" step="0.01" value="${this.#draft.foregroundY}" />
          </div>
        </div>
      </details>

      <div class="proscenium-calibration-hud__actions">
        <button type="button" data-action="cancel">${loc("PROSCENIUM.Canvas.Cancel")}</button>
        <button type="button" class="primary" data-action="confirm">
          <i class="fa-solid fa-check" inert></i>
          <span>${loc(isSheetMode ? "PROSCENIUM.Canvas.ApplyToSheet" : "PROSCENIUM.Canvas.SaveDirect")}</span>
        </button>
      </div>
      ${isSheetMode ? "" : `<p class="proscenium-calibration-hud__note">${loc("PROSCENIUM.Canvas.SaveUpdatesTokensHint")}</p>`}
    `;

    // Prevent clicks inside HUD from bubbling to canvas
    hud.addEventListener("pointerdown", e => e.stopPropagation());

    // Bind numeric & range inputs
    hud.addEventListener("input", event => {
      const input = event.target;
      const field = input?.dataset?.field;
      if ( !field || !this.#draft ) return;
      if ( input.value === "" ) return;
      const num = Number(input.value);
      if ( !Number.isFinite(num) ) return;

      if ( field === "minScale" || field === "maxScale" ) {
        this.#draft[field] = roundTo(clampNumber(num, SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX), 2);
      } else if ( field === "depthStrength" ) {
        this.#draft.depthStrength = roundTo(clampNumber(num, 0, 20), 2);
        this.#draft.curve = this.#draft.depthStrength <= 0 ? CURVE_TYPES.LINEAR : CURVE_TYPES.PERSPECTIVE;
        this.#growthEdited = true;
      } else if ( field === "horizonY" || field === "foregroundY" ) {
        this.#draft[field] = roundTo(clampNumber(num, -2, 3), 4);
      }
      this.#redrawAll();
    });

    // Bind +/- scale nudge buttons
    hud.addEventListener("click", event => {
      const nudgeBtn = event.target.closest("button[data-nudge]");
      if ( nudgeBtn && this.#draft ) {
        const field = nudgeBtn.dataset.nudge;
        const delta = Number(nudgeBtn.dataset.delta);
        this.#draft[field] = roundTo(clampNumber((this.#draft[field] ?? 1) + delta, SCALE_BOUNDS.MIN, SCALE_BOUNDS.MAX), 2);
        this.#redrawAll();
        return;
      }

      const actionBtn = event.target.closest("button[data-action]");
      if ( !actionBtn ) return;
      if ( actionBtn.dataset.action === "cancel" ) this.close({ restoreSheet: true });
      else if ( actionBtn.dataset.action === "confirm" ) this.#confirm();
    });

    document.body.appendChild(hud);
    this.#hud = hud;
  }

  #syncHudInputs() {
    if ( !this.#hud || !this.#draft ) return;
    const setVal = (field, value) => {
      const el = this.#hud.querySelector(`[data-field="${field}"]`);
      if ( el && document.activeElement !== el ) el.value = String(value);
    };
    const displayGrowth = this.#draft.curve === CURVE_TYPES.LINEAR ? 0 : this.#draft.depthStrength;
    setVal("minScale", this.#draft.minScale);
    setVal("maxScale", this.#draft.maxScale);
    setVal("depthStrength", displayGrowth);
    setVal("horizonY", this.#draft.horizonY);
    setVal("foregroundY", this.#draft.foregroundY);

    const growthReadout = this.#hud.querySelector("[data-growth-val]");
    if ( growthReadout ) growthReadout.textContent = displayGrowth.toFixed(1);

    const warning = this.#hud.querySelector("[data-warning]");
    if ( warning ) {
      warning.hidden = Math.abs(this.#draft.foregroundY - this.#draft.horizonY) >= 0.005;
    }
  }

  #redrawAll() {
    if ( !this.#active || !this.#graphics || !this.#draft || !canvas?.ready ) return;
    this.#syncHudInputs();

    const dims = canvas.dimensions;
    const uiScale = Math.max(1, Number(dims?.uiScale ?? 1));
    const gridW = Math.max(20, Number(this.#scene?.grid?.sizeX ?? this.#scene?.grid?.size ?? 100));
    const gridH = Math.max(20, Number(this.#scene?.grid?.sizeY ?? this.#scene?.grid?.size ?? 100));

    const { horizonPx, foregroundPx, sceneTop, sceneHeight } = resolveDepthLinesPixels(this.#draft, dims);
    const left = dims.sceneX ?? 0;
    const width = dims.sceneWidth ?? dims.width;
    const right = left + width;
    const centerX = left + (width / 2);

    const g = this.#graphics;
    g.clear();

    // Subtle shaded depth band between Far and Near planes
    const bandTop = Math.min(horizonPx, foregroundPx);
    const bandHeight = Math.abs(foregroundPx - horizonPx);
    if ( bandHeight > 1 ) {
      g.beginFill(COLOR_FAR, 0.05);
      g.drawRect(left, bandTop, width, bandHeight);
      g.endFill();
    }

    // Read-only halfway (50%) indicator showing Growth curve effect live
    const midY = (horizonPx + foregroundPx) / 2;
    const midScale = computeScaleAtY(midY, this.#draft, dims).scale;
    const coincident = bandHeight < (40 * uiScale);
    if ( !coincident ) {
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
    const farRefPxX = left + (this.#farRefX * width);
    const nearRefPxX = left + (this.#nearRefX * width);
    const refCaption = game.i18n.localize("PROSCENIUM.Canvas.RefCaption");

    this.#updateStandInToken(
      this.#farRef,
      farRefPxX,
      horizonPx,
      gridW * farDisplayScale,
      gridH * farDisplayScale,
      `${refCaption} (${farDisplayScale.toFixed(2)}×)`,
      uiScale
    );

    this.#updateStandInToken(
      this.#nearRef,
      nearRefPxX,
      foregroundPx,
      gridW * nearDisplayScale,
      gridH * nearDisplayScale,
      `${refCaption} (${nearDisplayScale.toFixed(2)}×)`,
      uiScale
    );

    // 2. 3rd free-roaming Test Token (scales live anywhere on canvas, including Depth Zones)
    const probePxX = left + (this.#probeX * width);
    const probePxY = sceneTop + (this.#probeY * sceneHeight);
    const probeResolved = resolveScaleAtAnchor(
      this.#scene,
      { x: probePxX, y: probePxY },
      0,
      canvas.level?.id ?? null,
      this.#draft
    );
    const probeTitle = game.i18n.localize("PROSCENIUM.Canvas.ProbeLabel");
    const zoneTag = probeResolved.zone ? ` [${game.i18n.localize("PROSCENIUM.Canvas.ProbeZoneTag")}]` : "";
    this.#updateStandInToken(
      this.#probeRef,
      probePxX,
      probePxY,
      gridW * probeResolved.scale,
      gridH * probeResolved.scale,
      `${probeTitle} — ${probeResolved.scale.toFixed(2)}×${zoneTag}`,
      uiScale
    );

    // Separate plane grab handles horizontally if planes overlap closely
    const handleOffset = coincident ? (135 * uiScale) : 0;
    const farText = game.i18n.localize("PROSCENIUM.Canvas.FarLabel");
    const nearText = game.i18n.localize("PROSCENIUM.Canvas.NearLabel");

    this.#farHandle.scale.set(uiScale);
    this.#farHandle.position.set(centerX - handleOffset, horizonPx);
    this.#farHandle._label.text = `${farText} — ${farDisplayScale.toFixed(2)}×`;

    this.#nearHandle.scale.set(uiScale);
    this.#nearHandle.position.set(centerX + handleOffset, foregroundPx);
    this.#nearHandle._label.text = `${nearText} — ${nearDisplayScale.toFixed(2)}×`;
  }

  #updateStandInToken(token, x, y, w, h, labelText, uiScale) {
    if ( !token ) return;
    const isFeet = this.#draft?.anchorMode === ANCHOR_MODES.FEET;
    const topY = isFeet ? -h : -(h / 2);
    const centerY = topY + (h / 2);
    const halfW = w / 2;
    const color = token._color;

    token.position.set(x, y);

    const g = token._graphic;
    g.clear();

    // 1x1 Reference bounding frame
    g.beginFill(color, 0.18);
    g.lineStyle(2 * uiScale, color, 0.9);
    g.drawRoundedRect(-halfW, topY, w, h, Math.min(w, h) * 0.12);
    g.endFill();

    // Standing figure silhouette inside frame
    const headR = Math.min(w, h) * 0.16;
    const headY = centerY - (h * 0.22);
    g.beginFill(color, 0.65);
    g.lineStyle(0);
    g.drawCircle(0, headY, headR);
    g.drawRoundedRect(-(w * 0.22), headY + headR + (h * 0.04), w * 0.44, h * 0.42, headR * 0.7);
    g.endFill();

    // Small anchor dot right on the sampling point (0, 0)
    g.beginFill(0xffffff, 0.95);
    g.drawCircle(0, 0, Math.max(3, 3.5 * uiScale));
    g.endFill();

    // Ensure comfortable grab hitArea even when scaled very small
    const hitW = Math.max(w, 40 * uiScale);
    const hitH = Math.max(h, 40 * uiScale);
    const hitTop = isFeet ? -hitH : -(hitH / 2);
    token.hitArea = new PIXI.Rectangle(-(hitW / 2), hitTop, hitW, hitH);

    token._label.text = labelText;
    token._label.style.fontSize = Math.round(11 * uiScale);
    token._label.position.set(0, (isFeet ? 0 : (h / 2)) + (5 * uiScale));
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
