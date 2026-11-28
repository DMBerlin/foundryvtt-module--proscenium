---
name: release
description: >-
  Publica uma nova versão do Proscenium (DMBerlin/foundryvtt-module--proscenium) de ponta a
  ponta: anuncia a intenção, resolve os pontos abertos com o usuário (versão
  SemVer e compatibilidade declarada com o Foundry VTT), move Unreleased do
  CHANGELOG para a versão com a linha de compatibilidade, cria o commit e a tag
  assinada vX.Y.Z, faz o push atômico que dispara o workflow Release e acompanha
  o pipeline até o manifesto público do Foundry servir a nova versão. Use quando
  o usuário pedir release, nova versão, tag ou publicação.
---

# release

Leia a skill `commit` antes de começar. Trabalhe **somente** na worktree `main`.

## Política de versões

- O módulo **Proscenium** é 100% agnóstico a sistema e segue **SemVer estrito (`X.Y.Z`)** (sem zeros à esquerda).
- A compatibilidade com o core do Foundry VTT é **documentada**, não codificada no número:
  - no `module.json`: `compatibility` (`minimum`, `verified` e opcionalmente `maximum`);
  - no `CHANGELOG.md`: cada versão começa com a linha `**Compatibilidade:** Foundry VTT (…)` gravada pelo `tools/changelog.mjs release`;
  - na GitHub Release: título `vX.Y.Z · Foundry VTT <verified>` e a mesma linha nas notas.
- Tags publicadas são imutáveis: nunca mova nem reutilize uma tag que já foi enviada.
- **Segurança recomendada no GitHub:** mantenha um *Tag Ruleset* para `v*` exigindo permissão de mantenedor e assinatura verificada no repositório.

## 1. Anunciar a intenção

Antes de qualquer comando que altere algo, diga ao usuário, em poucas linhas, o que vai acontecer: as fases desta skill e que, ao final, a release ficará pública e o manifesto (`releases/latest/download/module.json`) passará a servi-la a todos os mundos que instalaram o módulo.

## 2. Levantar o estado (somente leitura)

```bash
export GH_TOKEN="${GH_TOKEN:-$(gh auth token --user DMBerlin)}"
git status --short                                         # precisa estar vazio
git fetch -q origin --tags
git rev-list --left-right --count origin/main...main       # esperado "0 0" (ou "0 N" ao retomar preparo local)
git tag --list 'v*' --sort=-v:refname | head -n 5
node tools/changelog.mjs next                              # versão sugerida
node tools/changelog.mjs compat                            # compatibilidade declarada
node -p 'JSON.stringify(require("./module.json").compatibility)'     # core declarado
curl -s -m 5 "${FOUNDRY_URL:-http://localhost:30000}/api/status"; echo   # core em execução (campo version), se o Foundry estiver no ar
gh run list -R DMBerlin/foundryvtt-module--proscenium --workflow release.yml --limit 3
make check
```

Bloqueios (pare e explique; não siga para a fase 3):
- árvore suja (`git status --short` não vazio);
- `origin/main` à frente da `main` local (`left > 0` — faça pull/rebase antes);
- `main` à frente de `origin/main` com commits não relacionados à preparação da release (ao retomar uma preparação local ou após `chore: bump verified foundry compatibility`, confirme os commits via `git log origin/main..main --oneline`);
- `Unreleased` vazio em `CHANGELOG.md` (exceto ao retomar apenas o push de uma tag já cortada localmente);
- `make check` falhando;
- um workflow `Release` ainda em execução.

A regra do `next`:
- sem nenhuma tag SemVer: usa a versão atual do `module.json` (primeira release);
- `Removed` ou `BREAKING`: minor em `0.x`, major a partir de `1.0`;
- `Added` ou `Changed`: minor;
- só `Fixed` ou `Security`: patch.

## 3. Pontos abertos e versão

Mostre ao usuário, de forma compacta:
- as entradas de `Unreleased`, agrupadas por seção (contagem e resumo);
- a versão sugerida e o motivo;
- a compatibilidade declarada no `module.json`, comparada com o core do Foundry em execução (se disponível).

Depois faça **uma única** pergunta com:
- **versão**: a sugestão como padrão, mais as alternativas patch, minor e major (texto livre permitido);
- **compatibilidade**, só se houver divergência (por exemplo, core do Foundry em execução mais novo que `compatibility.verified`): atualizar `verified` para a versão testada ou manter;
- **publicar agora**: sim (padrão) ou só preparar localmente, sem push.

Não invente pontos abertos: se não houver divergência de compatibilidade, pergunte só sobre versão e publicação.

Se o usuário pedir para atualizar a compatibilidade, edite o `module.json` e faça um commit próprio antes da release seguindo a skill `commit`: `chore: bump verified foundry compatibility`.

## 4. Cortar a versão

```bash
node tools/changelog.mjs release <x.y.z>     # CHANGELOG: Unreleased → "## v<x.y.z> - <data>" + linha de compatibilidade; module.json: version + download
node tools/changelog.mjs notes <x.y.z>       # conferir as notas
make package && rm -f dist/module.zip dist/module.json   # valida pacote sem remover dist/proscenium/
make check
git add CHANGELOG.md module.json
git commit -m "chore(release): v<x.y.z>"
git tag -s v<x.y.z> -m "v<x.y.z>"
git log -1 --format='%G? %h %s' && git tag -v v<x.y.z> >/dev/null && echo "tag assinada OK"
```

A tag precisa ser **anotada e assinada** (`-s`) e o commit deve seguir estritamente a skill `commit` (linha única, sem `--trailer`).

Se o usuário escolheu só preparar, pare aqui: entregue a versão, o SHA do commit, as notas, o comando de publicação `git push --atomic origin main v<x.y.z>` e como desfazer **com segurança antes do push** (verificando que `HEAD` é `chore(release): v<x.y.z>`): `git tag -d v<x.y.z> && git reset --soft HEAD~1`.

## 5. Disparar e acompanhar o pipeline

```bash
git push --atomic origin main v<x.y.z>
```

O `--atomic` envia a `main` e a tag juntas, ou nenhuma. A tag dispara o workflow **Release** (`.github/workflows/release.yml`), dividido em 3 jobs com menor privilégio:
1. **`build` (`contents: read`):** valida SemVer estrito, tag anotada, `module.json`, ancestralidade em `origin/main` e seção no `CHANGELOG.md`; roda `make check` e `tools/package.sh`; sobe artifact.
2. **`publish` (`contents: write`):** evita downgrade de `latest` via comparação SemVer, cria a GitHub Release (idempotente em reexecuções).
3. **`verify` (`contents: read`):** baixa o `module.json` servido e o `module.zip` do `download` servido, valida integridade do ZIP e paridade byte a byte do `module.json` interno.

Acompanhe até o fim (aguardando o run aparecer com retry):

```bash
run=""
for i in 1 2 3 4 5 6; do
  run=$(gh run list -R DMBerlin/foundryvtt-module--proscenium --workflow release.yml --branch v<x.y.z> --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)
  [ -n "$run" ] && break
  sleep 3
done
gh run watch "$run" -R DMBerlin/foundryvtt-module--proscenium --exit-status --interval 5 > /dev/null
gh release view v<x.y.z> -R DMBerlin/foundryvtt-module--proscenium --json name,url,assets -q '"\(.name) · \([.assets[].name] | join(", ")) · \(.url)"'
gh api repos/DMBerlin/foundryvtt-module--proscenium/releases/latest -q '"latest=\(.tag_name)"'
curl -fsSL --max-time 20 https://github.com/DMBerlin/foundryvtt-module--proscenium/releases/latest/download/module.json | node -p 'JSON.parse(require("fs").readFileSync(0)).version'
```

### Se o pipeline falhar

Leia o log (`gh run view "$run" --log-failed -R DMBerlin/foundryvtt-module--proscenium`) e classifique:
- **falha transitória** (rede, runner, atraso de propagação no job `verify`): `gh run rerun "$run" --failed` — graças à separação em `build`/`publish`/`verify`, reexecutar falhas não recria a release;
- **falha real** antes de publicar (validação, testes, empacotamento): a tag já é pública e não deve ser movida. Explique a causa ao usuário, corrija na `main` com um commit próprio e publique uma nova versão patch (`<x.y.z+1>`) rodando esta skill de novo. Se a GitHub Release chegou a ser criada incompleta, peça confirmação antes de apagá-la (`gh release delete v<x.y.z> --yes`), mantendo a tag.

## 6. Manifesto e Formulário do Foundry (Add Version)

Entregue a URL do manifesto público para instalação direta no Foundry:
- **Manifest URL (sempre última versão):** `https://github.com/DMBerlin/foundryvtt-module--proscenium/releases/latest/download/module.json`

E, caso o pacote esteja listado em `foundryvtt.com`, entregue os valores prontos para o formulário **Add Version** (lidos do `module.json` publicado):

| Campo | Valor |
|---|---|
| Version Number | `<x.y.z>` |
| Package Manifest URL | `https://github.com/DMBerlin/foundryvtt-module--proscenium/releases/download/v<x.y.z>/module.json` |
| Release Notes URL | `https://github.com/DMBerlin/foundryvtt-module--proscenium/releases/tag/v<x.y.z>` |
| Minimum Core Version | `compatibility.minimum` |
| Verified Core Version | `compatibility.verified` |
| Maximum Core Version | `compatibility.maximum`; em branco se o `module.json` não declarar |

## 7. Entregar

Responda de forma concisa:
- versão, commit e tag;
- link da release e status do workflow;
- versão servida pelo manifesto público (`releases/latest/download/module.json`);
- as notas da versão (`node tools/changelog.mjs notes <x.y.z>`), resumidas se forem longas;
- a tabela do formulário Add Version (fase 6), com os valores reais.
