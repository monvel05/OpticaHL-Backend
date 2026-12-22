const mysql = require('mysql2/promise');
require('dotenv').config();

const poolConfig = {
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 25,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000
};

// Soporte opcional TLS para bases de datos gestionadas (ej. AWS RDS)
if (process.env.DB_SSL === 'true') {
  poolConfig.ssl = {
    rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false'
  };
}

/**
 * Pool compartido de conexiones MySQL con soporte de promesas.
 * @type {import('mysql2/promise').Pool}
 */
const pool = mysql.createPool(poolConfig);

module.exports = pool;
