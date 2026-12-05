import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';

const ID = /^[a-f0-9]{24}$/;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const text = (value) => typeof value === 'string' && value.length <= 1000;
const date = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...fields].sort().join(',');
const item = (value) => exact(value, ['nombre', 'cantidad', 'precioCompra', 'precioVenta']) &&
  text(value.nombre) && finite(value.cantidad) && finite(value.precioCompra) && finite(value.precioVenta);
const base = (value) => typeof value.id === 'string' && ID.test(value.id) && date(value.fecha);
const amounts = ['dineroInicio', 'dineroSalido', 'dineroObtenido', 'dineroCaja',
  'dineroCajaEsperado', 'ganancias', 'credito', 'tarjeta'];

export function validReports(data) {
  if (!exact(data, ['mermas', 'lotes', 'cortes', 'devoluciones', 'compras'])) return false;
  if (!Object.values(data).every((list) => Array.isArray(list) && list.length <= 20000 &&
    new Set(list.map((entry) => entry?.id)).size === list.length)) return false;
  return data.mermas.every((v) => exact(v, ['id', 'fecha', 'producto', 'cantidad', 'motivo', 'costoTotal']) &&
    base(v) && text(v.producto) && finite(v.cantidad) && text(v.motivo) && finite(v.costoTotal)) &&
    data.lotes.every((v) => exact(v, ['id', 'fechaCaducidad', 'producto', 'codigo', 'lote', 'cantidad']) &&
      typeof v.id === 'string' && ID.test(v.id) && date(v.fechaCaducidad) &&
      [v.producto, v.codigo, v.lote].every(text) && finite(v.cantidad)) &&
    data.cortes.every((v) => exact(v, ['id', 'fecha', 'status', 'mermas', ...amounts]) &&
      base(v) && text(v.status) && amounts.every((key) => finite(v[key])) &&
      (v.mermas === null || finite(v.mermas))) &&
    data.devoluciones.every((v) => exact(v, ['id', 'fecha', 'descuento', 'productos']) &&
      base(v) && finite(v.descuento) && Array.isArray(v.productos) &&
      v.productos.length <= 1000 && v.productos.every(item)) &&
    data.compras.every((v) => exact(v, ['id', 'fecha', 'proveedor', 'tipoPago', 'total', 'cantidadPagada', 'productos']) &&
      base(v) && text(v.proveedor) && text(v.tipoPago) && finite(v.total) && finite(v.cantidadPagada) &&
      Array.isArray(v.productos) && v.productos.length <= 1000 && v.productos.every(item));
}

function token(req) {
  return /^Bearer ([A-Za-z0-9_-]+)$/.exec(req.get('Authorization') ?? '')?.[1];
}

function authorized(req, config) {
  const value = token(req);
  return Boolean(config && value && timingSafeEqual(
    createHash('sha256').update(value).digest(), createHash('sha256').update(config.secret).digest(),
  ));
}

export function createReportsRouter({ auth, repository, syncConfig }) {
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.post('/sync/begin', async (req, res, next) => {
    try {
      if (!authorized(req, syncConfig)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      return res.json({ storeId: syncConfig.storeId, sequence: await repository.nextSequence(syncConfig.storeId) });
    } catch (error) { return next(error); }
  });
  router.put('/sync/snapshot', async (req, res, next) => {
    try {
      if (!authorized(req, syncConfig)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const { sequence, capturedAt, data } = req.body ?? {};
      if (!exact(req.body, ['sequence', 'capturedAt', 'data']) || !Number.isSafeInteger(sequence) ||
          sequence < 1 || !date(capturedAt) || !validReports(data)) {
        return res.status(400).json({ error: 'Copia administrativa inválida' });
      }
      if (!await repository.saveSnapshot(syncConfig.storeId, sequence, capturedAt, data)) {
        return res.status(409).json({ error: 'Copia anterior o inválida' });
      }
      return res.status(204).end();
    } catch (error) { return next(error); }
  });
  router.get('/', async (req, res, next) => {
    try {
      const user = await auth.authenticate(token(req));
      if (!user) return res.status(401).json({ error: 'Sesión inválida o vencida' });
      const snapshot = await repository.find(user.storeId);
      return res.json({ syncedAt: snapshot?.syncedAt ?? null, capturedAt: snapshot?.capturedAt ?? null,
        data: snapshot?.data ?? null });
    } catch (error) { return next(error); }
  });
  return router;
}
