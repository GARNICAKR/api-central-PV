import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import test from 'node:test';
import { SalesCounter, SalesSnapshot, SalesMovement } from '../src/sales/models.js';
import { salesRepository } from '../src/sales/repository.js';

test('ventas conserva orden, idempotencia y protección frente a copias antiguas', {
  skip: !process.env.TEST_MONGO_URL,
}, async () => {
  const dbName = `superpaty_sales_central_${randomUUID().replaceAll('-', '')}`;
  await mongoose.connect(process.env.TEST_MONGO_URL, { dbName, serverSelectionTimeoutMS: 10000 });
  try {
    await Promise.all([SalesCounter.init(), SalesSnapshot.init(), SalesMovement.init()]);
    const sale = { id: '0123456789abcdef01234567', fecha: new Date().toISOString(), total: 25,
      metodoPago: 'cash', productos: [] };
    const first = { id: randomUUID(), ventaId: sale.id, tipo: 'actualizada', secuencia: 1,
      creadoEn: new Date().toISOString(), venta: { ...sale, total: 30 } };
    const second = { id: randomUUID(), ventaId: sale.id, tipo: 'eliminada', secuencia: 2,
      creadoEn: new Date().toISOString() };
    const seq = await salesRepository.nextSequence('tienda');
    assert.equal(await salesRepository.saveSnapshot('tienda', seq, 0, [sale]), true);
    const stale = await salesRepository.nextSequence('tienda');
    assert.equal(await salesRepository.applyMovements('tienda', [first, { ...second, secuencia: 3 }]), false);
    assert.equal(await SalesMovement.countDocuments(), 0);
    assert.equal(await salesRepository.applyMovements('tienda', [first]), true);
    assert.equal(await salesRepository.applyMovements('tienda', [first]), true);
    assert.equal(await salesRepository.applyMovements('tienda', [{ ...first, venta: sale }]), false);
    assert.equal((await salesRepository.find('tienda')).sales[0].total, 30);
    assert.equal(await salesRepository.saveSnapshot('tienda', stale, 0, [sale]), false);
    assert.equal(await salesRepository.applyMovements('tienda', [second]), true);
    assert.deepEqual((await salesRepository.find('tienda')).sales, []);
    assert.equal(await SalesMovement.countDocuments(), 2);
    assert.equal(await salesRepository.find('otra'), null);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
