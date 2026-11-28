import { ANCHOR_MODES, CURVE_TYPES, MODULE_ID, SCALING_MODES } from "./constants.mjs";
import { depthCalibration } from "./depth-guides.mjs";
import { normalizeSceneConfig } from "./perspective.mjs";
import { getSceneConfig, resetSceneTokens } from "./token-depth.mjs";

export const SCENE_DEPTH_TEMPLATE = `modules/${MODULE_ID}/templates/scene-depth-tab.hbs`;
const unsavedSceneFormState = new WeakMap();
const boundSubmitForms = new WeakSet();

/**
 * Extract current Proscenium fields from an open SceneConfig form merged over saved flags.
 * @param {foundry.applications.sheets.SceneConfig} app
 */
export function readLiveProsceniumConfig(app) {
  const saved = getSceneConfig(app.document);
  const cachedDraft = unsavedSceneFormState.get(app);
  if ( !app.form ) return cachedDraft ? normalizeSceneConfig({ ...saved, ...cachedDraft }) : saved;

  const FormDataExt = foundry?.applications?.ux?.FormDataExtended;
  if ( !FormDataExt ) return cachedDraft ? normalizeSceneConfig({ ...saved, ...cachedDraft }) : saved;
  const expanded = foundry.utils.expandObject(new FormDataExt(app.form).object);
  return normalizeSceneConfig({ ...saved, ...(cachedDraft ?? {}), ...(expanded?.flags?.[MODULE_ID] ?? {}) });
}

/**
 * Apply calibrated fields back into an open SceneConfig form & rerender-safe draft cache.
 * Dispatches bubbling input/change events so Foundry and the draft cache stay in sync.
 * @param {foundry.applications.sheets.SceneConfig} app
 * @param {Record<string, any>} changes
 */
export function applyCalibrationToSceneConfig(app, changes) {
  if ( !app || !changes ) return;
  const draft = unsavedSceneFormState.get(app) ?? {};
  Object.assign(draft, changes);
  unsavedSceneFormState.set(app, draft);

  const fieldset = app.element?.querySelector("fieldset.proscenium-scene-config");
  if ( !fieldset ) return;

  for ( const [key, value] of Object.entries(changes) ) {
    const input = fieldset.querySelector(`[name="flags.${MODULE_ID}.${key}"]`);
    if ( !input ) continue;

    if ( input.type === "checkbox" ) {
      input.checked = Boolean(value);
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } else if ( input.tagName === "RANGE-PICKER" ) {
      // Foundry's <range-picker> dispatches input/change automatically when setting .value
      input.value = String(value);
    } else {
      input.value = String(value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
}

/**
 * Inject the native Proscenium `<fieldset>` into SceneConfig's Basics tab without altering
 * the native `nav.sheet-tabs` tab bar layout.
 * @param {foundry.applications.sheets.SceneConfig} app
 * @param {HTMLElement} element
 */
export async function injectSceneConfigSection(app, element) {
  if ( !element || !(app?.document instanceof foundry.documents.Scene) ) return;
  const basicsTab = element.querySelector('.tab[data-group="sheet"][data-tab="basics"]');
  if ( !basicsTab ) return;

  // Avoid duplicate injection on partial re-renders
  if ( basicsTab.querySelector("fieldset.proscenium-scene-config") ) return;

  const savedConfig = getSceneConfig(app.document);
  const cachedDraft = unsavedSceneFormState.get(app);
  const config = cachedDraft ? normalizeSceneConfig({ ...savedConfig, ...cachedDraft }) : savedConfig;
  const displayGrowth = config.curve === CURVE_TYPES.LINEAR ? 0 : config.depthStrength;
  const growthMax = Math.max(6, Math.ceil(displayGrowth));
  const hasStoredBaseTokens = Boolean(app.document.tokens?.some(t => t.getFlag?.(MODULE_ID, "base")));
  const canResetTokens = !savedConfig.enabled && hasStoredBaseTokens;

  const html = await foundry.applications.handlebars.renderTemplate(SCENE_DEPTH_TEMPLATE, {
    rootId: app.id,
    config,
    displayGrowth,
    growthMax,
    canResetTokens,
    scalingChoices: {
      [SCALING_MODES.AUTO]: "PROSCENIUM.SceneConfig.ScalingMode.Auto",
      [SCALING_MODES.DIMENSIONS]: "PROSCENIUM.SceneConfig.ScalingMode.Dimensions",
      [SCALING_MODES.TEXTURE]: "PROSCENIUM.SceneConfig.ScalingMode.Texture"
    },
    anchorChoices: {
      [ANCHOR_MODES.CENTER]: "PROSCENIUM.SceneConfig.AnchorMode.Center",
      [ANCHOR_MODES.FEET]: "PROSCENIUM.SceneConfig.AnchorMode.Feet"
    }
  });

  const wrapper = document.createElement("div");
  wrapper.innerHTML = html.trim();
  const fieldset = wrapper.firstElementChild;
  if ( !fieldset ) return;

  // Re-check after the async template render: the sheet may have closed, re-rendered, or already been injected
  if ( !basicsTab.isConnected || (app.element && !app.element.contains(basicsTab)) ) return;
  if ( basicsTab.querySelector("fieldset.proscenium-scene-config") ) return;
  basicsTab.appendChild(fieldset);

  // Respect non-editable SceneConfig sheets
  if ( !app.isEditable ) {
    for ( const ctrl of fieldset.querySelectorAll("input, select, textarea, button, range-picker") ) {
      ctrl.disabled = true;
    }
    return;
  }

  // Show/hide detail fields & reset row when toggling Enabled
  const enabledCheckbox = fieldset.querySelector(`input[name="flags.${MODULE_ID}.enabled"]`);
  const detailFields = fieldset.querySelector(".proscenium-scene-fields");
  const resetRow = fieldset.querySelector(".proscenium-reset-row");
  if ( enabledCheckbox && detailFields ) {
    enabledCheckbox.addEventListener("change", () => {
      detailFields.hidden = !enabledCheckbox.checked;
      if ( resetRow ) resetRow.hidden = enabledCheckbox.checked;
    });
  }

  // Keep hidden `curve` aligned whenever the GM actively adjusts Perspective Growth
  const growthPicker = fieldset.querySelector(`[name="flags.${MODULE_ID}.depthStrength"]`);
  const curveInput = fieldset.querySelector(`input[name="flags.${MODULE_ID}.curve"]`);
  const syncCurveFromGrowth = () => {
    if ( !growthPicker || !curveInput ) return;
    const val = Number(growthPicker.value);
    if ( !Number.isFinite(val) ) return;
    curveInput.value = val <= 0 ? CURVE_TYPES.LINEAR : CURVE_TYPES.PERSPECTIVE;
    const draft = unsavedSceneFormState.get(app) ?? {};
    draft.curve = curveInput.value;
    unsavedSceneFormState.set(app, draft);
  };
  growthPicker?.addEventListener("input", syncCurveFromGrowth);
  growthPicker?.addEventListener("change", syncCurveFromGrowth);

  // Persist only actually edited Proscenium inputs across full SceneConfig re-renders
  const captureField = event => {
    const input = event.target;
    if ( !input?.name?.startsWith(`flags.${MODULE_ID}.`) ) return;
    const key = input.name.slice(`flags.${MODULE_ID}.`.length);
    const draft = unsavedSceneFormState.get(app) ?? {};
    if ( input.type === "checkbox" ) {
      draft[key] = input.checked;
    } else if ( input.type === "number" || input.type === "range" || input.tagName === "RANGE-PICKER" ) {
      if ( input.value === "" || input.value === null || input.value === undefined ) return;
      const parsed = Number(input.value);
      if ( !Number.isFinite(parsed) ) return;
      draft[key] = parsed;
    } else {
      draft[key] = input.value;
    }
    unsavedSceneFormState.set(app, draft);
  };

  fieldset.addEventListener("input", captureField);
  fieldset.addEventListener("change", captureField);
  if ( app.form && !boundSubmitForms.has(app.form) ) {
    boundSubmitForms.add(app.form);
    app.form.addEventListener("submit", () => {
      unsavedSceneFormState.delete(app);
      depthCalibration.closeForSheet(app);
    });
  }

  // Launch Canvas Calibration Mode owned by this SceneConfig sheet
  fieldset.querySelector('[data-proscenium-action="calibrate"]')?.addEventListener("click", () => {
    if ( !canvas?.ready || canvas.scene?.id !== app.document.id ) {
      ui.notifications.warn(game.i18n.localize("PROSCENIUM.Notifications.NoActiveCanvas"));
      return;
    }
    const seedConfig = readLiveProsceniumConfig(app);
    depthCalibration.open({
      scene: app.document,
      seedConfig,
      ownerSheet: app,
      onApply: changedFields => applyCalibrationToSceneConfig(app, changedFields)
    });
  });

  // Recovery button (only rendered when saved perspective is off and tokens still have base flags)
  fieldset.querySelector('[data-proscenium-action="reset-all"]')?.addEventListener("click", async event => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const count = await resetSceneTokens(app.document);
      ui.notifications.info(game.i18n.format("PROSCENIUM.Notifications.ResetCount", { count }));
      const pending = app.document.tokens.filter(t => t.getFlag(MODULE_ID, "base")).length;
      if ( pending ) {
        ui.notifications.warn(game.i18n.format("PROSCENIUM.Notifications.ResetPending", { count: pending }));
        btn.disabled = false;
      } else resetRow?.remove();
    } catch(err) {
      console.error(`${MODULE_ID} | Failed to reset token sizes:`, err);
      btn.disabled = false;
    }
  });
}

/**
 * Clean up cached unsaved form state and any active calibration owned by a closing SceneConfig.
 * @param {foundry.applications.sheets.SceneConfig} app
 */
export function handleCloseSceneConfig(app) {
  unsavedSceneFormState.delete(app);
  depthCalibration.closeForSheet(app);
}
