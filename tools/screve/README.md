# Screve

Um processador de texto para histórias: o texto à vista, e por baixo o que só o autor sabe.
Interface em português e inglês. Cada texto tem a sua língua, independente da língua da interface.

*A word processor for stories: the text on the page, and underneath it what only the author knows.
Interface in Portuguese and English. Open `index.html` in Chrome or Edge on a computer.*

## Abrir

Está em <https://armatita.github.io/fantoma-tools/tools/screve/>. Usa o Chrome ou o Edge, num computador.
**Ficheiro → Instalar o Screve** (ou o ícone à direita do endereço) dá-lhe um ícone e uma janela próprios.
Depois da primeira visita funciona sem rede.

Também se pode abrir o `index.html` diretamente do disco. Faz tudo menos instalar-se.

Os textos ficam no browser, no endereço onde abriste a página. A mesma página aberta de outro sítio
(o ficheiro no disco, ou o site) tem outro armazenamento. Para não depender disso, usa
**Ficheiro → Guardar numa pasta**: o Screve grava lá sozinho a partir daí, e a pasta pode ser aberta de qualquer lado.

## O que faz

- **Manuscrito**: o texto dividido em cenas. Importa `.md` e `.txt` e exporta `.md` sem mudar o que não mudaste.
- **Só tu vês**: notas de cada cena, personagens, locais, cronologia, mundo e ciência. Nada disto vai no texto exportado.
- **Leitores**: primeiro leitor, revisor de língua, auditor de continuidade, cientista, leitor de revista e mentor.
  Mudam-se, duplicam-se e criam-se outros. Cada um recebe só o que deixares, e vê-se exatamente o quê antes de pedir.
- **Relatórios**: o que cada leitor escreveu, numa página para ler com calma. Imprimem-se ou guardam-se em `.md`, um ou vários juntos.
- **Notas**: ao lado do manuscrito, presas à passagem, e numa lista. Quatro respostas: corrigido, intencional,
  intencional mas não funciona, o leitor enganou-se. Uma nota cuja citação não existe no texto fica à parte.
- **Histórico**: uma versão quando começas a escrever, outra a cada dez minutos de trabalho, e sempre antes de apagar,
  juntar, dividir, mover ou repor. ⌘S / Ctrl+S marca uma versão. Repõe-se uma cena ou o texto inteiro.
- **Dois separadores**: o que muda num aparece no outro. Se ambos mudarem ao mesmo tempo, o Screve pergunta.
- **Cópias**: um ficheiro com um texto, ou com todos, incluindo relatórios, notas, imagens e Histórico. Serve para guardar noutro lado
  e para levar os textos de um browser para outro. O Screve lembra quando passam sete dias sem cópia, a não ser que o texto esteja numa pasta.

A página está proibida de fazer ligações de rede (`connect-src 'none'`).

## Pedir uma leitura

O Screve não fala com nenhuma IA. Prepara o pedido e recebe a resposta, de uma de duas maneiras:

- **À mão**: *Copiar pedido*, colar numa conversa nova com a IA que quiseres, e trazer a resposta com *Colar resposta*.
- **Com um agente** (Claude Code, por exemplo): *Pedir pela pasta*, abrir o agente na pasta do texto e dizer-lhe
  *“Lê o AGENTS.md desta pasta e responde aos pedidos que estão em requests/, cada um com um leitor novo.”*
  Com o Screve aberto, os relatórios aparecem sozinhos.

O leitor não reescreve. Pode sugerir a correção de poucas palavras, que só entra no texto se carregares em *Aplicar*.
Sugestões maiores são postas de lado.

Pela pasta, o agente tem os outros ficheiros ao alcance. O `AGENTS.md` diz-lhe que leia só o pedido, mas é uma regra, não uma barreira.
Se um leitor não pode mesmo saber nada, usa a primeira maneira.

## A pasta de um texto

```
story.json            título, língua, ordem das cenas
scenes/01-….md        uma cena por ficheiro: notas em JSON entre duas linhas ---, depois o texto
layers/*.json         personagens, locais, cronologia, mundo
assets/               imagens e documentos
reports/*.md          os relatórios, para ler em qualquer lado (muda-se no Screve, não aqui)
review/*.json         leitores, pedidos, relatórios e notas
requests/             pedidos à espera; os respondidos passam para requests/answered/
inbox/                onde o agente deixa a resposta; o Screve recolhe-a e apaga o ficheiro
AGENTS.md             instruções para o agente (podes mudá-las)
```

Os ficheiros podem ser mudados fora do Screve. Se só a pasta mudou, o Screve lê-a (e guarda no Histórico o que tinha).
Se mudaram os dois lados, pergunta. Se um ficheiro não se consegue ler, não grava por cima.

**Abrir pasta de um texto** também abre as pastas do Palimpsest, o protótipo de onde o Screve nasceu. Entram como texto novo e a pasta original não é alterada.

O Histórico não vai para a pasta: está no browser e nas cópias.

## Código

Sem dependências e sem compilação.

- `core.js`: ler e juntar textos, cenas, versões, comparação, formato da pasta. Sem interface.
- `readers.js`: o papel de cada leitor e o texto dos pedidos, nas duas línguas.
- `review.js`: montar pedidos, ler respostas, prender notas ao texto. Sem interface.
- `app.js`: interface, gravação, separadores, pasta.
- `i18n.js`: todas as frases, nas duas línguas.
- `sw.js` e `manifest.webmanifest`: uso sem rede e instalação, com a estratégia de `shared/sw-core.js`.
  Quando mudares algum ficheiro, sobe a versão em `sw.js`.
- `tests.html`: abre-se no browser e corre os testes de `core.js` e `review.js`.

Os textos de teste são inventados. Não ponhas histórias verdadeiras neste repositório.
