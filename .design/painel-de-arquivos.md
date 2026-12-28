# Painel de arquivos ao lado do terminal

| | |
|---|---|
| **Status** | confirmado por Mauro (dono do fork `mrpaiva/playground`), 2026-12-23, na sessão de discovery |
| **Ready to plan?** | 4 fatias clara, 3 delas com defaults assumidos; nada aguarda RFC, spike ou design |
| **Review** | duas semanas depois do merge de `FilePanel` no fork - Mauro, dono do fork e único usuário |

**Como ler.** De Resumo até Em aberto está o design em que nos alinhamos. Fatias corta o trabalho: uma seção por fatia, com suas regras, seu contrato e os dados que importam. A spec de cada feature parte da sua fatia e detalha o resto contra o código.

## Resumo

Hoje, um Ctrl+clique num caminho impresso pelo agente abre o arquivo no app padrão do Windows. Como `.md` não tem associação, cai sempre na janela "Abrir com". Este design abre arquivos de texto num painel à direita do terminal, na direção Agents, só para leitura, com markdown renderizado e diagramas mermaid. O comportamento segue o Orca (`stablyai/orca`, app open source de agentes que Mauro usa como referência). O design não traz edição nem visualizadores de imagem ou PDF, e o trabalho fica só no fork.

1. O Ctrl+clique num arquivo de texto abre uma aba no painel. Qualquer outro alvo segue o caminho de hoje, e um gesto novo, Shift+Ctrl+clique, força o app do sistema.
2. O painel lê qualquer caminho absoluto, dentro ou fora da worktree, até 1 MB.
3. Markdown é renderizado inerte, com diagramas desenhados sob demanda. O mesmo visualizador passa a renderizar `.md` na direção Files.
4. As abas pertencem à pasta de trabalho da sessão, se atualizam quando o agente reescreve o arquivo e voltam quando o app reinicia.

**O que é caro errar:** o que o main aceita ler para o renderer (D2) e a identidade de uma aba (D3). As duas coisas viram config persistida e superfície de leitura de disco; mudar depois significa migrar abas salvas e reauditar quem chama.

## Contexto e problema

**Onde o projeto está.** O Playground está em uso diário. O upstream é `obogoni/playground`, mantido por Otávio Bogoni (autor do app). Este trabalho é do fork `mrpaiva/playground` e não vai ser proposto ao upstream nesta rodada.

**Quem não consegue fazer isso hoje.** Mauro, dono do fork, lê dezenas de vezes por dia arquivos que os agentes escrevem: planos, specs e revisões em `.md`, e às vezes código. Muitos ficam fora da worktree, como `~/.claude/plans` ou o scratchpad.

**O que ele faz no lugar.** Um Ctrl+clique no terminal leva ao app padrão (feature `terminal-links`, a que tornou caminhos clicáveis). Para `.md`, o Windows abre a janela "Abrir com" (`src/main/link-opener.ts:124`), e o arquivo é lido em outro programa, como código-fonte e sem diagramas. A outra saída é a direção Files, que tira o terminal da tela, só enxerga a worktree selecionada (`src/main/file-reader.ts:19`) e mostra `.md` como fonte.

**O custo.** Mauro passou a evitar o clique. Ele deixa de ler o que o agente escreveu porque abrir outro programa custa demais. Associar `.md` ao VS Code foi considerado e recusado, porque não resolve sair do app.

**O que este design reaproveita.** Reaproveita o visualizador Monaco só de leitura da direção Files, as regras inertes de `src/renderer/src/lib/markdown.ts`, a detecção de links do terminal e o porte de watch que já trata nomes curtos do Windows. A direção Files (feature `files-explore`: árvore da worktree e abas Monaco) mantém as abas em memória, sem restauração, e continua confinada à worktree.

## Como saberemos que funcionou

| O que observar | Meta | Como medir |
|---|---|---|
| Ctrl+cliques em arquivos impressos pelo agente | voltar ao hábito de dezenas por dia, em duas semanas | relato do Mauro na revisão; nada é instrumentado num app de um usuário |
| Janela "Abrir com" para arquivo de texto | nenhuma, desde o primeiro dia | relato do Mauro na revisão |
| `.md` de agente lido em outro programa | nenhum, em duas semanas | relato do Mauro na revisão |

**Sinais de que está dando errado:**

- O VS Code continua sendo aberto para ler um `.md`, porque um diagrama não desenhou.
- A aba mostra uma versão velha depois que o agente reescreveu o arquivo.
- O ponto de leitura pula para o topo a cada reescrita.

## Escopo

**Dentro**

- Painel à direita do terminal, na direção Agents, aberto por Ctrl+clique.
- Abas por pasta de trabalho, com repetição evitada, menu de aba, largura ajustável e restauração no reinício.
- Pulo para a linha de `:linha[:coluna]`.
- Markdown renderizado só para leitura, com mermaid (com zoom e arraste), front matter, âncoras e links entre `.md`. Botão para alternar com o fonte.
- O mesmo markdown renderizado nas abas da direção Files.
- Atualização ao vivo, mantendo o ponto de leitura, e aba riscada quando o arquivo é apagado.

**Fora**

| Fica de fora | Por quê / onde cai |
|---|---|
| Editar ou salvar | decisão do Mauro: o agente escreve, o painel lê |
| Imagens locais dentro do markdown | exige abrir `img-src` na CSP; próxima rodada |
| HTML cru sanitizado (`<details>`) | próxima rodada; hoje vira texto (D1) |
| Imagem, PDF e binário no painel | vão para o app padrão, como hoje (decisão do Mauro) |
| Abas temporárias (preview) | o Orca abre abas fixas a partir do terminal |
| Divisões arbitrárias, arrastar abas entre painéis | é a alternativa mais pesada, abaixo |
| Abrir pelo painel via árvore ou busca | não pedido; abre-se pelo terminal e por links no `.md` |
| Restaurar a posição de rolagem | o Orca também não restaura |
| Proposta ao upstream | só no fork |

**Não muda:** `files:read` (continua confinado à worktree), `links:openPath`, `links:openFileUrl`, `links:openUrl`, `links:probe`, e o `renderMarkdown` dos comentários de PR.

## Como funciona

### Visão geral

```mermaid
flowchart LR
  T[Terminal do agente] -- Ctrl+clique --> R{links:target no main}
  T -- Shift+Ctrl+clique, gesto novo --> O[links:openPath ou links:openFileUrl, como hoje: app padrão ou Explorer]
  R -- texto até 1 MB --> P[FilePanel: aba da pasta de trabalho]
  R -- pasta, binário, imagem, PDF, maior que 1 MB --> O
  R -- não existe --> X[toast]
  P -- panel:read --> V{.md?}
  V -- sim --> M[MarkdownView]
  V -- não --> C[CodeViewer Monaco]
  W[panel:changed] -- aba ativa mudou no disco --> P
  M -- link .md relativo --> P
```

- O main classifica o alvo do clique e devolve o caminho real. O renderer decide onde abrir (D5).
- O painel lê pelo caminho absoluto (D2) e escolhe o visualizador pela extensão.
- O watch acompanha só a aba ativa. As outras abas são relidas quando aparecem.
- Um link para outro `.md` volta ao painel como uma nova aba.

### Modelo de dados

Nada vai para banco. O único estado novo fica na config do app.

| Registro | Papel | Novo? | Detalhe em |
|---|---|---|---|
| `AppConfig.ui.filePanel` | abas, aba ativa e largura do painel por pasta de trabalho | novo | [FilePanelRestore](#filepanelrestore) |
| `FileContent` | o que uma leitura devolve: texto, binário, grande demais, ausente, erro | existe | [FilePanel](#filepanel) |

### Vocabulário

| Termo | Significa |
|---|---|
| **painel** | a coluna à direita do terminal na direção Agents, com abas de arquivo |
| **pasta de trabalho** | a worktree que a sessão segue, senão a pasta onde foi lançada (`workCwdOf`) |
| **caminho real** | o caminho absoluto na forma longa do Windows, sem nomes curtos 8.3 como `MAUROP~1`, comparado sem distinguir maiúsculas |

### Alternativa mais pesada

O sistema do Orca: qualquer conteúdo (terminal, editor, diff, navegador) vive em grupos de abas que se dividem numa árvore de layout, por worktree.

- **Por que não agora:** as direções do Playground têm layouts fixos, e só existe um par pedido, terminal e arquivo.
- **Quando vence:** quando for preciso pôr um diff, um PR ou um segundo terminal ao lado do agente.
- **O que este design não sobrevive:** um segundo tipo de conteúdo no painel. A aba só sabe ser arquivo; um diff ao lado do terminal pediria um modelo de aba com tipo, e as abas salvas precisariam de migração.

## Decisões-chave

As decisões difíceis de reverter. As fatias as citam pelo código.

| | Decisão | Fatias que afeta |
|---|---|---|
| D1 | Markdown inerte | MarkdownView |
| D2 | Leitura por caminho absoluto, só texto | FilePanel, FilePanelWatch |
| D3 | Uma aba é um caminho real | FilePanel, FilePanelWatch, FilePanelRestore |
| D4 | Abas da pasta de trabalho, restauradas | FilePanel, FilePanelRestore |
| D5 | O main classifica, o renderer posiciona | FilePanel |
| D6 | Costura fina nos arquivos do upstream | MarkdownView, FilePanel, FilePanelWatch, FilePanelRestore |

### D1 — Markdown inerte

**Regra.** Um `.md` aberto nunca executa nada e nunca navega a janela. HTML cru aparece como texto, um link nunca carrega `href`, e todo SVG de diagrama passa por um sanitizador antes de entrar na página.

**Consequência.** Um `<details>` escrito pelo agente aparece como texto até a rodada que traz HTML sanitizado. Um link para `https` vai ao navegador pelo caminho que os comentários de PR já usam.

**Cuidado.** O `renderMarkdown` atual é a regra de partida, mas foi feito para comentários de terceiros. A fatia `MarkdownView` acrescenta âncoras, links relativos e front matter sem mudar o que os comentários de PR mostram.

### D2 — Leitura por caminho absoluto, só texto

**Regra.** O painel lê qualquer arquivo pelo caminho absoluto, devolvendo o mesmo `FileContent` da direção Files: texto até 1 MB e sem byte nulo nos primeiros 8.000; o resto chega como binário ou grande demais. Imagem e PDF são reconhecidos pela extensão, inclusive `.svg`, e nunca contam como texto, mesmo sem byte nulo.

**Consequência.** Arquivos em `~/.claude/plans`, no scratchpad ou em outra worktree abrem igual. A leitura existe só para o painel.

**Cuidado.** Não alargar `files:read`: a direção Files depende de ele recusar o que fica fora da worktree.

### D3 — Uma aba é um caminho real

**Regra.** Duas grafias do mesmo arquivo são uma aba só. A identidade é o caminho real: forma longa, separador normalizado, sem distinguir maiúsculas.

**Consequência.** O Claude Code imprime `file:///C:/Users/MAUROP%7E1/...`; o mesmo arquivo clicado numa linha com o nome longo reaproveita a aba. As abas salvas guardam o caminho real.

**Cuidado.** O watch precisa da forma longa: no Windows, `fs.watch` num caminho com nome curto derruba o processo no primeiro evento (`src/main/watch-port.ts`, issue #121).

### D4 — Abas da pasta de trabalho, restauradas

**Regra.** O conjunto de abas pertence à pasta de trabalho, não à sessão. Duas sessões na mesma worktree veem as mesmas abas. O conjunto volta quando o app reinicia.

**Consequência.** A direção Files mantém suas próprias abas, em memória e sem restauração, como decidido em `files-explore`. Os dois conjuntos não se misturam.

**Alternativa.** Abas por sessão vencem se duas sessões numa mesma worktree costumarem ler coisas diferentes.

### D5 — O main classifica, o renderer posiciona

**Regra.** O main resolve o texto clicado num caminho real e diz se é texto, outro alvo ou inexistente. O renderer decide entre painel e app padrão. Os handlers que abrem com o sistema não mudam.

**Consequência.** Para um alvo `external`, o terminal chama o mesmo handler que chama hoje: `links:openPath` para caminho impresso, `links:openFileUrl` para link OSC 8. Um alvo que deixa de ser texto entre o clique e a leitura cai no placeholder da aba, não num erro.

### D6 — Costura fina nos arquivos do upstream

**Regra.** O painel vive em componentes e módulos novos. A direção Agents, o terminal, o link-opener e a config recebem só a costura mínima: um slot, um desvio, um campo.

**Consequência.** Cada sincronização com o upstream conflita no menor número de linhas possível. Esses arquivos são editados todo mês por três autores (Otávio, Vinicius, Mauro).

## Em aberto

O que precisa de alguém antes do lançamento.

| Item | Onde está | Bloqueia | Onde |
|---|---|---|---|
| Como `pele` (renderizador de diagramas mermaid, default de `MarkdownView`) reporta um erro de sintaxe: a página de segurança sugere que `render` lança um `PeleError`, mas a página da API não foi lida | não verificado | nada; a spec confere na documentação da API | [MarkdownView](#markdownview) |

## Fatias

| Fatia | Entrega | Status |
|---|---|---|
| [MarkdownView](#markdownview) | `.md` renderizado com mermaid nas abas da direção Files | clara — 3 defaults assumidos |
| [FilePanel](#filepanel) | Ctrl+clique abre arquivos de texto no painel ao lado do terminal | clara — 3 defaults assumidos |
| [FilePanelWatch](#filepanelwatch) | abas atualizam quando o agente reescreve, e ficam riscadas quando ele apaga | clara — 1 default assumido |
| [FilePanelRestore](#filepanelrestore) | abas, modo e largura voltam quando o app reinicia | clara |

**Ordem:** MarkdownView → FilePanel → FilePanelWatch → FilePanelRestore. `FilePanel` pode começar em paralelo com `MarkdownView`, mostrando todo arquivo no Monaco até as duas se encontrarem. Entre `FilePanel` e `FilePanelWatch`, uma aba não se atualiza sozinha; fechar e reabrir relê. Isso pode ir para o fork.

**Já resolvido pelo código existente** (não é tarefa):

- URL `https` clicada → navegador (`links:openUrl`).
- Pasta, binário ou "Abrir com" → `links:openPath`.
- Caminho relativo → resolvido contra a pasta onde a sessão foi lançada (`link-opener`).
- Só sublinha caminho que existe → `links:probe`.

**Deixado para a spec** (derivável do repositório, tudo como `files:*` e `ui.files` fazem): nomes de canais IPC e de campos, estilos de aba como `FileTabs`, limites mínimos de largura como a barra lateral.

---

### MarkdownView

> **Entrega:** um `.md` aberto numa aba aparece renderizado, só para leitura, com diagramas mermaid que abrem em zoom, e um botão alterna para o fonte no Monaco.
> **Status:** clara — 3 defaults assumidos · **Aplica:** D1 (Markdown inerte), D6 (Costura fina nos arquivos do upstream) · **Depende de:** nada

**Comportamento**

| Situação | O que acontece |
|---|---|
| `.md` aberto, na direção Files ou no painel | renderizado; o botão Fonte/Renderizado troca para o Monaco e volta |
| bloco ` ```mermaid ` válido | diagrama desenhado com as cores do tema; trocar o tema recolore sem redesenhar |
| bloco mermaid com erro de sintaxe | "Erro no diagrama" com a mensagem, e o fonte do bloco logo abaixo; o resto do documento renderiza |
| documento sem bloco mermaid | o renderizador de diagramas nem é carregado |
| clique num diagrama desenhado | abre um visualizador na janela inteira, com zoom pela roda e arraste; Esc fecha (decisão do Mauro: zoom entra nesta rodada) |
| front matter YAML no topo | um bloco recolhível, não texto solto |
| link `#âncora`, `.md` relativo, `https` | rola até o título; pede ao hospedeiro para abrir o arquivo (painel: aba do painel; Files: aba da worktree); vai ao navegador |
| na direção Files, link `.md` que sai da worktree (`../outra/x.md`) | abre com o app do sistema, porque `files:read` continua confinado |

**Contrato**

`MarkdownView` recebe o texto e o caminho do documento, e devolve ao hospedeiro dois pedidos: abrir um arquivo (caminho resolvido contra o documento, mais a âncora) e abrir uma URL. É a interface que a direção Files e o painel chamam.

**Alternativas consideradas**

- `mermaid` (a biblioteca de referência) no lugar de `pele` — vence se o desenho tiver que ser idêntico ao do GitHub. Custa renderização assíncrona, pacote maior e um histórico de CVEs de XSS, inclusive em 2026.
- `react-markdown`, como o Orca usa — vence se cada nó precisar ser um componente React com interação própria. Hoje `markdown-it` já está no repositório com as regras inertes, e empate perde para o que existe.

**Em aberto — defaults assumidos**

1. Qual renderizador de diagramas. **Default: `pele`, carregado sob demanda e com sanitizador no SVG.** É a escolha do Orca: MIT, síncrono, temas por variáveis CSS, sem scripts nem handlers na saída. O layout difere do mermaid.js.
2. Destaque de código nos blocos cercados. **Default: o colorizador do Monaco, que já está no pacote.** Evita um segundo destacador.
3. Estado recolhido do front matter. **Default: não é salvo.** Ninguém pediu.

---

### FilePanel

> **Entrega:** um Ctrl+clique num arquivo de texto impresso pelo agente abre uma aba no painel à direita do terminal.
> **Status:** clara — 3 defaults assumidos · **Aplica:** D2 (Leitura por caminho absoluto, só texto), D3 (Uma aba é um caminho real), D4 (Abas da pasta de trabalho, restauradas), D5 (O main classifica, o renderer posiciona), D6 (Costura fina nos arquivos do upstream) · **Depende de:** nada; antes de `MarkdownView`, todo `.md` abre no Monaco, e o modo renderizado chega com ela

**Comportamento**

| Situação | O que acontece |
|---|---|
| Ctrl+clique num arquivo de texto, dentro ou fora da worktree | abre uma aba; se o painel estava fechado, ele aparece; o foco vai para a aba |
| o arquivo já está aberto, com outra grafia ou não | a aba existente fica ativa e pisca (D3) |
| caminho com `:42` ou `:42:7` | código: rola até a linha 42 e a marca; `.md`: a aba passa para o fonte e rola, porque só o Monaco pula para uma linha |
| pasta, binário, imagem ou PDF (pela extensão, inclusive `.svg`), maior que 1 MB | o caminho de hoje: Explorer, app padrão ou "Abrir com" |
| Shift+Ctrl+clique, gesto novo | abre com o app do sistema, mesmo para texto; hoje esse gesto vai para o agente, e esta fatia passa a interceptá-lo sobre um link |
| fechar a última aba | o painel some e o terminal volta à largura toda |
| trocar para uma sessão de outra pasta de trabalho | o painel mostra as abas daquela pasta, ou some se ela não tiver nenhuma |

O menu de cada aba tem Fechar, Fechar outras, Fechar todas e Copiar caminho.

**Contrato**

`links:target` `{ cwd, pathText }` ou `{ fileUrl }` → `{ kind: 'text', path, line?, col? }` · `{ kind: 'external' }` · `{ kind: 'missing' }` — o terminal; `path` é o caminho real (D3).
`panel:read` `{ path }` → `FileContent` — o painel (D2).

**Alternativas consideradas**

- Clique simples com menu de ações, o padrão do Orca — vence se o Ctrl+clique incomodar. A feature `terminal-links` recusou isso porque o clique simples pertence à interface do agente.
- Sem Shift+Ctrl+clique — vence se o gesto atrapalhar o agente. `terminal-links` o recusou no upstream ("um gesto, um destino"); no fork, Mauro o aceitou, como no Orca.

**Em aberto — defaults assumidos**

1. Largura inicial. **Default: metade da área de detalhe, como o Orca.**
2. Foco depois de abrir. **Default: vai para a aba, como o Orca.** Clicar no terminal o devolve.
3. Limite de abas. **Default: nenhum, como o Orca.**

---

### FilePanelWatch

> **Entrega:** a aba ativa se atualiza quando o agente reescreve o arquivo, sem perder o ponto de leitura, e fica riscada quando o arquivo é apagado.
> **Status:** clara — 1 default assumido · **Aplica:** D2 (Leitura por caminho absoluto, só texto), D3 (Uma aba é um caminho real), D6 (Costura fina nos arquivos do upstream) · **Depende de:** FilePanel

**Comportamento**

| Situação | O que acontece |
|---|---|
| o agente reescreve o arquivo da aba ativa | o conteúdo troca em menos de um segundo; no renderizado, o bloco que estava no topo da tela continua lá; no Monaco, a linha |
| uma aba não ativa muda | é relida quando volta a aparecer |
| o arquivo é apagado | a aba fica, com o nome riscado e o último conteúdo; se o arquivo voltar, a aba volta ao normal |
| o arquivo passa de 1 MB ou vira binário | a aba mostra o placeholder com tamanho e tipo |
| o caminho veio com nome curto 8.3 | o watch usa a forma longa (D3) |

**Contrato**

`panel:watch` `{ path }` ou `null` — o painel, a cada troca de aba ativa.
Evento `panel:changed` `{ path, exists }` — o painel relê ou risca a aba.

**Em aberto — defaults assumidos**

1. O que observar. **Default: a pasta do arquivo ativo, sem recursão, filtrando pelo nome.** Uma escrita por substituição (gravar num temporário e renomear) deixaria órfão um watch posto no próprio arquivo.

---

### FilePanelRestore

> **Entrega:** ao reiniciar o app, cada pasta de trabalho recupera suas abas, a aba ativa, o modo de cada uma e a largura do painel.
> **Status:** clara · **Aplica:** D3 (Uma aba é um caminho real), D4 (Abas da pasta de trabalho, restauradas), D6 (Costura fina nos arquivos do upstream) · **Depende de:** FilePanel

**Comportamento**

| Situação | O que acontece |
|---|---|
| reinício do app | abas, aba ativa, modo (renderizado ou fonte) e largura voltam; a rolagem não |
| aba salva de um arquivo que não existe mais | volta riscada, dizendo que o arquivo não existe mais |
| a pasta de trabalho não existe mais no disco (worktree removida ou pasta apagada) | a entrada é descartada no próximo salvamento |
| config salva antes desta feature | painel fechado; nada quebra |

**Dados**

`AppConfig.ui` ganha `filePanel`.

| Campo | O que significa |
|---|---|
| `ui.filePanel[pasta de trabalho]` | a chave é o caminho da pasta de trabalho, como `ui.files` faz com a worktree |
| `ui.filePanel[…].tabs[].path` | o caminho real (D3); é a identidade da aba |
| `ui.filePanel[…].tabs[].view` | `rendered` ou `source`; só vale para `.md` |
| `ui.filePanel[…].active` | o caminho real da aba ativa; ausente = a primeira |
| `ui.filePanel[…].width` | a largura salva; ausente = metade da área |

## Migração

Nenhum passo. O campo novo é opcional, e uma config sem ele abre com o painel fechado.

## Referências

### O que aprendemos com quem já fez

Lido no código do Orca (`stablyai/orca`, MIT, commit `0e485ac6`, em 2026-12-23).

| Prática do Orca | Aqui? | Por quê |
|---|---|---|
| Abrir ao lado do terminal de origem, nunca cobrindo o agente | sim | é o pedido |
| Arquivo já aberto reaproveita a aba e pisca | sim | evita abas duplicadas |
| `.md` com linha passa para o fonte | sim | só o Monaco pula para linha |
| Manter o ponto de leitura por bloco, não por pixel | sim | reescritas do agente são constantes |
| Aba riscada quando o arquivo some | sim | permite restaurar abas sem mostrar conteúdo de um arquivo apagado |
| `pele` com sanitizador no SVG, carregado sob demanda | sim | default de `MarkdownView` |
| Editor rico TipTap como modo padrão | não | aqui é só leitura |
| Limites de 600 KB e 8 MB para markdown grande | não | o teto de 1 MB da leitura já cobre |
| Visualizadores de imagem e PDF | não | vão para o app padrão |

- `.specs/features/terminal-links/spec.md` — como o Ctrl+clique e a janela "Abrir com" funcionam hoje.
- `.specs/features/files-explore/spec.md` — só leitura e abas sem restauração na direção Files.
- [README do pele 1.13.0](https://cdn.jsdelivr.net/npm/pele@1.13.0/README.md) e [página de segurança](https://pele.run/security), lidos em 2026-12-23 — API síncrona, `pele/lazy`, temas por variáveis CSS, saída sem scripts, gancho `sanitize`.
- [Segurança do mermaid](https://mermaid.js.org/config/usage) — `securityLevel` e o histórico de XSS; só os resultados de busca foram lidos, a página não foi relida.
