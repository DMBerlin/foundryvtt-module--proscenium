import { MODULE_ID } from "./constants.mjs";

const OPT_OUT_CLASS = "proscenium-token-config";

/**
 * Inject the per-token "Ignore Proscenium" opt-out into the Appearance tab of TokenConfig and
 * PrototypeTokenConfig. Both sheets submit `flags.*` fields natively, so no custom submit handling is needed.
 * @param {foundry.applications.api.ApplicationV2} app
 * @param {HTMLElement} element
 */
export function injectTokenConfigOptOut(app, element) {
  const fields = foundry.applications?.fields;
  if ( !element || !fields?.createFormGroup || !fields?.createCheckboxInput ) return;
  const appearanceTab = element.querySelector('.tab[data-group="sheet"][data-tab="appearance"]');
  if ( !appearanceTab || appearanceTab.querySelector(`.${OPT_OUT_CLASS}`) ) return;

  const token = app.token;
  const source = token?._source ?? token;
  const input = fields.createCheckboxInput({
    name: `flags.${MODULE_ID}.exclude`,
    value: source?.flags?.[MODULE_ID]?.exclude === true,
    disabled: app.isEditable === false
  });
  const group = fields.createFormGroup({
    label: "PROSCENIUM.TokenConfig.Exclude.Label",
    hint: "PROSCENIUM.TokenConfig.Exclude.Hint",
    input,
    rootId: app.id,
    localize: true,
    classes: [OPT_OUT_CLASS]
  });
  appearanceTab.append(group);
}
