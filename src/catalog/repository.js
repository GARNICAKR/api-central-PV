import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { CatalogCounter, CatalogSnapshot, CatalogMovement, CatalogSyncRequest, CategorySnapshot } from './models.js';

export const catalogRepository = {
  async nextSequence(storeId) {
    const counter = await CatalogCounter.findByIdAndUpdate(
      storeId, { $inc: { sequence: 1 } }, { upsert: true, new: true },
    ).lean();
    return counter.sequence;
  },
  async save(storeId, sequence, products) {
    const currentCounter = await CatalogCounter.findById(storeId).lean();
    if (!currentCounter || sequence > currentCounter.sequence) return false;
    try {
      const updated = await CatalogSnapshot.findOneAndUpdate(
        { _id: storeId, sequence: { $lt: sequence }, movementSequence: { $exists: false } },
        { $set: { sequence, syncedAt: new Date(), products } },
        { new: true, upsert: true, writeConcern: { w: 'majority' } },
      ).lean();
      return Boolean(updated);
    } catch (error) {
      if (error.code === 11000) return false;
      throw error;
    }
  },
  find(storeId) {
    return CatalogSnapshot.findById(storeId).lean();
  },
  findCategories(storeId) {
    return CategorySnapshot.findById(storeId).lean();
  },
  async saveCategories(storeId, sequence, categories) {
    const counter = await CatalogCounter.findById(storeId).lean();
    if (!counter || sequence > counter.sequence) return false;
    try {
      return Boolean(await CategorySnapshot.findOneAndUpdate(
        { _id: storeId, sequence: { $lt: sequence } },
        { $set: { sequence, syncedAt: new Date(), categories } },
        { new: true, upsert: true, writeConcern: { w: 'majority' } },
      ).lean());
    } catch (error) {
      if (error.code === 11000) return false;
      throw error;
    }
  },
  async requestSync(storeId) {
    return CatalogSyncRequest.findByIdAndUpdate(storeId,
      { $inc: { requested: 1 }, $set: { requestedAt: new Date() }, $setOnInsert: { completed: 0 } },
      { upsert: true, new: true, setDefaultsOnInsert: false, writeConcern: { w: 'majority' } }).lean();
  },
  async getSyncRequest(storeId) {
    return CatalogSyncRequest.findById(storeId).lean();
  },
  async completeSyncRequest(storeId, requested) {
    const result = await CatalogSyncRequest.updateOne(
      { _id: storeId, requested: { $gte: requested }, completed: { $lt: requested } },
      { $set: { completed: requested, completedAt: new Date() } },
      { writeConcern: { w: 'majority' } },
    );
    if (result.matchedCount) return true;
    const current = await CatalogSyncRequest.findById(storeId).lean();
    return Boolean(current && current.completed >= requested && current.requested >= requested);
  },
  async saveIncrementalSnapshot(storeId, sequence, movementSequence, products) {
    const counter = await CatalogCounter.findById(storeId).lean();
    if (!counter || sequence > counter.sequence) return false;
    try {
      const saved = await CatalogSnapshot.findOneAndUpdate(
        { _id: storeId, sequence: { $lt: sequence }, $or: [
          { movementSequence: { $exists: false } },
          { movementSequence: { $lte: movementSequence } },
        ] },
        { $set: { sequence, movementSequence, products, syncedAt: new Date() } },
        { new: true, upsert: true, writeConcern: { w: 'majority' } },
      ).lean();
      return Boolean(saved);
    } catch (error) {
      if (error.code === 11000) return false;
      throw error;
    }
  },
  async applyIncrementalMovements(storeId, movements) {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(async () => {
        const snapshot = await CatalogSnapshot.findById(storeId).session(session).lean();
        if (!snapshot || !Number.isSafeInteger(snapshot.movementSequence)) return false;
        const products = new Map(snapshot.products.map((product) => [product.id, product]));
        let sequence = snapshot.movementSequence;
        const newMovements = [];
        for (const movement of movements) {
          const hash = createHash('sha256').update(JSON.stringify(movement)).digest('hex');
          if (movement.secuencia <= sequence) {
            const existing = await CatalogMovement.findOne({
              tienda: storeId, sequence: movement.secuencia,
            }).session(session).lean();
            if (!existing || existing.movementId !== movement.id || existing.payloadHash !== hash) return false;
            continue;
          }
          if (movement.secuencia !== sequence + 1) return false;
          const existingId = await CatalogMovement.findOne({
            tienda: storeId, movementId: movement.id,
          }).session(session).lean();
          if (existingId) return false;
          if (movement.tipo === 'eliminado') products.delete(movement.productoId);
          else products.set(movement.productoId, movement.producto);
          newMovements.push({
            tienda: storeId, movementId: movement.id, productoId: movement.productoId,
            tipo: movement.tipo, revision: movement.revision, creadoEn: new Date(movement.creadoEn),
            sequence: movement.secuencia, payloadHash: hash,
          });
          sequence = movement.secuencia;
        }
        if (sequence !== snapshot.movementSequence) {
          await CatalogMovement.insertMany(newMovements, { session });
          await CatalogSnapshot.updateOne(
            { _id: storeId },
            { $set: { products: [...products.values()], movementSequence: sequence, syncedAt: new Date() } },
            { session },
          );
        }
        return true;
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    } finally {
      await session.endSession();
    }
  },
  async receiveMovements(storeId, movements) {
    for (const movement of movements) {
      const filter = {
        tienda: storeId,
        movementId: movement.id,
        productoId: movement.productoId,
        tipo: movement.tipo,
        revision: movement.revision,
        creadoEn: new Date(movement.creadoEn),
      };
      try {
        await CatalogMovement.updateOne(filter, { $setOnInsert: filter }, {
          upsert: true, writeConcern: { w: 'majority' },
        });
      } catch (error) {
        if (error.code !== 11000) throw error;
        const existing = await CatalogMovement.findOne({ tienda: storeId, movementId: movement.id }).lean();
        if (!existing || existing.productoId !== movement.productoId || existing.tipo !== movement.tipo ||
            existing.revision !== movement.revision ||
            existing.creadoEn.getTime() !== new Date(movement.creadoEn).getTime()) return false;
      }
    }
    return true;
  },
};
