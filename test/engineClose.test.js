import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { CLOSE_TIMEOUT_MS, closeGently } from '../src/engine/nativeProcess.js';

/** Um navegador de mentira: `exit(código)` é o que o verdadeiro faria ao terminar. */
function fakeBrowser() {
  const child = { pid: 1, exitCode: null, signalCode: null, killed: false };
  const exited = new Promise((resolve) => { child.exit = (code) => { child.exitCode = code; resolve(); }; });
  child.kill = () => { child.killed = true; child.exit(1); };
  return { child, exited };
}

test('fechar: insiste enquanto não há janela, espera quem está salvando e não força', async () => {
  const { child, exited } = fakeBrowser();
  const calls = [];
  const taskkill = async (...args) => {
    calls.push(args);
    if (calls.length < 3) throw new Error('sem janela');
    setTimeout(() => child.exit(0), 150); // demora a gravar
  };
  const result = await closeGently(child, exited, { timeoutMs: 5000, retryMs: 10, repeatMs: 2000, taskkill });
  assert.deepEqual(result, { clean: true });
  assert.deepEqual(calls, [[], [], []]); // depois de atendido, não pediu de novo nem forçou
});

test('fechar: um taskkill lento não segura quem já fechou', async () => {
  const { child, exited } = fakeBrowser();
  setTimeout(() => child.exit(0), 20);
  const started = Date.now();
  const slow = () => sleep(3000, undefined, { ref: false });
  assert.deepEqual(await closeGently(child, exited, { taskkill: slow }), { clean: true });
  assert.ok(Date.now() - started < 2000);
});

test('fechar: só força depois do prazo, mesmo que o taskkill falhe', async () => {
  const { child, exited } = fakeBrowser();
  const calls = [];
  const taskkill = async (...args) => { calls.push(args); if (args.length) throw new Error('falhou'); };
  assert.deepEqual(await closeGently(child, exited, { timeoutMs: 100, repeatMs: 20, taskkill }), { clean: false });
  assert.deepEqual(calls.at(-1), ['/T', '/F']);
  assert.ok(calls.length > 2);
  assert.equal(child.killed, true);
});

test('o prazo passa com folga dos 30 s em que o Chromium grava os cookies', () => {
  assert.ok(CLOSE_TIMEOUT_MS >= 45000);
});
