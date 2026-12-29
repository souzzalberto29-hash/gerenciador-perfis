/**
 * Marca como "v0:" (texto puro) toda senha e link que existe até aqui. Logo depois, ao terminar
 * de abrir o banco, prepareSecrets (src/proxy/secrets.js) troca cada "v0:" pelo valor criptografado.
 *
 * Em dois passos porque criar a chave depende do Windows: se falhar, o programa abre mesmo assim
 * e tenta de novo na próxima vez. A marca também evita confusão com uma senha que comece com "v1:".
 */
export function up(db) {
  db.exec(`
    UPDATE proxies SET password = 'v0:' || password WHERE password IS NOT NULL;
    UPDATE proxies SET rotation_url = 'v0:' || rotation_url WHERE rotation_url IS NOT NULL;

    -- Com uma linha: falta refazer o arquivo do banco para sumir com as sobras em texto puro.
    CREATE TABLE secrets_cleanup (pending INTEGER NOT NULL);
    INSERT INTO secrets_cleanup SELECT 1
      WHERE EXISTS (SELECT 1 FROM proxies WHERE password IS NOT NULL OR rotation_url IS NOT NULL);
  `);
}
