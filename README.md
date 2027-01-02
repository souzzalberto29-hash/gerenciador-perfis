# Ads Profiles

Perfis de navegador isolados (cookies, logins e cache separados), com proxy por perfil, controlados por uma API local.

## Usar no Windows

Baixe o instalador em https://github.com/souzzalberto29-hash/gerenciador-perfis-instaladores/releases/latest

Os perfis ficam em `%APPDATA%\gerenciador-perfis\dados` (a mesma pasta desde a versão 1.0.0, para quem já usava não perder nada). Atualizar ou desinstalar não apaga essa pasta.

## Rodar pelo código (Node.js 22 ou mais novo)

```bash
npm install
npm run setup   # baixa o Chromium
npm start       # abra http://127.0.0.1:3777 no navegador
npm run app     # abre como aplicativo, sem instalar
npm run check   # confere se o fingerprint chega aos sites
npm run check:external   # abre sites de fingerprint e grava um relatório
npm test
```

As configurações opcionais estão em `.env.example` (copie para `.env`).

## Estrutura

```
electron/               janela do aplicativo e atualização automática
src/
  index.js              liga o servidor e encerra tudo com calma (Ctrl+C)
  server.js             monta as peças; o Electron pode chamar startServer() direto
  config.js             configuração central (lê as variáveis de ambiente)
  db/                   abertura do SQLite, cópia de segurança e migrações
  proxy/                cadastro, importação, teste, alertas e rotação de proxies
    secrets.js          único lugar que lê e grava senha e link de rotação
  core/
    Appearance.js       tema do programa (padrão: claro)
    proxyBridge.js      pontes locais: SOCKS5 com senha e teste de proxy
    checkFingerprint.js confere idioma, fuso, tela, webdriver e WebRTC
    region.js           fuso e idioma pelo país do proxy
    ProfileManager.js   criar, listar, alterar, apagar, exportar e importar perfis
    BrowserLauncher.js  abrir e fechar navegadores, limite de abertos
    fingerprint.js      idioma, fuso, tela e tema de cada perfil
  engine/               navegadores que um perfil pode usar, download e laboratório
  api/                  rotas, segurança e tratamento de erros
  utils/                logger, validação e leitura de proxy, tipos de erro
public/                 interface simples (HTML, CSS e JS puros)
scripts/                verificador, montagem, teste do aplicativo e publicação
build/                  ícone (e o Chromium que vai no instalador, fora do git)
.github/workflows/      robôs: atualizar o navegador e publicar versões
test/
logs/                   criada ao rodar: app.log (fora do git)
data/                   criada ao rodar: profiles.db + profiles/<id>/ (fora do git)
```

## API

| Rota | O que faz |
|---|---|
| `GET /health` | diz se a API está no ar |
| `GET /status` | total de perfis, quantos abertos, limite, memória e tempo no ar |
| `GET /settings` e `PUT /settings` | `shared_ip`: `block` (padrão) não abre o perfil quando o proxy dele sai por um IP repetido, `warn` só avisa. Perfil sem proxy só recebe o aviso |
| `PUT /appearance` | tema (`theme`: `light`, `dark` ou `system`) deste computador; funciona sem login |
| `POST /profiles` | cria (`name` obrigatório; `proxy` ou `proxy_id`, `fingerprint_config`, `tags`, `group_name`, `notes`, `engine` opcionais) |
| `GET /profiles` | lista todos (senha do proxy escondida: `********`) |
| `GET /profiles/:id` | busca um (senha do proxy escondida) |
| `PUT /profiles/:id` | altera só os campos enviados |
| `PUT /labels` | cria, renomeia ou apaga um grupo ou uma tag (`kind`: `group` ou `tag`) em todos os perfis: sem `from` cria, sem `to` apaga, e `profile_ids` são os perfis que ficam com ele |
| `DELETE /profiles/:id` | manda para a lixeira (precisa estar fechado) |
| `GET /trash` | perfis na lixeira; somem de vez depois de 30 dias |
| `POST /trash/:id/restore` | devolve o perfil, com logins, grupo e proxy |
| `DELETE /trash/:id` | apaga de vez o perfil e a pasta dele |
| `POST /profiles/:id/open` | abre o navegador (`force`, `identity` e `shared_ip` opcionais) |
| `POST /profiles/:id/close` | fecha o navegador |
| `POST /browsers/close-all` | fecha todos |
| `GET /engine` | situação do navegador extra e andamento do download |
| `POST /engine/download` | começa a baixar o navegador extra |
| `GET /backup` | pasta, último backup, andamento e restaurações que dá para desfazer |
| `PUT /backup/settings` | altera `destination`, `keep` (1 a 100) e `automatic` |
| `POST /backup/run` | começa um backup; o andamento sai em `GET /backup` |
| `GET /backup/list` e `GET /backup/list/:id` | backups guardados e os perfis de cada um |
| `POST /backup/list/:id/restore` | devolve um perfil (`profile_id`) ou todos; quem ainda existe só é trocado com `{ "overwrite": true }` |
| `POST /backup/undo/:id` | desfaz uma restauração |
| `GET /secrets` | quantos proxies ainda estão sem criptografia e quais cópias antigas têm senhas |
| `POST /secrets/delete-old-copies` | apaga as cópias antigas listadas em `names` |
| `GET /proxies` e `GET /proxies/:id` | proxies com perfis, último teste e alertas, sem os segredos |
| `POST /proxies` | cadastra (`proxy` em texto, ou `type`, `host`, `port`, `username`, `password`; mais `name`, `tags`, `rotation_url`) |
| `PUT /proxies/:id` | altera só os campos enviados, para todos os perfis que usam |
| `DELETE /proxies/:id` | apaga (não pode estar em uso) |
| `POST /proxies/import` | cadastra a lista em `text`, um por linha (`default_type` e `tags` opcionais) |
| `POST /proxies/:id/test` | descobre IP de saída, país, fuso e latência |
| `POST /proxies/:id/copy` | copia o proxy inteiro para a área de transferência, sem devolver a senha (só no aplicativo) |
| `POST /proxies/:id/rotate` | pede IP novo pelo link do fornecedor (perfis precisam estar fechados) |
| `GET /purchases` | se a compra está ligada e as compras em andamento |
| `GET /purchases/catalog` | tipos, preços e países à venda |
| `POST /purchases` | gera o Pix (`kind`, `country`, `profile_id` opcional) |
| `GET /purchases/:id` | situação do Pix; em `delivered`, a proxy já está em `/proxies` |
| `POST /proxies/:id/renew` | gera o Pix para manter o mesmo IP por mais 30 dias |

```bash
curl -X POST http://127.0.0.1:3777/profiles -H "Content-Type: application/json" \
  -d '{"name":"Loja 1","proxy":"1.2.3.4:8080:usuario:senha","tags":["loja"]}'
```

Formatos de proxy:

| Tipo | Formato |
|---|---|
| HTTP | `ip:porta` ou `ip:porta:usuario:senha` |
| SOCKS5 | `socks5://ip:porta` ou `socks5://ip:porta:usuario:senha` |

Na importação também vale `usuario:senha@ip:porta`.

O teste usa o [ipwho.is](https://ipwho.is), que vê o IP do proxy. O plano grátis dá 1000 consultas por dia
para cada IP de saída. Para trocar, defina `IP_LOOKUP_URL`; as opções comparadas estão em `src/proxy/ipLookup.js`.

## Conta e login

O programa pede login em `app.adsprofiles.com` (veja `src/account/official.js`). Em desenvolvimento, `ACCOUNT_URL` e `ACCOUNT_PUBLIC_KEY` apontam para outro servidor (o programa instalado ignora as duas).

- **Sem login**, só respondem `/health`, `/account` e a tela de entrar. O banco nem é aberto.
- **Sem internet**, funciona por 3 dias desde a última confirmação. Depois mostra a lista, mas não abre perfis.
- **Plano vencido:** mostra a lista, não abre perfis, e nada é apagado.
- **Desconectado pelo site:** em até 15 minutos os perfis abertos fecham e volta a tela de entrar.
- **Limite de perfis:** vale ao criar, importar e restaurar. A lixeira não conta.
- **Dados:** a primeira empresa que entrar fica com a pasta atual, depois de uma cópia do banco. As outras usam `empresas/<id>/`. `empresa.json` diz de quem é a pasta principal: não apague.

O `npm run smoke` precisa de uma conta de teste em `SMOKE_EMAIL` e `SMOKE_PASSWORD`. No GitHub, elas ainda precisam ser cadastradas como segredos: sem isso, a publicação para no teste do instalador.

## Compra de proxies

Só com login, e só aparece quando o servidor liga a venda. O programa manda o tipo e o país; preço, Pix e compra do IP são do servidor (`ads-profiles-servidor`), e nenhuma chave de fornecedor passa por aqui.

- A proxy paga entra na lista de proxies e no perfil escolhido, mesmo se o Pix for pago com o programa fechado.
- Ela serve a um perfil só. O endereço não muda, e só dá para apagar depois de vencer.
- Três dias antes de vencer, o aviso aparece nas telas Perfis e Proxies. Sem renovar, o IP se perde.

## Navegador de cada perfil

A tela oferece só o **Clearcote 159**. O Chromium que vem no programa, o antigo "Padrão", não é mais oferecido, porque os
sites conseguem perceber que é automatizado.

- **Clearcote 159:** os sites não veem que é automatizado, e cada perfil tem tela,
  processador, memória e placa de vídeo sorteados uma vez e mantidos. Em troca, recebe correções de segurança com atraso. É baixado uma vez (210 MB), só quando você clica em baixar: no campo
  Navegador ou ao abrir o perfil. Fica em `engines`, dentro da pasta de dados.
- **Chromium do programa:** continua funcionando para a API, para testes e para os perfis que já o usam. Na edição desses
  perfis ele aparece como "Chromium (só neste perfil)". Em desenvolvimento, `BROWSER_ENGINE=playwright` no `.env` o traz de volta à tela.

**As abas voltam** quando o perfil é aberto de novo no Clearcote. Quem não quiser muda no próprio navegador, em
Configurações, "Ao iniciar", e o programa respeita. No Chromium do programa, elas não voltam.

Nenhum dos dois tem o Widevine: Netflix, Spotify e parecidos não devem tocar.

A recomendação vale só para perfil novo criado pela tela, no Windows e sem `BROWSER_ENGINE` no `.env`.
`POST /profiles` sem `engine` continua criando no Chromium do programa, que é o que aceita automação.
A tela avisa quando o Clearcote estiver 6 versões ou mais atrás do Chromium do programa.

Um perfil já usado no Chromium (161) não abre no 159, que é mais antigo: crie um perfil novo.
Um que nunca foi aberto pode passar para o Clearcote, ao editar.

Na API, `engine` aceita `playwright` ou `clearcote`, e `engine_version` mostra a última versão que abriu o perfil.
Medições e limites de cada um: `src/engine/README.md`.

## Fuso e idioma

No automático (padrão), o perfil abre com o fuso e o idioma do país do proxy. Sem proxy, usa o fuso do PC
e o idioma de `DEFAULT_LANGUAGE`. O que você escolher à mão sempre vence.

O proxy é testado toda vez que o perfil abre, mesmo com fuso e idioma escolhidos à mão. Se só o serviço de
consulta falhar, valem os dados do último teste. `POST /profiles/:id/open` pode recusar com:

| Código | Motivo |
|---|---|
| `PROXY_FAILED` | o proxy não funcionou |
| `PROXY_RENEW` | o proxy não funcionou e foi comprado aqui, com o prazo no fim: ainda dá para renovar |
| `PROXY_EXPIRED` | o proxy comprado aqui venceu, e o IP não volta |
| `COUNTRY_CHANGED` | o país mudou; envie `{ "force": true }` para abrir mesmo assim |
| `IP_SHARED` | outro perfil sai pelo mesmo IP; só com `{ "shared_ip": "ask" }`, que é o que a tela envia |
| `IP_SHARED_BLOCKED` | o mesmo, num perfil com proxy e com a opção de não abrir ligada em `/settings` (vem ligada) |
| `IP_LOOKUP_FAILED` | o serviço de consulta falhou e não há teste anterior |

Com o perfil aberto, o proxy é conferido a cada 5 minutos. Se falhar 2 vezes seguidas, a tela avisa e
`GET /status` traz o proxy em `proxies_down`. O perfil continua aberto, e nada sai pelo IP da máquina.

No Clearcote, `identity` diz o que fazer se o PC não combina com a identidade guardada na primeira abertura:

| `identity` | O que faz |
|---|---|
| ausente | abre adaptado a este PC só desta vez, e preserva a guardada |
| `ask` | recusa com `IDENTITY_CHANGED` (é o que a tela usa) |
| `keep` | usa a guardada mesmo assim, e não recusa mais neste PC |
| `adapt` | troca a guardada por uma nova, deste PC |

Países com vários idiomas usam o mais falado: Suíça `de-CH`, Bélgica `nl-BE`, Canadá `en-CA`. País fora da
tabela (`src/core/region.js`) usa `en-US`.

## Ajustes do navegador (`fingerprint_config`)

| Campo | Valores | `null` (padrão) |
|---|---|---|
| `locale` | idioma, como `pt-BR` | automático |
| `timezoneId` | fuso, como `America/Sao_Paulo` | automático |
| `viewport` | `{ "width", "height" }` de 100 a 10000 | acompanha a janela |
| `colorScheme` | `light` ou `dark` | tema do sistema |

Com `viewport` fixo, a janela fica maior que a tela informada aos sites. Prefira `null`.
O programa não disfarça user-agent, placa de vídeo nem plataforma: os sites veem os valores do navegador.
Exportações antigas continuam valendo: os campos que não existem mais são ignorados.

## Backup

Na tela **Backup**. Guarda os perfis com os logins, os proxies e as chaves, sozinho uma vez por dia com o programa ligado,
e mantém os 7 últimos. Só o que mudou ocupa espaço novo (em disco NTFS).

- **Pasta:** enquanto nenhuma for escolhida, `Backup do Ads Profiles`, na sua pasta de usuário. Ela fica no mesmo
  disco: escolha um HD externo para se proteger de um disco que quebrar.
- **Os logins só voltam neste PC, com o mesmo usuário do Windows.** Em outro PC, ou depois de formatar, voltam os perfis,
  mas é preciso entrar de novo nos sites e digitar a senha dos proxies.
- **Um perfil aberto na hora fica de fora** e continua valendo a cópia anterior dele. A tela mostra quais foram.
- **Restaurar guarda o que havia por 7 dias**, para desfazer.
- **Vale o limite do plano:** ao restaurar, o que passar dele fica de fora, e a tela avisa.
- **Cada conta tem a própria pasta**, e não vê os backups de outra conta deste PC. A sessão da conta não vai no backup.
- **Não compartilhe a pasta do backup:** ela contém os seus logins.

## Atualização do banco

Quando uma versão nova muda o banco, ela antes grava uma cópia ao lado dele: `profiles.db.v0-<data>.bak`.
Uma versão antiga do programa não abre um banco já atualizado: para voltar, use a cópia.

Cópias de versões do banco anteriores à 9 têm as senhas em texto puro. O programa as apaga sozinho ao abrir, depois de
confirmar que o banco atual está inteiro e com todas as senhas criptografadas e legíveis, e anota no log o nome de cada uma.
Por isso, não dá para voltar a uma versão anterior à criptografia. Se alguma senha não puder ser lida, ou se o banco atual
estiver vazio, elas ficam, e o botão na tela Proxies continua servindo para apagar. As cópias da versão 9 em diante nunca são apagadas.

## Conferir o fingerprint

```bash
npm run check                    # perfil temporário com o fingerprint padrão
npm run check -- <id>            # um perfil seu (precisa estar fechado)
npm run check -- <id> --hidden   # sem mostrar a janela
```

`webdriver` aparece como limitação conhecida: os sites conseguem ver que há automação. Só confere o Chromium do programa.

### Em sites de verdade

```bash
npm run check:external                  # identidade de teste, no Clearcote
npm run check:external -- <id>          # identidade, fuso e proxy de um perfil seu
npm run check:external -- --chrome      # o Chrome deste PC, para comparar
npm run check:external -- --playwright  # o Chromium do programa
npm run check:external -- --sites creepjs,fingerprint
```

Abre Sannysoft, BrowserLeaks, CreepJS, Fingerprint.com e Pixelscan, leva cerca de dois minutos e grava um relatório com
fotos em `reports/` (fora do git). O relatório mostra o IP: não compartilhe. No Clearcote, os sites medem sem
automação ligada: o programa só lê as páginas depois. Usa uma pasta temporária, então os logins do perfil não vão para esses sites.
O Clearcote precisa estar baixado na pasta de dados, ou indicado em `BROWSER_ENGINE_PATH`.

Cada perfil traz `status`: `closed`, `opening`, `open` ou `closing`.
Erros vêm como `{ "error": { "code", "message" } }`.

## Atualizações

1. Toda segunda, o robô `atualiza-navegador` procura um Chromium novo, roda todos os testes e abre um pedido (PR).
2. Ao aprovar o PR (Merge), o robô `publica` monta o instalador e publica.
3. Os aplicativos instalados procuram versão nova ao abrir e a cada 4 horas.
4. Toda segunda, o robô `vigia-clearcote` confere se saiu um Clearcote novo e abre um aviso (issue) com o que fazer.
   A versão não muda sozinha: ela precisa ser testada antes, e só chega aos clientes numa versão nova do programa.
5. Quem já tem o Clearcote recebe o novo em segundo plano depois que o programa se atualiza. Os perfis abrem no anterior
   até o novo ficar pronto, e o anterior é apagado na próxima vez que o programa abrir.

Para publicar uma mudança sua, aumente a `version` no `package.json` e envie para a `main`.

O robô `publica` precisa do segredo `RELEASES_TOKEN`: um token do GitHub com permissão de escrita em
"Contents" só no repositório `gerenciador-perfis-instaladores`. Sem ele, publique à mão:

```bash
npm run dist      # monta o instalador em dist/
npm run smoke     # testa o aplicativo montado
npm run release   # publica
```

## Suporte

O botão Suporte manda a mensagem ao servidor de contas, que avisa o dono por e-mail e WhatsApp. A resposta vai para o e-mail da
conta. O link do WhatsApp abre a página `/suporte` do site: trocar o número não exige versão nova. Funciona com o plano vencido.

## Bom saber

- **No Chromium do programa, os sites conseguem perceber a automação** (`navigator.webdriver`). No Clearcote, não.
- **Perfis do mesmo PC mostram o mesmo canvas, áudio e fontes**, os verdadeiros. No Chromium do programa, também a mesma tela, processador, memória e placa. No Clearcote essas quatro variam, mas as combinações são limitadas e dois perfis podem repetir. O que mais os separa é o proxy, os cookies, o fuso e o idioma.
- **A identidade é guardada na primeira abertura** e vai junto na exportação e no backup. Se o PC ou o monitor não combinar com ela, a tela pergunta se é para manter ou adaptar.
- **Perfis do mesmo PC ainda podem ser ligados entre si.** O Fingerprint.com deu o mesmo identificador a perfis no mesmo IP, com ou sem proxy. Trocar o IP separou numa medição e não em outra. Desde a 1.3.0, em notebook com placa Intel, cada perfil novo recebe uma de 8 combinações de processador, memória e toque que esse site separou; do nono em diante elas se repetem. Use também um proxy para cada perfil. Detalhes em `docs/separacao-entre-perfis.md`.
- **WebRTC só sai pelo proxy** nos perfis que têm proxy. Em troca, chamadas de vídeo neles podem falhar ou piorar.
- **A senha e o link de rotação dos proxies ficam criptografados** no banco. A chave fica em `proxies.key`, na pasta de dados, e só abre no mesmo usuário do mesmo Windows. Isso não protege de um programa malicioso rodando no seu usuário. Cookies e logins não entram nessa proteção.
- **Em outro PC, em outro usuário ou depois de reinstalar o Windows**, o programa abre com os perfis, mas pede de novo a senha de cada proxy. Até lá, os perfis desses proxies não abrem.
- **A API nunca devolve a senha do proxy.**
- **A exportação leva a senha do proxy em texto puro, mas não leva cookies nem logins.** Guarde bem o arquivo. O perfil importado começa deslogado.
- **A API só aceita esta máquina** e recusa chamadas vindas de sites. Para uma interface web, libere a origem em `ALLOWED_ORIGINS`.
- **O instalador não tem assinatura digital** (plano em `docs/assinatura-digital.md`). O Windows pode mostrar "O Windows protegeu o computador": clique em "Mais informações" e "Executar assim mesmo".
