import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';

const secret = 'a'.repeat(43);
const token = 'b'.repeat(43);
const id = '0123456789abcdef01234567';
const sale = { id, fecha: new Date().toISOString(), total: 25, metodoPago: 'cash',
  productos: [{ nombre: 'Agua', cantidad: 2, precioVenta: 12.5 }] };
const event = { id: '550e8400-e29b-41d4-a716-446655440000', ventaId: id,
  tipo: 'creada', secuencia: 1, creadoEn: new Date().toISOString(), venta: sale };

test('ventas valida sincronización, datos mínimos y separación por tienda', async (t) => {
  const snapshots = new Map();
  const repository = {
    async nextSequence() { return 1; },
    async saveSnapshot(store, sequence, movementSequence, sales) {
      snapshots.set(store, { sales, movementSequence, syncedAt: new Date() });
      return true;
    },
    async applyMovements(store, movements) { return store === 'tienda' && movements[0].secuencia === 1; },
    async find(store) { return snapshots.get(store); },
  };
  const auth = { async authenticate(value) {
    return value === token ? { storeId: 'tienda' } :
      value === 'c'.repeat(43) ? { storeId: 'otra' } : null;
  } };
  const server = createApp({ isDatabaseReady: () => true, auth, salesRepository: repository,
    syncConfig: { storeId: 'tienda', secret } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}/sales`;
  const send = (path, method, body, credential = secret) => fetch(`${base}${path}`, {
    method, headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.equal((await send('/sync/begin', 'POST', undefined, token)).status, 401);
  assert.deepEqual(await (await send('/sync/begin', 'POST')).json(), { sequence: 1, storeId: 'tienda' });
  const body = { sequence: 1, movementSequence: 0, sales: [sale] };
  assert.equal((await send('/sync/snapshot', 'PUT', { ...body, sales: [{ ...sale, cliente: 'privado' }] })).status, 400);
  assert.equal((await send('/sync/snapshot', 'PUT', { ...body, sales: [sale, sale] })).status, 400);
  assert.equal((await send('/sync/snapshot', 'PUT', body)).status, 204);
  const oldSale = { ...sale, id: '1123456789abcdef01234567',
    fecha: new Date(Date.now() - 31 * 86400000).toISOString() };
  assert.equal((await send('/sync/snapshot', 'PUT', { ...body, sales: [oldSale, sale] })).status, 204);
  assert.equal((await send('/sync/movements', 'POST', { storeId: 'otra', movements: [event] })).status, 400);
  assert.equal((await send('/sync/movements', 'POST', { storeId: 'tienda',
    movements: [{ ...event, venta: { ...sale, productos: [{ ...sale.productos[0], receta: 'privado' }] } }] })).status, 400);
  assert.equal((await send('/sync/movements', 'POST', { storeId: 'tienda', movements: [event, event] })).status, 400);
  assert.deepEqual(await (await send('/sync/movements', 'POST', { storeId: 'tienda', movements: [event] })).json(),
    { accepted: [event.id] });
  assert.equal((await send('', 'GET', undefined, secret)).status, 401);
  assert.deepEqual((await (await send('', 'GET', undefined, token)).json()).sales, [sale]);
  assert.deepEqual((await (await send('', 'GET', undefined, 'c'.repeat(43))).json()).sales, []);
});
