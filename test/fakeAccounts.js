import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';

const DAY_MS = 24 * 60 * 60 * 1000;
export const COMPANY_A = '11111111-1111-4111-8111-111111111111';
export const COMPANY_B = '22222222-2222-4222-8222-222222222222';

/** Servidor de contas de mentira, com as mesmas rotas e a mesma assinatura do verdadeiro. */
export async function startFakeAccounts(t) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const sessions = new Map(); // token -> { email, installation }
  const fake = {
    maxProfiles: 10, paidUntil: null, down: false, requests: [], sessions,
    support: [], supportDown: false,
    companies: { 'ana@teste.com': COMPANY_A, 'bia@teste.com': COMPANY_B },
    tamper: (text) => text,
    /** Loja de proxies: (rota, dados, e-mail) => [status, corpo]. Por padrão, a venda está desligada. */
    shop: (route) => [200, route === 'minhas' ? { a_venda: false, proxies: [], compras: [] } : { a_venda: false, tipos: [] }],
    now: Date.now,
  };
  const authorize = ({ email, installation }) => {
    const now = fake.now();
    const content = Buffer.from(JSON.stringify({
      versao: 1, empresa: { id: fake.companies[email], nome: 'Empresa' }, pessoa: { id: 'p', nome: 'Pessoa', email, cargo: 'dono' },
      instalacao: installation, plano: 'inicial', limites: { perfis: fake.maxProfiles, pessoas: 1 }, conta_valida_ate: fake.paidUntil,
      emitida_em: new Date(now).toISOString(), vale_ate: new Date(now + 3 * DAY_MS).toISOString(),
    })).toString('base64url');
    return fake.tamper(`${content}.${sign(null, Buffer.from(content), privateKey).toString('base64url')}`);
  };
  const answer = (route, body, token) => {
    if (route === '/api/app/entrar') {
      if (!fake.companies[body.email] || body.senha !== 'senha certa') return [401, { error: { code: 'SENHA_ERRADA', message: 'E-mail ou senha incorretos.' } }];
      const created = `token-${sessions.size + 1}-${Math.random()}`;
      sessions.set(created, { email: body.email, installation: body.instalacao });
      return [200, { token: created, autorizacao: authorize(sessions.get(created)) }];
    }
    if (!sessions.has(token)) return [401, { error: { code: 'SESSAO_ENCERRADA', message: 'Entre de novo.' } }];
    if (route === '/api/app/renovar') return [200, { autorizacao: authorize(sessions.get(token)) }];
    if (route === '/api/app/suporte') {
      if (fake.supportDown) return [409, { error: { code: 'SUPORTE_INDISPONIVEL', message: 'Não conseguimos enviar agora.' } }];
      fake.support.push([sessions.get(token).email, body.mensagem]);
      return [200, { ok: true }];
    }
    if (route.startsWith('/api/app/proxies/')) return fake.shop(route.split('/').at(-1), body, sessions.get(token).email);
    sessions.delete(token);
    return [200, { ok: true }];
  };
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    fake.requests.push(req.url);
    if (fake.down) {
      res.writeHead(502, { 'content-type': 'text/html' }).end('<h1>Bad gateway</h1>');
      return;
    }
    const [status, body] = answer(req.url, JSON.parse(text), req.headers.authorization?.replace('Bearer ', ''));
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  fake.account = {
    url: `http://127.0.0.1:${server.address().port}`,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
  return fake;
}
