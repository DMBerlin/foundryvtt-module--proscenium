import { CURVE_TYPES, PLANE_Y_BOUNDS, SCALE_BOUNDS, STAND_IN_SHAPES } from "./constants.mjs";

/**
 * Floating DOM HUD for the canvas calibration session.
 * Owns only markup, focus-safe input syncing, and event delegation; all state lives in the session,
 * which receives user intent through the callbacks passed to the constructor.
 */
export class CalibrationHud {
  /** @type {HTMLElement|null} */
  #element = null;

  /** @type {Record<string, Function>} */
  #callbacks;

  /** @type {HTMLElement|null} Element that had focus before the HUD opened, restored when it closes */
  #returnFocus = null;

  /**
   * @param {{
   *   onField: (field: string, value: number) => void,
   *   onNudge: (field: string, delta: number) => void,
   *   onToggleExtra: () => void,
   *   onExtraShape: (shape: string) => void,
   *   onResetStandIns: () => void,
   *   onCancel: () => void,
   *   onConfirm: () => void
   * }} callbacks
   */
  constructor(callbacks) {
    this.#callbacks = callbacks;
  }

  /** @returns {HTMLElement|null} */
  get element() {
    return this.#element;
  }

  /**
   * Whether a DOM node lives inside the HUD.
   * @param {Node|null} node
   */
  contains(node) {
    return Boolean(node && this.#element?.contains(node));
  }

  /**
   * Build the HUD and attach it to the document body.
   * @param {{draft: object, isSheetMode: boolean, returnFocus?: HTMLElement|null}} options
   *   `returnFocus` is the launcher to focus on close; defaults to the element focused when the HUD opens
   */
  render({ draft, isSheetMode, returnFocus = null }) {
    this.destroy({ restoreFocus: false });
    const esc = value => foundry.utils.escapeHTML(String(value));
    const loc = key => esc(game.i18n.localize(key));
    const fmt = (key, data) => esc(game.i18n.format(key, data));
    const displayGrowth = draft.curve === CURVE_TYPES.LINEAR ? 0 : draft.depthStrength;
    const growthMax = Math.max(6, Math.ceil(displayGrowth));
    const farLabel = game.i18n.localize("PROSCENIUM.Canvas.FarLabel");
    const nearLabel = game.i18n.localize("PROSCENIUM.Canvas.NearLabel");

    const stepper = (field, label) => `
      <div class="proscenium-calibration-hud__field">
        <label for="proscenium-hud-${field}">${esc(label)}</label>
        <div class="proscenium-calibration-hud__stepper">
          <button type="button" data-nudge="${field}" data-delta="-0.05"
                  aria-label="${fmt("PROSCENIUM.Canvas.DecreaseScale", { label })}">−</button>
          <input type="number" id="proscenium-hud-${field}" data-field="${field}" min="${SCALE_BOUNDS.MIN}"
                 max="${SCALE_BOUNDS.MAX}" step="any" value="${esc(draft[field])}" />
          <button type="button" data-nudge="${field}" data-delta="0.05"
                  aria-label="${fmt("PROSCENIUM.Canvas.IncreaseScale", { label })}">+</button>
        </div>
      </div>`;

    const planeInput = (field, labelKey) => `
      <div class="proscenium-calibration-hud__field">
        <label for="proscenium-hud-${field}">${loc(labelKey)}</label>
        <input type="number" id="proscenium-hud-${field}" data-field="${field}" min="${PLANE_Y_BOUNDS.MIN}"
               max="${PLANE_Y_BOUNDS.MAX}" step="any" value="${esc(draft[field])}" />
      </div>`;

    const hud = document.createElement("aside");
    hud.className = "proscenium-calibration-hud";
    hud.setAttribute("role", "dialog");
    hud.setAttribute("aria-label", game.i18n.localize("PROSCENIUM.Canvas.CalibrationTitle"));
    hud.innerHTML = `
      <div class="proscenium-calibration-hud__header">
        <span class="proscenium-calibration-hud__title">
          <i class="fa-solid fa-layer-group" inert></i>
          ${loc("PROSCENIUM.Canvas.CalibrationTitle")}
        </span>
      </div>
      <p class="proscenium-calibration-hud__hint">${loc("PROSCENIUM.Canvas.CalibrationHint")}</p>
      <p class="proscenium-calibration-hud__warning" data-warning role="status" hidden>${loc("PROSCENIUM.Canvas.CoincidentWarning")}</p>

      <div class="proscenium-calibration-hud__grid">
        ${stepper("minScale", farLabel)}
        ${stepper("maxScale", nearLabel)}
        <div class="proscenium-calibration-hud__field proscenium-calibration-hud__field--full">
          <label for="proscenium-hud-growth">
            <span>${loc("PROSCENIUM.SceneConfig.Growth.Label")}</span>
            <span class="proscenium-calibration-hud__range-val" data-growth-val>${esc(displayGrowth.toFixed(1))}</span>
          </label>
          <div class="proscenium-calibration-hud__range-row">
            <input type="range" id="proscenium-hud-growth" data-field="depthStrength" min="0" max="${growthMax}"
                   step="0.1" value="${esc(displayGrowth)}" />
          </div>
        </div>
      </div>

      <div class="proscenium-calibration-hud__extra">
        <button type="button" data-action="toggle-extra" aria-expanded="false" aria-controls="proscenium-hud-extra-shape">
          <i class="fa-solid fa-user-plus" data-extra-icon inert></i>
          <span data-extra-btn-label>${loc("PROSCENIUM.Canvas.ExtraTokenAdd")}</span>
        </button>
        <select id="proscenium-hud-extra-shape" data-extra-shape aria-label="${loc("PROSCENIUM.Canvas.ExtraTokenShapeAria")}" hidden>
          <option value="${STAND_IN_SHAPES.CIRCLE}">${loc("PROSCENIUM.Canvas.ExtraShapes.Circle")}</option>
          <option value="${STAND_IN_SHAPES.SQUARE}">${loc("PROSCENIUM.Canvas.ExtraShapes.Square")}</option>
          <option value="${STAND_IN_SHAPES.RECTANGLE}" selected>${loc("PROSCENIUM.Canvas.ExtraShapes.Rectangle")}</option>
        </select>
      </div>

      <details class="proscenium-calibration-hud__exact">
        <summary>${loc("PROSCENIUM.Canvas.ExactYToggle")}</summary>
        <div class="proscenium-calibration-hud__grid">
          ${planeInput("horizonY", "PROSCENIUM.SceneConfig.PlanesY.Far")}
          ${planeInput("foregroundY", "PROSCENIUM.SceneConfig.PlanesY.Near")}
        </div>
      </details>

      <div class="proscenium-calibration-hud__actions">
        <button type="button" data-action="center-standins" data-tooltip="${loc("PROSCENIUM.Canvas.ResetStandIns")}"
                aria-label="${loc("PROSCENIUM.Canvas.ResetStandIns")}">
          <i class="fa-solid fa-crosshairs" inert></i>
        </button>
        <button type="button" data-action="cancel">${loc("PROSCENIUM.Canvas.Cancel")}</button>
        <button type="button" class="primary" data-action="confirm">
          <i class="fa-solid fa-check" inert></i>
          <span>${loc(isSheetMode ? "PROSCENIUM.Canvas.ApplyToSheet" : "PROSCENIUM.Canvas.SaveDirect")}</span>
        </button>
      </div>
      ${isSheetMode ? "" : `<p class="proscenium-calibration-hud__note">${loc("PROSCENIUM.Canvas.SaveUpdatesTokensHint")}</p>`}
    `;

    // Prevent clicks inside the HUD from reaching the canvas
    hud.addEventListener("pointerdown", event => event.stopPropagation());
    hud.addEventListener("input", this.#onInput);
    hud.addEventListener("change", this.#onChange);
    hud.addEventListener("click", this.#onClick);
    // These controls sit outside a form, so the core would treat Space and Enter on them as game keybindings
    // (Space pauses the game); marking them as focused controls lets the browser activate them instead
    for ( const control of hud.querySelectorAll("button, summary") ) control.dataset.keyboardFocus = "true";
    document.body.appendChild(hud);
    this.#element = hud;

    // Move keyboard focus into the dialog so its controls are reachable without a pointer
    const active = returnFocus ?? document.activeElement;
    this.#returnFocus = (active instanceof HTMLElement) && (active !== document.body) ? active : null;
    hud.querySelector("input, select, button")?.focus({ preventScroll: true });
  }

  /**
   * Reflect session state into the HUD without clobbering the field the user is typing in.
   * @param {{draft: object, planesAveraged: boolean, extraEnabled: boolean, extraShape: string}} state
   */
  sync({ draft, planesAveraged, extraEnabled, extraShape }) {
    const hud = this.#element;
    if ( !hud || !draft ) return;
    const setVal = (field, value) => {
      const el = hud.querySelector(`[data-field="${field}"]`);
      if ( el && document.activeElement !== el ) el.value = String(value);
    };
    const displayGrowth = draft.curve === CURVE_TYPES.LINEAR ? 0 : draft.depthStrength;
    setVal("minScale", draft.minScale);
    setVal("maxScale", draft.maxScale);
    setVal("depthStrength", displayGrowth);
    setVal("horizonY", draft.horizonY);
    setVal("foregroundY", draft.foregroundY);

    const growthReadout = hud.querySelector("[data-growth-val]");
    if ( growthReadout ) growthReadout.textContent = displayGrowth.toFixed(1);

    const warning = hud.querySelector("[data-warning]");
    if ( warning ) warning.hidden = !planesAveraged;

    const extraBtn = hud.querySelector('button[data-action="toggle-extra"]');
    const extraLabel = hud.querySelector("[data-extra-btn-label]");
    const extraIcon = hud.querySelector("[data-extra-icon]");
    const extraSelect = hud.querySelector("select[data-extra-shape]");
    extraBtn?.setAttribute("aria-expanded", String(extraEnabled));
    if ( extraLabel ) {
      extraLabel.textContent = game.i18n.localize(
        extraEnabled ? "PROSCENIUM.Canvas.ExtraTokenRemove" : "PROSCENIUM.Canvas.ExtraTokenAdd"
      );
    }
    if ( extraIcon ) extraIcon.className = extraEnabled ? "fa-solid fa-user-minus" : "fa-solid fa-user-plus";
    if ( extraSelect ) {
      extraSelect.hidden = !extraEnabled;
      extraSelect.value = extraShape;
    }
  }

  /**
   * Toggle the busy state of the confirm button while a save is in flight.
   * @param {boolean} saving
   */
  setSaving(saving) {
    const btn = this.#element?.querySelector('[data-action="confirm"]');
    if ( btn ) btn.disabled = saving;
  }

  /**
   * Remove the HUD from the DOM.
   * @param {{restoreFocus?: boolean}} [options]  Pass `restoreFocus: false` when the caller returns focus itself
   *   (for example after a minimized sheet has been maximized again)
   * @returns {HTMLElement|null} The element focus should return to, or null when the HUD did not hold focus
   */
  destroy({ restoreFocus = true } = {}) {
    const hadFocus = this.contains(document.activeElement);
    this.#element?.remove();
    this.#element = null;
    const target = hadFocus ? this.#returnFocus : null;
    this.#returnFocus = null;
    if ( restoreFocus && target?.isConnected ) target.focus({ preventScroll: true });
    return target;
  }

  #onInput = event => {
    const input = event.target;
    const field = input?.dataset?.field;
    if ( !field || input.value === "" ) return;
    const num = Number(input.value);
    if ( Number.isFinite(num) ) this.#callbacks.onField(field, num);
  };

  #onChange = event => {
    if ( !event.target?.matches?.("select[data-extra-shape]") ) return;
    const shape = event.target.value;
    if ( Object.values(STAND_IN_SHAPES).includes(shape) ) this.#callbacks.onExtraShape(shape);
  };

  #onClick = event => {
    const nudgeBtn = event.target.closest("button[data-nudge]");
    if ( nudgeBtn ) {
      this.#callbacks.onNudge(nudgeBtn.dataset.nudge, Number(nudgeBtn.dataset.delta));
      return;
    }
    const action = event.target.closest("button[data-action]")?.dataset.action;
    if ( action === "toggle-extra" ) this.#callbacks.onToggleExtra();
    else if ( action === "center-standins" ) this.#callbacks.onResetStandIns();
    else if ( action === "cancel" ) this.#callbacks.onCancel();
    else if ( action === "confirm" ) this.#callbacks.onConfirm();
  };
}
