import { createHash, randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from './password.js';

const SESSION_DURATION_MS = 8 * 60 * 60 * 1000;
const IDENTIFIER = /^[a-zA-Z0-9_-]{1,64}$/;

export function validIdentifier(value) {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

export function validPassword(value) {
  return typeof value === 'string' && value.length >= 12 && Buffer.byteLength(value) <= 256;
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function publicUser(user) {
  return { id: String(user._id), storeId: user.storeId, username: user.username, role: user.role };
}

export async function createAuthService(repository) {
  const dummyHash = await hashPassword(randomBytes(32).toString('hex'));
  return {
    async login(storeId, username, password) {
      if (!validIdentifier(storeId) || !validIdentifier(username) ||
          typeof password !== 'string' || Buffer.byteLength(password) > 256) {
        return null;
      }
      const user = await repository.findUser(storeId, username);
      const matches = await verifyPassword(password, user?.passwordHash ?? dummyHash);
      if (!user || !user.active || !matches) return null;

      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
      await repository.createSession({ tokenHash: tokenHash(token), userId: user._id, expiresAt });
      return { token, expiresAt, user: publicUser(user) };
    },
    async authenticate(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const session = await repository.findSession(tokenHash(token));
      if (!session || new Date(session.expiresAt).getTime() <= Date.now()) return null;
      const user = await repository.findUserById(session.userId);
      if (!user || !user.active) return null;
      return publicUser(user);
    },
    async logout(token) {
      if (typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)) {
        await repository.deleteSession(tokenHash(token));
      }
    },
  };
}
