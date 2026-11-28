import { MODULE_ID } from "./constants.mjs";
import { computeScaleAtY, pixelYToNormalized, resolveDepthLinesPixels } from "./perspective.mjs";
import { getSceneConfig } from "./token-depth.mjs";

const GUIDE_COLOR_HORIZON = 0x38bdf8;
const GUIDE_COLOR_FOREGROUND = 0xf59e0b;
const GUIDE_COLOR_GRID = 0xe2e8f0;

function createCanvasText(text, style) {
  const TextClass = foundry?.canvas?.containers?.PreciseText ?? PIXI.Text;
  return new TextClass(text, style);
}

/**
 * Interactive PIXI overlay on canvas.interface allowing GMs to visualize and drag
 * Horizon & Foreground depth lines directly over Theater of the Mind artwork.
 */
class DepthGuidesOverlay {
  #container = null;
  #graphics = null;
  #horizonHandle = null;
  #foregroundHandle = null;
  #labels = [];
  #visible = false;
  #dragging = null;
  #previewNormalizedY = null;

  get visible() {
    return this.#visible;
  }

  /**
   * Toggle interactive guides on/off for the active canvas.
   * @param {boolean} [force]
   * @returns {boolean}
   */
  toggle(force) {
    const next = force === undefined ? !this.#visible : Boolean(force);
    if ( !game.user?.isGM || !canvas?.ready || !canvas.scene ) {
      this.destroy();
      return false;
    }
    this.#visible = next;
    if ( next ) this.render();
    else this.destroy();
    return this.#visible;
  }

  /**
   * Destroy PIXI overlay, reset visibility state, and clean up stage listeners.
   */
  destroy() {
    this.#detachStageDragListeners();
    if ( this.#container ) {
      this.#container.destroy({ children: true });
      this.#container = null;
    }
    this.#graphics = null;
    this.#horizonHandle = null;
    this.#foregroundHandle = null;
    this.#labels = [];
    this.#visible = false;
    this.#dragging = null;
    this.#previewNormalizedY = null;
  }

  /**
   * Draw or redraw the Horizon, Foreground, and perspective tick guides.
   */
  render() {
    if ( !this.#visible || !game.user?.isGM || !canvas?.ready || !canvas.scene ) return;
    const parent = canvas.interface ?? canvas.controls ?? canvas.stage;
    if ( !parent ) return;

    if ( !this.#container || this.#container.destroyed ) {
      this.#container = new PIXI.Container();
      this.#container.name = "proscenium-depth-guides";
      this.#container.zIndex = 9999;
      this.#container.sortableChildren = true;

      this.#graphics = new PIXI.Graphics();
      this.#graphics.zIndex = 0;
      this.#container.addChild(this.#graphics);

      this.#horizonHandle = this.#createHandle("horizonY", GUIDE_COLOR_HORIZON);
      this.#foregroundHandle = this.#createHandle("foregroundY", GUIDE_COLOR_FOREGROUND);
      this.#container.addChild(this.#horizonHandle, this.#foregroundHandle);
      parent.addChild(this.#container);
    }

    this.#redrawGeometry();
  }

  /**
   * Create a draggable handle container for either Horizon or Foreground line.
   * @param {"horizonY"|"foregroundY"} key
   * @param {number} color
   */
  #createHandle(key, color) {
    const handle = new PIXI.Container();
    handle.eventMode = "static";
    handle.cursor = "ns-resize";
    handle.zIndex = 20;

    const pill = new PIXI.Graphics();
    pill.beginFill(0x0f172a, 0.92);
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
    this.#previewNormalizedY = getSceneConfig(canvas.scene)[key];
    this.#attachStageDragListeners();
  }

  #onPointerMove = event => {
    if ( !this.#dragging || !canvas?.ready || !canvas.scene ) return;
    const local = event.getLocalPosition(this.#container);
    this.#previewNormalizedY = pixelYToNormalized(local.y, canvas.dimensions);
    this.#redrawGeometry();
  };

  #onPointerUp = async () => {
    if ( !this.#dragging || !canvas?.scene ) {
      this.#detachStageDragListeners();
      return;
    }
    const key = this.#dragging;
    const value = this.#previewNormalizedY;
    this.#dragging = null;
    this.#previewNormalizedY = null;
    this.#detachStageDragListeners();

    if ( Number.isFinite(value) ) {
      await canvas.scene.update({
        [`flags.${MODULE_ID}.${key}`]: value
      });
    }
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

  #clearTickLabels() {
    for ( const label of this.#labels ) label.destroy();
    this.#labels = [];
  }

  #redrawGeometry() {
    if ( !this.#graphics || !canvas?.scene ) return;
    const dims = canvas.dimensions;
    const uiScale = Math.max(1, Number(dims?.uiScale ?? 1));
    const config = getSceneConfig(canvas.scene);
    if ( this.#dragging && Number.isFinite(this.#previewNormalizedY) ) {
      config[this.#dragging] = this.#previewNormalizedY;
    }

    const { horizonPx, foregroundPx } = resolveDepthLinesPixels(config, dims);
    const left = dims.sceneX ?? 0;
    const width = dims.sceneWidth ?? dims.width;
    const right = left + width;
    const centerX = left + (width / 2);

    const g = this.#graphics;
    g.clear();
    this.#clearTickLabels();

    // Subtle shaded depth band between horizon and foreground
    const bandTop = Math.min(horizonPx, foregroundPx);
    const bandHeight = Math.abs(foregroundPx - horizonPx);
    if ( bandHeight > 1 ) {
      g.beginFill(GUIDE_COLOR_HORIZON, 0.06);
      g.drawRect(left, bandTop, width, bandHeight);
      g.endFill();
    }

    // Intermediate depth ruler ticks along the scene
    const steps = 4;
    for ( let i = 1; i < steps; i++ ) {
      const y = horizonPx + ((foregroundPx - horizonPx) * (i / steps));
      const { scale } = computeScaleAtY(y, config, dims);
      this.#drawDashedLine(g, left, y, right, y, GUIDE_COLOR_GRID, 0.35, 1.5 * uiScale, 10 * uiScale, 10 * uiScale);

      const tickLabel = createCanvasText(`${scale.toFixed(2)}x`, {
        fontFamily: "Signika, sans-serif",
        fontSize: Math.round(13 * uiScale),
        fill: 0xf8fafc,
        stroke: 0x0f172a,
        strokeThickness: Math.round(3 * uiScale)
      });
      tickLabel.anchor.set(0, 0.5);
      tickLabel.zIndex = 10;
      tickLabel.position.set(left + (14 * uiScale), y);
      this.#container.addChild(tickLabel);
      this.#labels.push(tickLabel);
    }

    // Horizon & Foreground lines
    this.#drawDashedLine(g, left, horizonPx, right, horizonPx, GUIDE_COLOR_HORIZON, 0.95, 3 * uiScale, 18 * uiScale, 10 * uiScale);
    this.#drawDashedLine(g, left, foregroundPx, right, foregroundPx, GUIDE_COLOR_FOREGROUND, 0.95, 3 * uiScale, 18 * uiScale, 10 * uiScale);

    const horizonText = game.i18n.localize("PROSCENIUM.Canvas.HorizonLabel");
    const foregroundText = game.i18n.localize("PROSCENIUM.Canvas.ForegroundLabel");

    this.#horizonHandle.scale.set(uiScale);
    this.#horizonHandle.position.set(centerX, horizonPx);
    this.#horizonHandle._label.text = `${horizonText} — ${config.minScale.toFixed(2)}x`;

    this.#foregroundHandle.scale.set(uiScale);
    this.#foregroundHandle.position.set(centerX, foregroundPx);
    this.#foregroundHandle._label.text = `${foregroundText} — ${config.maxScale.toFixed(2)}x`;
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

export const depthGuides = new DepthGuidesOverlay();
