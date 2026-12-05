import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { readConfig, readCorsConfig } from '../src/config.js';

test('valida la configuración antes de iniciar', () => {
  assert.throws(() => readConfig({}), /MONGODB_URL/);
  assert.throws(() => readConfig({ MONGODB_URL: 'http://example.test' }), /MONGODB_URL/);
  assert.throws(() => readConfig({ MONGODB_URL: 'mongodb://localhost/test', PORT: '0' }), /PORT/);
  assert.deepEqual(readConfig({ MONGODB_URL: 'mongodb://localhost/test' }), {
    host: '127.0.0.1',
    port: 3001,
    mongoUrl: 'mongodb://localhost/test',
  });
});

test('solo permite CORS abierto cuando el entorno es explícitamente de desarrollo', () => {
  assert.deepEqual(readCorsConfig({ NODE_ENV: 'development', ALLOWED_ORIGINS: '*' }), ['*']);
  assert.deepEqual(readCorsConfig({ NODE_ENV: 'production', ALLOWED_ORIGINS: ' https://ejemplo.test,https://otro.test ' }),
    ['https://ejemplo.test', 'https://otro.test']);
  assert.throws(() => readCorsConfig({ ALLOWED_ORIGINS: '*' }), /development/);
  assert.throws(() => readCorsConfig({ NODE_ENV: 'production', ALLOWED_ORIGINS: '*' }), /development/);
  assert.throws(() => readCorsConfig({ NODE_ENV: 'development', ALLOWED_ORIGINS: '*,http://localhost:9000' }), /development/);
});

test('acepta preflight de cualquier origen en desarrollo y registra sin datos sensibles', async (t) => {
  const logs = [];
  const server = createApp({ isDatabaseReady: () => true, allowedOrigins: ['*'],
    logRequests: true, log: (message) => logs.push(message) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${base}/auth/login?password=secreto`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://example.test', 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type' },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  await fetch(`${base}/ruta-privada-secreta?token=secreto`);
  await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { Authorization: 'Bearer secreto', 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'secreto' }),
  });
  assert.equal(logs.length, 3);
  assert.match(logs[0], /^OPTIONS \/auth\/login 204 /);
  assert.match(logs[1], /^GET \/\[otra-ruta\] 404 /);
  assert.match(logs[2], /^POST \/auth\/login 404 /);
  assert.ok(logs.every((line) => !line.includes('secreto')));
});

test('CORS respeta la lista concreta y registra solicitudes rechazadas', async (t) => {
  const logs = [];
  const server = createApp({ isDatabaseReady: () => true, allowedOrigins: ['https://permitido.test'],
    logRequests: true, log: (message) => logs.push(message) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const allowed = await fetch(`${base}/health/live`, {
    method: 'OPTIONS', headers: { Origin: 'https://permitido.test' },
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://permitido.test');
  const rejected = await fetch(`${base}/health/live`, {
    method: 'OPTIONS', headers: { Origin: 'https://otro.test' },
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get('access-control-allow-origin'), null);
  assert.match(logs[1], /^OPTIONS \/health\/live 403 /);
});

test('distingue entre proceso activo y base de datos disponible', async (t) => {
  let connected = false;
  const server = createApp({ isDatabaseReady: () => connected }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const live = await fetch(`${base}/health/live`);
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: 'ok' });
  assert.equal(live.headers.get('x-powered-by'), null);

  const unavailable = await fetch(`${base}/health/ready`);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: 'not_ready' });

  connected = true;
  const ready = await fetch(`${base}/health/ready`);
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: 'ready' });
});
