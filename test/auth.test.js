import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { createAuthService, validIdentifier, validPassword } from '../src/auth/service.js';

function fakeRepository(user) {
  const sessions = new Map();
  return {
    sessions,
    async findUser(storeId, username) {
      return user.storeId === storeId && user.username === username ? user : null;
    },
    async findUserById(id) {
      return user._id === id ? user : null;
    },
    async createSession(session) {
      sessions.set(session.tokenHash, session);
    },
    async findSession(tokenHash) {
      return sessions.get(tokenHash);
    },
    async deleteSession(tokenHash) {
      sessions.delete(tokenHash);
    },
  };
}

async function fixture(t) {
  const user = {
    _id: 'user-1', storeId: 'tienda-1', username: 'admin', role: 'admin', active: true,
    passwordHash: await hashPassword('una-contrasena-segura'),
  };
  const repository = fakeRepository(user);
  const auth = await createAuthService(repository);
  const server = createApp({ isDatabaseReady: () => true, auth }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return { user, repository, url: `http://127.0.0.1:${server.address().port}/auth` };
}

async function login(url, changes = {}) {
  return fetch(`${url}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storeId: 'tienda-1', username: 'admin', password: 'una-contrasena-segura', ...changes,
    }),
  });
}

test('valida identificadores y almacena contraseñas con salt distinto', async () => {
  assert.equal(validIdentifier('tienda-1'), true);
  assert.equal(validIdentifier('tienda/1'), false);
  assert.equal(validPassword('corta'), false);
  assert.equal(validPassword('una-contrasena-segura'), true);
  const first = await hashPassword('una-contrasena-segura');
  const second = await hashPassword('una-contrasena-segura');
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('una-contrasena-segura', first), true);
  assert.equal(await verifyPassword('incorrecta', first), false);
  await assert.rejects(verifyPassword('x', 'invalido'), /hash/);
});

test('inicia sesión por tienda y revoca la sesión al salir', async (t) => {
  const { url, repository } = await fixture(t);
  assert.equal((await login(url, { storeId: 'otra-tienda' })).status, 401);
  assert.equal((await login(url, { password: 'incorrecta' })).status, 401);
  const response = await login(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.deepEqual(result.user, { id: 'user-1', storeId: 'tienda-1', username: 'admin', role: 'admin' });
  assert.equal([...repository.sessions.keys()].includes(result.token), false);
  const headers = { Authorization: `Bearer ${result.token}` };
  assert.equal((await fetch(`${url}/me`, { headers })).status, 200);
  assert.equal((await fetch(`${url}/logout`, { method: 'POST', headers })).status, 204);
  assert.equal((await fetch(`${url}/me`, { headers })).status, 401);
});

test('rechaza sesiones vencidas y usuarios desactivados', async (t) => {
  const { url, repository, user } = await fixture(t);
  const first = await (await login(url)).json();
  const headers = { Authorization: `Bearer ${first.token}` };
  user.active = false;
  assert.equal((await fetch(`${url}/me`, { headers })).status, 401);
  user.active = true;
  [...repository.sessions.values()][0].expiresAt = new Date(Date.now() - 1);
  assert.equal((await fetch(`${url}/me`, { headers })).status, 401);
});

test('limita los intentos y rechaza JSON inválido', async (t) => {
  const { url } = await fixture(t);
  const invalid = await fetch(`${url}/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{',
  });
  assert.equal(invalid.status, 400);
  for (let i = 0; i < 10; i++) {
    assert.equal((await login(url, { password: 'incorrecta' })).status, 401);
  }
  assert.equal((await login(url)).status, 429);
});
