/** O IP do último teste ainda vale? Depois de uma rotação, só um teste novo diz. */
const hasCurrentIp = (proxy) => proxy.last_ip !== null
  && (proxy.rotation_requested_at === null || proxy.last_success_at > proxy.rotation_requested_at);

/**
 * @param {object[]} proxies linhas da tabela
 * @param {Map<string, { id: string, name: string }[]>} usedBy perfis de cada proxy
 * @returns {Map<string, { type: string, message: string }[]>} alertas por id de proxy
 */
export function findAlerts(proxies, usedBy) {
  const alerts = new Map(proxies.map((proxy) => [proxy.id, []]));

  for (const { id, previous_country: before, last_country: now } of proxies) {
    if (before && now && before !== now) {
      alerts.get(id).push({ type: 'COUNTRY_CHANGED', message: `País mudou de ${before} para ${now} desde o teste anterior` });
    }
  }

  // Vale para proxies diferentes com a mesma saída e para um proxy dividido entre perfis.
  for (const [ip, group] of Map.groupBy(proxies.filter(hasCurrentIp), (proxy) => proxy.last_ip)) {
    const profiles = group.flatMap((proxy) => usedBy.get(proxy.id) ?? [])
      .sort((a, b) => a.name.localeCompare(b.name));
    if (profiles.length < 2) continue;
    const names = profiles.slice(0, 5).map((p) => p.name).join(', ');
    const rest = profiles.length > 5 ? ` e mais ${profiles.length - 5}` : '';
    for (const proxy of group) {
      if (!usedBy.has(proxy.id)) continue;
      alerts.get(proxy.id).push({ type: 'SHARED_IP', message: `${profiles.length} perfis saem pelo IP ${ip}: ${names}${rest}` });
    }
  }
  return alerts;
}
