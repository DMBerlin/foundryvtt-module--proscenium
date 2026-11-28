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
        step: 0.05
      }),
      scaleMultiplier: new fields.NumberField({
        required: true,
        nullable: false,
        initial: 1.0,
        min: SCALE_BOUNDS.MIN,
        max: SCALE_BOUNDS.MAX,
        step: 0.05
      }),
      minScale: new fields.NumberField({
        required: true,
        nullable: false,
        initial: 0.5,
        min: SCALE_BOUNDS.MIN,
        max: SCALE_BOUNDS.MAX,
        step: 0.05
      }),
      maxScale: new fields.NumberField({
        required: true,
        nullable: false,
        initial: 1.2,
        min: SCALE_BOUNDS.MIN,
        max: SCALE_BOUNDS.MAX,
        step: 0.05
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
        step: 0.1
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
