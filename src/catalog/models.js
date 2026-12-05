import mongoose from 'mongoose';

const counterSchema = new mongoose.Schema({
  _id: String,
  sequence: { type: Number, required: true },
}, { versionKey: false });

const snapshotSchema = new mongoose.Schema({
  _id: String,
  sequence: { type: Number, required: true },
  syncedAt: { type: Date, required: true },
  products: { type: [mongoose.Schema.Types.Mixed], required: true },
  movementSequence: { type: Number },
}, { versionKey: false });

export const CatalogCounter = mongoose.model('CatalogCounter', counterSchema);
export const CatalogSnapshot = mongoose.model('CatalogSnapshot', snapshotSchema);

const categorySnapshotSchema = new mongoose.Schema({
  _id: String,
  sequence: { type: Number, required: true },
  syncedAt: { type: Date, required: true },
  categories: { type: [String], required: true },
}, { versionKey: false });

export const CategorySnapshot = mongoose.model('CategorySnapshot', categorySnapshotSchema);

const movementSchema = new mongoose.Schema({
  tienda: { type: String, required: true },
  movementId: { type: String, required: true },
  productoId: { type: String, required: true },
  tipo: { type: String, required: true, enum: ['creado', 'actualizado', 'eliminado'] },
  revision: { type: Number, required: true },
  creadoEn: { type: Date, required: true },
  recibidoEn: { type: Date, required: true, default: Date.now },
  sequence: Number,
  payloadHash: String,
}, { versionKey: false });

movementSchema.index({ tienda: 1, movementId: 1 }, { unique: true });
movementSchema.index({ tienda: 1, sequence: 1 }, {
  unique: true,
  partialFilterExpression: { sequence: { $exists: true } },
});

export const CatalogMovement = mongoose.model('CatalogMovement', movementSchema);

const syncRequestSchema = new mongoose.Schema({
  _id: String,
  requested: { type: Number, required: true, default: 0 },
  completed: { type: Number, required: true, default: 0 },
  requestedAt: Date,
  completedAt: Date,
}, { versionKey: false });

export const CatalogSyncRequest = mongoose.model('CatalogSyncRequest', syncRequestSchema);
