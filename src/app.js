import express from 'express';
import { createAuthRouter } from './auth/routes.js';
import { createCatalogRouter } from './catalog/routes.js';
import { createSalesRouter } from './sales/routes.js';
import { createPriceRouter } from './catalog/price-commands.js';
import { createProductRouter } from './catalog/create-commands.js';
import { createReportsRouter } from './reports/routes.js';

export function createApp({ isDatabaseReady, auth, catalogRepository, salesRepository, reportsRepository, syncConfig, allowedOrigins = [],
  logRequests = false, log = console.log }) {
  const app = express();
  app.disable('x-powered-by');
  if (logRequests) {
    app.use((req, res, next) => {
      const start = process.hrtime.bigint();
      const path = /^\/(?:health\/(?:live|ready)|auth\/(?:login|me|logout)|(?:price-commands|create-commands)(?:\/sync\/(?:pending|complete))?|sales(?:\/sync\/(?:begin|snapshot|movements))?|reports(?:\/sync\/(?:begin|snapshot))?|catalog\/(?:products|categories|request-sync|sync\/(?:begin|categories|snapshot|movements|incremental\/(?:snapshot|movements|request|request\/complete))))$/.test(req.path)
        ? req.path : '/[otra-ruta]';
      res.on('finish', () => {
        const duration = Number(process.hrtime.bigint() - start) / 1e6;
        log(`${req.method} ${path} ${res.statusCode} ${duration.toFixed(1)} ms`);
      });
      next();
    });
  }
  app.use((req, res, next) => {
    const origin = req.get('Origin');
    if (!origin) return next();
    res.vary('Origin');
    if (!allowedOrigins.includes('*') && !allowedOrigins.includes(origin)) {
      return res.status(403).json({ error: 'Origen no autorizado' });
    }
    res.set('Access-Control-Allow-Origin', allowedOrigins.includes('*') ? '*' : origin);
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  });

  app.get('/health/live', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/health/ready', (req, res) => {
    const ready = isDatabaseReady();
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready' });
  });

  if (auth) {
    app.use('/auth', express.json({ limit: '16kb' }), createAuthRouter(auth));
    if (catalogRepository) {
      app.use('/catalog', express.json({ limit: '4mb' }),
        createCatalogRouter({ auth, repository: catalogRepository, syncConfig }));
      app.use('/price-commands', express.json({ limit: '16kb' }), createPriceRouter({ auth, syncConfig }));
      app.use('/create-commands', express.json({ limit: '16kb' }), createProductRouter({ auth, syncConfig }));
    }
    if (salesRepository) {
      app.use('/sales', express.json({ limit: '4mb' }),
        createSalesRouter({ auth, repository: salesRepository, syncConfig }));
    }
    if (reportsRepository) {
      app.use('/reports', express.json({ limit: '4mb' }),
        createReportsRouter({ auth, repository: reportsRepository, syncConfig }));
    }
    app.use((error, req, res, next) => {
      if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
        return res.status(error.status).json({ error: 'Solicitud inválida' });
      }
      console.error('Error en la API central:', error);
      return res.status(500).json({ error: 'Error interno del servidor' });
    });
  }

  return app;
}
