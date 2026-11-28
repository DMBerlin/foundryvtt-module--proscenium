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
| `scripts/proscenium.mjs` | Entry point: hook registration, document subclasses, public API. |
| `scripts/perspective.mjs` | Pure math, unit-tested in Node. |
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

## Translations

Copy `lang/en.json` to `lang/<code>.json`, translate the values, declare the file in `module.json` under `languages`, and run `make check`.

## Releases

Maintainers cut releases with the `release` skill (`.github/skills/release/SKILL.md`). Pushing a `vX.Y.Z` tag publishes the GitHub Release that Foundry's manifest URL points to.
