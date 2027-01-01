# Versão para Mac: levantamento e plano

01/01/2027. Nada do programa foi alterado. Preços lidos nesta data, sem impostos.

## Resumo

- **Dá para fazer.** O programa de hoje já monta e abre num Mac do GitHub, sem mudar uma linha: 227 testes passam, 2 falham e 29 são pulados. [Ver a execução](https://github.com/souzzalberto29-hash/gerenciador-perfis/actions/runs/53147026080).
- **O que trava é a licença do motor.** O plano comum proíbe repassar aos clientes. É preciso um extra, a "chave de distribuição", com preço só sob consulta.
- **Só Mac com chip Apple** (M1 em diante). O motor não existe para Mac com Intel.

## O que só funciona no Windows

| Parte | Hoje | No Mac |
|---|---|---|
| Pasta dos dados | `%APPDATA%\gerenciador-perfis` | Já vai sozinha para `~/Library/Application Support/gerenciador-perfis` |
| Baixar o motor (`EngineInstaller.js`, `release.js`) | zip com `chrome.exe`, `tar` e `icacls` do Windows | Outro arquivo e outra estrutura (`Chromium.app`) |
| Abrir e fechar (`nativeProcess.js`) | Confere o arquivo `lockfile` e fecha com `taskkill` | Conferir `SingletonLock` e fechar com SIGTERM. Medido: fecha em até 1,4 s e o cookie continua lá |
| Tela e placa (`pc.js`) | PowerShell e registro | Ler a tela pelo Electron e o chip pelo macOS |
| Identidade (`identity.js`) | Só placas Intel, NVIDIA e AMD, com Direct3D | Tabela nova, separada, só de Macs. A atual não muda |
| Conferência da placa (`gpuCheck.js`) | Pede o disfarce de Windows | Pedir o de Mac. Não há segunda placa para escolher |
| Senhas de proxy e sessão (`dpapi.js`, `keyring.js`, `sessionStore.js`) | Proteção do Windows | **Hoje ficariam sem proteção no Mac.** Usar as Chaves do macOS. Obrigatório antes de vender |
| Proxy | Ponte local em Node | Nada no código é só do Windows. Falta testar queda e vazamento no Mac |
| Atualização (`updater.js`, `release.js`) | `latest.yml` e instalador | `latest-mac.yml` e zip. Só funciona com o programa assinado pela Apple |
| Instalador | NSIS `.exe` | `.dmg`. Montado no teste, com 312 MB |
| Ícone | `icon.ico` | `icon.png` já serviu |
| Janela e textos | Barra do Windows; 7 linhas da tela citam Windows ou "este PC" | A janela já abre certa. Trocar os textos e conferir menu, copiar e colar |
| Robôs do GitHub | Só Windows | Um robô separado para o Mac |

**Achado importante:** pedindo um perfil de Mac, o motor gratuito 150 se apresenta como Mac, mas com placa "Intel UHD 770, Direct3D11". Isso não existe num Mac, e um site percebe. Nós teríamos de declarar a placa da Apple, como já fazemos no Windows. Falta ver se a 159 paga faz igual.

**As 2 falhas:** uma é a leitura da tela, que usa PowerShell (esperada). A outra é no backup interrompido no meio: copiou 8 arquivos em vez de 7. Causa ainda não investigada.

**Perfis do Windows no Mac:** os logins não passam de um para o outro, porque cada sistema tranca os cookies com uma chave própria. Proposta: avisar e não abrir no Mac um perfil criado no Windows.

## Licença do Clearcote

| Plano | Preço | Serve para vender dentro do nosso programa? |
|---|---|---|
| Chave grátis | US$ 0, 1 navegador por vez | Não |
| Personal | US$ 15/mês, até 15 | Não |
| Pro | US$ 49/mês, até 250 ao todo | Sozinho, não: proíbe dividir com clientes |
| Pro Unlimited | US$ 249/mês, sem limite, com internet | Só com a chave de distribuição |
| Platform | US$ 2.000/mês, sem limite, sem internet | Sim, como parte do nosso produto |
| **Chave de distribuição** | **Sob consulta**, somada a um plano pago | **É a feita para isso.** O cliente não vê chave nem cria conta |

Fontes: [preços](https://clearcotelabs.com/pricing), [empresas](https://clearcotelabs.com/enterprise), [termos](https://clearcotelabs.com/terms), [licença Platform](https://clearcotelabs.com/platform-licence).

O que falta eles responderem por escrito:

1. Preço da chave de distribuição, em qual plano ela entra e os limites por chave.
2. Se vale para Mac. A página de instalação oferece a 159 para Mac (`159.0.8154.59`, atrás da do Windows), mas a licença Platform só cita Linux e Windows.
3. Se podemos assinar o motor com a nossa conta da Apple e entregá-lo do nosso servidor.
4. Se aceitam um gerenciador de perfis como o nosso. Não achei proibição, mas é proibido vender o motor "como produto separado".
5. O que acontece com os clientes se a licença acabar. Na Platform, eles podem encerrar com 90 dias de aviso, e o motor tem de sair de todos os clientes.
6. Se a [falha que derruba abas no Mac](https://github.com/clearcotelabs/clearcote-browser/issues/70) foi corrigida.

O motor gratuito 150 fica só no teste interno.

## Apple

- **Conta de desenvolvedor: US$ 99 por ano.** É a mesma para assinar e para a aprovação automática. Não achei cobrança à parte pela aprovação.
- **Para abrir sem aviso:** assinar com o certificado "Developer ID", ligar a proteção "hardened runtime" e enviar à Apple, que confere por programa. Costuma levar menos de 1 hora. Não passa pela App Store.
- **Tudo que vai no instalador precisa estar assinado**, inclusive o Chromium que já vai junto.
- **Empresa brasileira:** a Apple tem a página de inscrição em português do Brasil e aceita sociedade limitada. Não achei restrição ao Brasil, mas a confirmação só vem na inscrição. Pede:
  - número D-U-N-S, grátis, até 5 dias úteis, e mais 2 para a Apple receber;
  - site no ar e e-mail no domínio da empresa;
  - inscrição feita pelo dono ou por quem pode assinar por ela. Nome fantasia não vale.
- **Como pessoa física** também dá, sem D-U-N-S, mas aparece o nome da pessoa.

Fontes: [inscrição](https://developer.apple.com/br/support/enrollment/), [D-U-N-S](https://developer.apple.com/br/help/account/membership/D-U-N-S/), [aprovação](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution), [certificados](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/).

## Macs do GitHub

**Grátis e sem limite de minutos enquanto o repositório for público.** Fechado, custa US$ 0,062 por minuto. A rodada de hoje daria uns US$ 0,56, e a conta grátis inclui US$ 12 por mês, divididos com os outros robôs. [Preços](https://docs.github.com/en/billing/reference/actions-runner-pricing).

| Dá para testar no GitHub | Só num Mac de verdade |
|---|---|
| Montar, assinar e enviar à Apple | Placa de vídeo real (lá o chip é "Apple M1 (Virtual)") |
| Abrir o programa e o motor, com foto da tela | Tela Retina, dois monitores, bateria |
| Cookies, fechar, baixar o motor, proxy | Primeira instalação como cliente, com os avisos do macOS |
| Atualização de uma versão para outra | Pedidos de senha das Chaves do macOS |
| Os testes automáticos | Uso longo, muitos perfis, suspender e voltar |

Para a coluna da direita basta um Mac M1 ou mais novo emprestado por algumas horas.

## Plano

| Etapa | O que | Custo | Precisa do ok |
|---|---|---|---|
| 1 | Mandar as 6 perguntas ao Clearcote | 0 | Sim, para enviar |
| 2 | Adaptar o código e testar no GitHub com o motor 150, sem vender | 0 | Sim |
| 3 | Abrir a conta da Apple, assinar e testar a atualização | US$ 99/ano | Sim |
| 4 | Licença do Clearcote com a chave de distribuição; trocar o 150 pelo 159 e medir tudo de novo | A partir de US$ 49/mês **mais** a chave, sob consulta | Sim |
| 5 | Teste num Mac de verdade | 0 se emprestado | Sim |
| 6 | Publicar | 0 | Sim |

**Recomendação:** começar pela 1, porque ela decide se o negócio fecha. A 2 pode andar junto, sem gasto. A 3 e a 4 só depois da resposta deles.

**Para não mexer no Windows:** o código do Mac fica em arquivos próprios, escolhidos pelo sistema. Tabelas de identidade, banco, `npm run dist` e instalador do Windows ficam iguais, e os testes do Windows têm de continuar passando.

## Como repetir o teste

`.github/workflows/sonda-mac.yml` e `scripts/mac/sonda-motor.js`, só neste ramo. Rodam ao mudar um desses arquivos, sem segredos, e não publicam nada. Retirar antes de juntar à `main`.
