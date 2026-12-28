# Motores de navegador

Avaliação do [fingerprint-chromium](https://github.com/adryfish/fingerprint-chromium) (BSD-3), feita em 28/12/2026 num Windows 11 com placa Intel.

**Recomendação: adotar com ressalvas**, como opção e não como padrão. Resolve os cinco problemas medidos, mas recebe correções de segurança tarde e não toca vídeo com DRM.

## Resultado

| | Atual (Playwright 161) | Novo motor (158) | Chrome real (159) |
|---|---|---|---|
| Regras do laboratório | 37 de 43 | 40 de 43 | 42 de 42 |
| `navigator.webdriver` | true | false | false |
| Marca "Google Chrome" | não | sim | sim |
| User-agent, marcas e cabeçalhos | contradizem se o user-agent é fixo | iguais | iguais |
| Janela cabe na tela | não (1383x887 em 1366x768) | sim | sim |
| Canvas e imagem WebGL entre perfis | iguais | diferentes (18 de 18 sementes) | iguais |
| Canvas e WebGL no mesmo perfil | estáveis | estáveis | estáveis |
| Idioma e fuso do perfil | sim | sim | fuso não ajustável |
| WebRTC preso ao proxy | sim | sim | não testado |
| Proxy com senha, modo manual | não se aplica | sim, pela ponte local (testado com HTTP; SOCKS5 não) | não testado |
| Login ao reabrir | sim | sim | não testado |
| Extensão por `--load-extension` | não testado | sim | não carrega |
| DRM Widevine | não | **não** | sim |
| Vozes do Google | não | não | sim |
| Sandbox do Windows | **desligada** | ligada | ligada |
| RAM, uma aba do laboratório | 387 MB | 357 MB | 579 MB |

O Chrome tem uma regra a menos porque o fuso não é pedido a ele. A RAM é uma medição única por navegador, com a máquina carregada: serve só de ordem de grandeza.

## O que falhou

- **DRM:** o Widevine não existe no motor. Netflix, Spotify e parecidos não devem tocar.
- **O ruído do canvas pode ser provado.** Um site que grava pixels conhecidos e lê de volta vê cerca de 80 a 100 valores trocados. Sem o ruído, o canvas volta a ser igual em todos os perfis: é preciso escolher.
- **Disfarces que se denunciam, por isso desligados aqui:** placa de vídeo (WebGL diz NVIDIA, WebGPU diz Intel), áudio (devolve 44099,99 Hz quando se pedem 44100) e fontes (some a Tahoma). Com isso, placa, áudio e fontes ficam reais e **iguais entre os perfis da mesma máquina**.
- **Núcleos sorteados** davam valores como 18 ou 26. Usamos o número real.
- **Versão completa sorteada** vinha mais antiga que a do próprio motor. Usamos a versão real, lida da pasta do motor.

Não testado: instalar extensões pela Chrome Web Store, sites de verificação externos, assinatura TLS, contas reais e uso prolongado.

## Segurança e confiança

- O 158.0.8127.107 saiu no Chrome em 01/12 e neste motor em 26/12: **25 dias de atraso**. Nesse dia o Chrome já estava no 159, com pelo menos 252 correções a mais (236 em 15/12, 22 delas críticas, e 16 em 17/12). As datas do Chrome vêm da imprensa especializada, não do blog do Google.
- Entre as últimas versões do motor passaram 66, 114, 103 e 85 dias.
- O executável **não é assinado**, e o código da versão atual só é publicado quando sai a seguinte. O mantenedor é uma pessoa e avisa que não dá suporte.
- SHA-256 do `ungoogled-chromium_158.0.8127.107-1.1_windows_x64.zip`, igual ao informado pelo GitHub:
  `c075b5a28cb07cf1729bd3d85768c8839b839b4202d70e50a030ac41b367056f`

## Usar

```js
const engine = createEngine({
  name: 'fingerprint-chromium', // ou 'playwright' (padrão) ou 'chromium-manual'
  executablePath, version: '158.0.8127.107', language: 'pt-BR',
});
new BrowserLauncher({ engine });
```

- Rodando pelo código, escolha no `.env`: `BROWSER_ENGINE`, `BROWSER_ENGINE_PATH` e `BROWSER_ENGINE_VERSION`. O aplicativo instalado ainda não repassa essas opções (`electron/main.js`) e segue no Playwright.
- **Perfis já usados no Chromium 161 não abrem no motor 158**, que é mais antigo: a janela trava. O aplicativo recusa com `PROFILE_FROM_NEWER_BROWSER`. O login não se perde; ele volta ao reabrir no motor antigo. Use o novo motor em perfis novos.
- No modo manual não há contexto do Playwright: `getContext()` responde `NO_AUTOMATION`, e `npm run check` não funciona nele.
- A identidade sai do id do perfil. Um perfil importado com outro id ganha outra identidade.
- `chromium-manual` não abre o Chromium da pasta do Playwright: falta nela a permissão que a sandbox do Windows exige (`icacls <pasta> /grant *S-1-15-2-1:(OI)(CI)(RX) *S-1-15-2-2:(OI)(CI)(RX) /T`).

## Laboratório

```bash
MOTOR_PATH=/caminho/chrome.exe node src/engine/lab/run.js atual chrome produto:perfil-a
HEADED=1 MOTOR_PATH=/caminho/chrome.exe node --test test/engine.manual.test.js
```
