import { MODULE_ID } from "./constants.mjs";
import { depthGuides } from "./depth-guides.mjs";
import { DepthZoneRegionBehaviorType } from "./depth-zone-behavior.mjs";
import { injectSceneConfigTab } from "./scene-config.mjs";
import {
  getSceneConfig,
  handlePreCreateToken,
  handlePreUpdateToken,
  handleRefreshToken,
  recalculateSceneTokens,
  resetSceneTokens
} from "./token-depth.mjs";

const DEPTH_ZONE_KEY = `${MODULE_ID}.depthZone`;

Hooks.once("init", () => {
  // Register native RegionBehavior data model for Foundry v14
  CONFIG.RegionBehavior.dataModels[DEPTH_ZONE_KEY] = DepthZoneRegionBehaviorType;
  CONFIG.RegionBehavior.typeLabels[DEPTH_ZONE_KEY] = "PROSCENIUM.DepthZone.TypeLabel";
  CONFIG.RegionBehavior.typeHints[DEPTH_ZONE_KEY] = "PROSCENIUM.DepthZone.TypeHint";
  CONFIG.RegionBehavior.typeIcons[DEPTH_ZONE_KEY] = "fa-solid fa-layer-group";
});

Hooks.once("ready", () => {
  const mod = game.modules.get(MODULE_ID);
  if ( mod ) {
    mod.api = {
      getSceneConfig,
      recalculateSceneTokens,
      resetSceneTokens,
      toggleGuides: force => depthGuides.toggle(force)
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

// Inject Proscenium tab into SceneConfig
Hooks.on("renderSceneConfig", (app, element) => {
  injectSceneConfigTab(app, element);
});

// Token lifecycle hooks
Hooks.on("preCreateToken", (tokenDoc, data, options) => {
  handlePreCreateToken(tokenDoc, data, options);
});

Hooks.on("preUpdateToken", (tokenDoc, changed, options) => {
  handlePreUpdateToken(tokenDoc, changed, options);
});

Hooks.on("refreshToken", token => {
  handleRefreshToken(token);
});

// Scene & Region reactivity (GM drives persisted updates to avoid multi-client conflicts)
Hooks.on("updateScene", (scene, changed) => {
  if ( scene.id === canvas.scene?.id && depthGuides.visible ) {
    depthGuides.render();
  }
  if ( !game.user?.isGM ) return;
  const flagChanged = changed?.flags && (MODULE_ID in changed.flags);
  const gridChanged = "grid" in (changed ?? {});
  if ( !flagChanged && !gridChanged ) return;

  const config = getSceneConfig(scene);
  if ( config.enabled ) recalculateSceneTokens(scene);
  else if ( flagChanged && changed.flags[MODULE_ID]?.enabled === false ) resetSceneTokens(scene);
});

const onRegionTopologyChanged = doc => {
  if ( !game.user?.isGM ) return;
  const scene = doc?.parent?.documentName === "Scene"
    ? doc.parent
    : (doc?.scene ?? doc?.region?.parent);
  if ( !scene || !getSceneConfig(scene).enabled ) return;
  recalculateSceneTokens(scene);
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

Hooks.on("canvasReady", () => {
  if ( depthGuides.visible ) depthGuides.render();
});

Hooks.on("canvasTearDown", () => {
  depthGuides.destroy();
});
