# Teste do Ads Profiles em outro PC

Serve para conferir a placa de vídeo em dois computadores: um com **AMD** e um só com **NVIDIA**.
Não precisa saber programar: é abrir páginas e tirar fotos da tela.

**Use a versão 1.0.6 ou mais nova.** As anteriores não têm o que vamos conferir.

## Antes de começar

1. Aperte **Ctrl + Shift + Esc**, abra **Desempenho** e olhe as placas na lista (GPU 0, GPU 1).
   - Teste AMD: precisa aparecer uma placa **AMD Radeon**.
   - Teste NVIDIA: precisa aparecer **só NVIDIA**. Se houver Intel ou AMD junto, esse PC não serve para este teste.
2. **Foto 1:** essa tela, com os nomes das placas.
3. Anote se é notebook ou PC de mesa, e quantos monitores tem.
4. Atualize o Google Chrome.
5. Instale o Ads Profiles, entre na sua conta e crie **3 perfis novos, sem proxy**, no navegador Clearcote.

## As fotos

Faça primeiro no **Google Chrome** e depois em **cada um dos 3 perfis**. Espere 10 segundos em cada página.

| Página | O que precisa aparecer na foto |
|---|---|
| `browserleaks.com/webgl` | **Unmasked Renderer** e **Max Vertex Uniform Vectors** |
| `browserleaks.com/webgpu` | **Vendor**, **Architecture** e as linhas **Subgroup** |

São 8 fotos. Dê nomes como `chrome-webgl`, `perfil1-webgpu`.

## Conferir o uso

- [ ] O perfil abriu em menos de 20 segundos, sem piscar nem ficar com a tela preta.
- [ ] Um vídeo do YouTube em 1080p tocou sem travar.
- [ ] Feche e abra um perfil de novo: o **Unmasked Renderer** continua o mesmo.

## No fim

1. Aperte **Windows + R**, cole `%APPDATA%\gerenciador-perfis\logs` e aperte Enter.
2. Copie o arquivo **app.log**. Ele tem os nomes dos perfis: mande só para quem está fazendo o teste.
3. Junte as fotos, o app.log e as anotações.
4. Se o PC é de outra pessoa: apague os 3 perfis, saia da conta e desinstale o programa.

## Se quiser testar mais (só notebook com duas placas)

Em Configurações, Sistema, Tela, Elementos gráficos, dá para escolher "Alto desempenho" para o `chrome.exe` do Clearcote.
Anote como estava, escolha, refaça as fotos de um perfil e **volte como estava**.

## Como saber se passou

A marca, o **Max Vertex Uniform Vectors** e os **Subgroup** do perfil são iguais aos do Chrome no mesmo PC.
O modelo da placa pode ser diferente: isso é de propósito. Faltar `shader-f16` e `subgroups` no perfil já é conhecido.
