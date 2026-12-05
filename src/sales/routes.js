import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';

const ID = /^[a-f0-9]{24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HISTORY_MS = 30 * 24 * 60 * 60 * 1000;

function keysEqual(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function isoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function validSale(sale) {
  return keysEqual(sale, ['id', 'fecha', 'total', 'metodoPago', 'productos']) &&
    typeof sale.id === 'string' && ID.test(sale.id) && isoDate(sale.fecha) &&
    typeof sale.total === 'number' && Number.isFinite(sale.total) &&
    typeof sale.metodoPago === 'string' && sale.metodoPago.length <= 100 &&
    Array.isArray(sale.productos) && sale.productos.length <= 1000 &&
    sale.productos.every((product) =>
      keysEqual(product, ['nombre', 'cantidad', 'precioVenta']) &&
      typeof product.nombre === 'string' && product.nombre.length <= 1000 &&
      typeof product.cantidad === 'number' && Number.isFinite(product.cantidad) &&
      typeof product.precioVenta === 'number' && Number.isFinite(product.precioVenta));
}

function validMovements(movements) {
  if (!Array.isArray(movements) || movements.length < 1 || movements.length > 100) return false;
  const ids = new Set();
  return movements.every((movement, index) => {
    const deleted = movement?.tipo === 'eliminada';
    const fields = ['id', 'ventaId', 'tipo', 'secuencia', 'creadoEn'];
    if (!deleted) fields.push('venta');
    if (!keysEqual(movement, fields) || typeof movement.id !== 'string' || !UUID.test(movement.id) ||
        ids.has(movement.id) || typeof movement.ventaId !== 'string' || !ID.test(movement.ventaId) ||
        !['creada', 'actualizada', 'eliminada'].includes(movement.tipo) ||
        !Number.isSafeInteger(movement.secuencia) || movement.secuencia < 1 ||
        (index > 0 && movements[index - 1].secuencia + 1 !== movement.secuencia) ||
        !isoDate(movement.creadoEn) ||
        (!deleted && (!validSale(movement.venta) || movement.venta.id !== movement.ventaId))) return false;
    ids.add(movement.id);
    return true;
  });
}

function bearerToken(req) {
  return /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization') ?? '')?.[1];
}

function syncAuthorized(req, config) {
  const token = bearerToken(req);
  return Boolean(config && token && timingSafeEqual(
    createHash('sha256').update(token).digest(),
    createHash('sha256').update(config.secret).digest(),
  ));
}

export function createSalesRouter({ auth, repository, syncConfig }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/sync/begin', async (req, res, next) => {
    try {
      if (!syncAuthorized(req, syncConfig)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      return res.json({ sequence: await repository.nextSequence(syncConfig.storeId), storeId: syncConfig.storeId });
    } catch (error) { return next(error); }
  });

  router.put('/sync/snapshot', async (req, res, next) => {
    try {
      if (!syncAuthorized(req, syncConfig)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const { sequence, movementSequence, sales } = req.body ?? {};
      if (!keysEqual(req.body, ['sequence', 'movementSequence', 'sales']) ||
          !Number.isSafeInteger(sequence) || sequence < 1 ||
          !Number.isSafeInteger(movementSequence) || movementSequence < 0 ||
          !Array.isArray(sales) || sales.length > 20000 ||
          !sales.every(validSale) || new Set(sales.map((sale) => sale.id)).size !== sales.length) {
        return res.status(400).json({ error: 'Copia de ventas inválida' });
      }
      if (!await repository.saveSnapshot(syncConfig.storeId, sequence, movementSequence, sales)) {
        return res.status(409).json({ error: 'Copia anterior o inválida' });
      }
      return res.status(204).end();
    } catch (error) { return next(error); }
  });

  router.post('/sync/movements', async (req, res, next) => {
    try {
      if (!syncAuthorized(req, syncConfig)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      if (!keysEqual(req.body, ['storeId', 'movements']) ||
          req.body.storeId !== syncConfig.storeId || !validMovements(req.body.movements)) {
        return res.status(400).json({ error: 'Tienda o movimientos inválidos' });
      }
      if (!await repository.applyMovements(syncConfig.storeId, req.body.movements)) {
        return res.status(409).json({ error: 'Movimientos fuera de orden o incompatibles' });
      }
      return res.json({ accepted: req.body.movements.map((movement) => movement.id) });
    } catch (error) { return next(error); }
  });

  router.get('/', async (req, res, next) => {
    try {
      const user = await auth.authenticate(bearerToken(req));
      if (!user) return res.status(401).json({ error: 'Sesión inválida o vencida' });
      const snapshot = await repository.find(user.storeId);
      const cutoff = Date.now() - HISTORY_MS;
      const sales = (snapshot?.sales ?? []).filter((sale) => Date.parse(sale.fecha) >= cutoff)
        .sort((a, b) => b.fecha.localeCompare(a.fecha));
      return res.json({ syncedAt: snapshot?.syncedAt ?? null, sales });
    } catch (error) { return next(error); }
  });

  return router;
}
