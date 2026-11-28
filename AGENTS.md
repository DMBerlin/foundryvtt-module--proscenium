# Diretrizes para Agentes de IA (`AGENTS.md`) — Proscenium

Guia operacional para manter coerência arquitetural, qualidade e segurança nas entregas do módulo **Proscenium** (`id: "proscenium"`, repositório `DMBerlin/foundryvtt-module--proscenium`) para **Foundry VTT v14+**.

---

## 1. Visão & Princípios

- **O que é:** Módulo **100% agnóstico a sistema** e **sem dependências externas** que adiciona **perspectiva de profundidade no eixo Z** para cenas *Theater of the Mind* no Foundry VTT v14+.
- **Stack:** Vanilla ES Modules (`.mjs`) + CSS puro + Handlebars nativo (zero bundler, zero build step).
- **Integridade de Dados (Foundry v14):**
  - `x`, `y` e `sort` em `TokenDocument` exigem inteiros (`Math.round`); `width` e `height` exigem números positivos (`>= 0.05`).
  - Subclasse `ProsceniumTokenDocument` registrada em `Hooks.once("i18nInit")` (após `init` de sistemas e antes de `initializeDocuments()` congelar `Scene.hierarchy`).
  - Subclasse `ProsceniumToken` registrada em `Hooks.once("setup")` (antes de `initializeCanvas()`), aplicando preview ao vivo apenas em `_previewType === "dragging" | "creation"` (nunca em `"config"`).
  - Subclasse `ProsceniumTokenLayer` (`CONFIG.Canvas.layers.tokens.layerClass`) registrada no mesmo `setup`, apenas para retirar as flags internas de movimento (`pendingResize`, `baseHistory`) do histórico de Ctrl+Z.
  - Escala base do token salva em `flags.proscenium.base` (incluindo `width`, `height`, `scaleX`, `scaleY`, `sort`) e removida com `foundry.data.operators.ForcedDeletion`.
  - Zonas de Profundidade registradas via `RegionBehaviorType` nativo (`proscenium.depthZone`).
- **Interface & Calibração:**
  - `SceneConfig`: injeta `<fieldset class="proscenium-scene-config">` na aba **Básico** (sem modificar `nav.sheet-tabs`), com controles essenciais no topo e opções avançadas recolhidas em `<details>`.
  - Calibração no Canvas (`scripts/depth-guides.mjs`): sessão transacional sem escrita no banco durante o ajuste (linhas de Fundo/Frente, tokens de referência 1×1 deslizáveis, 3º Token Teste livre e HUD flutuante).
- **Localização:** 100% de paridade de chaves entre `lang/en.json` e `lang/pt-BR.json` (validado em `make check`).

---

## 2. Mapa de Arquivos

```text
├── module.json                  # Manifesto Foundry v14+ e documentTypes.RegionBehavior.depthZone
├── CHANGELOG.md                 # Keep a Changelog + SemVer (gerenciado por tools/changelog.mjs)
├── Makefile                     # Validação, testes, package, bundle, link/deploy local
├── LICENSE                      # Licença MIT
├── CONTRIBUTING.md / SECURITY.md / CODE_OF_CONDUCT.md
├── .github/
│   ├── workflows/               # ci.yml (push/PR) e release.yml (tag vX.Y.Z -> GitHub Release)
│   └── skills/                  # Skills do repositório (commit, release)
├── tools/
│   ├── changelog.mjs            # CLI para Unreleased, SemVer, release e notas
│   ├── check-i18n.mjs           # Valida module.json e paridade de chaves entre idiomas
│   └── package.sh               # Empacota e valida dist/module.zip e dist/module.json
├── lang/                        # en.json e pt-BR.json (paridade obrigatória)
├── scripts/
│   ├── constants.mjs            # MODULE_ID, enums e defaults
│   ├── perspective.mjs          # Matemática pura testável em Node (curva 1/d, zonas, âncoras)
│   ├── movement-geometry.mjs    # Geometria pura de movimento (segmento final, footprint aceito)
│   ├── token-depth.mjs          # Ciclo de vida de TokenDocument/Token, batch move, Z-sort
│   ├── depth-zone-behavior.mjs  # RegionBehaviorType nativo (proscenium.depthZone)
│   ├── depth-guides.mjs         # Sessão transacional de calibração no Canvas (PIXI)
│   ├── calibration-hud.mjs      # HUD da calibração (markup escapado e eventos)
│   ├── token-config.mjs         # Opt-out por token (flags.proscenium.exclude) na TokenConfig
│   ├── scene-config.mjs         # Injeção na aba Básico da SceneConfig e rascunho seguro
│   └── proscenium.mjs           # Entrypoint e hooks do Foundry v14
├── templates/scene-depth-tab.hbs
├── styles/proscenium.css
└── tests/                       # Testes unitários nativos (node --test)
```

---

## 3. Validação Obrigatória & Fluxo de Release

Antes de encerrar qualquer tarefa ou commitar, execute e garanta **0 erros**:
- `make check` — valida `module.json`, paridade `en.json` ↔ `pt-BR.json` (`tools/check-i18n.mjs`), sintaxe `node --check` em `scripts/*.mjs`, `tools/*.mjs` e `tests/*.mjs`, e roda `node --test tests/*.test.mjs`.
- `make package` — gera e valida `dist/module.zip` e `dist/module.json` (usado pelo CI e pelo workflow de Release).

### Skills do Repositório (`.github/skills/`)

1. **`commit`** ([`.github/skills/commit/SKILL.md`](.github/skills/commit/SKILL.md)): commits atômicos, Conventional Commits em linha única e estritamente sem `--trailer`.
2. **`release`** ([`.github/skills/release/SKILL.md`](.github/skills/release/SKILL.md)): corta versão SemVer em `CHANGELOG.md` e `module.json`, valida com `make package` e `make check`, cria tag assinada `vX.Y.Z`, faz `git push --atomic origin main vX.Y.Z` e acompanha `.github/workflows/release.yml` até o manifesto público servir a nova versão.
