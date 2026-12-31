import fs from 'node:fs/promises';
import path from 'node:path';

/** Onde o Chromium guarda "Ao iniciar". No Windows é o segundo, que ele assina: por isso só lemos. */
const FILES = ['Preferences', 'Secure Preferences'];

async function choseStartup(userDataDir) {
  for (const file of FILES) {
    try {
      const { session } = JSON.parse(await fs.readFile(path.join(userDataDir, 'Default', file), 'utf8'));
      if (session?.restore_on_startup !== undefined) return true;
    } catch { /* perfil nunca aberto ou arquivo ilegível: vale o nosso padrão */ }
  }
  return false;
}

/** As abas voltam ao abrir o perfil, a não ser que o usuário tenha escolhido outra coisa em "Ao iniciar". */
export async function startupTabsArgs(userDataDir) {
  return await choseStartup(userDataDir) ? [] : ['--restore-last-session'];
}
