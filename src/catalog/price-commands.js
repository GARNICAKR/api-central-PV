import mongoose from 'mongoose';
import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';

const schema = new mongoose.Schema({
  tienda: { type: String, required: true },
  id: { type: String, required: true },
  productoId: { type: String, required: true },
  revision: { type: Number, required: true },
  cantidadOriginal: { type: Number, required: true },
  precioVenta: Number,
  cambios: mongoose.Schema.Types.Mixed,
  originales: mongoose.Schema.Types.Mixed,
  estado: { type: String, enum: ['pendiente', 'aplicado', 'conflicto', 'no_encontrado', 'codigo_duplicado', 'categoria_no_encontrada'], default: 'pendiente' },
  producto: mongoose.Schema.Types.Mixed,
  creadoEn: { type: Date, default: Date.now },
  atendidoEn: Date,
  revisadoEn: Date,
}, { versionKey: false });
schema.index({ tienda: 1, id: 1 }, { unique: true });
schema.index({ tienda: 1, productoId: 1 }, { unique: true, partialFilterExpression: { estado: 'pendiente' } });
export const PriceCommand = mongoose.model('PriceCommand', schema);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const objectId = /^[a-f0-9]{24}$/;
const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === names.slice().sort().join(',');
const bearer = (req) => /^Bearer ([A-Za-z0-9_-]+)$/.exec(req.get('Authorization') ?? '')?.[1];
const editable = ['nombre', 'codigo', 'categoria', 'descripcion', 'precioCompra', 'precioVenta', 'tipo'];
function validField(name, value, original = false) {
  if (name === 'precioCompra' || name === 'precioVenta') {
    return typeof value === 'number' && Number.isFinite(value) && (original || value >= 0);
  }
  if (typeof value !== 'string' || value.length > 5000) return false;
  if (original) return true;
  if (name === 'nombre') return value.trim().length > 0 && value.length < 100;
  if (name === 'codigo') return /^[a-zA-Z0-9]+$/.test(value) && value.length <= 1000;
  if (name === 'categoria') return value.trim().length > 0 && value.length <= 1000;
  if (name === 'descripcion') return value.length < 50;
  if (name === 'tipo') return ['', 'Antibiotico', 'Cronico', 'Controlado'].includes(value);
  return false;
}
function validChanges(c) {
  if (!c.cambios || typeof c.cambios !== 'object' || Array.isArray(c.cambios)) return false;
  const names = Object.keys(c.cambios);
  return names.length > 0 && keys(c.originales, names) && names.every((name) =>
    editable.includes(name) && validField(name, c.cambios[name]) &&
    validField(name, c.originales[name], true) && c.cambios[name] !== c.originales[name]);
}
const valid = (c) => (keys(c, ['id', 'productoId', 'revision', 'cantidadOriginal', 'precioVenta']) ||
  (keys(c, ['id', 'productoId', 'revision', 'cantidadOriginal', 'cambios', 'originales']) && validChanges(c))) &&
  typeof c.id === 'string' && uuid.test(c.id) && typeof c.productoId === 'string' && objectId.test(c.productoId) &&
  Number.isSafeInteger(c.revision) && c.revision >= 0 && Number.isFinite(c.cantidadOriginal) &&
  (c.cambios !== undefined || (Number.isFinite(c.precioVenta) && c.precioVenta >= 0));
const fields = (c) => ({ id: c.id, productoId: c.productoId, revision: c.revision,
  cantidadOriginal: c.cantidadOriginal, ...(c.cambios ? { cambios: c.cambios, originales: c.originales } :
    { precioVenta: c.precioVenta }) });
const signature = (c) => JSON.stringify(c.cambios
  ? [c.productoId, c.revision, c.cantidadOriginal,
    Object.keys(c.cambios).sort().map((key) => [key, c.originales[key], c.cambios[key]])]
  : [c.productoId, c.revision, c.cantidadOriginal, c.precioVenta]);
const same = (a, b) => signature(a) === signature(b);
const publicCommand = (c) => ({ ...fields(c), estado: c.estado, creadoEn: c.creadoEn,
  ...(c.atendidoEn ? { atendidoEn: c.atendidoEn } : {}), ...(c.revisadoEn ? { revisadoEn: c.revisadoEn } : {}),
  ...(c.producto ? { producto: c.producto } : {}) });

export function createPriceRouter({ auth, syncConfig }) {
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  async function admin(req, res) {
    const user = await auth.authenticate(bearer(req));
    if (!user) { res.status(401).json({ error: 'Sesión inválida o vencida' }); return null; }
    if (user.role !== 'admin') { res.status(403).json({ error: 'Se requiere una cuenta de administrador' }); return null; }
    if (!syncConfig || user.storeId !== syncConfig.storeId) {
      res.status(404).json({ error: 'Tienda sin sincronización configurada' }); return null;
    }
    return user;
  }
  function authorized(req) {
    const token = bearer(req);
    return Boolean(syncConfig && token && timingSafeEqual(
      createHash('sha256').update(token).digest(), createHash('sha256').update(syncConfig.secret).digest(),
    ));
  }
  router.post('/', async (req, res, next) => {
    try {
      const user = await admin(req, res);
      if (!user) return;
      if (!valid(req.body)) return res.status(400).json({ error: 'Solicitud de producto inválida' });
      const filter = { tienda: user.storeId, id: req.body.id };
      let existing = await PriceCommand.findOne(filter).lean();
      if (existing) return same(existing, req.body) ? res.json(publicCommand(existing)) :
        res.status(409).json({ error: 'El identificador ya corresponde a otra solicitud' });
      try {
        existing = new PriceCommand({ ...req.body, tienda: user.storeId });
        await existing.save({ writeConcern: { w: 'majority' } });
      } catch (error) {
        if (error.code !== 11000) throw error;
        existing = await PriceCommand.findOne(filter).lean();
        if (existing && same(existing, req.body)) return res.json(publicCommand(existing));
        return res.status(409).json({ error: 'Ya existe una solicitud pendiente para este producto' });
      }
      return res.status(202).json(publicCommand(existing));
    } catch (error) { return next(error); }
  });
  router.get('/', async (req, res, next) => {
    try {
      const user = await admin(req, res);
      if (!user) return;
      const pending = await PriceCommand.find({ tienda: user.storeId, estado: 'pendiente' }).sort({ creadoEn: -1 }).lean();
      const completed = await PriceCommand.find({ tienda: user.storeId, estado: { $ne: 'pendiente' } })
        .sort({ creadoEn: -1, id: -1 }).limit(100).lean();
      const commands = [...pending, ...completed];
      return res.json({ commands: commands.map(publicCommand) });
    } catch (error) { return next(error); }
  });
  router.post('/:id/review', async (req, res, next) => {
    try {
      const user = await admin(req, res);
      if (!user) return;
      if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Solicitud inválida' });
      const filter = { tienda: user.storeId, id: req.params.id, estado: 'conflicto' };
      const updated = await PriceCommand.findOneAndUpdate(
        { ...filter, revisadoEn: { $exists: false } },
        { $set: { revisadoEn: new Date() } },
        { new: true, writeConcern: { w: 'majority' } },
      ).lean();
      const command = updated ?? await PriceCommand.findOne(filter).lean();
      if (!command) return res.status(404).json({ error: 'Conflicto inexistente' });
      return res.json(publicCommand(command));
    } catch (error) { return next(error); }
  });
  router.get('/sync/pending', async (req, res, next) => {
    try {
      if (!authorized(req)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const commands = await PriceCommand.find({ tienda: syncConfig.storeId, estado: 'pendiente' })
        .sort({ creadoEn: 1, id: 1 }).limit(100).lean();
      return res.json({ storeId: syncConfig.storeId, commands: commands.map(fields) });
    } catch (error) { return next(error); }
  });
  router.post('/sync/complete', async (req, res, next) => {
    try {
      if (!authorized(req)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const { id, resultado, producto } = req.body ?? {};
      if (!keys(req.body, producto === undefined ? ['id', 'resultado'] : ['id', 'resultado', 'producto']) ||
          typeof id !== 'string' || !uuid.test(id) ||
          !['aplicado', 'conflicto', 'no_encontrado', 'codigo_duplicado', 'categoria_no_encontrada'].includes(resultado) ||
          (['no_encontrado', 'codigo_duplicado', 'categoria_no_encontrada'].includes(resultado) ? producto !== undefined :
            (!keys(producto, ['id', 'revision', 'cantidad', 'precioVenta']) &&
              !keys(producto, ['id', 'revision', 'cantidad', ...editable])) || typeof producto.id !== 'string' ||
            !objectId.test(producto.id) || !Number.isSafeInteger(producto.revision) || producto.revision < 0 ||
            !Number.isFinite(producto.cantidad) || !Number.isFinite(producto.precioVenta) ||
            (producto.nombre !== undefined && editable.some((name) => !validField(name, producto[name], true))))) {
        return res.status(400).json({ error: 'Resultado de precio inválido' });
      }
      const filter = { tienda: syncConfig.storeId, id };
      const existing = await PriceCommand.findOne(filter).lean();
      if (!existing || (producto && producto.id !== existing.productoId)) {
        return res.status(404).json({ error: 'Solicitud inexistente' });
      }
      if (producto && Boolean(existing.cambios) !== (producto.nombre !== undefined)) {
        return res.status(400).json({ error: 'Resultado incompatible con la solicitud' });
      }
      if (existing.estado !== 'pendiente') {
        if (existing.estado !== resultado || JSON.stringify(existing.producto ?? null) !== JSON.stringify(producto ?? null)) {
          return res.status(409).json({ error: 'Resultado incompatible' });
        }
        return res.status(204).end();
      }
      const update = await PriceCommand.updateOne({ ...filter, estado: 'pendiente' },
        { $set: { estado: resultado, atendidoEn: new Date(), ...(producto ? { producto } : {}) } },
        { writeConcern: { w: 'majority' } });
      if (!update.matchedCount) return res.status(409).json({ error: 'Solicitud ya atendida' });
      return res.status(204).end();
    } catch (error) { return next(error); }
  });
  return router;
}
