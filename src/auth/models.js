import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  storeId: { type: String, required: true },
  username: { type: String, required: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['admin'], required: true },
  active: { type: Boolean, default: true },
}, { timestamps: true });

userSchema.index({ storeId: 1, username: 1 }, { unique: true });

const sessionSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'RemoteUser', required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });

export const RemoteUser = mongoose.model('RemoteUser', userSchema);
export const RemoteSession = mongoose.model('RemoteSession', sessionSchema);
