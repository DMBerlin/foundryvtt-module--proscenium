import { ANCHOR_MODES, CURVE_TYPES, MODULE_ID, SCALING_MODES } from "./constants.mjs";
import { depthGuides } from "./depth-guides.mjs";
import { normalizeSceneConfig } from "./perspective.mjs";
import { getSceneConfig, recalculateSceneTokens, resetSceneTokens } from "./token-depth.mjs";

export const SCENE_DEPTH_TEMPLATE = `modules/${MODULE_ID}/templates/scene-depth-tab.hbs`;
const unsavedSceneFormState = new WeakMap();
const boundSubmitForms = new WeakSet();

/**
 * Extract current Proscenium fields from an open SceneConfig form.
 * @param {HTMLFormElement|null|undefined} form
 * @param {Scene} scene
 */
function readLiveProsceniumConfig(form, scene) {
  if ( !form ) return getSceneConfig(scene);
  const FormDataExt = foundry?.applications?.ux?.FormDataExtended;
  if ( !FormDataExt ) return getSceneConfig(scene);
  const expanded = foundry.utils.expandObject(new FormDataExt(form).object);
  return normalizeSceneConfig(expanded?.flags?.[MODULE_ID] ?? scene.flags?.[MODULE_ID]);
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

  const html = await foundry.applications.handlebars.renderTemplate(SCENE_DEPTH_TEMPLATE, {
    rootId: app.id,
    config,
    curveChoices: {
      [CURVE_TYPES.PERSPECTIVE]: "PROSCENIUM.SceneConfig.Curve.Perspective",
      [CURVE_TYPES.LINEAR]: "PROSCENIUM.SceneConfig.Curve.Linear"
    },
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

  // Re-check after async template render in case a concurrent render already injected it
  if ( basicsTab.querySelector("fieldset.proscenium-scene-config") ) return;
  basicsTab.appendChild(fieldset);

  // Respect non-editable SceneConfig sheets
  if ( !app.isEditable ) {
    for ( const ctrl of fieldset.querySelectorAll("input, select, textarea, button, range-picker") ) {
      ctrl.disabled = true;
    }
    return;
  }

  // Show/hide detail fields when toggling Enabled
  const enabledCheckbox = fieldset.querySelector(`input[name="flags.${MODULE_ID}.enabled"]`);
  const detailFields = fieldset.querySelector(".proscenium-scene-fields");
  if ( enabledCheckbox && detailFields ) {
    enabledCheckbox.addEventListener("change", () => {
      detailFields.hidden = !enabledCheckbox.checked;
    });
  }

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
    app.form.addEventListener("submit", () => unsavedSceneFormState.delete(app));
  }

  // Bind action buttons
  fieldset.querySelector('[data-proscenium-action="toggle-guides"]')?.addEventListener("click", () => {
    if ( !canvas?.ready || canvas.scene?.id !== app.document.id ) {
      ui.notifications.warn(game.i18n.localize("PROSCENIUM.Notifications.NoActiveCanvas"));
      return;
    }
    depthGuides.toggle();
    ui.controls?.render({ reset: true });
  });

  fieldset.querySelector('[data-proscenium-action="apply-all"]')?.addEventListener("click", async () => {
    const liveConfig = readLiveProsceniumConfig(app.form, app.document);
    const count = await recalculateSceneTokens(app.document, { configOverride: liveConfig });
    ui.notifications.info(game.i18n.format("PROSCENIUM.Notifications.AppliedCount", { count }));
  });

  fieldset.querySelector('[data-proscenium-action="reset-all"]')?.addEventListener("click", async () => {
    const count = await resetSceneTokens(app.document);
    ui.notifications.info(game.i18n.format("PROSCENIUM.Notifications.ResetCount", { count }));
  });
}

/**
 * Clear cached unsaved form state when a SceneConfig closes.
 * @param {foundry.applications.sheets.SceneConfig} app
 */
export function clearSceneConfigDraft(app) {
  unsavedSceneFormState.delete(app);
}
