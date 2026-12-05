import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { SalesCounter, SalesSnapshot, SalesMovement } from './models.js';

export const salesRepository = {
  async nextSequence(storeId) {
    const counter = await SalesCounter.findByIdAndUpdate(
      storeId, { $inc: { sequence: 1 } }, { upsert: true, new: true, writeConcern: { w: 'majority' } },
    ).lean();
    return counter.sequence;
  },
  async saveSnapshot(storeId, sequence, movementSequence, sales) {
    const counter = await SalesCounter.findById(storeId).lean();
    if (!counter || sequence > counter.sequence) return false;
    try {
      const saved = await SalesSnapshot.findOneAndUpdate(
        { _id: storeId, sequence: { $lt: sequence }, movementSequence: { $lte: movementSequence } },
        { $set: { sequence, movementSequence, sales, syncedAt: new Date() } },
        { new: true, upsert: true, writeConcern: { w: 'majority' } },
      ).lean();
      return Boolean(saved);
    } catch (error) {
      if (error.code === 11000) return false;
      throw error;
    }
  },
  find(storeId) {
    return SalesSnapshot.findById(storeId).lean();
  },
  async applyMovements(storeId, movements) {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(async () => {
        const snapshot = await SalesSnapshot.findById(storeId).session(session).lean();
        if (!snapshot) return false;
        const sales = new Map(snapshot.sales.map((sale) => [sale.id, sale]));
        let sequence = snapshot.movementSequence;
        const newMovements = [];
        for (const movement of movements) {
          const hash = createHash('sha256').update(JSON.stringify(movement)).digest('hex');
          if (movement.secuencia <= sequence) {
            const existing = await SalesMovement.findOne({
              tienda: storeId, sequence: movement.secuencia,
            }).session(session).lean();
            if (!existing || existing.movementId !== movement.id || existing.payloadHash !== hash) return false;
            continue;
          }
          if (movement.secuencia !== sequence + 1) return false;
          const existingId = await SalesMovement.findOne({ tienda: storeId, movementId: movement.id })
            .session(session).lean();
          if (existingId) return false;
          if (movement.tipo === 'eliminada') sales.delete(movement.ventaId);
          else sales.set(movement.ventaId, movement.venta);
          newMovements.push({ tienda: storeId, movementId: movement.id,
            sequence: movement.secuencia, payloadHash: hash });
          sequence = movement.secuencia;
        }
        if (sequence !== snapshot.movementSequence) {
          await SalesMovement.insertMany(newMovements, { session });
          await SalesSnapshot.updateOne({ _id: storeId },
            { $set: { sales: [...sales.values()], movementSequence: sequence, syncedAt: new Date() } },
            { session });
        }
        return true;
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    } finally {
      await session.endSession();
    }
  },
};
