import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import test from 'node:test';
import { RemoteSession, RemoteUser } from '../src/auth/models.js';
import { hashPassword } from '../src/auth/password.js';
import { authRepository } from '../src/auth/repository.js';
import { createAuthService } from '../src/auth/service.js';

test('cuentas y sesiones persisten y se aíslan por tienda en MongoDB', {
  skip: !process.env.TEST_MONGO_URL,
}, async () => {
  const dbName = `superpaty_auth_test_${randomUUID().replaceAll('-', '')}`;
  await mongoose.connect(process.env.TEST_MONGO_URL, { dbName, serverSelectionTimeoutMS: 10000 });
  try {
    await Promise.all([RemoteUser.init(), RemoteSession.init()]);
    const passwordHash = await hashPassword('contrasena-para-prueba');
    const first = await RemoteUser.create({ storeId: 'tienda-1', username: 'admin', passwordHash, role: 'admin' });
    await RemoteUser.create({ storeId: 'tienda-2', username: 'admin', passwordHash, role: 'admin' });
    await assert.rejects(
      RemoteUser.create({ storeId: 'tienda-1', username: 'admin', passwordHash, role: 'admin' }),
      (error) => error.code === 11000,
    );
    const auth = await createAuthService(authRepository);
    const session = await auth.login('tienda-1', 'admin', 'contrasena-para-prueba');
    assert.equal((await auth.authenticate(session.token)).storeId, 'tienda-1');
    assert.equal(await auth.login('tienda-3', 'admin', 'contrasena-para-prueba'), null);
    await RemoteUser.updateOne({ _id: first._id }, { active: false });
    assert.equal(await auth.authenticate(session.token), null);
    await auth.logout(session.token);
    assert.equal(await RemoteSession.countDocuments(), 0);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
