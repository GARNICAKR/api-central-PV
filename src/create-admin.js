import 'dotenv/config';
import mongoose from 'mongoose';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { readConfig } from './config.js';
import { RemoteUser } from './auth/models.js';
import { hashPassword } from './auth/password.js';
import { validIdentifier, validPassword } from './auth/service.js';

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Este comando requiere una terminal interactiva');
  }
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) process.stdout.write(chunk, encoding);
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  let storeId;
  let username;
  let password;
  let confirmation;
  try {
    storeId = (await rl.question('Identificador de tienda: ')).trim();
    username = (await rl.question('Usuario remoto: ')).trim();
    process.stdout.write('Contraseña (mínimo 12 caracteres): ');
    muted = true;
    password = await rl.question('');
    muted = false;
    process.stdout.write('\nRepite la contraseña: ');
    muted = true;
    confirmation = await rl.question('');
    muted = false;
    process.stdout.write('\n');
  } finally {
    muted = false;
    rl.close();
  }
  if (!validIdentifier(storeId) || !validIdentifier(username)) {
    throw new Error('Tienda y usuario deben tener 1-64 letras, números, guiones o guiones bajos');
  }
  if (!validPassword(password) || password !== confirmation) {
    throw new Error('Las contraseñas no coinciden o no cumplen los requisitos');
  }

  const config = readConfig();
  await mongoose.connect(config.mongoUrl, { serverSelectionTimeoutMS: 10000 });
  try {
    await RemoteUser.init();
    await RemoteUser.create({ storeId, username, passwordHash: await hashPassword(password), role: 'admin' });
    console.log('Administrador remoto creado.');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error('No se pudo crear el administrador:', error.code === 11000
    ? 'El usuario ya existe en esa tienda'
    : error.message);
  process.exitCode = 1;
});
