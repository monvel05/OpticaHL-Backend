const pool = require('../config/db');
const { esAdministrador, resolverSucursalOperativa, resolverOperadorId } = require('../utils/securityHelpers');

let tablaGarantiasLista = false;

const asegurarTablaGarantias = async () => {
  if (tablaGarantiasLista) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS garantias (
      id_garantia INT AUTO_INCREMENT PRIMARY KEY,
      folio_garantia VARCHAR(30) UNIQUE,
      folio_orden VARCHAR(60) NOT NULL,
      id_cliente INT NULL,
      id_sucursal VARCHAR(20) NOT NULL,
      id_operador INT NULL,
      tipo_garantia VARCHAR(40) NOT NULL DEFAULT 'CAMBIO_SIN_COSTO',
      motivo VARCHAR(255) NOT NULL,
      descripcion_producto VARCHAR(255) NULL,
      id_articulo INT NULL,
      costo_cliente DECIMAL(10,2) NOT NULL DEFAULT 0,
      estado VARCHAR(30) NOT NULL DEFAULT 'ABIERTA',
      resolucion VARCHAR(255) NULL,
      fecha_creacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      fecha_resolucion DATETIME NULL,
      INDEX idx_gar_orden (folio_orden),
      INDEX idx_gar_estado (estado),
      INDEX idx_gar_sucursal (id_sucursal)
    )
  `);
  tablaGarantiasLista = true;
};

/**
 * Busca una orden de venta por su folio (o coincidencia parcial) junto con sus artículos
 * y datos del cliente para asociar una garantía o devolución.
 */
exports.buscarOrdenParaGarantia = async (req, res) => {
  try {
    const termino = String(req.params.folio || req.query.folio || '').trim();
    if (!termino) {
      return res.status(400).json({ success: false, message: 'Ingresa un folio de orden para buscar.' });
    }

    const [ordenes] = await pool.query(
      `SELECT o.folio_orden, o.id_sucursal, o.fecha_emision, o.id_cliente, o.total, o.estatus,
              c.nombre_completo AS cliente_nombre, c.telefono AS cliente_telefono, c.email AS cliente_email
       FROM orden o
       LEFT JOIN clientes c ON o.id_cliente = c.id_cliente
       WHERE o.folio_orden LIKE ?
       ORDER BY o.fecha_emision DESC
       LIMIT 10`,
      [`%${termino}%`]
    );

    if (ordenes.length === 0) {
      return res.status(404).json({ success: false, message: 'No se encontró ninguna orden con ese folio.' });
    }

    const ordenPrincipal = ordenes[0];
    const [detalles] = await pool.query(
      `SELECT dv.id_articulo, dv.cantidad, dv.precio_unitario,
              a.codigo, a.nombre AS nombre_articulo, a.categoria
       FROM detalle_venta dv
       LEFT JOIN articulos a ON dv.id_articulo = a.id_articulo
       WHERE dv.folio_orden = ?`,
      [ordenPrincipal.folio_orden]
    );

    res.status(200).json({
      success: true,
      data: {
        orden: ordenPrincipal,
        coincidencias: ordenes,
        items: detalles
      }
    });
  } catch (error) {
    console.error('[Garantias] Error al buscar orden:', error);
    res.status(500).json({ success: false, message: 'Error al buscar la orden.', detalle: error.message });
  }
};

/**
 * Lista las garantías y devoluciones registradas con filtros opcionales de búsqueda, estado y sucursal.
 */
exports.obtenerGarantias = async (req, res) => {
  try {
    await asegurarTablaGarantias();
    const { estado, q, id_sucursal } = req.query;
    const sucursalFiltro = esAdministrador(req.user)
      ? (id_sucursal && id_sucursal !== 'TODAS' ? id_sucursal : null)
      : resolverSucursalOperativa(req, id_sucursal);

    let query = `
      SELECT g.*
      FROM garantias g
      WHERE 1=1
    `;
    const params = [];

    if (sucursalFiltro) {
      query += ' AND g.id_sucursal = ?';
      params.push(sucursalFiltro);
    }
    if (estado && estado !== 'TODAS') {
      query += ' AND g.estado = ?';
      params.push(String(estado).toUpperCase());
    }
    if (q && String(q).trim()) {
      const like = `%${String(q).trim()}%`;
      query += ' AND (g.folio_garantia LIKE ? OR g.folio_orden LIKE ? OR g.descripcion_producto LIKE ? OR g.motivo LIKE ?)';
      params.push(like, like, like, like);
    }

    query += ' ORDER BY g.fecha_creacion DESC LIMIT 200';

    const [rows] = await pool.query(query, params);
    if (!rows || rows.length === 0) {
      return res.status(200).json({ success: true, data: [] });
    }

    const clienteIds = [...new Set(rows.map(r => Number(r.id_cliente)).filter(n => Number.isFinite(n) && n > 0))];
    const operadorIds = [...new Set(rows.map(r => Number(r.id_operador)).filter(n => Number.isFinite(n) && n > 0))];

    // Consultar únicamente los registros referenciados y en paralelo
    const [[sucursales], [clientes], [operadores]] = await Promise.all([
      pool.query('SELECT id_sucursal, nombre FROM sucursales').catch(() => [[]]),
      clienteIds.length > 0
        ? pool.query('SELECT id_cliente, nombre_completo, telefono FROM clientes WHERE id_cliente IN (?)', [clienteIds]).catch(() => [[]])
        : Promise.resolve([[]]),
      operadorIds.length > 0
        ? pool.query('SELECT id_operador, nombre_completo FROM operadores WHERE id_operador IN (?)', [operadorIds]).catch(() => [[]])
        : Promise.resolve([[]])
    ]);

    const sucMap = {};
    (sucursales || []).forEach(s => { sucMap[String(s.id_sucursal).trim()] = s.nombre; });
    const cliMap = {};
    (clientes || []).forEach(c => { cliMap[Number(c.id_cliente)] = c; });
    const opMap = {};
    (operadores || []).forEach(o => { opMap[Number(o.id_operador)] = o.nombre_completo; });

    const data = rows.map(g => {
      const cli = g.id_cliente ? cliMap[Number(g.id_cliente)] : null;
      return {
        ...g,
        cliente_nombre: cli?.nombre_completo || null,
        cliente_telefono: cli?.telefono || null,
        sucursal_nombre: sucMap[String(g.id_sucursal || '').trim()] || g.id_sucursal,
        operador_nombre: g.id_operador ? (opMap[Number(g.id_operador)] || null) : null
      };
    });

    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('[Garantias] Error al listar:', error);
    res.status(500).json({ success: false, message: 'Error al obtener garantías.', detalle: error.message });
  }
};

/**
 * Registra una nueva garantía o devolución ligada a una nota de venta (`folio_orden`).
 */
exports.crearGarantia = async (req, res) => {
  try {
    await asegurarTablaGarantias();
    const {
      folio_orden,
      id_cliente,
      id_sucursal,
      tipo_garantia = 'CAMBIO_SIN_COSTO',
      motivo,
      descripcion_producto,
      id_articulo = null,
      costo_cliente = 0
    } = req.body;

    if (!folio_orden || !motivo) {
      return res.status(400).json({ success: false, message: 'El folio de orden y el motivo son obligatorios.' });
    }

    const sucursalSegura = resolverSucursalOperativa(req, id_sucursal);
    const idOperador = resolverOperadorId(req);

    // Completar cliente si no vino explícito
    let clienteFinal = id_cliente || null;
    if (!clienteFinal) {
      const [ordRows] = await pool.query('SELECT id_cliente FROM orden WHERE folio_orden = ? LIMIT 1', [folio_orden]);
      if (ordRows.length > 0) {
        clienteFinal = ordRows[0].id_cliente;
      }
    }

    const [resInsert] = await pool.query(
      `INSERT INTO garantias
        (folio_orden, id_cliente, id_sucursal, id_operador, tipo_garantia, motivo, descripcion_producto, id_articulo, costo_cliente, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ABIERTA')`,
      [
        String(folio_orden).trim(),
        clienteFinal ? Number(clienteFinal) : null,
        String(sucursalSegura),
        idOperador ? Number(idOperador) : null,
        String(tipo_garantia).toUpperCase(),
        String(motivo).trim().slice(0, 255),
        descripcion_producto ? String(descripcion_producto).trim().slice(0, 255) : null,
        id_articulo ? Number(id_articulo) : null,
        Number(costo_cliente) || 0
      ]
    );

    const idGarantia = resInsert.insertId;
    const folioGarantia = `GAR-${String(idGarantia).padStart(4, '0')}`;
    await pool.query('UPDATE garantias SET folio_garantia = ? WHERE id_garantia = ?', [folioGarantia, idGarantia]);

    res.status(201).json({
      success: true,
      message: 'Garantía / devolución registrada correctamente.',
      data: { id_garantia: idGarantia, folio_garantia: folioGarantia }
    });
  } catch (error) {
    console.error('[Garantias] Error al crear:', error);
    res.status(500).json({ success: false, message: 'Error al registrar garantía.', detalle: error.message });
  }
};

/**
 * Actualiza el estado y resolución de una garantía o devolución.
 */
exports.actualizarEstadoGarantia = async (req, res) => {
  try {
    await asegurarTablaGarantias();
    const { id } = req.params;
    const { estado, resolucion } = req.body;
    const estadoUpper = String(estado || '').toUpperCase();
    const permitidos = ['ABIERTA', 'EN_PROCESO_PROVEEDOR', 'RESUELTA', 'RECHAZADA'];

    if (!permitidos.includes(estadoUpper)) {
      return res.status(400).json({ success: false, message: 'Estado de garantía inválido.' });
    }

    const cerrar = estadoUpper === 'RESUELTA' || estadoUpper === 'RECHAZADA';
    const [result] = await pool.query(
      `UPDATE garantias
       SET estado = ?,
           resolucion = COALESCE(?, resolucion),
           fecha_resolucion = ${cerrar ? 'NOW()' : 'NULL'}
       WHERE id_garantia = ?`,
      [estadoUpper, resolucion ? String(resolucion).trim().slice(0, 255) : null, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Garantía no encontrada.' });
    }

    res.status(200).json({ success: true, message: 'Estado de garantía actualizado.' });
  } catch (error) {
    console.error('[Garantias] Error al actualizar estado:', error);
    res.status(500).json({ success: false, message: 'Error al actualizar garantía.', detalle: error.message });
  }
};
