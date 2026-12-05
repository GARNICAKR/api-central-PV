import 'dotenv/config';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { readConfig, readCorsConfig } from './config.js';
import { authRepository } from './auth/repository.js';
import { RemoteSession, RemoteUser } from './auth/models.js';
import { createAuthService } from './auth/service.js';
import { CatalogCounter, CatalogSnapshot, CatalogMovement, CatalogSyncRequest, CategorySnapshot } from './catalog/models.js';
import { catalogRepository } from './catalog/repository.js';
import { readSyncConfig } from './catalog/routes.js';
import { SalesCounter, SalesSnapshot, SalesMovement } from './sales/models.js';
import { salesRepository } from './sales/repository.js';
import { PriceCommand } from './catalog/price-commands.js';
import { CreateCommand } from './catalog/create-commands.js';
import { ReportCounter, ReportSnapshot } from './reports/models.js';
import { reportsRepository } from './reports/repository.js';

async function main() {
  const config = readConfig();
  const allowedOrigins = readCorsConfig();
  const syncConfig = readSyncConfig(process.env);
  await mongoose.connect(config.mongoUrl, { serverSelectionTimeoutMS: 10000 });
  await Promise.all([RemoteUser.init(), RemoteSession.init(), CatalogCounter.init(), CatalogSnapshot.init(),
    CatalogMovement.init(), CatalogSyncRequest.init(), CategorySnapshot.init(), SalesCounter.init(), SalesSnapshot.init(), SalesMovement.init(),
    PriceCommand.init(), CreateCommand.init(), ReportCounter.init(), ReportSnapshot.init()]);

  const auth = await createAuthService(authRepository);
  const app = createApp({ isDatabaseReady: () => mongoose.connection.readyState === 1, auth,
    catalogRepository, salesRepository, reportsRepository, syncConfig, allowedOrigins, logRequests: process.env.NODE_ENV === 'development' });
  const server = app.listen(config.port, config.host, () => {
    console.log(`API central escuchando en ${config.host}:${config.port}`);
  });

  server.on('error', (error) => {
    console.error('Error del servidor HTTP:', error.message);
    process.exitCode = 1;
    void mongoose.disconnect().catch((disconnectError) => {
      console.error('Error al cerrar MongoDB:', disconnectError.message);
    });
  });

  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      server.close(async (error) => {
        if (error) {
          console.error('Error al cerrar el servidor HTTP:', error.message);
          process.exitCode = 1;
        }
        try {
          await mongoose.disconnect();
        } catch (disconnectError) {
          console.error('Error al cerrar MongoDB:', disconnectError.message);
          process.exitCode = 1;
        }
      });
    });
  }
}

main().catch(async (error) => {
  console.error('No se pudo iniciar la API central:', error.message);
  process.exitCode = 1;
  try {
    await mongoose.disconnect();
  } catch (disconnectError) {
    console.error('Error al cerrar MongoDB:', disconnectError.message);
  }
});
