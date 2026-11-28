# Proscenium

**Proscenium** is a system-agnostic Foundry VTT v14+ module that brings **Z-axis perspective depth** to **Theater of the Mind** scenes using native Foundry VTT capabilities with zero external dependencies.

## Features

- **Horizon & Foreground Depth Planes:** Configure distant (`minScale`) and foreground (`maxScale`) planes on any scene so tokens scale naturally as they move closer to or further from the viewer.
- **Interactive Canvas Depth Guides:** Toggle the **Proscenium: Depth Guides** tool under Token Controls to drag the Horizon and Foreground lines directly over your scene artwork with live scale ticks.
- **Perspective (`1/d`) or Linear Curves:** Tune the **Scene Depth Factor** to control how dramatically distance compresses background tokens compared to foreground tokens.
- **Hybrid Smart Scaling:**
  - **Auto (Hybrid):** Scales `width`/`height` on Gridless scenes (scaling the whole token, ring, border, and hit area) and `texture.scaleX`/`scaleY` on gridded scenes (preserving grid footprint).
  - Preserves base creature sizes (e.g., Small vs. Huge tokens) and horizontal/vertical token mirroring without drift.
- **Live Drag Preview:** Tokens smoothly shrink or grow under the cursor while being dragged across the scene.
- **Automatic Z-Sorting:** Foreground tokens automatically receive higher `sort` values so they render cleanly in front of background tokens.
- **Native `RegionBehavior` Depth Zones:** Add **Proscenium: Depth Zone** behaviors to Foundry Regions for balconies, raised stages, recessed alcoves, or sunken pits (`Fixed`, `Local Y Gradient`, or `Scale Multiplier` modes + custom Z-sort offset).

## Development & Local Foundry v14 Testing

```bash
make check   # Validate module.json, i18n parity (en / pt-BR), JS syntax, and unit tests
make link    # Symlink this worktree directly into FoundryVTT Data/modules/proscenium
make bundle  # Build clean dist/proscenium/ and dist/proscenium.zip
```
