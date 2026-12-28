# Gerenciador de perfis

Perfis de navegador isolados (cookies, logins e cache separados), com proxy por perfil, controlados por uma API local.

## Rodar

```bash
npm install
npm run setup   # baixa o Chromium
npm start       # abra http://127.0.0.1:3777 no navegador
npm run check   # confere se o fingerprint chega aos sites
npm test
```

As configurações opcionais estão em `.env.example` (copie para `.env`).

## Estrutura

```
src/
  index.js              liga o servidor e encerra tudo com calma (Ctrl+C)
  server.js             monta as peças; o Electron pode chamar startServer() direto
  config.js             configuração central (lê as variáveis de ambiente)
  db/                   schema.sql e abertura do SQLite
  core/
    proxyBridge.js      ponte local para SOCKS5 com senha
    checkFingerprint.js compara o fingerprint salvo com o que a página vê
    ProfileManager.js   criar, listar, alterar, apagar, exportar e importar perfis
    BrowserLauncher.js  abrir e fechar navegadores, limite de abertos
    fingerprint.js      user-agent e viewport (a versão avançada entra aqui)
  api/                  rotas, segurança e tratamento de erros
  utils/                logger, validação e leitura de proxy, tipos de erro
public/                 interface simples (HTML, CSS e JS puros)
scripts/                check-fingerprint.js
test/
logs/                   criada ao rodar: app.log (fora do git)
data/                   criada ao rodar: profiles.db + profiles/<id>/ (fora do git)
```

## API

| Rota | O que faz |
|---|---|
| `GET /health` | diz se a API está no ar |
| `GET /status` | total de perfis, quantos abertos, limite, memória e tempo no ar |
| `POST /profiles` | cria (`name` obrigatório; `proxy`, `fingerprint_config`, `tags`, `notes` opcionais) |
| `GET /profiles` | lista todos |
| `GET /profiles/:id` | busca um |
| `PUT /profiles/:id` | altera só os campos enviados |
| `DELETE /profiles/:id` | apaga o perfil e a pasta dele (precisa estar fechado) |
| `POST /profiles/:id/open` | abre o navegador |
| `POST /profiles/:id/close` | fecha o navegador |
| `POST /browsers/close-all` | fecha todos |

```bash
curl -X POST http://127.0.0.1:3777/profiles -H "Content-Type: application/json" \
  -d '{"name":"Loja 1","proxy":"1.2.3.4:8080:usuario:senha","tags":["loja"]}'
```

Formatos de proxy:

| Tipo | Formato |
|---|---|
| HTTP | `ip:porta` ou `ip:porta:usuario:senha` |
| SOCKS5 | `socks5://ip:porta` ou `socks5://ip:porta:usuario:senha` |

## Conferir o fingerprint

```bash
npm run check                    # perfil temporário com o fingerprint padrão
npm run check -- <id>            # um perfil seu (precisa estar fechado)
npm run check -- <id> --hidden   # sem mostrar a janela
```

Cada perfil traz `status`: `closed`, `opening`, `open` ou `closing`.
Erros vêm como `{ "error": { "code", "message" } }`.

## Bom saber

- **Não é antidetect ainda.** Os sites conseguem perceber que o navegador é automatizado (`navigator.webdriver`).
- **WebRTC só sai pelo proxy** nos perfis que têm proxy. Em troca, chamadas de vídeo neles podem falhar ou piorar.
- **Senhas de proxy ficam em texto puro** no banco e nas respostas da API. Não compartilhe a pasta `data/`.
- **A exportação leva a senha do proxy, mas não leva cookies nem logins.** O perfil importado começa deslogado.
- **A API só aceita esta máquina** e recusa chamadas vindas de sites. Para uma interface web, libere a origem em `ALLOWED_ORIGINS`.
- **No Electron**, o `better-sqlite3` precisa ser recompilado para a versão dele (`@electron/rebuild`).
