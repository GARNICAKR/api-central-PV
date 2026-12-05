import mongoose from 'mongoose';
import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';

const schema = new mongoose.Schema({
  tienda: { type: String, required: true },
  id: { type: String, required: true },
  productoId: { type: String, required: true },
  datos: { type: mongoose.Schema.Types.Mixed, required: true },
  codigo: { type: String, required: true },
  estado: { type: String, enum: ['pendiente', 'aplicado', 'codigo_duplicado', 'categoria_no_encontrada'], default: 'pendiente' },
  creadoEn: { type: Date, default: Date.now },
  atendidoEn: Date,
}, { versionKey: false });
schema.index({ tienda: 1, id: 1 }, { unique: true });
schema.index({ tienda: 1, codigo: 1 }, { unique: true, partialFilterExpression: { estado: 'pendiente' } });
export const CreateCommand = mongoose.model('CreateCommand', schema);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const names = ['nombre', 'codigo', 'categoria', 'descripcion', 'tipo', 'precioCompra', 'precioVenta', 'cantidad'];
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...expected].sort().join(',');
function validData(data) {
  return keys(data, names) && typeof data.nombre === 'string' && data.nombre.trim().length > 0 &&
    data.nombre.length < 100 && typeof data.codigo === 'string' && /^[a-zA-Z0-9]+$/.test(data.codigo) &&
    data.codigo.length <= 1000 && typeof data.categoria === 'string' && data.categoria.trim().length > 0 &&
    data.categoria.length <= 1000 && typeof data.descripcion === 'string' && data.descripcion.length < 50 &&
    ['', 'Antibiotico', 'Cronico', 'Controlado'].includes(data.tipo) &&
    ['precioCompra', 'precioVenta', 'cantidad'].every((key) =>
      typeof data[key] === 'number' && Number.isFinite(data[key]) && data[key] >= 0);
}
const payload = (c) => ({ id: c.id, productoId: c.productoId, datos: c.datos });
const signature = (data) => JSON.stringify(names.map((name) => data[name]));
const publicCommand = (c) => ({ ...payload(c), estado: c.estado, creadoEn: c.creadoEn,
  ...(c.atendidoEn ? { atendidoEn: c.atendidoEn } : {}) });
const bearer = (req) => /^Bearer (.+)$/.exec(req.get('Authorization') ?? '')?.[1];

export function createProductRouter({ auth, syncConfig }) {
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
      if (!keys(req.body, ['id', 'datos']) || typeof req.body.id !== 'string' ||
          !uuid.test(req.body.id) || !validData(req.body.datos)) {
        return res.status(400).json({ error: 'Solicitud de alta inválida' });
      }
      const filter = { tienda: user.storeId, id: req.body.id };
      let existing = await CreateCommand.findOne(filter).lean();
      if (existing) return signature(existing.datos) === signature(req.body.datos)
        ? res.json(publicCommand(existing)) : res.status(409).json({ error: 'El identificador ya corresponde a otra solicitud' });
      try {
        existing = new CreateCommand({ ...filter, productoId: String(new mongoose.Types.ObjectId()),
          datos: req.body.datos, codigo: req.body.datos.codigo });
        await existing.save({ writeConcern: { w: 'majority' } });
      } catch (error) {
        if (error.code !== 11000) throw error;
        existing = await CreateCommand.findOne(filter).lean();
        if (existing && signature(existing.datos) === signature(req.body.datos)) return res.json(publicCommand(existing));
        return res.status(409).json({ error: 'Ya existe una solicitud pendiente con este código' });
      }
      return res.status(202).json(publicCommand(existing));
    } catch (error) { return next(error); }
  });
  router.get('/', async (req, res, next) => {
    try {
      const user = await admin(req, res);
      if (!user) return;
      const pending = await CreateCommand.find({ tienda: user.storeId, estado: 'pendiente' }).sort({ creadoEn: -1 }).lean();
      const completed = await CreateCommand.find({ tienda: user.storeId, estado: { $ne: 'pendiente' } })
        .sort({ creadoEn: -1, id: -1 }).limit(100).lean();
      return res.json({ commands: [...pending, ...completed].map(publicCommand) });
    } catch (error) { return next(error); }
  });
  router.get('/sync/pending', async (req, res, next) => {
    try {
      if (!authorized(req)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const commands = await CreateCommand.find({ tienda: syncConfig.storeId, estado: 'pendiente' })
        .sort({ creadoEn: 1, id: 1 }).limit(100).lean();
      return res.json({ storeId: syncConfig.storeId, commands: commands.map(payload) });
    } catch (error) { return next(error); }
  });
  router.post('/sync/complete', async (req, res, next) => {
    try {
      if (!authorized(req)) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const { id, resultado } = req.body ?? {};
      if (!keys(req.body, ['id', 'resultado']) || typeof id !== 'string' || !uuid.test(id) ||
          !['aplicado', 'codigo_duplicado', 'categoria_no_encontrada'].includes(resultado)) {
        return res.status(400).json({ error: 'Resultado de alta inválido' });
      }
      const filter = { tienda: syncConfig.storeId, id };
      const updated = await CreateCommand.findOneAndUpdate({ ...filter, estado: 'pendiente' },
        { $set: { estado: resultado, atendidoEn: new Date() } },
        { new: true, writeConcern: { w: 'majority' } }).lean();
      if (updated) return res.status(204).end();
      const existing = await CreateCommand.findOne(filter).lean();
      if (!existing) return res.status(404).json({ error: 'Solicitud inexistente' });
      if (existing.estado !== resultado) return res.status(409).json({ error: 'Resultado incompatible' });
      return res.status(204).end();
    } catch (error) { return next(error); }
  });
  return router;
}
