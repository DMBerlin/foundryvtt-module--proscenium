import { CURVE_TYPES, MODULE_ID, SCALE_BOUNDS } from "./constants.mjs";
import {
  clampNumber,
  computeScaleAtY,
  normalizeSceneConfig,
  pixelYToNormalized,
  resolveDepthLinesPixels,
  roundTo
} from "./perspective.mjs";
import { getSceneConfig } from "./token-depth.mjs";

const COLOR_FAR = 0x38bdf8;
const COLOR_NEAR = 0xf59e0b;
const COLOR_MID = 0xe2e8f0;

function createCanvasText(text, style) {
  const TextClass = foundry?.canvas?.containers?.PreciseText ?? PIXI.Text;
  return new TextClass(text, style);
}

/**
 * Transactional Canvas Calibration Session for Proscenium.
 * Edits a local draft with zero DB writes until the GM clicks Apply (SceneConfig handoff)
 * or Save (direct Scene Controls mode). Cancels cleanly on Cancel, Esc, sheet close,
 * tool switch, or canvas teardown.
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
  #farRefLabel = null;
  #nearRefLabel = null;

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
    this.#farRefLabel = null;
    this.#nearRefLabel = null;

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

    this.#farHandle = this.#createHandle("horizonY", COLOR_FAR);
    this.#nearHandle = this.#createHandle("foregroundY", COLOR_NEAR);
    this.#container.addChild(this.#farHandle, this.#nearHandle);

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

    this.#farRefLabel = createCanvasText("", {
      fontFamily: "Signika, sans-serif",
      fontSize: 12,
      fill: 0xbae6fd,
      stroke: 0x0f172a,
      strokeThickness: 3
    });
    this.#farRefLabel.anchor.set(0.5, 0);
    this.#farRefLabel.zIndex = 10;

    this.#nearRefLabel = createCanvasText("", {
      fontFamily: "Signika, sans-serif",
      fontSize: 12,
      fill: 0xfde68a,
      stroke: 0x0f172a,
      strokeThickness: 3
    });
    this.#nearRefLabel.anchor.set(0.5, 0);
    this.#nearRefLabel.zIndex = 10;

    this.#container.addChild(this.#midLabel, this.#farRefLabel, this.#nearRefLabel);
    parent.addChild(this.#container);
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
    handle.on("pointerdown", event => this.#onDragStart(key, event));
    return handle;
  }

  #onDragStart(key, event) {
    event.stopPropagation();
    this.#dragging = key;
    this.#attachStageDragListeners();
  }

  #onPointerMove = event => {
    if ( !this.#dragging || !this.#active || !this.#draft || !canvas?.ready ) return;
    const local = event.getLocalPosition(this.#container);
    this.#draft[this.#dragging] = pixelYToNormalized(local.y, canvas.dimensions);
    this.#redrawAll();
  };

  #onPointerUp = () => {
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

    const { horizonPx, foregroundPx } = resolveDepthLinesPixels(this.#draft, dims);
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

    // 1x1 Artwork reference silhouettes on Far and Near planes
    const farDisplayScale = computeScaleAtY(horizonPx, this.#draft, dims).scale;
    const nearDisplayScale = computeScaleAtY(foregroundPx, this.#draft, dims).scale;
    const refOffset = Math.min(width * 0.28, 280 * uiScale);
    const farRefX = centerX - refOffset;
    const nearRefX = centerX + refOffset;

    this.#drawReferenceSilhouette(g, farRefX, horizonPx, gridW * farDisplayScale, gridH * farDisplayScale, COLOR_FAR, uiScale);
    this.#drawReferenceSilhouette(g, nearRefX, foregroundPx, gridW * nearDisplayScale, gridH * nearDisplayScale, COLOR_NEAR, uiScale);

    const refCaption = game.i18n.localize("PROSCENIUM.Canvas.RefCaption");
    this.#farRefLabel.text = `${refCaption} (${farDisplayScale.toFixed(2)}×)`;
    this.#farRefLabel.style.fontSize = Math.round(11 * uiScale);
    this.#farRefLabel.position.set(farRefX, horizonPx + ((gridH * farDisplayScale) / 2) + (4 * uiScale));

    this.#nearRefLabel.text = `${refCaption} (${nearDisplayScale.toFixed(2)}×)`;
    this.#nearRefLabel.style.fontSize = Math.round(11 * uiScale);
    this.#nearRefLabel.position.set(nearRefX, foregroundPx + ((gridH * nearDisplayScale) / 2) + (4 * uiScale));

    // Separate grab handles horizontally if planes overlap closely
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

  #drawReferenceSilhouette(graphics, cx, cy, w, h, color, uiScale) {
    const halfW = w / 2;
    const halfH = h / 2;

    // 1x1 Reference bounding frame (centered on plane)
    graphics.beginFill(color, 0.14);
    graphics.lineStyle(2 * uiScale, color, 0.85);
    graphics.drawRoundedRect(cx - halfW, cy - halfH, w, h, Math.min(w, h) * 0.12);
    graphics.endFill();

    // Simple standing figure silhouette inside the reference frame
    const headR = Math.min(w, h) * 0.16;
    const headY = cy - (h * 0.22);
    graphics.beginFill(color, 0.55);
    graphics.lineStyle(0);
    graphics.drawCircle(cx, headY, headR);
    graphics.drawRoundedRect(cx - (w * 0.22), headY + headR + (h * 0.04), w * 0.44, h * 0.42, headR * 0.7);
    graphics.endFill();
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
