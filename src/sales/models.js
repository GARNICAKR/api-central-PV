import mongoose from 'mongoose';

const counterSchema = new mongoose.Schema({
  _id: String,
  sequence: { type: Number, required: true },
}, { versionKey: false });

const snapshotSchema = new mongoose.Schema({
  _id: String,
  sequence: { type: Number, required: true },
  movementSequence: { type: Number, required: true },
  syncedAt: { type: Date, required: true },
  sales: { type: [mongoose.Schema.Types.Mixed], required: true },
}, { versionKey: false });

const movementSchema = new mongoose.Schema({
  tienda: { type: String, required: true },
  movementId: { type: String, required: true },
  sequence: { type: Number, required: true },
  payloadHash: { type: String, required: true },
}, { versionKey: false });
movementSchema.index({ tienda: 1, sequence: 1 }, { unique: true });
movementSchema.index({ tienda: 1, movementId: 1 }, { unique: true });

export const SalesCounter = mongoose.model('SalesCounter', counterSchema);
export const SalesSnapshot = mongoose.model('SalesSnapshot', snapshotSchema);
export const SalesMovement = mongoose.model('SalesMovement', movementSchema);
