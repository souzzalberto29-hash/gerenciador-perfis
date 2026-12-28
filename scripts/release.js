/**
 * Publica dist/ no repositório público de instaladores, na versão do package.json.
 * Usa o login do GitHub CLI (ou GH_TOKEN). A versão só fica visível depois que
 * todos os arquivos subiram: ninguém recebe uma atualização pela metade.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(fs.readFileSync(`${root}/package.json`, 'utf8'));
const { owner, repo } = pkg.build.publish;
const tag = `v${pkg.version}`;
const installer = `dist/Gerenciador-de-Perfis-Setup-${pkg.version}.exe`;
const files = [installer, `${installer}.blockmap`, 'dist/latest.yml'];

for (const file of files) {
  if (!fs.existsSync(`${root}/${file}`)) throw new Error(`Falta ${file}: rode "npm run dist" antes`);
}
if (!fs.readFileSync(`${root}/dist/latest.yml`, 'utf8').includes(`version: ${pkg.version}\n`)) {
  throw new Error('dist/latest.yml é de outra versão: rode "npm run dist" de novo');
}

const gh = (...args) => execFileSync('gh', [...args, '--repo', `${owner}/${repo}`], { cwd: root, stdio: 'inherit' });
gh('release', 'create', tag, ...files, '--draft', '--title', pkg.version, '--notes', `Versão ${pkg.version}.`);
gh('release', 'edit', tag, '--draft=false', '--latest');
console.log(`Publicado: https://github.com/${owner}/${repo}/releases/tag/${tag}`);
