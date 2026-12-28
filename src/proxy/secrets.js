/**
 * Único lugar que lê e grava a senha e o link de rotação dos proxies.
 *
 * Para criptografar: mude seal() e unseal(), mantendo unseal() capaz de ler o texto
 * puro antigo, e crie uma migração que leia e regrave tudo. Lembre de apagar as
 * cópias *.bak do banco, que continuam em texto puro.
 */
const seal = (value) => value;
const unseal = (stored) => stored;

const toColumn = (value) => (value === null || value === undefined ? null : seal(value));
const fromColumn = (stored) => (stored === null ? null : unseal(stored));

export function createProxySecrets(db) {
  const select = db.prepare('SELECT password, rotation_url FROM proxies WHERE id = ?');
  const updatePassword = db.prepare('UPDATE proxies SET password = ? WHERE id = ?');
  const updateRotationUrl = db.prepare('UPDATE proxies SET rotation_url = ? WHERE id = ?');

  return {
    /** @returns {{ password: string|null, rotationUrl: string|null }} */
    read(id) {
      const row = select.get(id);
      return { password: fromColumn(row.password), rotationUrl: fromColumn(row.rotation_url) };
    },
    /** Grava só o que vier: undefined mantém, null apaga. */
    write(id, { password, rotationUrl }) {
      if (password !== undefined) updatePassword.run(toColumn(password), id);
      if (rotationUrl !== undefined) updateRotationUrl.run(toColumn(rotationUrl), id);
    },
  };
}
