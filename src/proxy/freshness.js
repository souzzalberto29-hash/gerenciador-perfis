const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** O último teste ainda diz por onde o proxy sai? */
export function needsTest(proxy, now = Date.now()) {
  const { last_test_ok: ok, last_success_at: successAt, rotation_requested_at: rotatedAt } = proxy;
  if (!successAt || !ok) return true;
  if (rotatedAt && rotatedAt >= successAt) return true;
  const age = now - Date.parse(successAt);
  return age < 0 || age > MAX_AGE_MS; // negativo: o relógio do PC foi mexido
}
