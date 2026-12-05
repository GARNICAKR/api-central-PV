export function readCorsConfig(env = process.env) {
  const allowedOrigins = (env.ALLOWED_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean);
  if (allowedOrigins.includes('*') &&
      (env.NODE_ENV !== 'development' || allowedOrigins.length !== 1)) {
    throw new Error('ALLOWED_ORIGINS=* solo se permite por sí solo con NODE_ENV=development');
  }
  return allowedOrigins;
}

export function readConfig(env = process.env) {
  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT debe ser un entero entre 1 y 65535');
  }

  const mongoUrl = env.MONGODB_URL?.trim();
  if (!mongoUrl || !/^mongodb(?:\+srv)?:\/\//.test(mongoUrl)) {
    throw new Error('MONGODB_URL debe contener una URL válida de MongoDB');
  }

  return {
    host: env.HOST?.trim() || '127.0.0.1',
    port,
    mongoUrl,
  };
}
