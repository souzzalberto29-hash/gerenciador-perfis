/** O dia do pagamento, só nas proxies que não saíram na hora. A lista explica ao cliente que é a que ele pagou. */
export function up(db) {
  db.exec('ALTER TABLE purchases ADD COLUMN late_since TEXT');
}
