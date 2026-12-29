/** Outra cópia do programa, para os testes de dois abrindo juntos. Argumentos: banco e hora de começar. */
import { openDatabase } from '../src/db/database.js';
import { ProxyStore } from '../src/proxy/ProxyStore.js';

const [dbPath, startAt] = process.argv.slice(2);
// O node --test também executa este arquivo, sem argumentos: aí não há o que fazer.
if (dbPath) {
  for (const level of ['debug', 'info', 'warn']) console[level] = () => {};
  while (Date.now() < Number(startAt)) { /* todos saem na mesma hora */ }
  const db = openDatabase(dbPath);
  const store = new ProxyStore(db);
  store.create({ host: 'novo.teste', port: process.pid % 60000 + 1, username: 'u', password: `senha-${process.pid}` });
  const texts = store.list().map((proxy) => store.getText(proxy.id)).sort();
  db.close();
  process.stdout.write(JSON.stringify({ pid: process.pid, texts }));
}
