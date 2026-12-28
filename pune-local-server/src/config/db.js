const { Sequelize } = require('sequelize');
const { db } = require('./env');
const logger = require('./logger');

const sequelize = new Sequelize(db.database, db.user, db.password, {
  host: db.server,
  port: db.port,
  dialect: 'mssql',
  dialectOptions: {
    options: {
      encrypt: db.encrypt,
      trustServerCertificate: db.trustServerCertificate,
    },
  },
  logging: false,
  pool: {
    max: 10,
    min: 0,
    acquire: 30000,
    idle: 10000,
  },
});

const RETRY_MS = 60 * 1000;
let connected = false;

// The main SQL Server only backs the user/auth tables. If it is down, the
// server must keep running (dashboard + scheduled sync for the other stores),
// so failure is logged and retried in the background instead of exiting.
const connectDB = async () => {
  try {
    await sequelize.authenticate();
    logger.info(`SQL Server connected: ${db.server}/${db.database}`);

    // Only syncs models defined through this Sequelize instance (e.g. ApiUser).
    // Existing legacy tables in the database are never touched.
    await sequelize.sync();
    connected = true;
  } catch (error) {
    logger.error(`SQL Server connection failed: ${error.message} — retrying in ${RETRY_MS / 1000}s (server keeps running)`);
    setTimeout(connectDB, RETRY_MS).unref();
  }
  return connected;
};

const isConnected = () => connected;

module.exports = { sequelize, connectDB, isConnected };
