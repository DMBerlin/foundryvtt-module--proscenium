# Proscenium

**Proscenium** is a system-agnostic Foundry VTT v14+ module that brings **Z-axis perspective depth** to **Theater of the Mind** scenes using native Foundry VTT capabilities with zero external dependencies.

## Installation (Foundry VTT Native Module Manager)

In Foundry VTT **Add-on Modules → Install Module**, paste the Manifest URL below:

```text
https://github.com/DMBerlin/foundryvtt-module--proscenium/releases/latest/download/module.json
```

Future updates are delivered automatically through Foundry's built-in **Update** button.

## Features

- **Far & Near Depth Planes:** Configure distant (`minScale`) and foreground (`maxScale`) planes on any scene so tokens scale naturally as they move closer to or further from the viewer.
- **Transactional Canvas Calibration Mode:** Click **Calibrate on Canvas…** in Scene Configuration (or use the Token Controls button) to drag Far/Near lines, slide 1×1 reference silhouettes horizontally along each plane, and move a free-roaming **Test Token** anywhere on the scene — with zero database writes until you **Apply** / **Save**.
- **Perspective Growth Curve (`1/d`):** A single slider controls foreshortening from `0` (linear) to deep perspective, with a live halfway (`50%`) scale indicator.
- **Hybrid Smart Scaling:**
  - **Auto (Hybrid):** Scales `width`/`height` on Gridless scenes (scaling the whole token, ring, border, and hit area) and `texture.scaleX`/`scaleY` on gridded scenes (preserving grid footprint).
  - Preserves base creature sizes (e.g., Small vs. Huge tokens), sort order, and horizontal/vertical token mirroring without drift.
- **Live Drag Preview & Auto Z-Sorting:** Tokens smoothly shrink or grow under the cursor while being dragged and foreground tokens render cleanly in front of background tokens.
- **Native `RegionBehavior` Depth Zones:** Add **Proscenium: Depth Zone** behaviors to Foundry Regions for balconies, raised stages, recessed alcoves, or sunken pits (`Fixed`, `Local Y Gradient`, or `Scale Multiplier` modes + custom Z-sort offset).

## Development & Release

```bash
make check    # Validate module.json, i18n parity (en / pt-BR), JS syntax, and unit tests
make package  # Build and verify dist/module.zip and dist/module.json for GitHub Release
make link     # Symlink this worktree directly into FoundryVTT Data/modules/proscenium
```
