import express from 'express';

function bearerToken(req) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization') ?? '');
  return match?.[1];
}

export function createAuthRouter(auth) {
  const router = express.Router();
  const attempts = new Map();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/login', async (req, res, next) => {
    try {
      const now = Date.now();
      for (const [ip, entry] of attempts) {
        if (entry.resetAt <= now) attempts.delete(ip);
      }
      const entry = attempts.get(req.ip) ?? { count: 0, resetAt: now + 60_000 };
      if (entry.count >= 10) {
        return res.status(429).json({ error: 'Demasiados intentos. Inténtalo más tarde.' });
      }
      entry.count++;
      attempts.set(req.ip, entry);
      const result = await auth.login(req.body?.storeId, req.body?.username, req.body?.password);
      if (!result) return res.status(401).json({ error: 'Credenciales inválidas' });
      return res.json(result);
    } catch (error) {
      return next(error);
    }
  });

  router.get('/me', async (req, res, next) => {
    try {
      const user = await auth.authenticate(bearerToken(req));
      if (!user) return res.status(401).json({ error: 'Sesión inválida o vencida' });
      return res.json({ user });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/logout', async (req, res, next) => {
    try {
      const token = bearerToken(req);
      const user = await auth.authenticate(token);
      if (!user) return res.status(401).json({ error: 'Sesión inválida o vencida' });
      await auth.logout(token);
      return res.status(204).end();
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
