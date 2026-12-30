# Clearcote em PCs com AMD e NVIDIA

Análise de 29/12/2026, Clearcote 158.0.8127.107. As melhorias 1, 2 e 3 foram feitas em 30/12/2026:
medidas em `src/engine/README.md`, "O navegador usa a placa declarada". O resto continua como estava.

Cada afirmação diz de onde veio:

- **Medido:** visto no navegador de verdade, num notebook com Intel UHD (9A60) e NVIDIA RTX 3050 Laptop (25A2).
  Para desenhar pela NVIDIA, o navegador foi aberto com `--force_high_performance_gpu`.
- **Conferido:** lido no código ou na [tabela de placas do Chrome](https://dawn.googlesource.com/dawn/+/HEAD/src/dawn/gpu_info.json).
- **Provável:** dedução. Precisa do teste no PC certo.

Nenhum PC com AMD foi testado, nem um só com NVIDIA.

## Resumo

| Situação | Resultado |
|---|---|
| NVIDIA desenhando, perfil declara NVIDIA | Coerente nos valores comparados, fora a falha do motor descrita no ponto 1 (medido) |
| Nomes e gerações de todas as placas de `identity.js` | Certos: `gen-12lp`, `ampere` e `rdna-2` (conferido) |
| NVIDIA desenhando, perfil declara Intel | **Contradição que um site consegue provar** (medido) |
| AMD desenhando, perfil declara AMD | Não testado |

## Pontos frágeis, do mais grave ao menos grave

### 1. O Clearcote não tem recursos de WebGPU que o Chrome tem (medido, em qualquer placa)

O Chrome 159 deste PC mostra `shader-f16`, `subgroups` e `subgroup-size-control`. O Clearcote não mostra nenhum dos três, na
Intel e na NVIDIA, nem aberto sem nenhuma opção nossa. Um site pode estranhar um "Chrome" numa placa moderna sem eles.

O Chrome traz o `dxcompiler.dll`, e o Clearcote não. Copiar esse arquivo para a pasta do motor não mudou nada, então a causa
provável é a forma como ele foi compilado. **Só o projeto Clearcote pode corrigir.** O laboratório não vê isto hoje, porque só lê
fabricante e geração.

`primitive-index` e `atomic-vec2u-min-max` também faltaram, mas podem ser só a diferença entre as versões 158 e 159.

### 2. A marca é deduzida, não medida (`pc.js`, `MAKERS`)

`describePc` escolhe Intel, depois AMD, depois NVIDIA, entre as placas com tela ativa. O navegador pode usar outra:

- **PC de mesa com um monitor em cada placa:** declara a integrada, mas pode desenhar pela dedicada (provável).
- **Notebook com "Alto desempenho" escolhido no Windows** para o `chrome.exe`: declara Intel e desenha pela NVIDIA (provável).

Quando a marca erra, a placa verdadeira aparece por outros valores:

| Valor | Intel real | NVIDIA real | Perfil "Intel" desenhado pela NVIDIA |
|---|---|---|---|
| WebGPU `subgroupMinSize` / `subgroupMaxSize` | 8 / 16 | 32 / 32 | **32 / 32** |
| WebGL `MAX_VERTEX_UNIFORM_VECTORS` | 4096 | 4095 | **4095** |

O laboratório aprova esse caso, porque WebGL e WebGPU repetem a mesma marca falsa.

### 3. A geração real pode não ser a declarada (`identity.js`, `GENERATION`)

Todo perfil declara uma geração por marca. Marca certa com geração diferente ainda pode aparecer:

- **AMD antiga** (Vega em Ryzen 4000 e 5000, ids `1636` e `1638`): o Chrome diz `gcn-5`, e nós dizemos `rdna-2`. O tamanho de
  subgrupo da Vega é 64, e o da RDNA começa em 32 (provável).
- **AMD nova** (`rdna-3`, `rdna-4`) e **NVIDIA** `pascal`, `turing`, `lovelace` ou `blackwell`: dizemos `rdna-2` ou `ampere`.
  Desempenho, recursos e formatos de vídeo podem não combinar (provável).
- **PC de mesa AMD só com vídeo integrado:** declara RX 6600 ou 6700 XT, com desempenho muito menor (provável).

### 4. Pouca variedade em AMD e NVIDIA (medido em 20 mil sementes, tela 1920x1080 em 100%)

| Marca | Notebook: placas / computadores | Mesa: placas / computadores |
|---|---|---|
| Intel | 6 / 16 | 3 / 10 |
| AMD | **1 / 4** | 2 / 8 |
| NVIDIA | **2 / 5** | 5 / 10 |

Num notebook AMD, todos os perfis mostram a mesma placa. Isso não denuncia nada sozinho, mas separa menos os perfis.

### 5. Marca desconhecida (`maker: null`)

- Vale para vídeo básico, área de trabalho remota, placa virtual e Snapdragon. Mostramos a placa verdadeira.
- Numa Intel, o WebGPU volta a dizer `gen-12-lp`, grafia que o Chrome não usa (medido). A correção de hoje só entra quando a
  marca é conhecida.
- Processador e memória continuam saindo da tabela Intel, mesmo num PC de outra marca (conferido).

### 6. Bateria de nobreak

Um nobreak ligado por USB pode aparecer em `Win32_Battery`, e o PC de mesa passaria a declarar placa de notebook (provável).

## Checklist

Versão simples, só com fotos: `docs/teste-em-outro-pc.md`.

Faça tudo no Chrome real e no perfil, no mesmo PC. O Chrome é a referência. Anote os dois valores.

### Preparar

- [ ] Anotar: modelo do PC, placa, id da placa (Gerenciador de Dispositivos → placa → Detalhes → IDs de Hardware), versão do driver, versão do Windows.
- [ ] Anotar: notebook ou mesa, monitores, em qual placa cada monitor está ligado, escala da tela.
- [ ] Atualizar o Google Chrome e instalar o Ads Profiles.
- [ ] Criar 3 perfis novos, sem proxy, no Clearcote.
- [ ] Se for possível rodar o código, guardar também:
      `LAB_OUT=resultado MOTOR_PATH=<chrome.exe do Clearcote> node src/engine/lab/run.js chrome produto:a produto:b`
      e os relatórios de `npm run check:external -- --chrome` e `npm run check:external`.

### Em qualquer PC

- [ ] O perfil abre em menos de 20 s, e a janela não pisca nem fica preta.
- [ ] `chrome://gpu`: "WebGL" e "WebGPU" com aceleração por hardware. Anotar qual GPU está marcada como **ACTIVE**.
- [ ] A marca ACTIVE é a mesma que o perfil declara em `browserleaks.com/webgl`. **Se não for, é o ponto 2: reprovado.**
- [ ] WebGL: anotar `Max Vertex Uniform Vectors` no Chrome e no perfil. Precisam ser iguais.
- [ ] WebGPU, no console (F12) de qualquer site `https`, colar e comparar com o Chrome:
      `const a = await navigator.gpu.requestAdapter(); const { vendor, architecture, subgroupMinSize, subgroupMaxSize } = a.info; console.log(vendor, architecture, subgroupMinSize, subgroupMaxSize, [...a.features].sort().join())`
- [ ] Marca e subgrupos iguais aos do Chrome. Faltar `shader-f16` e `subgroups` é a falha conhecida do ponto 1.
- [ ] Se a geração do Chrome for diferente da do perfil, anotar as duas (ponto 3).
- [ ] Fechar e reabrir: placa, processador, memória e tela iguais aos de antes.
- [ ] Os 3 perfis: anotar quantos repetem a mesma placa (ponto 4).
- [ ] Um vídeo do YouTube em 1080p toca sem travar.
- [ ] Mudar a escala do Windows (100%, 125%, 150%), reabrir: a página não fica borrada, e o programa avisa se a identidade mudou.

### Só no PC com AMD

- [ ] O texto da placa segue `ANGLE (AMD, AMD Radeon ... (0x0000XXXX) Direct3D11 vs_5_0 ps_5_0, D3D11)` no Chrome real. Copiar o texto inteiro.
- [ ] Anotar o nome exato do vídeo integrado no Chrome real: `AMD Radeon(TM) Graphics` ou outro, como `AMD Radeon 680M`.
- [ ] Subgrupos no Chrome real: se for 64 / 64, é Vega, e o perfil está em contradição.
- [ ] Notebook com AMD e NVIDIA: repetir tudo com "Economia de energia" e com "Alto desempenho" para o `chrome.exe` do Clearcote
      (Configurações → Sistema → Tela → Elementos gráficos).

### Só no PC com NVIDIA, sem outra placa

- [ ] `chrome://gpu` lista só a NVIDIA (além de "Microsoft Basic Render Driver", que é normal).
- [ ] Subgrupos 32 / 32 e `Max Vertex Uniform Vectors` 4095, como na medição da RTX 3050.
- [ ] A geração do Chrome real. Se não for `ampere`, comparar também a lista de recursos.
- [ ] Processador com vídeo integrado, mas desligado na BIOS: o perfil declara NVIDIA, e não Intel ou AMD.
- [ ] Com um segundo monitor ligado na placa-mãe, se houver saída: repetir a conferência da marca ACTIVE.

### Aprovado quando

Marca, subgrupos e limites do WebGL forem iguais aos do Chrome no mesmo PC, nas 3 identidades e depois de reabrir.

## Melhorias sugeridas, em ordem

1. **Obrigar o navegador a usar a placa que declaramos.** Há opções do Chromium para escolher a placa. A
   `--force_high_performance_gpu` funcionou aqui; falta medir as outras. Resolve o ponto 2 sem trocar a identidade de ninguém.
2. **Medir em vez de deduzir.** Abrir o motor uma vez numa página local e ler marca, geração e subgrupos. Guardar por PC.
3. **Regras novas no laboratório:** subgrupos e `MAX_VERTEX_UNIFORM_VECTORS` compatíveis com a marca, e recursos do WebGPU
   comparados com o Chrome. Hoje os pontos 1 e 2 passam sem aviso.
4. **Avisar o projeto Clearcote** da falta de `shader-f16` e `subgroups`, com esta medição.
5. **Tabelas por geração** (`gcn-5`, `rdna-3`, `turing`, `lovelace`...), só para perfis novos. As tabelas atuais são congeladas:
   é preciso criar uma segunda versão e gravar em cada perfil qual delas ele usa.
6. **Mais modelos de AMD e NVIDIA** nessa segunda versão, com nomes copiados de PCs reais.
7. **Marca desconhecida:** processador e memória verdadeiros, em vez dos da tabela Intel.
