# Assinatura digital do instalador

Plano de 29/12/2026. **Nada daqui foi implementado, e nada foi comprado.** Preços sem impostos, lidos nesse dia nos sites oficiais.

## Como é hoje

- `npm run dist` baixa o Chromium e roda o `electron-builder` 26.18, que gera um instalador NSIS **sem assinatura**.
- O `publica.yml` faz o mesmo no GitHub, testa o instalador e chama `scripts/release.js`, que envia para o repositório público.
- O programa instalado confere só o hash do `latest.yml`. Quem conseguir publicar naquele repositório atualiza todos os clientes.
  Com a assinatura, o programa também passa a recusar um instalador que não seja nosso.

## O que a assinatura resolve

- O Windows passa a mostrar o nome do dono, no lugar de "Editor desconhecido".
- A reputação no SmartScreen passa a se acumular no certificado. **O aviso azul não some no primeiro dia:** diminui com os downloads.
- O certificado EV, mais caro, **não pula mais o aviso** desde 2024 ([Microsoft](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)). Não vale a diferença.

## Opções

| Opção | Custo aproximado | Serve? |
|---|---|---|
| [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) | US$ 9,99/mês, cerca de US$ 120/ano, com 5.000 assinaturas por mês | **A melhor, se houver direito.** Empresa: EUA, Canadá, União Europeia, Reino Unido, Austrália, Nova Zelândia, Japão, Coreia do Sul, Singapura, Suíça, Noruega ou Israel. Pessoa física: só EUA e Canadá. **Brasil fica de fora** |
| [SSL.com IV](https://www.ssl.com/products/software-integrity/code-signing/iv/) (pessoa) ou [OV](https://www.ssl.com/certificates/code-signing/buy/) (empresa) + [eSigner](https://www.ssl.com/guide/esigner-pricing-for-code-signing/) | US$ 129/ano + US$ 20/mês (US$ 180 no plano anual): **de US$ 309 a US$ 369/ano**, com 20 assinaturas por mês | **A melhor para quem está no Brasil.** Funciona no GitHub. Confirmar com eles, antes de pagar, se aceitam o seu documento |
| [Certum na nuvem](https://shop.certum.eu/code-signing.html) | A partir de € 209/ano | Mais barata, mas pede código do celular. Não achei forma oficial de assinar no GitHub: assinatura à mão |
| Certum Open Source | € 49/ano | Não: é para programa de código aberto |
| SignPath gratuito | Grátis | Não: exige código aberto |

Todo certificado novo vale no máximo [460 dias](https://cabforum.org/2025/11/17/ballot-csc-31-maximum-validity-reduction/). Plano de vários anos ainda exige emitir de novo.

### Recomendação

1. **Há empresa num dos países da lista?** Azure Artifact Signing.
2. **Senão,** SSL.com. IV se for em nome de pessoa, OV se for em nome de empresa. O nome aparece para todos os clientes: decida isso primeiro.

## Cuidado: o nome do certificado fica preso no programa

O `electron-builder` grava o nome do certificado (`publisherName`) no programa. A partir daí, cada programa instalado só aceita
atualização assinada com esse nome. Conferido no código do `electron-updater`:

- **Da versão sem assinatura para a assinada:** atualiza normalmente.
- **Da assinada para uma sem assinatura:** é recusada. Depois de começar, não dá para parar.
- **Trocar de nome** (de pessoa para empresa, por exemplo): os programas antigos recusam. Antes de trocar, publique uma versão
  ainda com o certificado antigo e com os dois nomes em `publisherName`, e espere os clientes atualizarem.

## Caminho A: Azure Artifact Signing

### Na Azure (uma vez)

1. Assinatura Azure paga por uso. A gratuita não serve.
2. Registrar `Microsoft.CodeSigning` e criar a conta de assinatura, plano Basic. **A cobrança começa ao criar a conta.**
3. Validar a identidade. Exige a função `Artifact Signing Identity Verifier`.
4. Criar um perfil de certificado do tipo **Public Trust**.
5. Criar um registro de aplicativo e dar a ele só a função `Artifact Signing Certificate Profile Signer`, só nesse perfil.

### `scripts/dist-signed.js` (novo)

A configuração de assinatura **não vai no `package.json`**: lá, `npm run dist` deixaria de funcionar em qualquer PC sem a
credencial, inclusive no robô `atualiza-navegador`, que só testa. O que se passa em `config` é somado ao bloco `build` do `package.json`.

```js
import { build, Platform } from 'electron-builder';

await build({
  targets: Platform.WINDOWS.createTarget(),
  publish: 'never',
  config: {
    win: {
      forceCodeSigning: true, // falha se algo sair sem assinatura
      signExts: NOT_OURS,     // ver "O que assinar"
      azureSignOptions: {
        publisherName: 'NOME EXATO DO CERTIFICADO',
        endpoint: 'https://<região>.codesigning.azure.net/',
        codeSigningAccountName: '<conta>',
        certificateProfileName: '<perfil>',
      },
    },
  },
});
```

Esses valores não são segredo.

### `package.json`, em `scripts`

```json
"dist:signed": "node scripts/prepare-browser.js && node scripts/dist-signed.js",
"check:signature": "node scripts/check-signature.js"
```

### `publica.yml`

```yaml
  publica:
    environment: publicacao   # só a main, com aprovação sua
    steps:
      # ... iguais até os testes
      - run: npm run dist:signed      # no lugar de "npm run dist"
        env:
          AZURE_TENANT_ID: ${{ secrets.AZURE_TENANT_ID }}
          AZURE_CLIENT_ID: ${{ secrets.AZURE_CLIENT_ID }}
          AZURE_CLIENT_SECRET: ${{ secrets.AZURE_CLIENT_SECRET }}
      - run: npm run check:signature  # antes de instalar e de publicar
```

Entrar na Azure sem senha guardada (OIDC) é mais seguro. A [ação oficial da Microsoft](https://github.com/Azure/artifact-signing-action) aceita;
a documentação do `electron-builder` só fala nas três variáveis acima. Vale testar OIDC na implementação e usar a senha só se não der.

## Caminho B: SSL.com com eSigner

### `scripts/dist-signed.js`

Igual ao do caminho A, com isto no lugar de `azureSignOptions`:

```js
signtoolOptions: {
  publisherName: 'NOME EXATO DO CERTIFICADO',
  signingHashAlgorithms: ['sha256'],
  sign: './scripts/sign.cjs',
},
```

### `scripts/sign.cjs` (novo)

Recebe do `electron-builder` um arquivo por vez (`configuration.path`) e o entrega ao
[CodeSignTool](https://github.com/SSLcom/esigner-codesign), da SSL.com. Precisa:

- ler as quatro credenciais das variáveis de ambiente, e parar com erro claro se faltar uma;
- nunca escrever o comando no log, porque ele leva a senha;
- usar uma versão fixa do CodeSignTool, com o SHA-256 conferido.

São cerca de 3 assinaturas por versão, se só o que é nosso for assinado: 20 dão para 6 montagens por mês. A extra custa US$ 1.

### `publica.yml`

Igual ao caminho A, com `ES_USERNAME`, `ES_PASSWORD`, `ES_CREDENTIAL_ID` e `ES_TOTP_SECRET` no lugar das variáveis da Azure.

## Nos dois caminhos

- **O que assinar:** `Ads Profiles.exe`, o desinstalador e o instalador. Por padrão, o `electron-builder` 26.18 também assinaria os
  9 `.exe` do navegador que vai dentro (`resources/browsers`), o que gastaria a cota da SSL.com em uma ou duas montagens.
  `signExts` aceita exclusões pelo fim do nome: `NOT_OURS = ['!chrome.exe', '!chrome_proxy.exe', '!ffmpeg-win64.exe', ...]`,
  montada por uma leitura de `build/browsers`. O log da montagem mostra o que foi assinado: conferir na primeira vez.
- **`scripts/check-signature.js` (novo, `npm run check:signature`):** roda `Get-AuthenticodeSignature` no instalador e em
  `dist/win-unpacked/Ads Profiles.exe`. Exige estado `Valid`, o nome certo e carimbo de tempo. Sem o carimbo, a assinatura
  para de valer quando o certificado vence, e o da Azure dura 3 dias.
- **`scripts/release.js`:** chamar essa conferência antes do `gh release create`, para também valer na publicação à mão.
- **`atualiza-navegador.yml`:** não muda. Roda sem aprovação e não pode ter acesso à assinatura.
- **`README.md`:** trocar o aviso de "não tem assinatura digital".

## Como guardar as credenciais

- A chave do certificado nunca sai da nuvem (Azure ou SSL.com). **Não existe arquivo `.pfx` para vazar.** Desde 2023 é regra.
- No GitHub, em *Settings → Environments → publicacao*: só a branch `main`, com você como aprovador obrigatório, e os segredos
  dentro desse ambiente, não no repositório. Se o plano do GitHub não liberar aprovação em repositório privado, limite ao menos a branch.
- Os segredos só aparecem no passo que assina, nunca no `npm ci` nem nos testes.
- Fixar as ações de terceiros pelo código do commit, e não por `@v5`.
- Verificação em duas etapas no GitHub e na conta de assinatura, com os códigos de recuperação fora do PC.
- Anotar no calendário o vencimento do certificado e da senha da Azure.
- Se vazar: revogar o certificado, trocar os segredos e publicar uma versão nova. O nome precisa continuar igual.

## Ordem de execução

1. Você decide: nome de pessoa ou empresa, e em qual país.
2. Você contrata e faz a validação de identidade (de dias a semanas, depende dos documentos).
3. Implementar os arquivos acima numa ramificação.
4. Montar uma versão de teste assinada, sem publicar. No Windows limpo: instalar, conferir o nome, atualizar da 1.0.0 para ela.
5. Conferir que uma versão sem assinatura é recusada por ela.
6. Publicar, com o seu ok.

## Não confirmado

- Se a SSL.com aceita documento brasileiro: o site não fala em restrição de país.
- Se a Azure exige tempo mínimo de empresa: não achei na página oficial.
- O preço da Azure veio de uma página da Microsoft que diz "a partir de US$ 9,99/mês". A tabela oficial não carregou.
