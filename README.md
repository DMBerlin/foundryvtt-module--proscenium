# Proscenium

[![CI](https://github.com/DMBerlin/foundryvtt-module--proscenium/actions/workflows/ci.yml/badge.svg)](https://github.com/DMBerlin/foundryvtt-module--proscenium/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/DMBerlin/foundryvtt-module--proscenium)](https://github.com/DMBerlin/foundryvtt-module--proscenium/releases/latest)
![Foundry VTT v14](https://img.shields.io/badge/Foundry%20VTT-v14-orange)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Proscenium** adds **Z-axis perspective depth** to *Theater of the Mind* scenes in Foundry VTT v14. Tokens shrink as they walk toward the horizon and grow as they approach the viewer, and the ones in front are drawn over the ones behind.

It works with **any game system** and has **no module dependencies**. Everything is built on native Foundry features: TokenDocument updates, Region Behaviors, and the token movement pipeline.

## Installation

In Foundry VTT, open **Add-on Modules → Install Module** and paste this manifest URL:

```text
https://github.com/DMBerlin/foundryvtt-module--proscenium/releases/latest/download/module.json
```

Updates arrive through Foundry's built-in **Update** button.

## Quick start

1. Open **Scene Configuration → Basics** and check **Enable Depth Perspective**.
2. Click **Calibrate on Canvas**. Drag the **Far** and **Near** lines onto the horizon and the foreground of your background art, then set how small or large a token should look on each line.
3. Click **Apply to Scene Settings** and save the scene. Tokens already on the scene are rescaled, and new or moved tokens follow the perspective automatically.

GMs can also open the calibration from **Token Controls → Proscenium: Calibrate Depth on Canvas**, which saves straight to the scene.

## Features

- **Far and Near depth planes.** A token's scale is interpolated between `minScale` (far) and `maxScale` (near) according to where it stands.
- **Perspective growth curve.** One slider goes from linear interpolation (`0`) to strong `1/d` foreshortening, with a live 50% indicator.
- **Hybrid scaling.**
  - On gridless scenes Proscenium changes the token's `width` and `height`, so the ring, border, and hit area scale too.
  - On gridded scenes it changes `texture.scaleX` and `texture.scaleY`, so the grid footprint stays the same.
  - The original size, mirroring, and sort order are saved in `flags.proscenium.base` and restored when Proscenium is turned off.
- **Live previews and automatic Z-sorting.** Tokens resize while being dragged or placed, and the `sort` value follows depth.
- **Depth Zones.** Add the **Proscenium: Depth Zone** behavior to any Region to handle balconies, stages, alcoves, or pits. Zones can use a fixed scale, a local gradient, or a multiplier, plus a sort offset.
- **Per-token opt-out.** Check **Ignore Proscenium** in the token's (or the prototype token's) **Appearance** tab to keep that token at its own size.

## Configuration

Plane positions, scaling target, anchor, sorting, and clamping are under **Advanced Options**.

| Setting | What it does |
| --- | --- |
| **Plane Positions (Y)** | Vertical position of the Far and Near planes, as a fraction of the scene height. Values outside `0–1` are allowed. |
| **Depth Scale** | Token scale on the Far and Near planes. |
| **Perspective Growth** | `0` interpolates linearly; higher values compress distant depth. |
| **Scaling Target** | **Auto (Hybrid)** (recommended), **Whole Token (width/height)**, or **Artwork Only (texture scale)**. |
| **Depth Anchor Point** | Sample depth at the token's center or its bottom edge. |
| **Auto Z-Order (Front/Back)** | Draws foreground tokens over background tokens. |
| **Clamp Outside Planes** | Keeps the scale within the Far and Near values beyond the planes. |

## For developers

The API lives at `game.modules.get("proscenium").api`:

| Member | Description |
| --- | --- |
| `getSceneConfig(scene)` | Normalized Proscenium settings of a scene. |
| `getScaleAt(scene, {x, y}, {elevation, level})` | Returns `{scale, sortOffset, inverted, zone}` for a point, including Depth Zones. |
| `isTokenExcluded(tokenDocument)` | Whether a token has opted out. |
| `recalculateSceneTokens(scene, {duration})` | GM only. Re-applies perspective to every token that has not opted out. Returns the number of tokens whose new perspective was applied; a token whose new footprint another module vetoes keeps its previous perspective and is not counted. |
| `resetSceneTokens(scene, {duration})` | GM only. Restores every token to its saved base size. Returns the number of tokens whose saved base was released; tokens whose restore was blocked keep it. |
| `openCalibration({scene})` / `closeCalibration()` | Opens or closes the canvas calibration. |
| `toggleGuides(force)` | **Deprecated** since 0.3.0. Use `openCalibration` / `closeCalibration`. |

Proscenium fires these hooks:

| Hook | Arguments | Notes |
| --- | --- | --- |
| `proscenium.ready` | `api` | Fired during `setup`, once the API exists. |
| `proscenium.resolveScale` | `{scene, anchor, elevation, levelId, config, result}` | Fired whenever a scale is computed. Listeners may change `result.scale` (clamped to `0.05–10`) and `result.sortOffset`; non-numeric values are ignored. They must be synchronous and fast, because the hook runs on every drag frame. |
| `proscenium.sceneSynced` | `scene, {action, count}` | Fired after the active GM recalculates (`"recalculate"`) or restores (`"reset"`) a scene's tokens. |

To opt a token out from code, set the flag `flags.proscenium.exclude = true`. Proscenium restores the token's original size on that update.

**Stability.** The API members, hook names, and hook arguments above follow [SemVer](https://semver.org/): before 1.0.0 a breaking change bumps the minor version, and after 1.0.0 the major version. Anything that changes or goes away is deprecated with a console warning for at least one minor release first and listed in the [changelog](CHANGELOG.md). The flags `flags.proscenium.exclude` and `flags.proscenium.base` are part of this contract. Other flags, functions, and module files are internal and can change at any time.

## Compatibility and limitations

- Requires Foundry VTT **v14** and is verified on build **14.370**.
- Designed for side-view or three-quarter "stage" art. On top-down battle maps, perspective scaling is usually not what you want.
- Proscenium changes token `width`, `height`, `texture.scaleX`, `texture.scaleY`, and `sort`. Other modules that set those same fields on every update can fight with it. Use the per-token opt-out for such tokens.
- Moving, creating, and resizing tokens works for every user. Recalculating a whole scene (after calibration, Depth Zone edits, or scene resizing) is done only by a GM who is connected when the change happens; it is not replayed later. To catch up, a GM can run `game.modules.get("proscenium").api.recalculateSceneTokens(canvas.scene)`.
- In **Whole token** mode, when a movement pauses partway (for example at a Region that runs a script when a token moves in), the core shows the token at the size of the waypoint it is heading to until the movement continues. In **Artwork only** mode the size on screen matches the position at the checkpoint and at the end.
- A planned movement is cancelled by the core when the token is moved or resized before it starts. Changing a scene's Proscenium settings resizes tokens whose perspective changes, so their plans are cancelled too; plan again afterwards.
- Scene recalculation and restore move tokens instantly, without animation, so they never trigger Region behaviors along the way.
- When a size restore (opt-out or reset) is blocked by a system or module that vetoes token movement, Proscenium keeps the saved base and shows a warning, so you can retry. The **Restore Base Token Sizes** button stays available until every token is restored.

## Uninstalling

Before disabling the module, turn off **Enable Depth Perspective** on each scene that uses it and save. This restores every token to its original size. If you have already disabled the module, re-enable it, turn Proscenium off on those scenes (or use **Restore Base Token Sizes** in Scene Configuration), and then disable it again.

## Contributing

Bug reports, translations, and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started, and please follow the [Code of Conduct](CODE_OF_CONDUCT.md). To report a security issue, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Daniel Berlin
