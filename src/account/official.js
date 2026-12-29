/**
 * O servidor de contas do produto. A chave pública confere as autorizações e pode ser vista por
 * qualquer um; a privada só existe no servidor. Trocar uma exige trocar a outra.
 */
export const OFFICIAL_ACCOUNT = {
  url: 'https://app.adsprofiles.com',
  publicKey: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAK8N9KnnbHFN5N+dMxlYKilQOjL/kWqfxAXTr3SbzXhY=
-----END PUBLIC KEY-----
`,
};
