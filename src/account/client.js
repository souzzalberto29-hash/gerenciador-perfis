import { AppError } from '../utils/errors.js';

const TIMEOUT_MS = 15000;
const PIX_TIMEOUT_MS = 60000;

export class AccountOfflineError extends AppError {
  constructor(cause) {
    super('Não foi possível falar com o servidor. Confira a sua internet e tente de novo.',
      { status: 503, code: 'ACCOUNT_OFFLINE', cause });
  }
}

/** Conversa com o servidor de contas. Não escreve senha nem código da sessão em log. */
export function createAccountClient({ url, version }) {
  async function post(route, body, token, timeoutMs = TIMEOUT_MS) {
    let res;
    let data;
    try {
      res = await fetch(`${url}/api/app/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
        body: JSON.stringify(body),
        redirect: 'error', // a senha não segue para outro endereço
        signal: AbortSignal.timeout(timeoutMs),
      });
      data = await res.json();
    } catch (error) {
      throw new AccountOfflineError(error);
    }
    if (res.ok) return data;
    // Só vale como recusa o que o nosso servidor explicou. O resto é defeito no caminho.
    const { code, message } = data?.error ?? {};
    if (res.status >= 500 || typeof code !== 'string' || typeof message !== 'string') throw new AccountOfflineError();
    throw new AppError(message, { status: res.status, code });
  }

  return {
    login: ({ email, password, installation, computer }) => post('entrar',
      { email, senha: password, instalacao: installation, computador: computer, versao: version }),
    renew: (token) => post('renovar', { versao: version }, token),
    logout: (token) => post('sair', {}, token),
    support: (message, token) => post('suporte', { mensagem: message, versao: version }, token),
    /** Rotas de proxies. Gerar um Pix fala com três serviços e pode demorar. */
    shop: (route, body, token) => post(route, body, token, /(comprar|renovar)$/.test(route) ? PIX_TIMEOUT_MS : TIMEOUT_MS),
  };
}
