import { RemoteSession, RemoteUser } from './models.js';

export const authRepository = {
  findUser(storeId, username) {
    return RemoteUser.findOne({ storeId, username }).lean();
  },
  findUserById(id) {
    return RemoteUser.findById(id).lean();
  },
  createSession(session) {
    return RemoteSession.create(session);
  },
  findSession(tokenHash) {
    return RemoteSession.findOne({ tokenHash }).lean();
  },
  deleteSession(tokenHash) {
    return RemoteSession.deleteOne({ tokenHash });
  },
};
