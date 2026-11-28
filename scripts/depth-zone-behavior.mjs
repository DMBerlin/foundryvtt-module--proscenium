import { CURVE_TYPES, SCALE_BOUNDS, ZONE_MODES } from "./constants.mjs";

const RegionBehaviorType = foundry.data.regionBehaviors.RegionBehaviorType;
const fields = foundry.data.fields;

/**
 * Native Foundry v14 RegionBehavior allowing GMs to define custom depth planes
 * (e.g., upper balconies, recessed alcoves, foreground stages) on Theater of the Mind scenes.
 */
export class DepthZoneRegionBehaviorType extends RegionBehaviorType {
  /** @override */
  static LOCALIZATION_PREFIXES = ["PROSCENIUM.DepthZone", "BEHAVIOR.TYPES.base"];

  /** @override */
  static defineSchema() {
    return {
      mode: new fields.StringField({
        required: true,
        initial: ZONE_MODES.FIXED,
        choices: {
          [ZONE_MODES.FIXED]: "PROSCENIUM.DepthZone.MODES.Fixed",
          [ZONE_MODES.GRADIENT]: "PROSCENIUM.DepthZone.MODES.Gradient",
          [ZONE_MODES.MULTIPLIER]: "PROSCENIUM.DepthZone.MODES.Multiplier"
        }
      }),
      scale: new fields.NumberField({
        required: true,
        nullable: false,
        initial: 0.75,
        min: SCALE_BOUNDS.MIN,
        max: SCALE_BOUNDS.MAX,
        step: 0.01
      }),
      scaleMultiplier: new fields.NumberField({
        required: true,
        nullable: false,
        initial: 1.0,
        min: SCALE_BOUNDS.MIN,
        max: SCALE_BOUNDS.MAX,
        step: 0.01
      }),
      minScale: new fields.NumberField({
        required: true,
        nullable: false,
        initial: 0.5,
        min: SCALE_BOUNDS.MIN,
        max: SCALE_BOUNDS.MAX,
        step: 0.01
      }),
      maxScale: new fields.NumberField({
        required: true,
        nullable: false,
        initial: 1.2,
        min: SCALE_BOUNDS.MIN,
        max: SCALE_BOUNDS.MAX,
        step: 0.01
      }),
      curve: new fields.StringField({
        required: true,
        initial: CURVE_TYPES.PERSPECTIVE,
        choices: {
          [CURVE_TYPES.PERSPECTIVE]: "PROSCENIUM.SceneConfig.Curve.Perspective",
          [CURVE_TYPES.LINEAR]: "PROSCENIUM.SceneConfig.Curve.Linear"
        }
      }),
      depthStrength: new fields.NumberField({
        required: true,
        nullable: false,
        initial: 1.5,
        min: 0,
        max: 20,
        step: 0.01
      }),
      sortOffset: new fields.NumberField({
        required: true,
        nullable: false,
        integer: true,
        initial: 0
      }),
      priority: new fields.NumberField({
        required: true,
        nullable: false,
        integer: true,
        initial: 0
      })
    };
  }
}

const MODE_FIELD_MAP = Object.freeze({
  [ZONE_MODES.FIXED]: new Set(["system.scale"]),
  [ZONE_MODES.MULTIPLIER]: new Set(["system.scaleMultiplier"]),
  [ZONE_MODES.GRADIENT]: new Set(["system.minScale", "system.maxScale", "system.curve", "system.depthStrength"])
});

const ALL_MODE_SPECIFIC_FIELDS = [
  "system.scale",
  "system.scaleMultiplier",
  "system.minScale",
  "system.maxScale",
  "system.curve",
  "system.depthStrength"
];

/**
 * Toggle visibility of mode-specific fields inside RegionBehaviorConfig for Depth Zone behaviors.
 * @param {ApplicationV2|null|undefined} app
 * @param {HTMLElement} element
 */
export function syncDepthZoneConfigFields(app, element) {
  if ( !element ) return;
  const modeSelect = element.querySelector('select[name="system.mode"]');
  if ( !modeSelect ) return;

  const updateVisibility = (resize = false) => {
    const activeSet = MODE_FIELD_MAP[modeSelect.value] ?? MODE_FIELD_MAP[ZONE_MODES.FIXED];
    for ( const fieldName of ALL_MODE_SPECIFIC_FIELDS ) {
      const input = element.querySelector(`[name="${fieldName}"]`);
      const group = input?.closest(".form-group");
      if ( group ) group.hidden = !activeSet.has(fieldName);
    }
    if ( resize ) app?.setPosition?.({ height: "auto" });
  };

  updateVisibility(false);
  modeSelect.addEventListener("change", () => updateVisibility(true));
}
