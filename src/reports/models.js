import mongoose from 'mongoose';

const counterSchema = new mongoose.Schema({
  _id: String,
  sequence: { type: Number, required: true },
}, { versionKey: false });

const snapshotSchema = new mongoose.Schema({
  _id: String,
  sequence: { type: Number, required: true },
  syncedAt: { type: Date, required: true },
  capturedAt: { type: Date, required: true },
  data: { type: mongoose.Schema.Types.Mixed, required: true },
}, { versionKey: false });

export const ReportCounter = mongoose.model('ReportCounter', counterSchema);
export const ReportSnapshot = mongoose.model('ReportSnapshot', snapshotSchema);
