import test from "node:test";
import assert from "node:assert/strict";

import {
  CalibrationHud, HUD_DBLCLICK_WINDOW_MS, HUD_DOCK_STOPS, HUD_DRAG_THRESHOLD_PX, HUD_VIEWPORT_MARGIN,
  clampHudPosition, createCleanClickState, createHudPlacement, getDockStopPosition, isCleanDoubleClick,
  recordHeaderPressEnd, resolveNextDockStop
} from "../scripts/calibration-hud.mjs";

const VIEWPORT = { viewportWidth: 1000, viewportHeight: 800 };
const HUD = { width: 400, height: 300 };

test("clampHudPosition keeps an in-bounds drag and rounds it to integer pixels", () => {
  assert.deepEqual(clampHudPosition({ left: 120.4, top: 99.6, ...HUD, ...VIEWPORT }), { left: 120, top: 100 });
  assert.deepEqual(clampHudPosition({ left: 300, top: 200, ...HUD, ...VIEWPORT }), { left: 300, top: 200 });
});

test("clampHudPosition respects the margin on all four edges", () => {
  const m = HUD_VIEWPORT_MARGIN;
  assert.deepEqual(clampHudPosition({ left: -50, top: 200, ...HUD, ...VIEWPORT }), { left: m, top: 200 });
  assert.deepEqual(clampHudPosition({ left: 200, top: -50, ...HUD, ...VIEWPORT }), { left: 200, top: m });
  assert.deepEqual(clampHudPosition({ left: 5000, top: 200, ...HUD, ...VIEWPORT }), { left: 1000 - 400 - m, top: 200 });
  assert.deepEqual(clampHudPosition({ left: 200, top: 5000, ...HUD, ...VIEWPORT }), { left: 200, top: 800 - 300 - m });
  assert.deepEqual(clampHudPosition({ left: 3, top: 3, ...HUD, ...VIEWPORT }), { left: m, top: m });
});

test("clampHudPosition floors fractional upper bounds instead of rounding past the viewport", () => {
  // maxLeft = 1000.4 - 911.8 - 8 = 80.6 → 80; maxTop = 600.9 - 300.3 - 8 = 292.6 → 292
  const pos = clampHudPosition({ left: 80.6, top: 292.6, width: 911.8, height: 300.3, viewportWidth: 1000.4, viewportHeight: 600.9 });
  assert.deepEqual(pos, { left: 80, top: 292 });
  assert.ok(pos.left + 911.8 + HUD_VIEWPORT_MARGIN <= 1000.4);
  assert.ok(pos.top + 300.3 + HUD_VIEWPORT_MARGIN <= 600.9);
  assert.ok(Number.isInteger(pos.left) && Number.isInteger(pos.top));
});

test("clampHudPosition pins a HUD larger than the viewport to the margin", () => {
  const big = { width: 2000, height: 2000 };
  assert.deepEqual(clampHudPosition({ left: 500, top: 500, ...big, ...VIEWPORT }), { left: 8, top: 8 });
  assert.deepEqual(clampHudPosition({ left: -500, top: -500, ...big, ...VIEWPORT }), { left: 8, top: 8 });
});

test("clampHudPosition honors a custom margin and zero or edge dimensions", () => {
  assert.deepEqual(clampHudPosition({ left: -10, top: 900, ...HUD, ...VIEWPORT, margin: 20 }), { left: 20, top: 480 });
  assert.deepEqual(clampHudPosition({ left: 0, top: 0, ...HUD, ...VIEWPORT, margin: 0 }), { left: 0, top: 0 });
  assert.deepEqual(clampHudPosition({ left: 2000, top: 2000, width: 0, height: 0, ...VIEWPORT }), { left: 992, top: 792 });
  assert.deepEqual(clampHudPosition({ left: 50, top: 50, width: 0, height: 0, viewportWidth: 0, viewportHeight: 0 }), { left: 8, top: 8 });
  // Exactly fitting HUD: the only valid position is the margin
  assert.deepEqual(clampHudPosition({ left: 99, top: 99, width: 984, height: 784, ...VIEWPORT }), { left: 8, top: 8 });
});

test("getDockStopPosition places each stop inside the margin", () => {
  const layout = { ...HUD, ...VIEWPORT, defaultTop: 72 };
  assert.deepEqual(getDockStopPosition("top-center", layout), { left: 300, top: 72 });
  assert.deepEqual(getDockStopPosition("bottom-right", layout), { left: 592, top: 492 });
  assert.deepEqual(getDockStopPosition("bottom-left", layout), { left: 8, top: 492 });
  assert.deepEqual(getDockStopPosition("top-left", layout), { left: 8, top: 8 });
});

test("resolveNextDockStop cycles top-center → bottom-right → bottom-left → top-left → top-center", () => {
  const layout = { ...HUD, ...VIEWPORT, defaultTop: 72 };
  let state = { dockIndex: 0, current: { left: 300, top: 72 } };
  const visited = [];
  for ( let i = 0; i < 4; i++ ) {
    const next = resolveNextDockStop({ ...state, ...layout });
    visited.push(next.stop);
    if ( next.dockIndex === 0 ) assert.equal(next.userPosition, null);
    else assert.deepEqual(next.userPosition, next.position);
    state = { dockIndex: next.dockIndex, current: next.position };
  }
  assert.deepEqual(visited, ["bottom-right", "bottom-left", "top-left", "top-center"]);
  assert.deepEqual(HUD_DOCK_STOPS, ["top-center", "bottom-right", "bottom-left", "top-left"]);
});

test("resolveNextDockStop skips stops that coincide with the current rectangle on small viewports", () => {
  // HUD as wide as the usable viewport and tall enough that top-center clamps onto the bottom stops
  const layout = { width: 304, height: 200, viewportWidth: 320, viewportHeight: 260, defaultTop: 72 };
  const topCenter = getDockStopPosition("top-center", layout);
  assert.deepEqual(topCenter, { left: 8, top: 52 });
  assert.deepEqual(getDockStopPosition("bottom-right", layout), topCenter);
  assert.deepEqual(getDockStopPosition("bottom-left", layout), topCenter);
  const first = resolveNextDockStop({ dockIndex: 0, current: topCenter, ...layout });
  assert.equal(first.stop, "top-left");
  assert.equal(first.dockIndex, 3);
  assert.deepEqual(first.position, { left: 8, top: 8 });
  const back = resolveNextDockStop({ dockIndex: first.dockIndex, current: first.position, ...layout });
  assert.equal(back.stop, "top-center");
  assert.equal(back.userPosition, null);

  // A HUD that fills the viewport has nowhere else to go
  const full = { width: 304, height: 244, viewportWidth: 320, viewportHeight: 260 };
  assert.equal(resolveNextDockStop({ dockIndex: 0, current: { left: 8, top: 8 }, ...full }), null);

  // bottom-left equals bottom-right here, so it is skipped
  const wide = { width: 304, height: 100, viewportWidth: 320, viewportHeight: 260, defaultTop: 72 };
  const fromBottomRight = resolveNextDockStop({
    dockIndex: 1, current: getDockStopPosition("bottom-right", wide), ...wide
  });
  assert.equal(fromBottomRight.stop, "top-left");
  assert.equal(fromBottomRight.dockIndex, 3);
});

test("resolveNextDockStop advances to bottom-right after a free drag resets the cycle", () => {
  const placement = createHudPlacement();
  placement.userPosition = { left: 123, top: 321 };
  placement.dockIndex = 0;
  const next = resolveNextDockStop({ dockIndex: placement.dockIndex, current: placement.userPosition, ...HUD, ...VIEWPORT });
  assert.equal(next.stop, "bottom-right");
  assert.equal(next.dockIndex, 1);
  assert.deepEqual(next.userPosition, { left: 592, top: 492 });
});

test("resolveNextDockStop wraps back to the current stop index when the user dragged away from it", () => {
  const layout = { width: 304, height: 244, viewportWidth: 320, viewportHeight: 300, defaultTop: 72 };
  // Every stop shares left = 8; tops are 48 (top-center), 48 (bottom-*), 8 (top-left)
  const next = resolveNextDockStop({ dockIndex: 3, current: { left: 8, top: 8 }, ...layout });
  assert.equal(next.dockIndex, 0);
  assert.equal(next.userPosition, null);
});

test("createHudPlacement resets both the user position and the dock cycle", () => {
  assert.deepEqual(createHudPlacement(), { userPosition: null, dockIndex: 0 });
  assert.notEqual(createHudPlacement(), createHudPlacement());
});

const press = (overrides = {}) => ({ reason: "pointerup", moved: false, startX: 10, startY: 10, clientX: 10, clientY: 10, ...overrides });

test("a clean click pair inside the window qualifies as a double-click", () => {
  let state = createCleanClickState();
  state = recordHeaderPressEnd(state, press({ now: 1000 }));
  assert.deepEqual(state, { cleanClicks: 1, lastClickAt: 1000 });
  assert.equal(isCleanDoubleClick(state, 1001), false);
  state = recordHeaderPressEnd(state, press({ now: 1000 + HUD_DBLCLICK_WINDOW_MS, clientX: 12, clientY: 11 }));
  assert.equal(state.cleanClicks, 2);
  assert.equal(isCleanDoubleClick(state, 1000 + HUD_DBLCLICK_WINDOW_MS), true);
  assert.equal(isCleanDoubleClick(state, 1000 + (2 * HUD_DBLCLICK_WINDOW_MS)), true);
  assert.equal(isCleanDoubleClick(state, 1001 + (2 * HUD_DBLCLICK_WINDOW_MS)), false);
});

test("a drag followed by a stationary click does not qualify", () => {
  let state = recordHeaderPressEnd(createCleanClickState(), press({ moved: true, clientX: 200, now: 1000 }));
  assert.deepEqual(state, createCleanClickState());
  state = recordHeaderPressEnd(state, press({ now: 1100 }));
  assert.equal(isCleanDoubleClick(state, 1150), false);
});

test("a release displaced by the drag threshold does not count as a clean click", () => {
  let state = recordHeaderPressEnd(createCleanClickState(), press({ now: 1000 }));
  state = recordHeaderPressEnd(state, press({ clientX: 10 + HUD_DRAG_THRESHOLD_PX, now: 1100 }));
  assert.deepEqual(state, createCleanClickState());
  assert.equal(isCleanDoubleClick(state, 1100), false);
  // Just under the threshold diagonally still counts
  const near = recordHeaderPressEnd(createCleanClickState(), press({ clientX: 12, clientY: 13, now: 1000 }));
  assert.equal(near.cleanClicks, 1);
});

for ( const reason of ["pointercancel", "lostpointercapture", "blur", "released", "destroy"] ) {
  test(`an interrupted press (${reason}) followed by a click does not qualify`, () => {
    let state = recordHeaderPressEnd(createCleanClickState(), press({ now: 1000 }));
    state = recordHeaderPressEnd(state, { reason, now: 1050 });
    assert.deepEqual(state, createCleanClickState());
    state = recordHeaderPressEnd(state, press({ now: 1100 }));
    assert.equal(isCleanDoubleClick(state, 1150), false);
  });
}

test("an expired click pair does not qualify", () => {
  let state = recordHeaderPressEnd(createCleanClickState(), press({ now: 1000 }));
  state = recordHeaderPressEnd(state, press({ now: 1001 + HUD_DBLCLICK_WINDOW_MS }));
  assert.equal(state.cleanClicks, 1);
  assert.equal(isCleanDoubleClick(state, 1001 + HUD_DBLCLICK_WINDOW_MS), false);
});

/**
 * Minimal DOM/window harness to exercise CalibrationHud's live event wiring, focus retention,
 * capture-phase fallback, release-point positioning, dock reset, and listener cleanup in Node.
 */
function withMockDom(fn) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    foundry: globalThis.foundry,
    game: globalThis.game,
    ResizeObserver: globalThis.ResizeObserver,
    getComputedStyle: globalThis.getComputedStyle
  };

  class MockClassList {
    #set = new Set();
    add(c) { this.#set.add(c); }
    remove(c) { this.#set.delete(c); }
    contains(c) { return this.#set.has(c); }
    toggle(c, force) {
      if ( force === undefined ) return this.#set.has(c) ? (this.#set.delete(c), false) : (this.#set.add(c), true);
      if ( force ) this.#set.add(c); else this.#set.delete(c);
      return Boolean(force);
    }
  }

  class MockElement {
    constructor(tag = "div") {
      this.tagName = tag.toUpperCase();
      this.className = "";
      this.classList = new MockClassList();
      this.dataset = {};
      this.style = { left: "", top: "", maxWidth: "", maxHeight: "" };
      this.attributes = new Map();
      this.hidden = false;
      this.isConnected = false;
      this.children = [];
      this.parent = null;
      this.listeners = new Map();
      this._rect = { left: 300, top: 72, width: 400, height: 300, right: 700, bottom: 372 };
      this._captureThrows = false;
      this._capturedIds = new Set();
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    appendChild(child) {
      child.parent = this;
      child.isConnected = true;
      for ( const d of child._allDescendants() ) d.isConnected = true;
      this.children.push(child);
      return child;
    }
    remove() {
      this.isConnected = false;
      for ( const d of this._allDescendants() ) d.isConnected = false;
      if ( this.parent ) this.parent.children = this.parent.children.filter(c => c !== this);
      this.parent = null;
    }
    _allDescendants() {
      const out = [];
      for ( const c of this.children ) { out.push(c, ...c._allDescendants()); }
      return out;
    }
    contains(node) {
      if ( !node ) return false;
      if ( node === this ) return true;
      return this.children.some(c => c.contains(node));
    }
    focus() {
      if ( this.hidden ) return;
      let p = this.parent;
      while ( p ) { if ( p.hidden ) return; p = p.parent; }
      globalThis.document.activeElement = this;
    }
    scrollIntoView() {}
    closest(selector) {
      const parts = selector.split(",").map(s => s.trim());
      let cur = this;
      while ( cur ) {
        if ( parts.some(p => cur.matches(p)) ) return cur;
        cur = cur.parent;
      }
      return null;
    }
    matches(sel) {
      if ( sel === "button" ) return this.tagName === "BUTTON";
      if ( sel === "input" ) return this.tagName === "INPUT";
      if ( sel === "select" ) return this.tagName === "SELECT";
      if ( sel === "summary" ) return this.tagName === "SUMMARY";
      if ( sel === "button[data-action]" ) return this.tagName === "BUTTON" && ("action" in this.dataset);
      if ( sel === "button[data-nudge]" ) return this.tagName === "BUTTON" && ("nudge" in this.dataset);
      return false;
    }
    addEventListener(type, listener, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if ( !this.listeners.has(key) ) this.listeners.set(key, new Set());
      this.listeners.get(key).add(listener);
    }
    removeEventListener(type, listener, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      this.listeners.get(key)?.delete(listener);
    }
    dispatch(type, event, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      for ( const listener of [...(this.listeners.get(key) ?? [])] ) listener(event);
    }
    setPointerCapture(id) {
      if ( this._captureThrows ) throw new Error("capture failed");
      this._capturedIds.add(id);
    }
    hasPointerCapture(id) { return this._capturedIds.has(id); }
    releasePointerCapture(id) { this._capturedIds.delete(id); }
    getBoundingClientRect() {
      const left = this.style.left ? Number.parseFloat(this.style.left) : this._rect.left;
      const top = this.style.top ? Number.parseFloat(this.style.top) : this._rect.top;
      const height = this._body?.hidden ? 40 : this._rect.height;
      return { left, top, width: this._rect.width, height, right: left + this._rect.width, bottom: top + height };
    }
    set innerHTML(_html) {
      // Populate the structured sub-elements CalibrationHud queries on render()
      const header = new MockElement("div");
      header.className = "proscenium-calibration-hud__header";
      const cycleBtn = new MockElement("button");
      cycleBtn.dataset.action = "cycle-dock";
      const collapseBtn = new MockElement("button");
      collapseBtn.dataset.action = "toggle-collapse";
      const collapseIcon = new MockElement("i");
      collapseIcon.dataset.collapseIcon = "";
      collapseBtn.appendChild(collapseIcon);
      header.appendChild(cycleBtn);
      header.appendChild(collapseBtn);

      const body = new MockElement("div");
      body.id = "proscenium-hud-body";
      const minusBtn = new MockElement("button");
      minusBtn.dataset.nudge = "minScale";
      minusBtn.dataset.delta = "-0.05";
      const scaleInput = new MockElement("input");
      scaleInput.dataset.field = "minScale";
      const details = new MockElement("details");
      details.className = "proscenium-calibration-hud__exact";
      body.appendChild(minusBtn);
      body.appendChild(scaleInput);
      body.appendChild(details);

      this._header = header;
      this._body = body;
      this._cycleBtn = cycleBtn;
      this._collapseBtn = collapseBtn;
      this._collapseIcon = collapseIcon;
      this._minusBtn = minusBtn;
      this._scaleInput = scaleInput;
      this._details = details;
      this.appendChild(header);
      this.appendChild(body);
    }
    querySelector(sel) {
      if ( sel === ".proscenium-calibration-hud__header" ) return this._header;
      if ( sel === "#proscenium-hud-body" ) return this._body;
      if ( sel === 'button[data-action="toggle-collapse"]' ) return this._collapseBtn;
      if ( sel === "[data-collapse-icon]" ) return this._collapseIcon;
      if ( sel === "details.proscenium-calibration-hud__exact" ) return this._details;
      if ( sel.startsWith("#proscenium-hud-body ") ) return this._minusBtn;
      return null;
    }
    querySelectorAll(sel) {
      if ( sel === "button, summary" ) return [this._cycleBtn, this._collapseBtn, this._minusBtn];
      return [];
    }
  }

  const windowListeners = new Map();
  const mockWindow = {
    innerWidth: 1000,
    innerHeight: 800,
    addEventListener(type, listener, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if ( !windowListeners.has(key) ) windowListeners.set(key, new Set());
      windowListeners.get(key).add(listener);
    },
    removeEventListener(type, listener, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      windowListeners.get(key)?.delete(listener);
    },
    dispatch(type, event, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      for ( const listener of [...(windowListeners.get(key) ?? [])] ) listener(event);
    },
    listenerCount() {
      let total = 0;
      for ( const set of windowListeners.values() ) total += set.size;
      return total;
    }
  };

  const bodyEl = new MockElement("body");
  bodyEl.isConnected = true;
  globalThis.HTMLElement = MockElement;
  globalThis.window = mockWindow;
  globalThis.document = {
    body: bodyEl,
    documentElement: { clientWidth: 1000, clientHeight: 800 },
    activeElement: bodyEl,
    createElement: tag => new MockElement(tag)
  };
  globalThis.foundry = { utils: { escapeHTML: s => String(s) } };
  globalThis.game = { i18n: { localize: k => k, format: k => k } };
  globalThis.ResizeObserver = undefined;
  globalThis.getComputedStyle = () => ({ fontSize: "16px" });

  const draft = { curve: "perspective", depthStrength: 2, minScale: 0.35, maxScale: 1.35, horizonY: 0.25, foregroundY: 0.9 };
  try {
    return fn({ MockElement, mockWindow, bodyEl, draft });
  } finally {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.HTMLElement = prev.HTMLElement;
    globalThis.foundry = prev.foundry;
    globalThis.game = prev.game;
    globalThis.ResizeObserver = prev.ResizeObserver;
    globalThis.getComputedStyle = prev.getComputedStyle;
  }
}

test("CalibrationHud keeps focus inside HUD when collapsing from a body field and restores launcher focus on destroy", () => {
  withMockDom(({ MockElement, mockWindow, bodyEl, draft }) => {
    const launcher = new MockElement("button");
    bodyEl.appendChild(launcher);
    launcher.focus();

    const hud = new CalibrationHud({});
    hud.render({ draft, isSheetMode: true, returnFocus: launcher });
    const el = hud.element;
    // Initial focus lands on the Far scale minus button, not the header buttons
    assert.equal(document.activeElement, el._minusBtn);

    // Focus a body input, then activate collapse without focusing the toggle button first
    el._scaleInput.focus();
    assert.equal(document.activeElement, el._scaleInput);
    el.dispatch("click", { target: el._collapseBtn });
    assert.equal(el._body.hidden, true);
    assert.equal(document.activeElement, el._collapseBtn);

    // Closing the HUD returns the launcher and cleans up all window listeners
    const target = hud.destroy({ restoreFocus: true });
    assert.equal(target, launcher);
    assert.equal(document.activeElement, launcher);
    assert.equal(mockWindow.listenerCount(), 0);
  });
});

test("CalibrationHud handles failed pointer capture via capture-phase release, applies release coordinates, resets dockIndex, and cleans up on destroy", () => {
  withMockDom(({ mockWindow, draft }) => {
    const hud = new CalibrationHud({});
    hud.render({ draft, isSheetMode: false });
    const el = hud.element;
    const header = el._header;

    // Dock once (bottom-right), then drag with failed pointer capture and release at a new coordinate
    el.dispatch("click", { target: el._cycleBtn });
    assert.equal(el.style.left, "592px");
    assert.equal(el.style.top, "492px");

    header._captureThrows = true;
    const baseEvent = { isPrimary: true, button: 0, pointerId: 7, pointerType: "mouse", buttons: 1, preventDefault() {}, stopPropagation() {} };
    header.dispatch("pointerdown", { ...baseEvent, target: header, clientX: 612, clientY: 512 });

    // Release directly on window in capture phase (simulating a child stopping bubble propagation) without a prior pointermove
    mockWindow.dispatch("pointerup", { ...baseEvent, clientX: 220, clientY: 120 }, true);
    assert.equal(el.style.left, "200px");
    assert.equal(el.style.top, "100px");
    assert.equal(el.classList.contains("proscenium-calibration-hud--dragging"), false);

    // Next cycle-dock advances to bottom-right because the drag reset dockIndex to 0
    el.dispatch("click", { target: el._cycleBtn });
    assert.equal(el.style.left, "592px");
    assert.equal(el.style.top, "492px");

    // Reopening preserves placement; destroying mid-drag leaves zero window listeners behind
    hud.destroy({ restoreFocus: false });
    assert.equal(mockWindow.listenerCount(), 0);

    hud.render({ draft, isSheetMode: false });
    assert.equal(hud.element.style.left, "592px");
    assert.equal(hud.element.style.top, "492px");

    // Reset via double-click cleans module placement state for subsequent tests
    const h2 = hud.element._header;
    h2.dispatch("pointerdown", { ...baseEvent, pointerId: 8, target: h2, clientX: 600, clientY: 500 });
    mockWindow.dispatch("pointerup", { ...baseEvent, pointerId: 8, clientX: 600, clientY: 500 }, true);
    h2.dispatch("pointerdown", { ...baseEvent, pointerId: 9, target: h2, clientX: 600, clientY: 500 });
    mockWindow.dispatch("pointerup", { ...baseEvent, pointerId: 9, clientX: 600, clientY: 500 }, true);
    h2.dispatch("dblclick", { target: h2 });
    assert.equal(hud.element.style.left, "");
    assert.equal(hud.element.style.top, "");

    // Failed-capture gesture moving past threshold in capture phase, then releasing at a different coordinate
    h2.dispatch("pointerdown", { ...baseEvent, pointerId: 10, target: h2, clientX: 320, clientY: 90 });
    mockWindow.dispatch("pointermove", { ...baseEvent, pointerId: 10, clientX: 360, clientY: 130 }, true);
    assert.equal(hud.element.classList.contains("proscenium-calibration-hud--dragging"), true);
    assert.equal(hud.element.style.left, "340px");
    assert.equal(hud.element.style.top, "112px");
    mockWindow.dispatch("pointerup", { ...baseEvent, pointerId: 10, clientX: 380, clientY: 150 }, true);
    assert.equal(hud.element.style.left, "360px");
    assert.equal(hud.element.style.top, "132px");
    assert.equal(hud.element.classList.contains("proscenium-calibration-hud--dragging"), false);

    // Capture-phase pointercancel ends an active drag and removes temporary window listeners
    h2._captureThrows = true;
    h2.dispatch("pointerdown", { ...baseEvent, pointerId: 11, target: h2, clientX: 380, clientY: 150 });
    mockWindow.dispatch("pointermove", { ...baseEvent, pointerId: 11, clientX: 420, clientY: 190 }, true);
    assert.equal(hud.element.classList.contains("proscenium-calibration-hud--dragging"), true);
    mockWindow.dispatch("pointercancel", { ...baseEvent, pointerId: 11 }, true);
    assert.equal(hud.element.classList.contains("proscenium-calibration-hud--dragging"), false);
    // Only the persistent window resize listener remains
    assert.equal(mockWindow.listenerCount(), 1);

    // Move past threshold and destroy mid-drag to confirm full listener teardown
    h2.dispatch("pointerdown", { ...baseEvent, pointerId: 12, target: h2, clientX: 420, clientY: 190 });
    mockWindow.dispatch("pointermove", { ...baseEvent, pointerId: 12, clientX: 460, clientY: 230 }, true);
    assert.equal(hud.element.classList.contains("proscenium-calibration-hud--dragging"), true);
    hud.destroy({ restoreFocus: false });
    assert.equal(mockWindow.listenerCount(), 0);

    // Clean up module placement state so subsequent tests start from default placement
    hud.render({ draft, isSheetMode: false });
    const h3 = hud.element._header;
    h3.dispatch("pointerdown", { ...baseEvent, pointerId: 13, target: h3, clientX: 420, clientY: 190 });
    mockWindow.dispatch("pointerup", { ...baseEvent, pointerId: 13, clientX: 420, clientY: 190 }, true);
    h3.dispatch("pointerdown", { ...baseEvent, pointerId: 14, target: h3, clientX: 420, clientY: 190 });
    mockWindow.dispatch("pointerup", { ...baseEvent, pointerId: 14, clientX: 420, clientY: 190 }, true);
    h3.dispatch("dblclick", { target: h3 });
    hud.destroy({ restoreFocus: false });
    assert.equal(mockWindow.listenerCount(), 0);
  });
});
