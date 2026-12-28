const sql = require('mssql');
const logger = require('./logger');

const basePoolOptions = {
  options: {
    encrypt: false,
    trustServerCertificate: true,
  },
  requestTimeout: 120000,
  connectionTimeout: 30000,
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000,
  },
};

// One pool per store, keyed by store name, created lazily and reused.
const poolPromises = new Map();

const getPool = (store) => {
  if (!poolPromises.has(store.name)) {
    const poolConfig = {
      ...basePoolOptions,
      server: store.server,
      database: store.database,
      user: store.user,
      password: store.password,
      port: store.port || 1433,
    };

    const pool = new sql.ConnectionPool(poolConfig);
    // Without a listener, a dropped connection would crash the whole server.
    pool.on('error', (err) => {
      logger.warn(`MSSQL pool error for store "${store.name}": ${err.message} — reconnecting on next use`);
      poolPromises.delete(store.name);
      pool.close().catch(() => {});
    });

    const promise = pool
      .connect()
      .then((pool) => {
        logger.info(`Raw MSSQL pool connected for store "${store.name}" (${store.server}/${store.database})`);
        return pool;
      })
      .catch((err) => {
        poolPromises.delete(store.name);
        throw err;
      });

    poolPromises.set(store.name, promise);
  }
  return poolPromises.get(store.name);
};

module.exports = { sql, getPool };
