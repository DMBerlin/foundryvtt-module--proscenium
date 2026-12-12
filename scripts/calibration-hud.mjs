import { CURVE_TYPES, PLANE_Y_BOUNDS, SCALE_BOUNDS, STAND_IN_SHAPES } from "./constants.mjs";

/** Minimum gap in CSS pixels kept between the HUD and every viewport edge. */
export const HUD_VIEWPORT_MARGIN = 8;

/** Pointer travel in CSS pixels before a header press becomes a drag. */
export const HUD_DRAG_THRESHOLD_PX = 4;

/** Longest gap in milliseconds between two clean header clicks that still counts as a double-click. */
export const HUD_DBLCLICK_WINDOW_MS = 600;

/** Fallback top offset of the default placement (CSS `top: 4.5rem` at a 16px root font size). */
export const HUD_DEFAULT_TOP_PX = 72;

/** Ordered keyboard dock stops; index 0 is the CSS default placement. */
export const HUD_DOCK_STOPS = Object.freeze(["top-center", "bottom-right", "bottom-left", "top-left"]);

/** Header descendants that keep their own pointer behavior and never start a drag or reset. */
const INTERACTIVE_SELECTOR = "button, input, select, textarea, a, summary";

/**
 * Clamp a HUD rectangle into the viewport, keeping `margin` pixels free on every side.
 * Upper bounds are floored and coordinates rounded first, so fractional sizes never round past the viewport.
 * A HUD larger than the viewport is pinned to the top-left margin.
 * @param {{left: number, top: number, width: number, height: number,
 *   viewportWidth: number, viewportHeight: number, margin?: number}} rect
 * @returns {{left: number, top: number}} Integer pixel coordinates
 */
export function clampHudPosition({
  left,
  top,
  width,
  height,
  viewportWidth,
  viewportHeight,
  margin = HUD_VIEWPORT_MARGIN
}) {
  const maxLeft = Math.floor(Math.max(margin, viewportWidth - width - margin));
  const maxTop = Math.floor(Math.max(margin, viewportHeight - height - margin));
  const roundedLeft = Math.round(left);
  const roundedTop = Math.round(top);
  return {
    left: Math.min(Math.max(roundedLeft, margin), maxLeft),
    top: Math.min(Math.max(roundedTop, margin), maxTop)
  };
}

/**
 * Clamped position of a named dock stop.
 * @param {string} stop  One of {@link HUD_DOCK_STOPS}
 * @param {{width: number, height: number, viewportWidth: number, viewportHeight: number,
 *   margin?: number, defaultTop?: number}} layout
 * @returns {{left: number, top: number}}
 */
export function getDockStopPosition(stop, {
  width,
  height,
  viewportWidth,
  viewportHeight,
  margin = HUD_VIEWPORT_MARGIN,
  defaultTop = HUD_DEFAULT_TOP_PX
}) {
  const right = viewportWidth - width - margin;
  const bottom = viewportHeight - height - margin;
  const raw = {
    "top-center": { left: (viewportWidth - width) / 2, top: defaultTop },
    "bottom-right": { left: right, top: bottom },
    "bottom-left": { left: margin, top: bottom },
    "top-left": { left: margin, top: margin }
  }[stop] ?? { left: margin, top: margin };
  return clampHudPosition({ ...raw, width, height, viewportWidth, viewportHeight, margin });
}

/**
 * Pick the next dock stop after `dockIndex` whose clamped position differs from the HUD's current one,
 * so a press never looks like a no-op when stops coincide on small viewports.
 * @param {{dockIndex: number, current: {left: number, top: number}, width: number, height: number,
 *   viewportWidth: number, viewportHeight: number, margin?: number, defaultTop?: number}} options
 * @returns {{dockIndex: number, stop: string, position: {left: number, top: number},
 *   userPosition: {left: number, top: number}|null}|null} Null when every stop matches the current position
 */
export function resolveNextDockStop({ dockIndex, current, ...layout }) {
  const count = HUD_DOCK_STOPS.length;
  const start = Number.isInteger(dockIndex) ? ((dockIndex % count) + count) % count : 0;
  const currentLeft = Math.round(current.left);
  const currentTop = Math.round(current.top);
  for ( let step = 1; step <= count; step++ ) {
    const index = (start + step) % count;
    const stop = HUD_DOCK_STOPS[index];
    const position = getDockStopPosition(stop, layout);
    if ( (position.left === currentLeft) && (position.top === currentTop) ) continue;
    return { dockIndex: index, stop, position, userPosition: index === 0 ? null : position };
  }
  return null;
}

/**
 * Fresh page-session placement: CSS default and the dock cycle at its first stop.
 * @returns {{userPosition: null, dockIndex: number}}
 */
export function createHudPlacement() {
  return { userPosition: null, dockIndex: 0 };
}

/**
 * Fresh clean-click tracker for the header double-click reset.
 * @returns {{cleanClicks: number, lastClickAt: number}}
 */
export function createCleanClickState() {
  return { cleanClicks: 0, lastClickAt: 0 };
}

/**
 * Record how a header press ended. Only a `pointerup` that never crossed the drag threshold, while moving or
 * at release, counts as a clean click; every other ending (cancel, lost capture, blur, released mouse button,
 * teardown) or any drag clears the streak.
 * @param {{cleanClicks: number, lastClickAt: number}} state
 * @param {{reason: string, moved?: boolean, startX?: number, startY?: number, clientX?: number, clientY?: number,
 *   now: number, threshold?: number, windowMs?: number}} press
 * @returns {{cleanClicks: number, lastClickAt: number}}
 */
export function recordHeaderPressEnd(state, {
  reason,
  moved = false,
  startX = 0,
  startY = 0,
  clientX = startX,
  clientY = startY,
  now,
  threshold = HUD_DRAG_THRESHOLD_PX,
  windowMs = HUD_DBLCLICK_WINDOW_MS
}) {
  if ( reason !== "pointerup" ) return createCleanClickState();
  const displacement = Math.hypot(clientX - startX, clientY - startY);
  if ( moved || !(displacement < threshold) ) return createCleanClickState();
  const expired = (state.cleanClicks < 1) || ((now - state.lastClickAt) > windowMs);
  return { cleanClicks: expired ? 1 : state.cleanClicks + 1, lastClickAt: now };
}

/**
 * Whether a header `dblclick` follows two clean clicks inside the double-click window.
 * @param {{cleanClicks: number, lastClickAt: number}} state
 * @param {number} now
 * @param {number} [windowMs]
 */
export function isCleanDoubleClick(state, now, windowMs = HUD_DBLCLICK_WINDOW_MS) {
  return (state.cleanClicks >= 2) && ((now - state.lastClickAt) <= windowMs);
}

/** Layout viewport size shared by HUD sizing and clamping. */
function getViewportSize() {
  return {
    viewportWidth: document.documentElement?.clientWidth || window.innerWidth,
    viewportHeight: document.documentElement?.clientHeight || window.innerHeight
  };
}

/** Pixel offset of the CSS default `top: 4.5rem`. */
function getDefaultTop() {
  const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(rootSize) && (rootSize > 0) ? Math.round(4.5 * rootSize) : HUD_DEFAULT_TOP_PX;
}

/** Placement chosen by the user, kept for this page load across calibration sessions. */
const hudPlacement = createHudPlacement();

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

  /** @type {HTMLElement|null} Drag handle */
  #header = null;

  /** @type {HTMLElement|null} Collapsible, scrollable body */
  #body = null;

  /** @type {{pointerId: number, startX: number, startY: number, offsetX: number, offsetY: number,
   *   moved: boolean, captured: boolean}|null} Header press being tracked */
  #drag = null;

  /** @type {{cleanClicks: number, lastClickAt: number}} */
  #clicks = createCleanClickState();

  /** @type {ResizeObserver|null} */
  #resizeObserver = null;

  /**
   * @param {{
   *   onField: (field: string, value: number) => void,
   *   onNudge: (field: string, delta: number) => void,
   *   onToggleGrid?: () => void,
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
    const growthMax = 20;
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
      <div class="proscenium-calibration-hud__header" data-tooltip="${loc("PROSCENIUM.Canvas.DragHudHint")}">
        <span class="proscenium-calibration-hud__title">
          <i class="fa-solid fa-layer-group" inert></i>
          <span class="proscenium-calibration-hud__title-text">${loc("PROSCENIUM.Canvas.CalibrationTitle")}</span>
        </span>
        <span class="proscenium-calibration-hud__header-controls">
          <i class="fa-solid fa-grip-vertical proscenium-calibration-hud__grip" inert></i>
          <button type="button" data-action="cycle-dock" aria-label="${loc("PROSCENIUM.Canvas.MoveHud")}"
                  data-tooltip="${loc("PROSCENIUM.Canvas.MoveHud")}">
            <i class="fa-solid fa-up-down-left-right" inert></i>
          </button>
          <button type="button" data-action="toggle-collapse" aria-expanded="true" aria-controls="proscenium-hud-body"
                  aria-label="${loc("PROSCENIUM.Canvas.CollapseHud")}" data-tooltip="${loc("PROSCENIUM.Canvas.CollapseHud")}">
            <i class="fa-solid fa-chevron-up" data-collapse-icon inert></i>
          </button>
        </span>
      </div>
      <div class="proscenium-calibration-hud__body" id="proscenium-hud-body">
      <p class="proscenium-calibration-hud__hint">${loc("PROSCENIUM.Canvas.CalibrationHint")}</p>
      <p class="proscenium-calibration-hud__warning" data-warning role="status" hidden>${loc("PROSCENIUM.Canvas.CoincidentWarning")}</p>

      <div class="proscenium-calibration-hud__tools">
        <button type="button" class="proscenium-calibration-hud__toggle proscenium-calibration-hud__toggle--active"
                data-action="toggle-grid" aria-pressed="true">
          <i class="fa-solid fa-border-all" inert></i>
          <span>${loc("PROSCENIUM.Canvas.HoloGridToggle")}</span>
        </button>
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
        <summary>${loc("PROSCENIUM.Canvas.NumericToggle")}</summary>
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
      </div>
    `;

    // Prevent clicks inside the HUD from reaching the canvas
    hud.addEventListener("pointerdown", event => event.stopPropagation());
    hud.addEventListener("input", this.#onInput);
    hud.addEventListener("change", this.#onChange);
    hud.addEventListener("click", this.#onClick);
    // These controls sit outside a form, so the core would treat Space and Enter on them as game keybindings
    // (Space pauses the game); marking them as focused controls lets the browser activate them instead
    for ( const control of hud.querySelectorAll("button, summary") ) control.dataset.keyboardFocus = "true";

    this.#header = hud.querySelector(".proscenium-calibration-hud__header");
    this.#body = hud.querySelector("#proscenium-hud-body");
    this.#clicks = createCleanClickState();
    this.#header.addEventListener("pointerdown", this.#onHeaderPointerDown);
    this.#header.addEventListener("dblclick", this.#onHeaderDoubleClick);

    document.body.appendChild(hud);
    this.#element = hud;
    this.#ensureInViewport();

    window.addEventListener("resize", this.#ensureInViewport);
    if ( typeof ResizeObserver === "function" ) {
      this.#resizeObserver = new ResizeObserver(() => this.#ensureInViewport());
      this.#resizeObserver.observe(hud);
    } else {
      hud.querySelector("details")?.addEventListener("toggle", this.#ensureInViewport);
    }

    // Move keyboard focus into the dialog so its controls are reachable without a pointer
    const active = returnFocus ?? document.activeElement;
    this.#returnFocus = (active instanceof HTMLElement) && (active !== document.body) ? active : null;
    const initialControl = hud.querySelector(
      "#proscenium-hud-body button, #proscenium-hud-body summary, #proscenium-hud-body input, #proscenium-hud-body select"
    );
    initialControl?.focus({ preventScroll: true });
    initialControl?.scrollIntoView?.({ block: "nearest" });
  }

  /**
   * Reflect session state into the HUD without clobbering the field the user is typing in.
   * @param {{draft: object, planesAveraged: boolean, gridVisible?: boolean, extraEnabled: boolean, extraShape: string}} state
   */
  sync({ draft, planesAveraged, gridVisible = true, extraEnabled, extraShape }) {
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

    const gridBtn = hud.querySelector('button[data-action="toggle-grid"]');
    if ( gridBtn ) {
      gridBtn.setAttribute("aria-pressed", String(gridVisible));
      gridBtn.classList.toggle("proscenium-calibration-hud__toggle--active", Boolean(gridVisible));
    }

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
    // Without a ResizeObserver, re-check placement after state that can change the HUD height
    if ( !this.#resizeObserver ) this.#ensureInViewport();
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
    this.#endDrag({ reason: "destroy" });
    window.removeEventListener("resize", this.#ensureInViewport);
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    const hadFocus = this.contains(document.activeElement);
    this.#element?.remove();
    this.#element = null;
    this.#header = null;
    this.#body = null;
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
    if ( action === "toggle-grid" ) this.#callbacks.onToggleGrid?.();
    else if ( action === "toggle-extra" ) this.#callbacks.onToggleExtra();
    else if ( action === "center-standins" ) this.#callbacks.onResetStandIns();
    else if ( action === "cancel" ) this.#callbacks.onCancel();
    else if ( action === "confirm" ) this.#callbacks.onConfirm();
    else if ( action === "cycle-dock" ) this.#cycleDock();
    else if ( action === "toggle-collapse" ) this.#toggleCollapse();
  };

  /**
   * Place the HUD at explicit integer viewport coordinates.
   * @param {{left: number, top: number}} position
   */
  #applyPosition({ left, top }) {
    const hud = this.#element;
    if ( !hud ) return;
    hud.classList.add("proscenium-calibration-hud--positioned");
    hud.style.left = `${left}px`;
    hud.style.top = `${top}px`;
  }

  /**
   * Bound the HUD size to the viewport and keep it fully visible. The user's chosen position is clamped for
   * display only and kept intact, so it comes back once there is room again; the CSS default placement is
   * re-evaluated fresh every time and overridden only while it would overflow.
   */
  #ensureInViewport = () => {
    const hud = this.#element;
    if ( !hud?.isConnected ) return;
    const { viewportWidth, viewportHeight } = getViewportSize();
    hud.style.maxWidth = `${Math.max(0, viewportWidth - (2 * HUD_VIEWPORT_MARGIN))}px`;
    hud.style.maxHeight = `${Math.max(0, viewportHeight - (2 * HUD_VIEWPORT_MARGIN))}px`;

    const { userPosition } = hudPlacement;
    if ( userPosition ) {
      const rect = hud.getBoundingClientRect();
      this.#applyPosition(clampHudPosition({
        left: userPosition.left, top: userPosition.top, width: rect.width, height: rect.height,
        viewportWidth, viewportHeight
      }));
      return;
    }

    hud.classList.remove("proscenium-calibration-hud--positioned");
    hud.style.left = "";
    hud.style.top = "";
    const rect = hud.getBoundingClientRect();
    const margin = HUD_VIEWPORT_MARGIN;
    const overflows = (rect.left < margin) || (rect.top < margin)
      || (rect.right > viewportWidth - margin) || (rect.bottom > viewportHeight - margin);
    if ( overflows ) {
      this.#applyPosition(clampHudPosition({
        left: rect.left, top: rect.top, width: rect.width, height: rect.height, viewportWidth, viewportHeight
      }));
    }
  };

  /** Advance to the next dock stop that actually moves the HUD. */
  #cycleDock() {
    const hud = this.#element;
    if ( !hud ) return;
    const rect = hud.getBoundingClientRect();
    const next = resolveNextDockStop({
      dockIndex: hudPlacement.dockIndex,
      current: { left: rect.left, top: rect.top },
      width: rect.width,
      height: rect.height,
      ...getViewportSize(),
      defaultTop: getDefaultTop()
    });
    if ( !next ) return;
    hudPlacement.dockIndex = next.dockIndex;
    hudPlacement.userPosition = next.userPosition;
    this.#ensureInViewport();
  }

  /** Collapse the HUD to its header bar, or restore its body. */
  #toggleCollapse() {
    const hud = this.#element;
    const body = this.#body;
    if ( !hud || !body ) return;
    const collapsed = !body.hidden;
    const button = hud.querySelector('button[data-action="toggle-collapse"]');
    if ( collapsed ) button?.focus({ preventScroll: true });
    body.hidden = collapsed;
    hud.classList.toggle("proscenium-calibration-hud--collapsed", collapsed);
    const label = game.i18n.localize(collapsed ? "PROSCENIUM.Canvas.ExpandHud" : "PROSCENIUM.Canvas.CollapseHud");
    button?.setAttribute("aria-expanded", String(!collapsed));
    button?.setAttribute("aria-label", label);
    if ( button ) button.dataset.tooltip = label;
    const icon = hud.querySelector("[data-collapse-icon]");
    if ( icon ) icon.className = collapsed ? "fa-solid fa-chevron-down" : "fa-solid fa-chevron-up";
    this.#ensureInViewport();
  }

  /** @param {PointerEvent} event */
  #onHeaderPointerDown = event => {
    const header = this.#header;
    const hud = this.#element;
    if ( !header || !hud || this.#drag ) return;
    if ( !event.isPrimary || (event.button !== 0) ) return;
    if ( event.target?.closest?.(INTERACTIVE_SELECTOR) ) return;
    event.preventDefault();
    event.stopPropagation();

    const rect = hud.getBoundingClientRect();
    let captured = false;
    if ( typeof header.setPointerCapture === "function" ) {
      try {
        header.setPointerCapture(event.pointerId);
        captured = true;
      } catch {
        captured = false;
      }
    }
    this.#drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      moved: false,
      captured
    };
    window.addEventListener("pointermove", this.#onPointerMove, true);
    window.addEventListener("pointerup", this.#onPointerUp, true);
    window.addEventListener("pointercancel", this.#onPointerCancel, true);
    window.addEventListener("blur", this.#onWindowBlur);
    header.addEventListener("lostpointercapture", this.#onLostPointerCapture);
  };

  /**
   * Apply pointer coordinates to the HUD when a drag has already started or crosses the drag threshold.
   * @param {object} drag
   * @param {PointerEvent} event
   */
  #applyDragPosition(drag, event) {
    const hud = this.#element;
    if ( !hud ) return;
    if ( !drag.moved ) {
      if ( Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < HUD_DRAG_THRESHOLD_PX ) return;
      drag.moved = true;
      hud.classList.add("proscenium-calibration-hud--dragging");
    }
    const rect = hud.getBoundingClientRect();
    const position = clampHudPosition({
      left: event.clientX - drag.offsetX,
      top: event.clientY - drag.offsetY,
      width: rect.width,
      height: rect.height,
      ...getViewportSize()
    });
    hudPlacement.userPosition = position;
    hudPlacement.dockIndex = 0;
    this.#applyPosition(position);
  }

  /** @param {PointerEvent} event */
  #onPointerMove = event => {
    const drag = this.#drag;
    const hud = this.#element;
    if ( !drag || !hud || (event.pointerId !== drag.pointerId) ) return;
    // The button can be released where no pointerup reaches the page (for example outside the window)
    if ( (event.pointerType === "mouse") && ((event.buttons & 1) === 0) ) {
      this.#endDrag({ reason: "released" });
      return;
    }
    this.#applyDragPosition(drag, event);
  };

  /** @param {PointerEvent} event */
  #onPointerUp = event => {
    const drag = this.#drag;
    if ( !drag || (event.pointerId !== drag.pointerId) ) return;
    this.#applyDragPosition(drag, event);
    this.#endDrag({ reason: "pointerup", event });
  };

  /** @param {PointerEvent} event */
  #onPointerCancel = event => {
    if ( event.pointerId !== this.#drag?.pointerId ) return;
    this.#endDrag({ reason: "pointercancel" });
  };

  /** @param {PointerEvent} event */
  #onLostPointerCapture = event => {
    if ( event.pointerId !== this.#drag?.pointerId ) return;
    this.#endDrag({ reason: "lostpointercapture" });
  };

  #onWindowBlur = () => this.#endDrag({ reason: "blur" });

  /**
   * Stop tracking the header press. Safe to call repeatedly and from teardown.
   * @param {{reason: string, event?: PointerEvent}} options
   */
  #endDrag({ reason, event }) {
    const drag = this.#drag;
    if ( !drag ) return;
    this.#drag = null;
    const header = this.#header;
    this.#element?.classList.remove("proscenium-calibration-hud--dragging");
    window.removeEventListener("pointermove", this.#onPointerMove, true);
    window.removeEventListener("pointerup", this.#onPointerUp, true);
    window.removeEventListener("pointercancel", this.#onPointerCancel, true);
    window.removeEventListener("blur", this.#onWindowBlur);
    header?.removeEventListener("lostpointercapture", this.#onLostPointerCapture);

    this.#clicks = recordHeaderPressEnd(this.#clicks, {
      reason,
      moved: drag.moved,
      startX: drag.startX,
      startY: drag.startY,
      clientX: event?.clientX ?? drag.startX,
      clientY: event?.clientY ?? drag.startY,
      now: performance.now()
    });

    if ( drag.captured && header?.isConnected && header.hasPointerCapture?.(drag.pointerId) ) {
      try {
        header.releasePointerCapture(drag.pointerId);
      } catch {
        // Capture may already have been released by the browser
      }
    }
  }

  /** @param {MouseEvent} event */
  #onHeaderDoubleClick = event => {
    if ( event.target?.closest?.(INTERACTIVE_SELECTOR) ) return;
    if ( !isCleanDoubleClick(this.#clicks, performance.now()) ) return;
    this.#clicks = createCleanClickState();
    hudPlacement.userPosition = null;
    hudPlacement.dockIndex = 0;
    this.#ensureInViewport();
  };
}
