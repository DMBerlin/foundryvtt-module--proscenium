# Contributing to Proscenium

Thanks for helping out! Proscenium is a small, dependency-free Foundry VTT v14 module. Its whole toolchain is Node, `make`, and `zip`.

## Ground rules

- **System-agnostic.** Never read system-specific data such as `actor.system.*`. Everything must work in any game system.
- **No dependencies.** No npm packages at runtime, no bundler, no libWrapper. Use native Foundry v14 APIs (document subclasses, hooks, Region Behaviors).
- **Data integrity.** `TokenDocument` `x`, `y`, and `sort` must be integers. `width` and `height` must be at least `0.05`. The unscaled base lives in `flags.proscenium.base` and must always stay restorable.
- **Localization.** Every key in `lang/en.json` must also exist in `lang/pt-BR.json`, and the reverse. `make check` enforces this.

## Setup

Requirements: **Node 22+**, `make`, `zip`, and a local Foundry VTT v14 install for manual testing.

```bash
git clone https://github.com/DMBerlin/foundryvtt-module--proscenium.git
cd foundryvtt-module--proscenium
make link    # symlink this checkout into Foundry's Data/modules/proscenium
make check   # manifest, i18n parity, syntax, and unit tests
```

If your Foundry data folder is not the macOS default, run `make link FOUNDRY_DATA=/path/to/FoundryVTT/Data`.

## Project layout

| Path | Purpose |
| --- | --- |
| `scripts/proscenium.mjs` | Entry point: hook registration, Token document/placeable/layer subclasses, public API. |
| `scripts/perspective.mjs` | Pure math, unit-tested in Node. |
| `scripts/movement-geometry.mjs` | Pure geometry that tells which part of a movement the core accepted, unit-tested in Node. |
| `scripts/token-depth.mjs` | Token lifecycle: creation, two-phase update, previews, scene sync. |
| `scripts/depth-guides.mjs` | Canvas calibration session (PIXI overlay and state). |
| `scripts/calibration-hud.mjs` | Calibration HUD markup and events. |
| `scripts/scene-config.mjs` / `scripts/token-config.mjs` | Additions to Scene and Token configuration. |
| `scripts/depth-zone-behavior.mjs` | The `proscenium.depthZone` Region Behavior. |
| `tests/` | `node --test` unit tests with lightweight document mocks. |
| `tools/` | Changelog, i18n, and packaging helpers. |

## Making a change

1. Branch from `main`.
2. Keep each change focused. Add or update tests in `tests/` for any behavior you change.
3. Run `make check` and `make package`. Both must finish without errors.
4. Add a changelog entry: `node tools/changelog.mjs add <Added|Changed|Fixed|Removed|Security> "<one line>"`.
5. Commit using [Conventional Commits](https://www.conventionalcommits.org/) with a single-line message (for example `fix(token): keep sort on rejected moves`) and no trailers.
6. Open a pull request and fill in the template. Describe how you tested the change in Foundry, and include a screenshot or GIF for anything visual.

## Manual smoke test

Unit tests cover the math and the update pipeline with core-shaped inputs, but not a running Foundry. Before a release, or after touching `scripts/token-depth.mjs` or `scripts/proscenium.mjs`, run this list in a **disposable world** on the verified Foundry build (see `module.json`). Use one gridless scene and one square-grid scene, and run it once with a system other than your usual one. Keep the game unpaused, and for player rows give the player ownership of the token.

| # | Action | Expected result |
| --- | --- | --- |
| 1 | Enable Proscenium on the scene and drag a token from the back to the front | The token grows smoothly while it moves; nameplate and bars follow. |
| 2 | In **Artwork only** mode, add a Region with an **Execute Script** behavior on the **Token Moves In** event (script: `console.log("checkpoint")`). As a player, drag a token from the back to the front across it | The movement pauses at the Region boundary and continues on its own; the artwork scale at the boundary and at the end both match their positions, and `flags.proscenium.base` is unchanged. In **Whole token** mode the core shows the token at the size of the waypoint it is heading to while it pauses (see the README limitations). Do not use **Pause Game** or **Stop Movement** here: they end the movement instead of continuing it. |
| 3 | Resize a token in Token Configuration, then move it | Its size on screen stays as entered at that spot and scales from there. |
| 4 | Run `canvas.tokens.controlled[0].document.resize({width: 2, height: 2})` | The token keeps its center and is exactly 2×2 on screen at that spot. |
| 5 | Press Ctrl+Z after steps 1 and 3 | The token returns exactly to its previous position, size, and texture scale. |
| 6 | In **Artwork only** mode, place a fresh 1×1 token and start an encounter with it as a combatant (the core records movement only then). Move it from the back to the front, then, with it selected, run `const d = canvas.tokens.controlled[0].document; await d.move([{x: d.x, width: 2, height: 2}]); await d.revertRecordedMovement(d._source._movementHistory.at(-1).movementId)`, and then `await d.revertRecordedMovement()` | The first rewind brings the token back to 1×1 with `flags.proscenium.base.width` back to `1`; the second returns it to the back with its artwork shrunk to match. |
| 7 | Turn on **Ignore Proscenium** in Token Configuration, then press Ctrl+Z | The token returns to its base size; after the undo it is scaled again and the option is off. |
| 8 | Create a Depth Zone Region and move a token into it | The zone's scale applies; deleting the Region recalculates the tokens. |
| 9 | Using only the keyboard, press Space on **Advanced Options** in Scene Configuration (it toggles without pausing the game), Shift+Tab back to **Calibrate on Canvas** and open the calibration, change a field, press Escape, then open it again and apply; open it and press Escape at once; open it, press Space on the focused − button and on the **Exact Y** disclosure, then enable the Extra Token, Tab to its shape selector and press Escape with the list closed | Focus starts in the HUD; Space changes the value or toggles the disclosure and never pauses the game; Escape leaves no change, including from the closed selector; after each, the sheet comes back and focus returns to the calibrate button. Saving from the scene controls updates every token once. |
| 10 | In **Whole token** mode, on a scene with exactly one token, put it near the front so its size visibly differs from its base. Disable Proscenium on the scene and save. Re-enable it, save, and wait until the token is scaled again; then run `Hooks.once("preMoveToken", () => false)` in the console, disable Proscenium again, and save | The first time, every token gets its base size back and no restore button is shown. The second time, the token keeps its scaled size, a warning names it, and **Restore Base Token Sizes** appears when you reopen Scene Configuration; clicking it restores the token and the button disappears. |
| 11 | Cut a token and paste it into a scene without Proscenium | It arrives at its base size. |
| 12 | Repeat 1 and 5 as a player with a GM connected | Same results; the player sees no errors. |
| 13 | On a square grid in **Artwork only** mode, draw a wall across the stage about three cells from a token. Select it and run `const d = canvas.tokens.controlled[0].document; await d.move([{x: d.x + 6 * canvas.grid.size, y: d.y, width: 2, height: 2, snapped: true}])` so the path crosses the wall | The token stops at the wall, 2×2, and `flags.proscenium.base.width` is `2`. |
| 14 | In **Artwork only** mode, log in as a player who co-owns the token. As the GM, run `canvas.tokens.controlled[0].document.move([{x: canvas.tokens.controlled[0].document.x + 200, width: 2, height: 2}], {planned: true})`; as the player, select the token and run `canvas.tokens.controlled[0].document.startMovement()` | The token moves and becomes 2×2 on screen with `flags.proscenium.base.width` at `2`. |
| 15 | In **Whole token** mode, put a token where its on-screen size equals its base, plan a move toward the front with `canvas.tokens.controlled[0].document.move([{y: canvas.tokens.controlled[0].document.y + 3 * canvas.grid.size}], {planned: true})`, turn on **Ignore Proscenium**, then run `canvas.tokens.controlled[0].document.startMovement()` | The token moves at its base size. Repeat with a plan drawn in **Artwork only**, then switch the scene to **Whole token** before starting it: the token arrives at its perspective size. |
| 16 | Move a token, then plan another move for it with `canvas.tokens.controlled[0].document.move([{x: canvas.tokens.controlled[0].document.x + 200}], {planned: true})`, then press Ctrl+Z once | The first move is undone on that single press. |

Mention in the pull request which rows you ran and on which build.

## Translations

Copy `lang/en.json` to `lang/<code>.json`, translate the values, declare the file in `module.json` under `languages`, and run `make check`.

## Releases

Maintainers cut releases with the `release` skill (`.github/skills/release/SKILL.md`). Pushing a `vX.Y.Z` tag publishes the GitHub Release that Foundry's manifest URL points to.
