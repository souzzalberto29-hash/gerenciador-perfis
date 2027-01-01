# Motores de navegador

O navegador recomendado é o [Clearcote](https://github.com/clearcotelabs/clearcote-browser) aberto (BSD-3), medido em
29/12/2026 num notebook com Windows 11 e placa Intel. Ele substituiu o fingerprint-chromium, da mesma versão 158: abre
as pastas que o outro usou, com os logins.

## Por que trocou

| | Padrão (Playwright 161) | fingerprint-chromium 158 | Clearcote 158 | Chrome real 159 |
|---|---|---|---|---|
| Regras do laboratório | 41 de 45 | 43 de 45 | **46 de 48** | 47 de 47 |
| `navigator.webdriver` | true | false | false | false |
| Marca "Google Chrome" | não | sim | sim | sim |
| Tela, processador, memória e placa por perfil | não | não, os disfarces se denunciam | **sim** | não |
| WebGL e WebGPU citam o mesmo fabricante | sim | não, se ligado | sim | sim |
| Canvas, imagem WebGL e áudio | reais | reais (disfarce desligado) | iguais aos do Chrome real | reais |
| WebRTC preso ao proxy | sim | sim | sim | não testado |
| Login ao reabrir | sim | sim | sim | não testado |
| DRM Widevine e vozes do Google | não | não | **não** | sim |

Três regras são novas e só foram medidas no Clearcote e no Chrome. O Chrome tem uma a menos porque o fuso não é pedido a ele.

## Do 158 para o 159 (medido em 01/01/2027)

- Os mesmos dois perfis, nos dois motores: 48 de 51 regras em ambos, com as mesmas três falhas. Fora o número da versão, nada
  que o laboratório lê mudou: placa, tela, canvas, WebGL, áudio e fontes são iguais. O Chrome real fez 50 de 50.
- A marca e a ordem das versões são as do Chrome 159. Só o fim do número difere (`.112` aqui, `.113` no Chrome deste PC).
- Um perfil usado no 158 abre no 159 com login, abas e identidade. Depois disso, não volta ao 158.
- O WebGPU continua incompleto. O Clearcote confirmou a causa e prometeu corrigir na próxima versão
  ([issue 78](https://github.com/clearcotelabs/clearcote-browser/issues/78)).

As medições abaixo que citam o 158 não foram repetidas, a não ser onde está escrito.

## Identidade do perfil

Sai da semente do perfil (coluna `seed`), pelas tabelas congeladas de `identity.js`, e não do sorteio do Clearcote, que pode
mudar entre versões e sempre dá a mesma placa. Num notebook Intel são 16 computadores e 4 telas.

**Perfis criados a partir da 1.3.0**, em notebook com placa Intel, usam no lugar disso uma das 8 combinações de `slots.js`. Cada
perfil recebe a menos usada ao ser criado, na coluna `identity_slot`, que vai junto na exportação. Vazia é perfil antigo: nada muda
nele. Em computador de mesa, AMD e NVIDIA vale a tabela de sempre. Medições em `docs/separacao-entre-perfis.md`.

O que um site consegue medir de verdade é lido do PC (`pc.js`) e respeitado:

- **Marca da placa:** desenho e limites são os da placa real, então a marca não muda. Em PC com marcas diferentes, o navegador é
  obrigado a usar a declarada (ver abaixo). Só entram modelos da geração que o
  motor declara no WebGPU. Marca desconhecida mostra a placa verdadeira.
- **Escala da tela:** com 125%, uma borda de 1px mede 0,8px, diga o navegador o que disser.
- **Tamanho da tela:** a declarada nunca é menor que a real, senão uma janela maximizada passaria dela.
- **Notebook ou computador de mesa:** o site pode ver se há bateria.

Se o PC não puder ser lido, o perfil não abre (`PC_UNREADABLE`).

### Guardada na primeira abertura

A identidade fica na coluna `hardware_identity` (`hardwareIdentity.js`) assim que o perfil abre pela primeira vez, e é ela que
vale depois. Desligar um monitor ou mexer na barra de tarefas não muda nada. Perfis de antes desta versão guardam, na próxima
abertura, a que já mostram naquele PC.

Se ela não combina mais com o PC (outra marca de placa, outra escala, tela maior que a declarada, notebook ou mesa), a tela pergunta:

- **Manter a original:** o perfil continua o mesmo computador, mas há contradições que um site consegue provar. Um perfil
  "Intel" desenhado por uma NVIDIA mostrou subgrupos 32/32 e 4095 vetores, valores de NVIDIA.
- **Adaptar:** tudo combina, mas os sites veem outro computador. A original é substituída.

Um modelo diferente da mesma marca não gera pergunta: a identidade continua servindo.

### O navegador usa a placa declarada

Medido em 30/12/2026, com Intel UHD e NVIDIA RTX 3050. `--use-adapter-luid=<alto>,<baixo>` escolhe a placa exata, e vale mesmo contra
`--force_high_performance_gpu`. O número vem do registro (`HKLM\SOFTWARE\Microsoft\DirectX`) e muda quando o Windows religa, por
isso é lido a cada abertura (`pc.js`). Com um número que não existe, o navegador volta a escolher sozinho.

| Perfil | Antes | Agora |
|---|---|---|
| Intel, com o navegador puxado para a NVIDIA | 45 de 50: 4095 vetores, subgrupos 32/32 | **47 de 50**: 4096 e 8/16 |
| Intel, uso normal | 47 de 50 | 47 de 50, com a mesma imagem WebGL |
| NVIDIA declarada, neste mesmo PC | 46 de 50: subgrupos 8/16 | **47 de 50**: 32/32 |
| Chrome real | 50 de 50 | |

As três que faltam são o WebGPU incompleto do motor, o Widevine e as vozes do Google. Com uma marca só no PC, a opção não é usada.
Medido também com o "Alto desempenho" do próprio Windows ligado para o `chrome.exe` (30/12/2026): sem a opção, o motor foi para a NVIDIA (4095 e 32/32); com ela, o perfil Intel ficou na Intel (4096 e 8/16). "Economia de energia" do Windows não foi medida.

`gpuCheck.js` confere o resultado uma vez por PC e versão do motor, sem janela, depois que um perfil abre. Guarda em
`engines/placas.json`. Placa diferente da declarada vira um aviso no registro; o perfil não é bloqueado.

## O que foi preciso contornar

- **Tela passada opção por opção não chega ao CSS:** `device-width` continuava com outro valor. Tudo vai junto em
  `--fingerprint-profile`.
- **Geração da placa:** o Clearcote escreve `gen-12-lp`, e o Chrome escreve `gen-12lp`. Enviamos a do Chrome.
- **Ruído:** `--disable-canvas-noise` sozinho ainda altera a imagem do WebGL. Vai junto com `--disable-fingerprint-noise`.
  O custo: canvas, áudio e fontes ficam **iguais entre os perfis da mesma máquina**.

Não testado: PCs com placa AMD ou só NVIDIA (análise e checklist em `docs/validacao-amd-nvidia.md`), contas reais, extensões
pela Chrome Web Store e uso prolongado.

## Falhas conhecidas, medidas em 29/12/2026

- **O Fingerprint.com liga perfis do mesmo PC.** Dois perfis Clearcote, com sementes e pastas diferentes, sem proxy e no mesmo
  IP, receberam o **mesmo identificador de visitante**. O Chrome real recebeu outro. Medido com
  proxy (29/12/2026, um proxy só): trocar apenas o IP, com o mesmo fuso e idioma, já mudou o identificador. Dois perfis no
  mesmo proxy voltaram a receber o mesmo. **Em 01/01/2027, trocar o IP não separou:** não conte só com ele. A demonstração avisa que
  usa menos sinais que o serviço pago, então isso não garante o resultado em sites reais.
- **Medido de novo em 31/12, com 8 perfis no mesmo IP: viraram 4 identificadores.** Nesses 8, o que separou foi a memória declarada
  (os quatro de 16 GB ficaram iguais, e os dois de 32 GB também; os dois de 8 GB, diferentes). Opções do Clearcote testadas: `--text-contrast`,
  `--text-gamma` e lista de fontes sem Office não mudaram o identificador e deram "adulterado"; som em 44100 não mudou nada;
  o ruído separou um perfil de dois e deu "adulterado" nos dois. Nenhuma serve. O que ajudou foram as combinações da 1.3.0.
  Sem mexer em nada, um dos 8 (16 núcleos, 32 GB, Intel UHD, 2048x1280) também foi acusado de "adulterado".
- O mesmo teste acusou **VPN por fuso diferente**: o ipwho.is pôs o IP do proxy em Los Angeles e o Fingerprint.com, em Dallas.
  O perfil usa o fuso do ipwho.is. Era um IP de datacenter; falta medir com um IP residencial ou de provedor (ISP).
- **O Fingerprint.com não o reconhece como Chrome:** diz "Chromium-Based Browser", sem versão. No Chrome real, diz "Chrome 159".
  Mesmo assim, não acusou robô nem navegador adulterado.
- **Faltam recursos do WebGPU** que o Chrome tem na mesma placa: `shader-f16`, `subgroups` e `subgroup-size-control`. É do motor,
  não das nossas opções.
- Sannysoft, BrowserLeaks, CreepJS e Pixelscan não mostraram diferença relevante para o Chrome real neste PC.

## Canvas, áudio e fontes: por que não variam

O ruído do Clearcote foi medido de novo, ligado, nas sementes 42 e 43. **Decisão: continua desligado.**

| | Ligado | Desligado (hoje) | Chrome real |
|---|---|---|---|
| Canvas: pixels gravados que voltam diferentes | **39 e 42** | 0 | 0 |
| WebGL: pixels de uma textura conhecida que voltam diferentes | **30** (semente 42) | 0 | 0 |
| Áudio | **igual nas duas sementes** | o mesmo valor | não comparado aqui |
| Fontes | iguais nas duas sementes | as mesmas | não comparado aqui |

- **Ser determinístico não resolve.** O ruído do Clearcote já sai da semente e se repete a cada leitura. O site não precisa
  comparar leituras: ele grava pixels que conhece, lê de volta e vê a diferença. Nenhum navegador comum altera esses pixels.
- **O risco é maior que o ganho.** Um canvas igual ao de outros PCs com a mesma placa é comum. Um canvas adulterado, não.
- **Áudio:** o ruído do motor nem mudou o resultado na nossa medição.
- **Fontes:** mostrar uma que não existe se denuncia na largura do texto. Esconder as que vêm com outros programas (Office, por
  exemplo) seria plausível, porque os PCs variam nisso, mas precisa ser feito dentro do motor.

Para reabrir esta decisão, o motor teria de variar só o que é desenhado (suavização de texto e curvas), deixando intactos os
pixels gravados com `putImageData` e as texturas, com o mesmo resultado em página, iframe e Worker. O teste: 0 alterados nas duas primeiras
linhas da tabela e assinaturas diferentes entre sementes. Até lá, fazer isso por JavaScript está fora de questão: é ainda mais fácil de notar.

## Segurança e confiança

- No 159 desde 01/01/2027, como o Chrome, mas **recebe correções de segurança com atraso**. É uma versão de testes
  (`v0.1.0-pre.28`), de um projeto pequeno.
- Parado, não fez contato externo em 25 segundos de medição.
- A assinatura GPG do pacote foi conferida com a chave publicada pelo projeto. O programa confere o SHA-256 do
  `clearcote-159.0.8154.112-windows-x64.zip` antes de instalar:
  `7d06048bf58744cee9be9ef9141f72c44034592a148f6a1c5fb4500a9be61cb1`
- O Clearcote licenciado, mais novo, não pode ser repassado a clientes. A biblioteca `clearcote-profiles` é GPL-3: não embutir.

## Usar

```js
const engine = createEngine({
  name: 'clearcote', // ou 'playwright' (padrão) ou 'chromium-manual'
  executablePath, version: '159.0.8154.112', language: 'pt-BR',
});
new BrowserLauncher({ engine });
```

- O navegador é escolhido em cada perfil. No `.env`, `BROWSER_ENGINE` define o dos perfis novos e
  `BROWSER_ENGINE_PATH` usa um motor já baixado, sem download.
- **Trocar a versão do Clearcote:** confira a assinatura GPG, altere `release.js` e o SHA-256 acima, rode os testes com
  `HEADED=1` e `MOTOR_ANTERIOR` (abre no novo um perfil do anterior) e `npm run check:external`, e publique o programa com a `version` maior. O robô `vigia-clearcote` avisa quando sai
  uma. A pasta leva o número da versão: um pacote refeito com o **mesmo número** não substitui o já baixado.
- Se a versão do programa ainda não foi baixada, os perfis abrem na anterior (`EngineInstaller.installed()`).
- O fechamento espera até 60 s antes de forçar: com o PC sobrecarregado já levou 34 s.
- **Perfis já usados no Chromium 161 não abrem no 159**, que é mais antigo: a janela trava. O aplicativo recusa com
  `PROFILE_FROM_NEWER_BROWSER`. O login não se perde; ele volta ao reabrir no navegador antigo.
- No modo manual não há contexto do Playwright: `getContext()` responde `NO_AUTOMATION`, e `npm run check` não funciona nele.
- A semente vai junto na exportação. Importar mantém a identidade; se outro perfil daqui já a usa, inclusive na lixeira, a
  cópia recebe outra e o resultado avisa em `warnings`. A semente não pode ser alterada.
- `chromium-manual` não abre o Chromium da pasta do Playwright: falta nela a permissão que a sandbox do Windows exige
  (`icacls <pasta> /grant *S-1-15-2-1:(OI)(CI)(RX) *S-1-15-2-2:(OI)(CI)(RX) /T`).

## Laboratório

`npm run check:external` faz o mesmo em sites de verdade: veja o `README.md` da raiz.

```bash
MOTOR_PATH=/caminho/chrome.exe node src/engine/lab/run.js atual chrome produto:perfil-a
HEADED=1 MOTOR_PATH=/caminho/chrome.exe node --test test/engine.manual.test.js test/seed.manual.test.js
```
