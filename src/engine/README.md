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

## Identidade do perfil

Sai da semente do perfil (coluna `seed`), pelas tabelas congeladas de `identity.js`, e não do sorteio do Clearcote, que pode
mudar entre versões e sempre dá a mesma placa. Num notebook Intel são 16 computadores e 4 telas.

O que um site consegue medir de verdade é lido do PC (`pc.js`) e respeitado:

- **Marca da placa:** desenho e limites são os da placa real, então a marca não muda. Só entram modelos da geração que o
  motor declara no WebGPU. Marca desconhecida mostra a placa verdadeira.
- **Escala da tela:** com 125%, uma borda de 1px mede 0,8px, diga o navegador o que disser.
- **Tamanho da tela:** a declarada nunca é menor que a real, senão uma janela maximizada passaria dela.
- **Notebook ou computador de mesa:** o site pode ver se há bateria.

Por isso a identidade pode mudar ao levar o perfil para outro PC ou ligar um monitor maior. Se o PC não puder ser lido, o
perfil não abre (`PC_UNREADABLE`).

## O que foi preciso contornar

- **Tela passada opção por opção não chega ao CSS:** `device-width` continuava com outro valor. Tudo vai junto em
  `--fingerprint-profile`.
- **Geração da placa:** o Clearcote escreve `gen-12-lp`, e o Chrome escreve `gen-12lp`. Enviamos a do Chrome.
- **Ruído:** `--disable-canvas-noise` sozinho ainda altera a imagem do WebGL. Vai junto com `--disable-fingerprint-noise`.
  O custo: canvas, áudio e fontes ficam **iguais entre os perfis da mesma máquina**.

Não testado: PCs com placa AMD (os nomes das placas e `rdna-2` seguem o formato do Chrome, mas não foram conferidos num
deles) ou só NVIDIA, sites de verificação externos, contas reais, extensões pela Chrome Web Store e uso prolongado.

## Segurança e confiança

- Está no 158 enquanto o Chrome já está no 159: **recebe correções de segurança com atraso**. É uma versão de testes
  (`v0.1.0-pre.27`), de um projeto pequeno.
- Parado, não fez contato externo em 25 segundos de medição.
- A assinatura GPG do pacote foi conferida com a chave publicada pelo projeto. O programa confere o SHA-256 do
  `clearcote-158.0.8127.107-windows-x64.zip` antes de instalar:
  `29f76d1b510ab728084f69bff1e0679b3e5ca57a86c4c245c3fc34d7f10d206e`
- O Clearcote licenciado, mais novo, não pode ser repassado a clientes. A biblioteca `clearcote-profiles` é GPL-3: não embutir.

## Usar

```js
const engine = createEngine({
  name: 'clearcote', // ou 'playwright' (padrão) ou 'chromium-manual'
  executablePath, version: '158.0.8127.107', language: 'pt-BR',
});
new BrowserLauncher({ engine });
```

- O navegador é escolhido em cada perfil. No `.env`, `BROWSER_ENGINE` define o dos perfis novos e
  `BROWSER_ENGINE_PATH` usa um motor já baixado, sem download.
- O fechamento espera até 60 s antes de forçar: com o PC sobrecarregado já levou 34 s.
- **Perfis já usados no Chromium 161 não abrem no 158**, que é mais antigo: a janela trava. O aplicativo recusa com
  `PROFILE_FROM_NEWER_BROWSER`. O login não se perde; ele volta ao reabrir no navegador antigo.
- No modo manual não há contexto do Playwright: `getContext()` responde `NO_AUTOMATION`, e `npm run check` não funciona nele.
- A semente vai junto na exportação. Importar mantém a identidade; se outro perfil daqui já a usa, inclusive na lixeira, a
  cópia recebe outra e o resultado avisa em `warnings`. A semente não pode ser alterada.
- `chromium-manual` não abre o Chromium da pasta do Playwright: falta nela a permissão que a sandbox do Windows exige
  (`icacls <pasta> /grant *S-1-15-2-1:(OI)(CI)(RX) *S-1-15-2-2:(OI)(CI)(RX) /T`).

## Laboratório

```bash
MOTOR_PATH=/caminho/chrome.exe node src/engine/lab/run.js atual chrome produto:perfil-a
HEADED=1 MOTOR_PATH=/caminho/chrome.exe node --test test/engine.manual.test.js test/seed.manual.test.js
```
