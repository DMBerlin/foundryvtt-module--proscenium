import { MODULE_ID } from "./constants.mjs";
import { depthGuides } from "./depth-guides.mjs";
import { DepthZoneRegionBehaviorType, syncDepthZoneConfigFields } from "./depth-zone-behavior.mjs";
import { clearSceneConfigDraft, injectSceneConfigSection, SCENE_DEPTH_TEMPLATE } from "./scene-config.mjs";
import {
  applyPreviewPerspective,
  getSceneConfig,
  handlePasteTokenData,
  handlePreCreateToken,
  prepareTokenPerspectiveUpdate,
  recalculateSceneTokens,
  resetSceneTokens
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
      .catch(() => {})
      .then(() => {
        const liveScene = game.scenes?.get(scene.id);
        if ( !liveScene ) return;
        if ( action === "reset" ) return resetSceneTokens(liveScene);
        if ( getSceneConfig(liveScene).enabled ) return recalculateSceneTokens(liveScene);
      });
    sceneSyncQueues.set(scene.id, next);
  }, 60);

  sceneSyncTimers.set(scene.id, timer);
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
        prepareTokenPerspectiveUpdate(this, changed, options);
        return super._preUpdate(changed, options, user);
      }
    }
    CONFIG.Token.documentClass = ProsceniumTokenDocument;
  }
});

// Register Token placeable subclass during `setup` (before `Game#initializeCanvas()`).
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
});

Hooks.once("ready", () => {
  const mod = game.modules.get(MODULE_ID);
  if ( mod ) {
    mod.api = {
      getSceneConfig,
      recalculateSceneTokens,
      resetSceneTokens,
      toggleGuides: force => {
        const visible = depthGuides.toggle(force);
        ui.controls?.render({ reset: true });
        return visible;
      }
    };
  }
});

// Add GM Scene Control tool under Tokens for dragging Horizon & Foreground guides
Hooks.on("getSceneControlButtons", controls => {
  if ( !game.user?.isGM ) return;
  const toolDef = {
    name: "proscenium-guides",
    title: "PROSCENIUM.Controls.DepthGuides",
    icon: "fa-solid fa-ruler-vertical",
    order: 98,
    toggle: true,
    active: depthGuides.visible,
    visible: game.user.isGM,
    onChange: (_event, active) => {
      depthGuides.toggle(active);
    }
  };

  if ( Array.isArray(controls) ) {
    const tokens = controls.find(c => c.name === "tokens");
    if ( tokens ) tokens.tools.push(toolDef);
  } else if ( controls?.tokens?.tools ) {
    controls.tokens.tools["proscenium-guides"] = toolDef;
  }
});

// Inject Proscenium fieldset into SceneConfig Basics tab and clean up drafts on close
Hooks.on("renderSceneConfig", (app, element) => {
  injectSceneConfigSection(app, element);
});

Hooks.on("closeSceneConfig", app => {
  clearSceneConfigDraft(app);
});

// Dynamically show/hide mode-specific fields in RegionBehaviorConfig
Hooks.on("renderRegionBehaviorConfig", (app, element) => {
  if ( app?.document?.type === DEPTH_ZONE_KEY ) {
    syncDepthZoneConfigFields(app, element);
  }
});

// Mark copy-pasted tokens so `preCreateToken` can preserve cursor-centered placement
Hooks.on("pasteToken", (_objects, data, options) => {
  handlePasteTokenData(data, options);
});

// Token creation hook (initial perspective + base capture)
Hooks.on("preCreateToken", (tokenDoc, data, options) => {
  handlePreCreateToken(tokenDoc, data, options);
});

// Scene & Region reactivity (driven solely by activeGM with debounce/serialization)
Hooks.on("updateScene", (scene, changed) => {
  if ( scene.id === canvas.scene?.id && depthGuides.visible ) {
    depthGuides.render();
  }
  if ( !game.users?.activeGM?.isSelf ) return;
  const flagChanged = changed?.flags && (MODULE_ID in changed.flags);
  const gridChanged = "grid" in (changed ?? {});
  if ( !flagChanged && !gridChanged ) return;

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
  const wasVisible = depthGuides.visible;
  depthGuides.destroy();
  if ( wasVisible ) ui.controls?.render({ reset: true });
});
