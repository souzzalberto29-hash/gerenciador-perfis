import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

const run = promisify(execFile);
const KEEP_MS = 60000;
const TASKBAR = 48;
/** Num notebook com duas placas, o navegador usa a integrada: por isso a ordem. */
const MAKERS = [['intel', 'VEN_8086'], ['amd', 'VEN_1002'], ['nvidia', 'VEN_10DE']];

// O PowerShell não conhece a escala da tela: o Windows já lhe entrega as medidas em pixels de CSS.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { @{
  primary = $_.Primary; width = $_.Bounds.Width; height = $_.Bounds.Height; free = $_.WorkingArea.Height } })
$cards = @(Get-CimInstance Win32_VideoController | ForEach-Object { @{
  id = [string]$_.PNPDeviceID; width = $_.CurrentHorizontalResolution; height = $_.CurrentVerticalResolution } })
$dpi = (Get-ItemProperty 'HKCU:\\Control Panel\\Desktop\\WindowMetrics' -ErrorAction SilentlyContinue).AppliedDPI
$battery = @(Get-CimInstance Win32_Battery).Count -gt 0
@{ screens = $screens; cards = $cards; dpi = $dpi; battery = $battery } | ConvertTo-Json -Depth 4 -Compress
`;

/** Escala da tela principal. A do registro só muda ao entrar de novo no Windows: vale se nada melhor servir. */
function readScale({ cards, dpi }, primary) {
  const scales = cards.filter((card) => card.width && card.height).map((card) => ({
    x: Math.round((card.width / primary.width) * 96), y: Math.round((card.height / primary.height) * 96),
  })).filter(({ x, y }) => Math.abs(x - y) <= 1 && x >= 96 && x <= 480).map(({ x }) => x);
  const chosen = scales.includes(dpi) ? dpi : scales[0] ?? dpi ?? 96;
  return chosen / 96;
}

/** Resume o que o Windows informou no que a identidade precisa respeitar. */
export function describePc(raw) {
  const primary = raw.screens.find((screen) => screen.primary) ?? raw.screens[0];
  if (!primary?.width || !primary.height) throw new Error('O Windows não informou nenhuma tela');
  // Uma janela maximizada em qualquer monitor precisa caber na tela declarada. Monitor em pé fica de fora:
  // para caber nele, todos os perfis teriam de declarar uma tela 4K.
  const wide = raw.screens.filter((screen) => screen.width >= screen.height);
  const active = raw.cards.filter((card) => card.width);
  const [maker = null] = MAKERS.find(([, vendor]) => active.some((card) => card.id.includes(vendor))) ?? [];
  const taskbar = primary.height - primary.free;
  return {
    maker,
    laptop: Boolean(raw.battery),
    scale: readScale(raw, primary),
    screen: {
      width: Math.max(primary.width, ...wide.map((screen) => screen.width)),
      height: Math.max(primary.height, ...wide.map((screen) => screen.height)),
    },
    // Barra escondida ou na lateral: declara a altura normal, porque um site estranha tela sem barra.
    taskbar: taskbar > 0 && taskbar <= 100 ? taskbar : TASKBAR,
  };
}

async function query() {
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, timeout: 30000 });
    return describePc(JSON.parse(stdout));
  } catch (error) {
    logger.error('Falha ao ler a tela e a placa deste PC', error);
    throw new AppError('Não foi possível ler a tela e a placa de vídeo deste PC. O perfil não foi aberto, para não aparecer como outra pessoa. Tente de novo.',
      { status: 503, code: 'PC_UNREADABLE', cause: error });
  }
}

let reading = null;
let readAt = 0;

/** Lê o PC. Aberturas seguidas dividem a mesma leitura, que leva um ou dois segundos; falha não é guardada. */
export function readPc() {
  if (!reading || Date.now() - readAt > KEEP_MS) {
    readAt = Date.now();
    const current = query();
    reading = current;
    current.catch(() => { if (reading === current) reading = null; });
  }
  return reading;
}
