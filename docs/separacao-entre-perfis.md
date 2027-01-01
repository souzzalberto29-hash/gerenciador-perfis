# Separação entre perfis no mesmo PC

Medido em 01/01/2027 no playground público do Fingerprint.com, com **Clearcote 158.0.8127.107** e Chrome 159.0.8154.113 como
referência. PC: notebook com Intel UHD e NVIDIA RTX 3050, escala 125%. Foram 97 visitas válidas, cada uma numa pasta nova.
A proposta entrou no programa na 1.3.0, e foi medida de novo no motor 159: ver o fim.

## Resultado

1. **Hoje, no mesmo IP, os perfis se juntam.** Os 7 primeiros perfis medidos receberam o mesmo identificador.
2. **Trocar o IP não separou.** O mesmo perfil, no IP do PC e no da proxy, recebeu o mesmo identificador, com o fuso igual ou
   com o fuso da proxy. Isto contradiz a medição de 29/12 anotada em `src/engine/README.md`.
3. **O que separou foi memória, núcleos e tela sensível ao toque, juntos.** Modelo da placa, tamanho da tela, idioma, fuso e
   versão do Windows não separaram.
4. **Nenhum perfil Intel com identidade foi acusado de adulterado.** Todos os 7 com NVIDIA foram. O Chrome real, na mesma NVIDIA, não foi.

## Sinais iguais em todos os perfis

Canvas, áudio, lista de fontes, emoji, parâmetros e extensões do WebGL, cálculo matemático, plugins, bateria e teclado.
São os mesmos do Chrome real deste PC, menos o teclado: o Chrome mostra pt-BR e o Clearcote mostra en-US.
Variam por perfil: memória, núcleos, tela e modelo da placa.

## O que foi testado

"Nota" é a `tampering_ml_score` do site, de 0 a 1. A menor nota acusada foi 0,81; a maior não acusada, 0,69.

| Mudança | Separou? | Acusado? |
|---|---|---|
| Outro IP, mesmo fuso ou fuso da proxy | não | não |
| Idioma en-US, Windows 15.0, cores P3, sem LCD, letra 15, 17 ou 18 | não | não |
| Canvas sem placa de vídeo | não, embora o canvas mude | não, mas a nota sobe para 0,46 |
| Escala 100% ou 150% | uma vez sim, na repetição não | não |
| Toque (10 pontos) com 8, 12 (8 GB) ou 20 núcleos (16 GB) | **sim, igual na repetição** | não |
| Toque com 12 núcleos e 16 GB | uma vez sim, duas não | não |
| Toque com 16 núcleos, ou com 32 GB | não muda: esses já ficam em outro grupo | não |
| 24 núcleos; 16 núcleos com 32 GB | **sim** | não |
| 12 núcleos com 32 GB | **sim**, mas uma vez juntou com 12 núcleos e 16 GB | não |
| 32 núcleos | um grupo próprio só com 16 GB | não, mas a nota chega a 0,59 |
| 4 núcleos | não | não |
| NVIDIA declarada e usada de verdade, 12 ou 16 núcleos | às vezes | **sim, 7 de 7** (0,84 a 0,95) |
| Motor sem nenhuma identidade nossa | sim | **sim**, Intel (0,81) e NVIDIA (0,99) |

O toque usa `--fingerprint-max-touch-points=10` com `--touch-events=enabled`. Só a primeira deixa uma contradição: 10 pontos de
toque sem os eventos de toque. Com as duas, pontos, eventos e CSS combinam.

O ruído de canvas não foi repetido: já se sabe que um site consegue prová-lo.

## Proposta, só para perfis novos

1. **Uma segunda tabela de computadores**, ao lado da atual. Cada perfil guarda qual tabela usou. As tabelas de
   `src/engine/identity.js` e os perfis existentes não mudam.
2. **Escolher a combinação menos usada neste PC**, em vez de sortear. Hoje, no notebook Intel, 62% dos sorteios caem no mesmo grupo.
3. **Oito combinações para notebook Intel:**

| Núcleos | Memória | Toque |
|---|---|---|
| 12 | 16 GB | não |
| 8 | 16 GB | sim |
| 12 | 8 GB | sim |
| 20 | 16 GB | sim, só com tela comum |
| 16 | 16 GB | não |
| 24 | 16 GB | não |
| 12 | 32 GB | não |
| 16 | 32 GB | não |

Prova, com `docs/medicoes/separacao-proposta.json`: **7 identificadores em 8 perfis na primeira passada e 8 em 8 na segunda**, com
outras telas. Nenhum acusado. A nota mais alta foi a de 20 núcleos com toque e tela de 2048x1280 (0,69), por isso a tela comum.

4. **NVIDIA:** não vender para PC só com NVIDIA antes de medir no 159. A causa não foi achada: os sinais que o site mostra são
   iguais aos do Chrome real, menos fuso e teclado. Em PC com Intel e NVIDIA o programa já usa a Intel.

## Limites

- Do nono perfil em diante, as combinações se repetem. Isto reduz a ligação entre perfis; não a elimina.
- É a demonstração pública: ela avisa que usa menos sinais e um modelo mais antigo que o serviço pago.
- O site decide por semelhança com o que já viu, e a resposta oscila. O perfil 43 sem toque ficou num grupo no IP do PC (3 vezes)
  e em outro na proxy (1 vez).
- O IP do PC era de VPN, e o da proxy, de datacenter. IP residencial não foi medido.
- Computador de mesa, AMD e PC só com NVIDIA não foram medidos.
- O efeito do toque em sites de uso diário não foi testado: alguns podem mostrar botões maiores.

## No programa, com o motor 159 (01/01/2027)

`docs/medicoes/separacao-programa.json`, com a identidade calculada pelo código da 1.3.0: 16 visitas, no mesmo IP.

- **7 identificadores em 8 perfis na primeira passada, 8 em 8 na segunda.** Os que se juntaram foram 16 núcleos com 16 GB e com 32 GB.
- **Nenhum acusado de adulterado.** Maior nota: 0,06.
- **A mesma combinação com outra semente recebeu o mesmo identificador** em 7 das 8. Por isso, do nono perfil em diante, eles voltam a se juntar.
- NVIDIA, medida à parte no 159: acusada 2 de 2 (0,81 e 0,84).
- Toque: Google, Facebook, Instagram, YouTube e Meta Business abriram na versão de computador, com o mouse como principal. Só a página
  inicial, sem login.

## Repetir no 159

```bash
MOTOR_PATH=/caminho/chrome.exe JUNTOS=2 node scripts/medir-separacao.js docs/medicoes/separacao-programa.json
```

Leva uns 9 minutos: o site recusa (erro 429) mais de uns 2 testes por minuto. Cada linha mostra a versão do motor.
