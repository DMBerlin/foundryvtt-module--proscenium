import { ANCHOR_MODES, CURVE_TYPES, MODULE_ID, SCALING_MODES } from "./constants.mjs";
import { depthGuides } from "./depth-guides.mjs";
import { normalizeSceneConfig } from "./perspective.mjs";
import { getSceneConfig, recalculateSceneTokens, resetSceneTokens } from "./token-depth.mjs";

const TEMPLATE_PATH = `modules/${MODULE_ID}/templates/scene-depth-tab.hbs`;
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
 * Inject the Proscenium tab and settings pane into Foundry v14's ApplicationV2 SceneConfig.
 * @param {foundry.applications.sheets.SceneConfig} app
 * @param {HTMLElement} element
 */
export async function injectSceneConfigTab(app, element) {
  if ( !element || !(app?.document instanceof foundry.documents.Scene) ) return;
  const nav = element.querySelector("nav.sheet-tabs");
  const tabHost = nav?.parentElement;
  if ( !nav || !tabHost ) return;

  // Avoid duplicate injection on partial re-renders
  if ( nav.querySelector('[data-tab="proscenium"]') ) return;

  const isActive = app.tabGroups?.sheet === "proscenium";

  const tabButton = document.createElement("a");
  if ( isActive ) tabButton.className = "active";
  tabButton.dataset.action = "tab";
  tabButton.dataset.group = "sheet";
  tabButton.dataset.tab = "proscenium";
  tabButton.innerHTML = `<i class="fa-solid fa-layer-group" inert></i><span>${game.i18n.localize("PROSCENIUM.SceneConfig.TabLabel")}</span>`;
  nav.appendChild(tabButton);

  const savedConfig = getSceneConfig(app.document);
  const cachedDraft = unsavedSceneFormState.get(app);
  const config = cachedDraft ? normalizeSceneConfig({ ...savedConfig, ...cachedDraft }) : savedConfig;

  const html = await foundry.applications.handlebars.renderTemplate(TEMPLATE_PATH, {
    rootId: app.id,
    active: isActive,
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
  const tabPanel = wrapper.firstElementChild;
  if ( !tabPanel ) return;

  const footer = tabHost.querySelector("footer.form-footer, .form-footer");
  if ( footer ) footer.before(tabPanel);
  else tabHost.appendChild(tabPanel);

  // Respect non-editable SceneConfig sheets
  if ( !app.isEditable ) {
    for ( const ctrl of tabPanel.querySelectorAll("input, select, textarea, button") ) {
      ctrl.disabled = true;
    }
    return;
  }

  // Persist only actually edited Proscenium inputs across full SceneConfig re-renders
  const captureField = event => {
    const input = event.target;
    if ( !input?.name?.startsWith(`flags.${MODULE_ID}.`) ) return;
    const key = input.name.slice(`flags.${MODULE_ID}.`.length);
    const draft = unsavedSceneFormState.get(app) ?? {};
    if ( input.type === "checkbox" ) {
      draft[key] = input.checked;
    } else if ( input.type === "number" || input.type === "range" ) {
      if ( input.value === "" ) return;
      const parsed = Number(input.value);
      if ( !Number.isFinite(parsed) ) return;
      draft[key] = parsed;
    } else {
      draft[key] = input.value;
    }
    unsavedSceneFormState.set(app, draft);
  };

  tabPanel.addEventListener("input", captureField);
  tabPanel.addEventListener("change", captureField);
  if ( app.form && !boundSubmitForms.has(app.form) ) {
    boundSubmitForms.add(app.form);
    app.form.addEventListener("submit", () => unsavedSceneFormState.delete(app));
  }

  // Sync range slider value readout
  const rangeInput = tabPanel.querySelector("input[data-proscenium-range]");
  const rangeReadout = tabPanel.querySelector(".range-value");
  if ( rangeInput && rangeReadout ) {
    rangeInput.addEventListener("input", () => {
      rangeReadout.textContent = rangeInput.value;
    });
  }

  // Bind action buttons
  tabPanel.querySelector('[data-proscenium-action="toggle-guides"]')?.addEventListener("click", () => {
    if ( !canvas?.ready || canvas.scene?.id !== app.document.id ) {
      ui.notifications.warn(game.i18n.localize("PROSCENIUM.Notifications.NoActiveCanvas"));
      return;
    }
    depthGuides.toggle();
    ui.controls?.render({ reset: true });
  });

  tabPanel.querySelector('[data-proscenium-action="apply-all"]')?.addEventListener("click", async () => {
    const liveConfig = readLiveProsceniumConfig(app.form, app.document);
    const count = await recalculateSceneTokens(app.document, { configOverride: liveConfig });
    ui.notifications.info(game.i18n.format("PROSCENIUM.Notifications.AppliedCount", { count }));
  });

  tabPanel.querySelector('[data-proscenium-action="reset-all"]')?.addEventListener("click", async () => {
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
