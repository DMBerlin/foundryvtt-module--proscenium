# Makefile — Proscenium (Foundry VTT v14+)
#
# Usage: `make` (or `make help`) lists available targets.
#        Overridable variables: FOUNDRY_DATA, FOUNDRY_APP.

FOUNDRY_MODULE := proscenium
FOUNDRY_APP    ?= $(HOME)/FoundryVTT
FOUNDRY_DATA   ?= $(HOME)/Library/Application Support/FoundryVTT/Data
DIST_DIR       := $(CURDIR)/dist
BUNDLE_DIR     := $(DIST_DIR)/$(FOUNDRY_MODULE)
BUNDLE_ZIP     := $(DIST_DIR)/$(FOUNDRY_MODULE).zip

.DEFAULT_GOAL := help

.PHONY: help check test package bundle link deploy unlink start-foundry clean

help: ## Show available commands
	@echo "Proscenium — Foundry VTT v14+ Module"
	@echo ""
	@grep -E '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*## "}; {printf "  %-15s %s\n", $$1, $$2}'

check: ## Validate module.json, i18n key parity, JS syntax, and unit tests
	@python3 -c 'import json; \
		flat=lambda d,p="": {f"{p}.{k}" if p else k for k,v in d.items() if not isinstance(v,dict)} | \
		set().union(*(flat(v,f"{p}.{k}" if p else k) for k,v in d.items() if isinstance(v,dict))); \
		json.load(open("module.json")); \
		en=flat(json.load(open("lang/en.json"))); \
		pt=flat(json.load(open("lang/pt-BR.json"))); \
		assert en==pt, f"i18n mismatch: en-pt={en-pt}, pt-en={pt-en}"; \
		print(f"i18n OK ({len(en)} keys)")'
	@for f in scripts/*.mjs tools/*.mjs tests/*.mjs; do node --check "$$f" || exit 1; done
	@node --test tests/*.test.mjs

test: check ## Alias for check

package: ## Build and validate dist/module.zip and dist/module.json for GitHub Release
	@bash tools/package.sh

bundle: check ## Build clean dist/proscenium and dist/proscenium.zip for manual/local deploy
	@rm -rf "$(BUNDLE_DIR)" "$(BUNDLE_ZIP)"
	@mkdir -p "$(BUNDLE_DIR)"
	@cp -R module.json LICENSE README.md CHANGELOG.md lang scripts styles templates "$(BUNDLE_DIR)/"
	@cp module.json "$(DIST_DIR)/module.json"
	@cd "$(DIST_DIR)" && zip -rq "$(FOUNDRY_MODULE).zip" "$(FOUNDRY_MODULE)"
	@echo "Bundle ready: $(BUNDLE_DIR) and $(BUNDLE_ZIP)"

link: ## Symlink this worktree directly into Foundry Data/modules/proscenium
	@test -d "$(FOUNDRY_DATA)/modules" || { echo "Modules directory not found: $(FOUNDRY_DATA)/modules"; exit 1; }
	@if [ -e "$(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE)" ] && [ ! -L "$(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE)" ]; then \
		echo "A real directory already exists at $(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE); remove it first."; exit 1; fi
	@ln -sfn "$(CURDIR)" "$(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE)"
	@echo "Symlink created: $(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE) -> $(CURDIR)"

deploy: bundle ## Build bundle and symlink dist/proscenium into Foundry Data
	@test -d "$(FOUNDRY_DATA)/modules" || { echo "Modules directory not found: $(FOUNDRY_DATA)/modules"; exit 1; }
	@if [ -e "$(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE)" ] && [ ! -L "$(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE)" ]; then \
		echo "A real directory already exists at $(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE); remove it first."; exit 1; fi
	@ln -sfn "$(BUNDLE_DIR)" "$(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE)"
	@echo "Deployed symlink: $(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE) -> $(BUNDLE_DIR)"

unlink: ## Remove Proscenium symlink from Foundry Data
	@if [ -L "$(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE)" ]; then \
		rm "$(FOUNDRY_DATA)/modules/$(FOUNDRY_MODULE)"; \
		echo "Symlink removed."; \
	else \
		echo "No symlink found."; \
	fi

start-foundry: ## Start local Foundry VTT server (override FOUNDRY_APP if needed)
	@test -d "$(FOUNDRY_APP)" || { echo "Foundry app directory not found: $(FOUNDRY_APP) (set FOUNDRY_APP=...)"; exit 1; }
	@$(MAKE) -C "$(FOUNDRY_APP)" start

clean: ## Remove generated dist artifacts
	@rm -rf "$(DIST_DIR)"
	@echo "Removed: $(DIST_DIR)"
