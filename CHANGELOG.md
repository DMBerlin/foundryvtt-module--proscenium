# Changelog

Mudanças relevantes do módulo **Proscenium**. O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e as versões seguem o [SemVer](https://semver.org/lang/pt-BR/). Cada entrada ocupa uma linha, em português. Cada versão começa com a compatibilidade declarada no `module.json` (Foundry VTT) no momento da release.

<!--
Não edite as seções de versão à mão.
- Novas entradas: `node tools/changelog.mjs add <Added|Changed|Fixed|Security|Removed> "<entrada>"`
- Nova versão: `node tools/changelog.mjs release <x.y.z>` (feito pela skill release).
-->

## Unreleased

## v0.5.0 - 2026-12-12

**Compatibilidade:** Foundry VTT (mínimo 14, verificado 14.370)

### Changed

- Calibração no Canvas redesenhada com Holo-Grid de perspectiva alternável, alças de redimensionamento sempre visíveis nos tokens de Fundo, Meio-Termo e Frente (incluindo ajuste direto da curva com feedback de limite e reversão por `Esc`/cancelamento), controles numéricos recolhidos em `<details>` na HUD e faixa unificada `0–20` de Crescimento em Perspectiva.

## v0.4.0 - 2026-12-10

**Compatibilidade:** Foundry VTT (mínimo 14, verificado 14.370)

### Changed

- O painel de calibração no Canvas pode ser arrastado pelo cabeçalho, movido entre posições da tela e recolhido para liberar espaço no canvas.

## v0.3.1 - 2026-11-29

**Compatibilidade:** Foundry VTT (mínimo 14, verificado 14.370)

### Fixed

- Um plano de movimento cancelado por Ignorar Proscenium ou por uma sincronização da cena não deixa mais dados pendentes no token.
- O histórico de escalas base vazio é removido do token em vez de ficar como lista vazia.

## v0.3.0 - 2026-11-28

**Compatibilidade:** Foundry VTT (mínimo 14, verificado 14.370)

### Added

- Opção por token "Ignorar Proscenium" (flags.proscenium.exclude) na aba Aparência da configuração de token e do protótipo.
- API getScaleAt e hooks proscenium.ready, proscenium.resolveScale e proscenium.sceneSynced para integração com outros módulos.
- Guia de contribuição, política de segurança, código de conduta e templates de issue e pull request.

### Changed

- HUD da calibração com conteúdo escapado, rótulos acessíveis e redesenho limitado a um por quadro.
- A verificação de paridade i18n do make check passa a usar Node em vez de Python.
- toggleGuides da API está depreciado em favor de openCalibration e closeCalibration (remoção prevista para 1.0.0).

### Fixed

- Escala de textura e ordenação (sort) agora derivam do movimento aceito pelo core, sem persistir valores de movimentos rejeitados ou restritos.
- Tokens colados em cenas com Proscenium desativado restauram o tamanho base salvo.
- Regiões criadas já com Zonas de Profundidade recalculam os tokens da cena.
- Falhas de sincronização da cena e de injeção na SceneConfig passam a ser registradas e notificadas.
- Desativar o Proscenium em um token e restaurar a cena são deslocamentos atômicos; se o core vetar, o tamanho base é mantido e o GM é avisado.
- Redimensionamentos via waypoint só alteram o tamanho base quando o token realmente alcança o segmento final do movimento.
- Desfazer (Ctrl+Z) após desativar o Proscenium em um token restaura o tamanho base e reativa o token corretamente.
- Tokens recortados e colados em outra cena preservam o tamanho base; a calibração atualiza a prévia de tokens criados, movidos ou removidos.
- Movimentos retomados após um checkpoint de Região ou executados a partir de um plano não são reescalados e concluem o redimensionamento pendente; Desfazer (Ctrl+Z) de movimentos restaura a perspectiva exata.
- Waypoints parciais herdam campos do waypoint anterior como no core, e `TokenDocument#resize` mantém o centro calculado pelo core.
- `revertRecordedMovement` reajusta a escala da arte para a posição restaurada, e um Desfazer vetado descarta também o histórico de movimento e a remoção do namespace de flags.
- A calibração devolve o foco ao botão de origem depois que a ficha da cena é restaurada.
- Redimensionamentos no meio de um caminho ou em um só eixo mantêm a base correta para o segmento que o core alcançou.
- Recalcular a cena é atômico: um token cujo footprint é vetado mantém a perspectiva anterior e não é contado.
- Reverter um movimento registrado através de um redimensionamento restaura também a base.
- Pressionar Esc logo ao abrir a calibração não deixa mais a ficha da cena recolhida.
- Um movimento interrompido por uma parede, ou planejado e iniciado depois, mantém a base do trecho realmente percorrido.
- Reverter um movimento registrado sem redimensionamento mantém a base, mesmo em tamanhos limitados pela escala mínima.
- Trocar de Token inteiro para Apenas arte mantém o token centrado no mesmo ponto.
- Esc cancela a calibração mesmo com o seletor de forma em foco.
- Um movimento barrado por uma parede em grade mantém a base do trecho em que parou.
- Um redimensionamento planejado é mantido quando outro dono inicia o movimento, inclusive se planejado por campos diretos.
- Reverter um movimento registrado só restaura a base quando aquele movimento a alterou.
- Espaço e Enter acionam os botões do HUD de calibração em vez de pausar o jogo.
- Uma reversão de movimento vetada pode ser repetida e ainda restaura a base; o histórico de bases não tem mais limite fixo.
- Iniciar um redimensionamento planejado mantém espelhamento, escala de arte e ordem editados depois do planejamento.
- Tokens copiados ou criados a partir do protótipo não herdam dados internos de movimento.
- Um redimensionamento parado em um checkpoint de Região mantém a base certa, mesmo quando o próximo waypoint só muda tamanho ou elevação.
- O início de um turno de combate limpa os dados internos de movimento do token junto com o histórico do core.
- Espaço em Opções Avançadas da Configuração de Cena abre a seção em vez de pausar o jogo.
- Um movimento planejado em modo Token inteiro, iniciado depois que o token deixa o Proscenium ou a cena é desativada, usa o tamanho base em vez do tamanho em perspectiva.
- Um movimento em modo Token inteiro retomado após um checkpoint, ou depois de trocar para Apenas arte, usa a geometria sem perspectiva e a âncora com que foi planejado.
- Planos traçados em Apenas arte e iniciados em Token inteiro ganham o tamanho em perspectiva; parar um movimento ou desfazer (Ctrl+Z) não deixa dados de plano obsoletos.
- Planejar um movimento não consome mais um passo de Ctrl+Z, e desfazer não apaga os dados de um plano ativo.
- Desfazer o retorno de um token à perspectiva não deixa mais uma escala base desatualizada.

## v0.2.0 - 2026-11-28

**Compatibilidade:** Foundry VTT (mínimo 14, verificado 14.370)

### Added

- Prévia em tempo real de todos os tokens já presentes na cena durante a calibração de profundidade (somente local no cliente, com reversão automática ao cancelar e persistência ao salvar).

### Fixed

- Recálculo automático dos tokens ao alterar largura, altura ou padding da cena.

## v0.1.0 - 2026-11-28

**Compatibilidade:** Foundry VTT (mínimo 14, verificado 14.370)

### Added

- Perspectiva de profundidade no eixo Z para cenas *Theater of the Mind* no Foundry VTT v14+, 100% agnóstico a sistema e sem dependências externas.
- Escala híbrida inteligente (`width`/`height` em cenas Gridless, `texture.scaleX`/`scaleY` em cenas com grid), preservação de tamanho base e espelhamento, ordenação Z automática (`sort`) e preview em tempo real durante o arrasto de tokens.
- Modo de Calibração Transacional no Canvas com linhas arrastáveis de Fundo e Frente, tokens de referência 1×1 deslizáveis, 3º Token Teste livre com preview de Zonas de Profundidade e HUD flutuante com `Aplicar`/`Salvar`/`Cancelar`/`Esc`.
- Suporte nativo a Zonas de Profundidade via `RegionBehavior` (`proscenium.depthZone`) com modos Escala Fixa, Gradiente Local e Multiplicador, além de localização completa em `en` e `pt-BR`.
- Token Extra opcional na calibração de profundidade com seleção de formato (Circular 1×1, Quadrado 1×1 e Retangular/Corpo Inteiro 1×2).
