import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import test from 'node:test';
import { CatalogCounter, CatalogSnapshot, CatalogMovement } from '../src/catalog/models.js';
import { catalogRepository } from '../src/catalog/repository.js';

test('MongoDB conserva la copia más reciente e impide reintentos antiguos', {
  skip: !process.env.TEST_MONGO_URL,
}, async () => {
  const dbName = `superpaty_catalog_test_${randomUUID().replaceAll('-', '')}`;
  await mongoose.connect(process.env.TEST_MONGO_URL, { dbName, serverSelectionTimeoutMS: 10000 });
  try {
    await Promise.all([CatalogCounter.init(), CatalogSnapshot.init(), CatalogMovement.init()]);
    const first = await catalogRepository.nextSequence('tienda');
    const second = await catalogRepository.nextSequence('tienda');
    assert.equal(await catalogRepository.save('tienda', second, [{ nombre: 'nuevo' }]), true);
    assert.equal(await catalogRepository.save('tienda', first, [{ nombre: 'viejo' }]), false);
    assert.equal(await catalogRepository.save('tienda', second, []), false);
    assert.equal((await catalogRepository.find('tienda')).products[0].nombre, 'nuevo');
    assert.equal(await catalogRepository.save('otra', 1, []), false);
    const event = { id: '550e8400-e29b-41d4-a716-446655440000',
      productoId: '0123456789abcdef01234567', tipo: 'creado', revision: 0,
      creadoEn: '2026-01-01T00:00:00.000Z' };
    assert.equal(await catalogRepository.receiveMovements('tienda', [event]), true);
    assert.equal(await catalogRepository.receiveMovements('tienda', [event]), true);
    assert.equal(await CatalogMovement.countDocuments({ tienda: 'tienda' }), 1);
    assert.equal(await catalogRepository.receiveMovements('tienda', [{ ...event, tipo: 'eliminado' }]), false);
    assert.equal(await catalogRepository.receiveMovements('otra', [event]), true);
    assert.equal(await CatalogMovement.countDocuments(), 2);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test('protocolo incremental aplica movimientos en orden y evita sobrescrituras antiguas', {
  skip: !process.env.TEST_MONGO_URL,
}, async () => {
  const dbName = `superpaty_incremental_test_${randomUUID().replaceAll('-', '')}`;
  await mongoose.connect(process.env.TEST_MONGO_URL, { dbName, serverSelectionTimeoutMS: 10000 });
  try {
    await Promise.all([CatalogCounter.init(), CatalogSnapshot.init(), CatalogMovement.init()]);
    const product = { id: '0123456789abcdef01234567', nombre: 'Agua', precioVenta: 12, revision: 0 };
    const baseline = await catalogRepository.nextSequence('tienda');
    assert.equal(await catalogRepository.saveIncrementalSnapshot('tienda', baseline, 0, [product]), true);
    const stale = await catalogRepository.nextSequence('tienda');
    const first = { id: randomUUID(), productoId: product.id, tipo: 'actualizado',
      revision: 1, creadoEn: new Date().toISOString(), secuencia: 1,
      producto: { ...product, precioVenta: 15, revision: 1 } };
    const second = { id: randomUUID(), productoId: product.id, tipo: 'eliminado',
      revision: 1, creadoEn: new Date().toISOString(), secuencia: 2 };
    assert.equal(await catalogRepository.applyIncrementalMovements('tienda', [first, { ...second, secuencia: 3 }]), false);
    assert.equal(await CatalogMovement.countDocuments(), 0);
    assert.equal((await catalogRepository.find('tienda')).movementSequence, 0);
    assert.equal(await catalogRepository.applyIncrementalMovements('tienda', [first]), true);
    assert.equal(await catalogRepository.applyIncrementalMovements('tienda', [first]), true);
    assert.equal(await catalogRepository.applyIncrementalMovements('tienda', [{ ...first, revision: 2 }]), false);
    assert.equal((await catalogRepository.find('tienda')).products[0].precioVenta, 15);
    assert.equal(await catalogRepository.saveIncrementalSnapshot('tienda', stale, 0, [product]), false);
    assert.equal(await catalogRepository.save('tienda', stale, [product]), false);
    assert.equal(await catalogRepository.applyIncrementalMovements('tienda', [second]), true);
    assert.deepEqual((await catalogRepository.find('tienda')).products, []);
    assert.equal(await CatalogMovement.countDocuments(), 2);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
