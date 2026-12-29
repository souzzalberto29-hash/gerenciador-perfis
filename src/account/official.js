/**
 * O servidor de contas do produto: { url, publicKey }. A chave pública confere as autorizações
 * e pode ser vista por qualquer um; a privada só existe no servidor (npm run gerar-chave, lá).
 *
 * null = ainda não publicado: o programa abre sem pedir login.
 */
export const OFFICIAL_ACCOUNT = null;
