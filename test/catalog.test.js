import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { readSyncConfig } from '../src/catalog/routes.js';

const secret = 'a'.repeat(43);
const product = { id: '0123456789abcdef01234567', nombre: 'Agua', codigo: '1',
  categoria: 'Bebidas', descripcion: '', precioCompra: 8, precioVenta: 12, cantidad: 4 };

test('configuración del sincronizador es opcional y valida la credencial', () => {
  assert.equal(readSyncConfig({}), null);
  assert.throws(() => readSyncConfig({ SYNC_STORE_ID: 'tienda', SYNC_SECRET: 'corto' }));
  assert.deepEqual(readSyncConfig({ SYNC_STORE_ID: 'tienda', SYNC_SECRET: secret }), { storeId: 'tienda', secret });
});

test('el protocolo incremental valida datos y exige credencial de tienda', async (t) => {
  const received = [];
  const repository = {
    async saveIncrementalSnapshot(...args) { received.push(args); return true; },
    async applyIncrementalMovements(...args) { received.push(args); return true; },
  };
  const server = createApp({ isDatabaseReady: () => true,
    auth: { authenticate: async () => null }, catalogRepository: repository,
    syncConfig: { storeId: 'tienda', secret } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}/catalog/sync/incremental`;
  const send = (path, method, body, authenticated = true) => fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json',
      ...(authenticated ? { Authorization: `Bearer ${secret}` } : {}) }, body: JSON.stringify(body),
  });
  const image = 'http://localhost:3000/uploads/foto.jpg';
  const versioned = { ...product, revision: 1, imagen: image };
  const movement = { id: '550e8400-e29b-41d4-a716-446655440000',
    productoId: product.id, tipo: 'actualizado', revision: 1,
    creadoEn: '2026-01-01T00:00:00.000Z', secuencia: 1, producto: versioned };
  assert.equal((await send('/snapshot', 'PUT', { sequence: 1, movementSequence: 0, products: [versioned] }, false)).status, 401);
  assert.equal((await send('/snapshot', 'PUT', { sequence: 1, movementSequence: -1, products: [versioned] })).status, 400);
  assert.equal((await send('/snapshot', 'PUT', { sequence: 1, movementSequence: 0, products: [versioned] })).status, 204);
  assert.equal((await send('/movements', 'POST', { storeId: 'otra', movements: [movement] })).status, 400);
  assert.equal((await send('/movements', 'POST', { storeId: 'tienda', movements: [{ ...movement, producto: { ...versioned, revision: 2 } }] })).status, 400);
  const result = await send('/movements', 'POST', { storeId: 'tienda', movements: [movement] });
  assert.deepEqual(await result.json(), { accepted: [movement.id] });
  assert.equal(received[0][3][0].imagen, image);
});

test('el catálogo exige credenciales y restringe las consultas a la tienda del usuario', async (t) => {
  const snapshots = new Map();
  let sequence = 0;
  const repository = {
    async nextSequence() { return ++sequence; },
    async getSyncRequest() { return null; },
    async save(storeId, seq, products) {
      if (seq > sequence || seq <= (snapshots.get(storeId)?.sequence ?? 0)) return false;
      snapshots.set(storeId, { sequence: seq, products, syncedAt: new Date() });
      return true;
    },
    async find(storeId) { return snapshots.get(storeId); },
    async receiveMovements(storeId, movements) {
      return storeId === 'tienda' && movements[0].tipo !== 'eliminado';
    },
  };
  const auth = { async authenticate(value) {
    return value === 'b'.repeat(43) ? { storeId: 'tienda' }
      : value === 'c'.repeat(43) ? { storeId: 'otra' } : null;
  } };
  const server = createApp({ isDatabaseReady: () => true, auth, catalogRepository: repository,
    syncConfig: { storeId: 'tienda', secret }, allowedOrigins: ['http://localhost:9000'] }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const syncHeaders = { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${base}/catalog/sync/begin`, { method: 'POST' })).status, 401);
  const begin = await fetch(`${base}/catalog/sync/begin`, { method: 'POST', headers: syncHeaders });
  assert.deepEqual(await begin.json(), { sequence: 1, storeId: 'tienda' });
  const movement = { id: '550e8400-e29b-41d4-a716-446655440000',
    productoId: '0123456789abcdef01234567', tipo: 'creado', revision: 0,
    creadoEn: '2026-01-01T00:00:00.000Z' };
  const postMovements = (body, headers = syncHeaders) => fetch(`${base}/catalog/sync/movements`, {
    method: 'POST', headers, body: JSON.stringify(body),
  });
  assert.equal((await postMovements({ storeId: 'tienda', movements: [movement] }, {
    'Content-Type': 'application/json',
  })).status, 401);
  assert.equal((await postMovements({ storeId: 'otra', movements: [movement] })).status, 400);
  assert.equal((await postMovements({ storeId: 'tienda', movements: [movement, movement] })).status, 400);
  assert.equal((await postMovements({ storeId: 'tienda', movements: [{ ...movement, tipo: 'eliminado' }] })).status, 409);
  const movementResponse = await postMovements({ storeId: 'tienda', movements: [movement] });
  assert.deepEqual(await movementResponse.json(), { accepted: [movement.id] });
  const put = (body) => fetch(`${base}/catalog/sync/snapshot`, {
    method: 'PUT', headers: syncHeaders, body: JSON.stringify(body),
  });
  assert.equal((await put({ sequence: 1, products: [{ ...product, precioVenta: '12' }] })).status, 400);
  assert.equal((await put({ sequence: 1, products: [{ ...product, revision: -1 }] })).status, 400);
  assert.equal((await put({ sequence: 1, products: [{ ...product, imagen: 'x'.repeat(2049) }] })).status, 400);
  assert.equal((await put({ sequence: 2, products: [product] })).status, 409);
  const versionedProduct = { ...product, revision: 3, imagen: 'http://192.168.1.10/uploads/image.jpg' };
  assert.equal((await put({ sequence: 1, products: [versionedProduct] })).status, 204);
  assert.equal((await put({ sequence: 1, products: [] })).status, 409);
  const get = (value) => fetch(`${base}/catalog/products`, {
    headers: { Authorization: `Bearer ${value}` },
  });
  assert.equal((await get('z'.repeat(43))).status, 401);
  assert.deepEqual((await (await get('b'.repeat(43))).json()).products, [versionedProduct]);
  assert.deepEqual((await (await get('c'.repeat(43))).json()).products, []);
  const preflight = await fetch(`${base}/catalog/products`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:9000' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:9000');
  assert.equal((await fetch(`${base}/catalog/products`, { headers: { Origin: 'http://ejemplo.test' } })).status, 403);
});
