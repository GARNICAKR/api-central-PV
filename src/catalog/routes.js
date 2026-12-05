import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { validIdentifier } from '../auth/service.js';

export function readSyncConfig(env) {
  const storeId = env.SYNC_STORE_ID;
  const secret = env.SYNC_SECRET;
  if (!storeId && !secret) return null;
  if (!validIdentifier(storeId) || !/^[A-Za-z0-9_-]{43}$/.test(secret ?? '')) {
    throw new Error('SYNC_STORE_ID y SYNC_SECRET deben configurarse correctamente');
  }
  return { storeId, secret };
}

function validProducts(products) {
  if (!Array.isArray(products) || products.length > 20000) return false;
  const ids = new Set();
  return products.every((product) => {
    if (!product || typeof product !== 'object' || Array.isArray(product) ||
      typeof product.id !== 'string' || !/^[a-f0-9]{24}$/.test(product.id) ||
      ids.has(product.id) ||
      !['nombre', 'codigo', 'categoria'].every((key) =>
        typeof product[key] === 'string' && product[key].length <= 1000) ||
      !['precioCompra', 'precioVenta', 'cantidad'].every((key) =>
        typeof product[key] === 'number' && Number.isFinite(product[key])) ||
      (product.revision !== undefined &&
        (!Number.isSafeInteger(product.revision) || product.revision < 0)) ||
      (product.imagen !== undefined && (typeof product.imagen !== 'string' ||
        product.imagen.length > 2048)) ||
      (product.tipo !== undefined && !['', 'Antibiotico', 'Cronico', 'Controlado'].includes(product.tipo)) ||
      typeof product.descripcion !== 'string' || product.descripcion.length > 5000) return false;
    ids.add(product.id);
    return Object.keys(product).every((key) =>
      ['id', 'nombre', 'codigo', 'categoria', 'precioCompra', 'precioVenta', 'cantidad', 'descripcion', 'revision', 'imagen', 'tipo'].includes(key));
  });
}

function token(req) {
  return /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization') ?? '')?.[1];
}

function validMovements(movements) {
  if (!Array.isArray(movements) || movements.length < 1 || movements.length > 100) return false;
  const ids = new Set();
  return movements.every((movement) => {
    if (!movement || typeof movement !== 'object' || Array.isArray(movement) ||
      Object.keys(movement).sort().join(',') !== 'creadoEn,id,productoId,revision,tipo' ||
      typeof movement.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(movement.id) ||
      ids.has(movement.id) ||
      typeof movement.productoId !== 'string' || !/^[a-f0-9]{24}$/.test(movement.productoId) ||
      !['creado', 'actualizado', 'eliminado'].includes(movement.tipo) ||
      !Number.isSafeInteger(movement.revision) || movement.revision < 0 ||
      typeof movement.creadoEn !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(movement.creadoEn) ||
      !Number.isFinite(Date.parse(movement.creadoEn)) ||
      new Date(movement.creadoEn).toISOString() !== movement.creadoEn) return false;
    ids.add(movement.id);
    return true;
  });
}

function validIncrementalMovements(movements) {
  if (!Array.isArray(movements) || movements.length < 1 || movements.length > 100) return false;
  const ids = new Set();
  return movements.every((movement, index) => {
    if (!movement || typeof movement !== 'object' || Array.isArray(movement)) return false;
    const { secuencia, producto, ...metadata } = movement;
    if (!validMovements([metadata]) || ids.has(movement.id) ||
        !Number.isSafeInteger(secuencia) || secuencia < 1 ||
        (index > 0 && movements[index - 1].secuencia + 1 !== secuencia) ||
        (movement.tipo === 'eliminado' ? producto !== undefined :
          !validProducts([producto]) || producto.id !== movement.productoId ||
          producto.revision !== movement.revision)) return false;
    ids.add(movement.id);
    return true;
  });
}

export function createCatalogRouter({ auth, repository, syncConfig }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/sync/begin', async (req, res, next) => {
    try {
      if (!syncConfig || !token(req) || !timingSafeEqual(
        createHash('sha256').update(token(req)).digest(),
        createHash('sha256').update(syncConfig.secret).digest(),
      )) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      return res.json({ sequence: await repository.nextSequence(syncConfig.storeId), storeId: syncConfig.storeId });
    } catch (error) { return next(error); }
  });

  router.put('/sync/categories', async (req, res, next) => {
    try {
      if (!syncConfig || !token(req) || !timingSafeEqual(
        createHash('sha256').update(token(req)).digest(),
        createHash('sha256').update(syncConfig.secret).digest(),
      )) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const { sequence, categories } = req.body ?? {};
      if (!Number.isSafeInteger(sequence) || sequence < 1 || !Array.isArray(categories) ||
          categories.length > 20000 || new Set(categories).size !== categories.length ||
          !categories.every((name) => typeof name === 'string' && name.trim().length > 0 && name.length <= 1000)) {
        return res.status(400).json({ error: 'Categorías inválidas' });
      }
      if (!await repository.saveCategories(syncConfig.storeId, sequence, categories)) {
        return res.status(409).json({ error: 'Sincronización anterior o inválida' });
      }
      return res.status(204).end();
    } catch (error) { return next(error); }
  });

  router.get('/categories', async (req, res, next) => {
    try {
      const user = await auth.authenticate(token(req));
      if (!user) return res.status(401).json({ error: 'Sesión inválida o vencida' });
      const snapshot = await repository.findCategories(user.storeId);
      return res.json({ syncedAt: snapshot?.syncedAt ?? null, categories: snapshot?.categories ?? [] });
    } catch (error) { return next(error); }
  });

  router.put('/sync/incremental/snapshot', async (req, res, next) => {
    try {
      if (!syncConfig || !token(req) || !timingSafeEqual(
        createHash('sha256').update(token(req)).digest(),
        createHash('sha256').update(syncConfig.secret).digest(),
      )) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const { sequence, movementSequence, products } = req.body ?? {};
      if (!Number.isSafeInteger(sequence) || sequence < 1 ||
          !Number.isSafeInteger(movementSequence) || movementSequence < 0 ||
          !validProducts(products)) return res.status(400).json({ error: 'Catálogo inválido' });
      if (!await repository.saveIncrementalSnapshot(syncConfig.storeId, sequence, movementSequence, products)) {
        return res.status(409).json({ error: 'Sincronización anterior o inválida' });
      }
      return res.status(204).end();
    } catch (error) { return next(error); }
  });

  router.post('/sync/incremental/movements', async (req, res, next) => {
    try {
      if (!syncConfig || !token(req) || !timingSafeEqual(
        createHash('sha256').update(token(req)).digest(),
        createHash('sha256').update(syncConfig.secret).digest(),
      )) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const { storeId, movements } = req.body ?? {};
      if (storeId !== syncConfig.storeId || !validIncrementalMovements(movements)) {
        return res.status(400).json({ error: 'Tienda o movimientos inválidos' });
      }
      if (!await repository.applyIncrementalMovements(storeId, movements)) {
        return res.status(409).json({ error: 'Movimientos fuera de orden o incompatibles' });
      }
      return res.json({ accepted: movements.map((movement) => movement.id) });
    } catch (error) { return next(error); }
  });

  router.get('/sync/incremental/request', async (req, res, next) => {
    try {
      if (!syncConfig || !token(req) || !timingSafeEqual(
        createHash('sha256').update(token(req)).digest(),
        createHash('sha256').update(syncConfig.secret).digest(),
      )) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const state = await repository.getSyncRequest(syncConfig.storeId);
      return res.json({ storeId: syncConfig.storeId, requested: state?.requested ?? 0,
        completed: state?.completed ?? 0 });
    } catch (error) { return next(error); }
  });

  router.post('/sync/incremental/request/complete', async (req, res, next) => {
    try {
      if (!syncConfig || !token(req) || !timingSafeEqual(
        createHash('sha256').update(token(req)).digest(),
        createHash('sha256').update(syncConfig.secret).digest(),
      )) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      const requested = req.body?.requested;
      if (!Number.isSafeInteger(requested) || requested < 1) {
        return res.status(400).json({ error: 'Solicitud inválida' });
      }
      if (!await repository.completeSyncRequest(syncConfig.storeId, requested)) {
        return res.status(409).json({ error: 'Solicitud inexistente' });
      }
      return res.status(204).end();
    } catch (error) { return next(error); }
  });

  router.post('/request-sync', async (req, res, next) => {
    try {
      const user = await auth.authenticate(token(req));
      if (!user) return res.status(401).json({ error: 'Sesión inválida o vencida' });
      if (!syncConfig || user.storeId !== syncConfig.storeId) {
        return res.status(404).json({ error: 'Tienda sin sincronización configurada' });
      }
      const snapshot = await repository.find(user.storeId);
      if (!Number.isSafeInteger(snapshot?.movementSequence)) {
        return res.status(409).json({ error: 'La tienda aún no tiene sincronización incremental activa' });
      }
      const state = await repository.requestSync(user.storeId);
      return res.status(202).json({ requested: state.requested, completed: state.completed });
    } catch (error) { return next(error); }
  });

  router.post('/sync/movements', async (req, res, next) => {
    try {
      if (!syncConfig || !token(req) || !timingSafeEqual(
        createHash('sha256').update(token(req)).digest(),
        createHash('sha256').update(syncConfig.secret).digest(),
      )) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      if (req.body?.storeId !== syncConfig.storeId || !validMovements(req.body?.movements)) {
        return res.status(400).json({ error: 'Tienda o movimientos inválidos' });
      }
      if (!(await repository.receiveMovements(syncConfig.storeId, req.body.movements))) {
        return res.status(409).json({ error: 'El identificador ya pertenece a otro movimiento' });
      }
      return res.json({ accepted: req.body.movements.map((movement) => movement.id) });
    } catch (error) { return next(error); }
  });

  router.put('/sync/snapshot', async (req, res, next) => {
    try {
      if (!syncConfig || !token(req) || !timingSafeEqual(
        createHash('sha256').update(token(req)).digest(),
        createHash('sha256').update(syncConfig.secret).digest(),
      )) return res.status(401).json({ error: 'Credencial de sincronización inválida' });
      if (!Number.isSafeInteger(req.body?.sequence) || req.body.sequence < 1 ||
          !validProducts(req.body.products)) return res.status(400).json({ error: 'Catálogo inválido' });
      const saved = await repository.save(syncConfig.storeId, req.body.sequence, req.body.products);
      if (!saved) return res.status(409).json({ error: 'Sincronización anterior o inválida' });
      return res.status(204).end();
    } catch (error) { return next(error); }
  });

  router.get('/products', async (req, res, next) => {
    try {
      const user = await auth.authenticate(token(req));
      if (!user) return res.status(401).json({ error: 'Sesión inválida o vencida' });
      const snapshot = await repository.find(user.storeId);
      const syncRequest = await repository.getSyncRequest(user.storeId);
      return res.json({
        syncedAt: snapshot?.syncedAt ?? null,
        products: snapshot?.products ?? [],
        syncRequest: syncRequest ? {
          requested: syncRequest.requested, completed: syncRequest.completed,
          requestedAt: syncRequest.requestedAt, completedAt: syncRequest.completedAt,
        } : null,
      });
    } catch (error) { return next(error); }
  });
  return router;
}
