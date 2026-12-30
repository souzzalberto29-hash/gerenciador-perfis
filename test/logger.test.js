import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { logger } from '../src/utils/logger.js';
import { startTestBackend } from './helpers.js';

const TESTED = { ip: '203.0.113.1', country: 'BR', timezone: 'America/Sao_Paulo', latencyMs: 1 };

test('ações e erros vão para o arquivo, sem a senha do proxy', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { api, dir, proxyStore, proxyService } = await startTestBackend(t);
  const { id, proxy_id } = (await api('POST', '/profiles', { name: 'Loja', proxy: '1.2.3.4:80:maria:segredo' })).body;
  proxyStore.recordSuccess(proxy_id, TESTED);
  t.mock.method(proxyService, 'test', async (proxyId) => proxyStore.get(proxyId)); // o endereço é inventado: sem isto, abrir seria recusado
  await api('POST', `/profiles/${id}/open`);
  await api('POST', `/profiles/${id}/close`);
  await api('GET', '/profiles/nada');
  await api('POST', '/profiles', { name: 'x', proxy: 'ruim:segredo' });
  t.mock.method(chromium, 'launchPersistentContext', async () => { throw new Error('causa original'); });
  await api('POST', `/profiles/${id}/open`);
  await api('DELETE', `/profiles/${id}`);

  const log = fs.readFileSync(path.join(dir, 'app.log'), 'utf8');
  for (const text of ['[INFO] Perfil criado', '[DEBUG] Abrindo navegador', '[INFO] Navegador aberto',
    '[WARN] Pedido recusado: GET /profiles/nada', '[ERROR] Falha em POST', 'causa original', '[INFO] Perfil mandado para a lixeira']) {
    assert.ok(log.includes(text), text);
  }
  assert.equal(log.split('[INFO] Navegador fechado').length - 1, 1);
  assert.ok(!log.includes('segredo'));
});

test('arquivo que não grava não derruba o sistema', async (t) => {
  const { dir } = await startTestBackend(t);
  const error = t.mock.method(console, 'error', () => {});
  logger.setFile(dir); // é uma pasta: não dá para gravar
  logger.info('a');
  logger.info('b');
  assert.equal(error.mock.callCount(), 1);
});
