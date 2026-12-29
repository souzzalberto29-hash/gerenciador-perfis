/** A loja de proxies do servidor, de mentira: mesmas rotas e mesmos nomes de campo da verdadeira. */
export function createFakeShop() {
  const shop = { onSale: true, calls: [], charges: new Map(), proxies: [], expiresAt: '2030-01-31T00:00:00.000Z', offlineFor: new Set() };
  const refuse = (status, code, message) => [status, { error: { code, message } }];
  const charge = (email, fields) => {
    const c = {
      id: `c${shop.charges.size + 1}`, situacao: 'pendente', valor_centavos: 3500, proxy: null, atrasou: false, expira_em: null, criada_em: '2029-12-31T00:00:00.000Z', ...fields,
    };
    shop.charges.set(c.id, { ...c, email });
    return [200, { ...c, copia_e_cola: '00020126pix', qr: { tamanho: 21, desenho: 'M0 0h1v1h-1z' } }];
  };
  shop.deliver = (id) => {
    const c = shop.charges.get(id);
    c.situacao = 'entregue';
    if (c.finalidade === 'renovacao') {
      shop.proxies.find((p) => p.id === c.proxy).vence_em = '2030-03-02T00:00:00.000Z';
      return;
    }
    c.proxy = `s${shop.proxies.length + 1}`;
    shop.proxies.push({
      id: c.proxy, cobranca: id, tipo: c.tipo, pais: c.pais, situacao: 'pronta', atrasou_desde: c.atrasou ? c.criada_em : null, ip: `203.0.113.${shop.proxies.length + 1}`, vence_em: shop.expiresAt, email: c.email,
    });
  };
  shop.answer = (route, body, email) => {
    shop.calls.push([route, body]);
    if (shop.offlineFor.has(route)) return [502, {}];
    const mine = (list) => [...list].filter((item) => item.email === email).map(({ email: _, ...item }) => item);
    switch (route) {
      case 'loja': return [200, {
        a_venda: shop.onSale,
        tipos: [['ipv4', 2500], ['isp', 3500]].map(([tipo, preco]) => ({
          tipo, usd_centavos: 1, brl_centavos: preco, paises: [{ id: 'USA', nome: 'Estados Unidos' }, { id: 'BRA', nome: 'Brasil' }],
        })),
      }];
      case 'comprar': return shop.onSale ? charge(email, { finalidade: 'compra', tipo: body.tipo, pais: body.pais }) : refuse(409, 'VENDA_INDISPONIVEL', 'A compra de proxies está indisponível agora.');
      case 'renovar': return charge(email, { finalidade: 'renovacao', tipo: 'isp', pais: 'USA', proxy: body.proxy });
      case 'situacao': return shop.charges.has(body.cobranca) ? [200, shop.charges.get(body.cobranca)] : refuse(404, 'NAO_ENCONTRADO', 'Compra não encontrada.');
      case 'minhas': return [200, { a_venda: shop.onSale, proxies: mine(shop.proxies), compras: mine(shop.charges.values()).filter((c) => ['paga', 'em_analise'].includes(c.situacao)) }];
      case 'acesso': {
        const { id, ip } = shop.proxies.find((p) => p.id === body.proxy);
        return [200, { id, tipo: 'socks5', ip, porta: 50101, usuario: `user-${id}`, senha: `senha-secreta-${id}` }];
      }
      default: return refuse(404, 'NAO_ENCONTRADO', 'Rota inventada.');
    }
  };
  return shop;
}
