import { MODULE_ID } from "./constants.mjs";
import { depthCalibration } from "./depth-guides.mjs";
import { DepthZoneRegionBehaviorType, syncDepthZoneConfigFields } from "./depth-zone-behavior.mjs";
import { handleCloseSceneConfig, injectSceneConfigSection, SCENE_DEPTH_TEMPLATE } from "./scene-config.mjs";
import { injectTokenConfigOptOut } from "./token-config.mjs";
import {
  applyPreviewPerspective,
  getSceneConfig,
  handlePasteTokenData,
  handlePreCreateToken,
  isTokenExcluded,
  prepareTokenPerspectiveUpdate,
  releaseInjectedMovement,
  recalculateSceneTokens,
  reconcileTokenPerspectiveUpdate,
  resetSceneTokens,
  resolveScaleAtAnchor,
  stripMovementBookkeeping
} from "./token-depth.mjs";

const DEPTH_ZONE_KEY = `${MODULE_ID}.depthZone`;
const sceneSyncTimers = new Map();
const sceneSyncQueues = new Map();

/**
 * Debounce and serialize per-scene token batch updates so rapid guide drags,
 * region edits, or multi-GM sessions never produce overlapping Token DB writes.
 * @param {Scene} scene
 * @param {"recalculate"|"reset"} action
 */
function scheduleSceneSync(scene, action) {
  if ( !scene?.id || !game.users?.activeGM?.isSelf ) return;

  const existingTimer = sceneSyncTimers.get(scene.id);
  if ( existingTimer ) clearTimeout(existingTimer);

  const timer = setTimeout(() => {
    sceneSyncTimers.delete(scene.id);
    const prev = sceneSyncQueues.get(scene.id) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        const liveScene = game.scenes?.get(scene.id);
        if ( !liveScene ) return;
        let count = 0;
        if ( action === "reset" ) count = await resetSceneTokens(liveScene);
        else if ( getSceneConfig(liveScene).enabled ) count = await recalculateSceneTokens(liveScene);
        else return;
        Hooks.callAll(`${MODULE_ID}.sceneSynced`, liveScene, { action, count });
      })
      .catch(err => {
        console.error(`${MODULE_ID} | Failed to ${action} token perspective on Scene [${scene.id}]:`, err);
        ui.notifications?.error(game.i18n.localize("PROSCENIUM.Notifications.SyncFailed"));
      })
      .finally(() => {
        if ( sceneSyncQueues.get(scene.id) === next ) sceneSyncQueues.delete(scene.id);
      });
    sceneSyncQueues.set(scene.id, next);
  }, 60);

  sceneSyncTimers.set(scene.id, timer);
}

/**
 * Launch direct canvas calibration from Scene Controls (only for already-enabled scenes).
 */
function openDirectCalibration() {
  if ( !game.user?.isGM || !canvas?.ready || !canvas.scene ) return false;
  if ( depthCalibration.active && !depthCalibration.ownerSheet ) {
    depthCalibration.close({ restoreSheet: false });
    return false;
  }
  const config = getSceneConfig(canvas.scene);
  if ( !config.enabled ) {
    ui.notifications.info(game.i18n.localize("PROSCENIUM.Notifications.EnableSceneFirst"));
    return false;
  }
  return depthCalibration.open({ scene: canvas.scene, seedConfig: config });
}

Hooks.once("init", () => {
  // Register native RegionBehavior data model for Foundry v14
  CONFIG.RegionBehavior.dataModels[DEPTH_ZONE_KEY] = DepthZoneRegionBehaviorType;
  CONFIG.RegionBehavior.typeLabels[DEPTH_ZONE_KEY] = "PROSCENIUM.DepthZone.TypeLabel";
  CONFIG.RegionBehavior.typeHints[DEPTH_ZONE_KEY] = "PROSCENIUM.DepthZone.TypeHint";
  CONFIG.RegionBehavior.typeIcons[DEPTH_ZONE_KEY] = "fa-solid fa-layer-group";

  // Preload Handlebars templates per Foundry v14 best practices
  foundry.applications.handlebars.loadTemplates([SCENE_DEPTH_TEMPLATE]);
});

// Register TokenDocument subclass during `i18nInit` (after all system/module `init` hooks,
// and BEFORE `Game#setupGame` -> `initializeDocuments()` freezes `Scene.hierarchy`!).
Hooks.once("i18nInit", () => {
  const BaseTokenDocument = CONFIG.Token.documentClass;
  if ( BaseTokenDocument && !BaseTokenDocument._prosceniumWrapped ) {
    class ProsceniumTokenDocument extends BaseTokenDocument {
      static _prosceniumWrapped = true;

      /** @override */
      async _preUpdate(changed, options, user) {
        const state = prepareTokenPerspectiveUpdate(this, changed, options);
        let allowed;
        try {
          allowed = await super._preUpdate(changed, options, user);
        } finally {
          releaseInjectedMovement(options, this.id, state);
        }
        if ( allowed === false ) return false;
        reconcileTokenPerspectiveUpdate(this, changed, state);
        return allowed;
      }
    }
    CONFIG.Token.documentClass = ProsceniumTokenDocument;
  }
});

// Register the Token placeable and TokenLayer subclasses & public API during `setup` (before `Game#initializeCanvas()`).
Hooks.once("setup", () => {
  const BaseToken = CONFIG.Token.objectClass;
  if ( BaseToken && !BaseToken._prosceniumWrapped ) {
    class ProsceniumToken extends BaseToken {
      static _prosceniumWrapped = true;

      /** @override */
      _applyRenderFlags(flags) {
        applyPreviewPerspective(this, flags);
        return super._applyRenderFlags(flags);
      }
    }
    CONFIG.Token.objectClass = ProsceniumToken;
  }

  const tokenLayer = CONFIG.Canvas.layers.tokens;
  const BaseTokenLayer = tokenLayer?.layerClass;
  if ( BaseTokenLayer && !BaseTokenLayer._prosceniumWrapped ) {
    class ProsceniumTokenLayer extends BaseTokenLayer {
      static _prosceniumWrapped = true;

      /** @override */
      storeHistory(type, data, options) {
        if ( type === "update" ) data.forEach(stripMovementBookkeeping);
        return super.storeHistory(type, data, options);
      }
    }
    tokenLayer.layerClass = ProsceniumTokenLayer;
  }

  const mod = game.modules.get(MODULE_ID);
  if ( mod ) {
    mod.api = {
      getSceneConfig,
      getScaleAt: (scene, point, { elevation = 0, level = null } = {}) => {
        return resolveScaleAtAnchor(scene, point, elevation, level);
      },
      isTokenExcluded,
      recalculateSceneTokens,
      resetSceneTokens,
      openCalibration: options => depthCalibration.open(options),
      closeCalibration: () => depthCalibration.close({ restoreSheet: true }),
      /** @deprecated since 0.3.0; use openCalibration/closeCalibration. */
      toggleGuides: force => {
        foundry.utils.logCompatibilityWarning(
          "game.modules.get(\"proscenium\").api.toggleGuides is deprecated. Use openCalibration/closeCalibration.",
          { since: "0.3.0", until: "1.0.0" }
        );
        if ( force === false ) {
          depthCalibration.close({ restoreSheet: true });
          return false;
        }
        return openDirectCalibration();
      }
    };
    Hooks.callAll(`${MODULE_ID}.ready`, mod.api);
  }
});

// Add GM Scene Control button under Tokens to launch transactional depth calibration
Hooks.on("getSceneControlButtons", controls => {
  if ( !game.user?.isGM ) return;
  const toolDef = {
    name: "proscenium-calibrate",
    title: "PROSCENIUM.Controls.DepthGuides",
    icon: "fa-solid fa-ruler-vertical",
    order: 98,
    button: true,
    onChange: () => openDirectCalibration()
  };
  if ( controls?.tokens?.tools ) controls.tokens.tools[toolDef.name] = toolDef;
});

// Dismiss direct calibration if the GM switches away from the Tokens control layer
Hooks.on("renderSceneControls", controls => {
  if ( depthCalibration.active && !depthCalibration.ownerSheet && controls?.control?.name !== "tokens" ) {
    depthCalibration.close({ restoreSheet: false });
  }
});

// Inject Proscenium fieldset into SceneConfig Basics tab and clean up on close
Hooks.on("renderSceneConfig", (app, element) => {
  injectSceneConfigSection(app, element).catch(err => {
    console.error(`${MODULE_ID} | Failed to inject Scene configuration:`, err);
  });
});

Hooks.on("closeSceneConfig", app => {
  handleCloseSceneConfig(app);
});

// Per-token opt-out checkbox in TokenConfig and PrototypeTokenConfig
Hooks.on("renderTokenConfig", injectTokenConfigOptOut);
Hooks.on("renderPrototypeTokenConfig", injectTokenConfigOptOut);

// Dynamically show/hide mode-specific fields in RegionBehaviorConfig
Hooks.on("renderRegionBehaviorConfig", (app, element) => {
  if ( app?.document?.type === DEPTH_ZONE_KEY ) {
    syncDepthZoneConfigFields(app, element);
  }
});

// Mark copy-pasted tokens so `preCreateToken` can preserve cursor-centered placement
Hooks.on("pasteToken", (objects, data, options) => {
  handlePasteTokenData(data, { cut: options?.cut, sameScene: objects?.[0]?.document?.parent === canvas.scene });
});

// Token creation hook (initial perspective + base capture)
Hooks.on("preCreateToken", (tokenDoc, data, options) => {
  handlePreCreateToken(tokenDoc, data, options);
});

// Scene & Region reactivity (driven solely by activeGM with debounce/serialization)
Hooks.on("updateScene", (scene, changed) => {
  if ( !game.users?.activeGM?.isSelf ) return;
  const flagChanged = changed?.flags && (MODULE_ID in changed.flags);
  const gridChanged = "grid" in (changed ?? {});
  const dimsChanged = ("width" in (changed ?? {}))
    || ("height" in (changed ?? {}))
    || ("padding" in (changed ?? {}))
    || ("shiftX" in (changed ?? {}))
    || ("shiftY" in (changed ?? {}));
  if ( !flagChanged && !gridChanged && !dimsChanged ) return;

  const config = getSceneConfig(scene);
  if ( config.enabled ) scheduleSceneSync(scene, "recalculate");
  else if ( flagChanged && changed.flags[MODULE_ID]?.enabled === false ) scheduleSceneSync(scene, "reset");
});

const onRegionTopologyChanged = doc => {
  if ( !game.users?.activeGM?.isSelf ) return;
  const scene = doc?.parent?.documentName === "Scene"
    ? doc.parent
    : (doc?.scene ?? doc?.region?.parent);
  if ( !scene || !getSceneConfig(scene).enabled ) return;
  scheduleSceneSync(scene, "recalculate");
};

// A Region created with embedded behaviors (paste, duplicate, compendium import) only fires `createRegion`
Hooks.on("createRegion", region => {
  if ( region.behaviors?.some(b => b.type === DEPTH_ZONE_KEY) ) onRegionTopologyChanged(region);
});
Hooks.on("createRegionBehavior", onRegionTopologyChanged);
Hooks.on("updateRegionBehavior", onRegionTopologyChanged);
Hooks.on("deleteRegionBehavior", onRegionTopologyChanged);
Hooks.on("updateRegion", (region, changed) => {
  if ( ("shapes" in changed) || ("elevation" in changed) || ("levels" in changed) ) {
    onRegionTopologyChanged(region);
  }
});
Hooks.on("deleteRegion", onRegionTopologyChanged);

Hooks.on("canvasTearDown", () => {
  depthCalibration.close({ restoreSheet: false });
});
