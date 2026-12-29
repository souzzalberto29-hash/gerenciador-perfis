/**
 * Confere se saiu um Clearcote mais novo que o do programa. Não altera nada: a troca precisa de testes.
 *
 *   node scripts/check-clearcote.js                só mostra
 *   node scripts/check-clearcote.js --open-issue   abre um aviso no GitHub, uma vez por versão (usado pelo robô)
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { RELEASE } from '../src/engine/release.js';

const REPO = 'clearcotelabs/clearcote-browser';
const ASSET = /^clearcote-(\d+\.\d+\.\d+\.\d+)-windows-x64\.zip$/;

/** A publicação estável mais recente para Windows, se for posterior à do programa. Senão, null. */
export function findUpdate(releases, current = RELEASE) {
  const found = releases.filter((release) => !release.draft && !release.prerelease)
    .flatMap((release) => release.assets.filter(({ name }) => ASSET.test(name)).map((asset) => ({
      tag: release.tag_name, published: release.published_at, version: ASSET.exec(asset.name)[1],
      url: asset.browser_download_url, size: asset.size, sha256: asset.digest?.replace(/^sha256:/, '') ?? null,
    })))
    .sort((a, b) => b.published.localeCompare(a.published));
  const ours = found.find(({ url }) => url === current.url);
  const [latest] = found;
  if (!latest || latest.url === current.url || latest.sha256 === current.sha256) return null;
  return !ours || latest.published > ours.published ? latest : null;
}

export function describeUpdate(update, current = RELEASE) {
  return {
    title: `Clearcote novo: ${update.version} (${update.tag})`,
    body: [
      `O programa usa o ${current.version}. Saiu o ${update.version}, em ${update.published.slice(0, 10)}.`,
      '',
      `- Arquivo: ${update.url}`,
      `- Tamanho: ${update.size}`,
      `- SHA-256 informado pelo GitHub: ${update.sha256 ?? 'não informado'}`,
      '',
      'Nada foi alterado. Como trocar e testar: `src/engine/README.md`, em "Usar".',
      ...(update.version === current.version ? ['', '**Atenção:** é o mesmo número de versão. Quem já baixou não recebe este pacote.'] : []),
    ].join('\n'),
  };
}

async function main() {
  const token = process.env.GH_TOKEN;
  const response = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
    headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  if (!response.ok) throw new Error(`O GitHub respondeu com erro ${response.status}`);
  const update = findUpdate(await response.json());
  if (!update) {
    console.log(`O programa já usa o Clearcote mais novo (${RELEASE.version})`);
    return;
  }
  const { title, body } = describeUpdate(update);
  console.log(`${title}\n\n${body}`);
  if (!process.argv.includes('--open-issue')) return;
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });
  // Inclui os fechados: fechar o aviso quer dizer "já vi".
  const known = JSON.parse(gh('issue', 'list', '--state', 'all', '--limit', '200', '--json', 'title'));
  if (known.some((issue) => issue.title === title)) console.log('\nO aviso já existe.');
  else console.log(`\n${gh('issue', 'create', '--title', title, '--body', body)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
