import { ReportCounter, ReportSnapshot } from './models.js';

export const reportsRepository = {
  async nextSequence(storeId) {
    const counter = await ReportCounter.findByIdAndUpdate(
      storeId, { $inc: { sequence: 1 } }, { upsert: true, new: true, writeConcern: { w: 'majority' } },
    ).lean();
    return counter.sequence;
  },
  async saveSnapshot(storeId, sequence, capturedAt, data) {
    const counter = await ReportCounter.findById(storeId).lean();
    if (!counter || sequence > counter.sequence) return false;
    try {
      return Boolean(await ReportSnapshot.findOneAndUpdate(
        { _id: storeId, sequence: { $lt: sequence } },
        { $set: { sequence, capturedAt, data, syncedAt: new Date() } },
        { upsert: true, new: true, writeConcern: { w: 'majority' } },
      ).lean());
    } catch (error) {
      if (error.code === 11000) return false;
      throw error;
    }
  },
  find(storeId) {
    return ReportSnapshot.findById(storeId).lean();
  },
};
