/**
 * O Fingerprint Chromium saiu e o Clearcote entrou no lugar, na mesma versão do Chromium (158):
 * ele abre a mesma pasta, com os logins. Inclui os perfis da lixeira.
 */
export function up(db) {
  db.exec("UPDATE profiles SET engine = 'clearcote' WHERE engine = 'fingerprint-chromium'");
}
