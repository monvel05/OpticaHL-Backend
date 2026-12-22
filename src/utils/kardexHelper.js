const pool = require('../config/db');

let tablaKardexLista = false;

/**
 * Garantiza que exista la tabla `inventario_kardex` para registrar el historial
 * de movimientos por artículo, sucursal y operador.
 *
 * @param {import('mysql2/promise').Pool | import('mysql2/promise').PoolConnection} [conn]
 * @returns {Promise<void>}
 */
const asegurarTablaKardex = async (conn = pool) => {
  if (tablaKardexLista) return;
  await conn.query(`
    CREATE TABLE IF NOT EXISTS inventario_kardex (
      id_movimiento INT AUTO_INCREMENT PRIMARY KEY,
      id_articulo INT NOT NULL,
      id_sucursal VARCHAR(20) NOT NULL,
      id_operador INT NULL,
      tipo_movimiento VARCHAR(40) NOT NULL,
      cantidad INT NOT NULL DEFAULT 0,
      stock_anterior INT NOT NULL DEFAULT 0,
      stock_nuevo INT NOT NULL DEFAULT 0,
      referencia VARCHAR(120) NULL,
      observaciones VARCHAR(255) NULL,
      fecha_movimiento DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_kardex_articulo (id_articulo, fecha_movimiento),
      INDEX idx_kardex_sucursal (id_sucursal, fecha_movimiento)
    )
  `);
  tablaKardexLista = true;
};

/**
 * Registra un movimiento en el Kardex sin interrumpir la transacción principal si ocurre un error no crítico.
 *
 * @param {import('mysql2/promise').Pool | import('mysql2/promise').PoolConnection} connOrPool
 * @param {Object} datos
 */
const registrarMovimientoKardex = async (connOrPool, datos) => {
  try {
    const target = connOrPool || pool;
    await asegurarTablaKardex(target);
    const {
      id_articulo,
      id_sucursal,
      id_operador = null,
      tipo_movimiento,
      cantidad = 0,
      stock_anterior = 0,
      stock_nuevo = 0,
      referencia = null,
      observaciones = null,
    } = datos || {};

    if (!id_articulo || !id_sucursal || !tipo_movimiento) return;

    await target.query(
      `INSERT INTO inventario_kardex
        (id_articulo, id_sucursal, id_operador, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, referencia, observaciones)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        Number(id_articulo),
        String(id_sucursal),
        id_operador ? Number(id_operador) : null,
        String(tipo_movimiento).slice(0, 40),
        Number(cantidad) || 0,
        Number(stock_anterior) || 0,
        Number(stock_nuevo) || 0,
        referencia ? String(referencia).slice(0, 120) : null,
        observaciones ? String(observaciones).slice(0, 255) : null,
      ]
    );
  } catch (err) {
    console.warn('[Kardex] No se pudo registrar movimiento:', err.message);
  }
};

module.exports = {
  asegurarTablaKardex,
  registrarMovimientoKardex,
};
