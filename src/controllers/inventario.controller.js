// src/controllers/inventario.controller.js
const pool = require("../config/db");
const { registrarMovimientoKardex, asegurarTablaKardex } = require("../utils/kardexHelper");

let tablaLotesLista = false;
const asegurarTablaLotes = async (conn = pool) => {
  if (tablaLotesLista) return;
  await conn.query(`
    CREATE TABLE IF NOT EXISTS inventario_lotes (
      id_lote INT AUTO_INCREMENT PRIMARY KEY,
      id_articulo INT NOT NULL,
      id_sucursal VARCHAR(20) NOT NULL,
      numero_lote VARCHAR(80) NOT NULL,
      fecha_caducidad DATE NOT NULL,
      cantidad INT NOT NULL DEFAULT 0,
      notas VARCHAR(255) NULL,
      activo TINYINT(1) NOT NULL DEFAULT 1,
      fecha_registro DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_lote_art_suc (id_articulo, id_sucursal),
      INDEX idx_lote_caducidad (fecha_caducidad, activo)
    )
  `);
  tablaLotesLista = true;
};

// ==========================================
// ALERTAS DE STOCK
// ==========================================
const obtenerAlertasStock = async (req, res) => {
  const { id_sucursal } = req.query;

  try {
    let query = `
            SELECT 
                a.codigo, a.nombre, a.categoria,
                inv.stock_actual, inv.stock_minimo,
                s.nombre AS sucursal
            FROM inventario_sucursal inv
            JOIN articulos a ON inv.id_articulo = a.id_articulo
            JOIN sucursales s ON inv.id_sucursal = s.id_sucursal AND s.activo = 1
            WHERE inv.stock_actual <= inv.stock_minimo AND a.activo = 1
        `;

    const queryParams = [];

    if (id_sucursal) {
      query += ` AND inv.id_sucursal = ?`;
      queryParams.push(id_sucursal);
    }

    const [alertas] = await pool.query(query, queryParams);

    res.status(200).json({ success: true, data: alertas });
  } catch (error) {
    console.error("Error al obtener alertas de stock:", error);
    res
      .status(500)
      .json({ success: false, message: "Error interno del servidor.", detalle: error.message });
  }
};

// ==========================================
// ACTUALIZAR STOCK (Entradas o Ajustes)
// ==========================================
const actualizarStock = async (req, res) => {
  const { id_articulo, id_sucursal } = req.params;
  const { nuevo_stock } = req.body;
  const id_operador = req.usuario?.id_operador || req.user?.id_operador || null;

  try {
    const [[prevRow]] = await pool.query(
      'SELECT stock_actual FROM inventario_sucursal WHERE id_articulo = ? AND id_sucursal = ? LIMIT 1',
      [id_articulo, id_sucursal]
    ).catch(() => [[null]]);

    const query = `
            UPDATE inventario_sucursal 
            SET stock_actual = ? 
            WHERE id_articulo = ? AND id_sucursal = ?
        `;

    const [result] = await pool.execute(query, [
      nuevo_stock,
      id_articulo,
      id_sucursal,
    ]);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message:
          "No se encontró registro de inventario para este artículo en esta sucursal.",
      });
    }

    const stockPrev = Number(prevRow?.stock_actual ?? 0);
    const stockNew = Number(nuevo_stock ?? 0);
    await registrarMovimientoKardex(pool, {
      id_articulo,
      id_sucursal,
      id_operador,
      tipo_movimiento: 'AJUSTE_MANUAL',
      cantidad: stockNew - stockPrev,
      stock_anterior: stockPrev,
      stock_nuevo: stockNew,
      referencia: `SUC-${id_sucursal}`,
      observaciones: 'Ajuste directo de stock en inventario'
    });

    res
      .status(200)
      .json({ success: true, message: "Stock actualizado correctamente." });
  } catch (error) {
    console.error("Error al actualizar stock:", error);
    res
      .status(500)
      .json({
        success: false,
        message: "Error interno al actualizar el inventario.",
        detalle: error.message
      });
  }
};

/**
 * Transfiere stock de un artículo entre dos sucursales de forma atómica:
 * descuenta de la sucursal origen validando disponibilidad, incrementa en destino
 * mediante upsert (`ON DUPLICATE KEY UPDATE`) y registra la operación en `audit_logs`.
 *
 * @param {import('express').Request} req - Petición con `id_articulo`, origen, destino y cantidad.
 * @param {import('express').Response} res - Respuesta de confirmación del traslado directo.
 * @returns {Promise<void>}
 */
const trasladarStock = async (req, res) => {
  const id_articulo = req.params.id_articulo || req.body.id_articulo;
  const { id_sucursal_origen, id_sucursal_destino, cantidad, id_operador } =
    req.body;

  if (!id_articulo) {
    return res
      .status(400)
      .json({
        success: false,
        message: "El ID del artículo es obligatorio para realizar el traslado.",
      });
  }

  if (cantidad <= 0) {
    return res
      .status(400)
      .json({
        success: false,
        message: "La cantidad a trasladar debe ser mayor a 0.",
      });
  }

  const conexion = await pool.getConnection();

  try {
    await conexion.beginTransaction();

    // 1. Descontar de la sucursal de origen
    const queryDescuento = `
            UPDATE inventario_sucursal 
            SET stock_actual = stock_actual - ? 
            WHERE id_articulo = ? AND id_sucursal = ? AND stock_actual >= ?
        `;
    const [resDescuento] = await conexion.execute(queryDescuento, [
      cantidad,
      id_articulo,
      id_sucursal_origen,
      cantidad,
    ]);

    if (resDescuento.affectedRows === 0) {
      await conexion.rollback();
      return res.status(400).json({
        success: false,
        message:
          "Stock insuficiente en la sucursal de origen para realizar el traslado.",
      });
    }

    // 2. Aumentar en la sucursal de destino
    const queryAumento = `
            INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
            VALUES (?, ?, ?, 5)
            ON DUPLICATE KEY UPDATE stock_actual = stock_actual + ?
        `;
    await conexion.execute(queryAumento, [
      id_articulo,
      id_sucursal_destino,
      cantidad,
      cantidad,
    ]);

    await registrarMovimientoKardex(conexion, {
      id_articulo,
      id_sucursal: id_sucursal_origen,
      id_operador,
      tipo_movimiento: 'TRASLADO_SALIDA',
      cantidad: -Number(cantidad),
      stock_anterior: 0,
      stock_nuevo: 0,
      referencia: `Hacia ${id_sucursal_destino}`,
      observaciones: 'Traslado directo entre sucursales'
    });
    await registrarMovimientoKardex(conexion, {
      id_articulo,
      id_sucursal: id_sucursal_destino,
      id_operador,
      tipo_movimiento: 'TRASLADO_ENTRADA',
      cantidad: Number(cantidad),
      stock_anterior: 0,
      stock_nuevo: 0,
      referencia: `Desde ${id_sucursal_origen}`,
      observaciones: 'Traslado directo entre sucursales'
    });

    // 3. Registrar el movimiento en la auditoría/bitácora
    const queryAudit = `
            INSERT INTO audit_logs (id_usuario, accion, ruta_afectada, detalles)
            VALUES (?, 'TRASLADO_STOCK', '/api/inventario/traslado', ?)
        `;
    const detalles = `Traslado de ${cantidad} unidades del articulo ID ${id_articulo} de sucursal ${id_sucursal_origen} a ${id_sucursal_destino}`;
    await conexion.execute(queryAudit, [
      id_operador || null,
      detalles,
    ]);

    await conexion.commit();

    res
      .status(200)
      .json({ success: true, message: "Traslado de stock exitoso." });
  } catch (error) {
    await conexion.rollback();
    console.error("Error al trasladar stock:", error);
    res
      .status(500)
      .json({ success: false, message: "Error interno al procesar el traslado.", detalle: error.message });
  } finally {
    conexion.release();
  }
};

// ==========================================
// ACTIVAR ARTICULO EN SUCURSAL
// ==========================================
const activarArticuloSucursal = async (req, res) => {
  const { id_articulo, id_sucursal } = req.body;
  try {
    const query = `
      INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
      VALUES (?, ?, 0, 1)
      ON DUPLICATE KEY UPDATE stock_actual = stock_actual
    `;
    await pool.execute(query, [id_articulo, id_sucursal]);
    res.status(200).json({ success: true, message: "Artículo activado en la sucursal." });
  } catch (error) {
    console.error("Error al activar artículo en sucursal:", error);
    res.status(500).json({ success: false, message: "Error interno.", detalle: error.message });
  }
};

// ==========================================
// CONSULTAR ARMAZONES
// ==========================================
const consultarArmazones = async (req, res) => {
  try {
    const query = `
      SELECT 
        a.id_articulo, a.codigo, a.nombre, a.precio_venta, a.costo,
        det.marca, det.color, det.material, det.estilo, det.puente, det.diagonal, det.base
      FROM articulos a
      JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
      WHERE a.categoria = 'Z' AND a.activo = 1
    `;
    const [armazones] = await pool.query(query);
    res.status(200).json({ success: true, data: armazones });
  } catch (error) {
    console.error("Error al consultar armazones:", error);
    res.status(500).json({ success: false, message: "Error interno.", detalle: error.message });
  }
};

/**
 * Consulta el inventario general paginado con soporte multi-sucursal y filtrado por categoría.
 * Cuando `id_sucursal` corresponde a todas las sucursales, agrega existencias de sucursales activas
 * y adjunta el mapa `stocks_sucursales` por cada artículo devuelto.
 *
 * @param {import('express').Request} req - Petición con filtros `id_sucursal`, `categoria`, `page` y `limit`.
 * @param {import('express').Response} res - Lista paginada de artículos con desglose de stock por sucursal.
 * @returns {Promise<void>}
 */
const construirFiltroCategoriaSql = (categoria) => {
  if (!categoria || categoria === "sucursales" || categoria === "TODAS") return "";
  if (categoria === "Z" || categoria === "ARMAZON") {
    return ` AND (a.categoria = 'Z' OR UPPER(a.categoria) LIKE '%ARMAZON%')`;
  }
  if (categoria === "LENTE_CONTACTO" || categoria === "LC") {
    return ` AND (UPPER(a.categoria) = 'LENTE_CONTACTO' OR UPPER(a.categoria) LIKE '%CONTACTO%')`;
  }
  if (categoria === "S" || categoria === "MICA") {
    return ` AND (a.categoria = 'S' OR UPPER(a.categoria) LIKE '%MICA%' OR UPPER(a.categoria) LIKE '%CRISTAL%' OR (UPPER(a.categoria) LIKE '%LENTE%' AND UPPER(a.categoria) NOT LIKE '%CONTACTO%'))`;
  }
  if (categoria === "A" || categoria === "ACCESORIO") {
    return ` AND (a.categoria = 'A' OR UPPER(a.categoria) LIKE '%ACCESORIO%')`;
  }
  if (categoria === "SERVICIO") {
    return ` AND (a.categoria = 'SERVICIO' OR UPPER(a.categoria) LIKE '%SERVICIO%')`;
  }
  return "";
};

const obtenerInventarioGeneral = async (req, res) => {
  const { id_sucursal, categoria, q, search, solo_alertas } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;

  const esTodas = !id_sucursal || id_sucursal === 'TODAS' || id_sucursal === 'ALL' || id_sucursal === '0';
  const termino = String(q || search || '').trim();
  const soloAlertasBool = solo_alertas === '1' || solo_alertas === 'true';

  try {
    const filtroCatSql = construirFiltroCategoriaSql(categoria);
    let filtroSearchSql = '';
    const searchParams = [];
    if (termino) {
      const like = `%${termino}%`;
      filtroSearchSql = ` AND (a.codigo LIKE ? OR a.nombre LIKE ? OR det.marca LIKE ?)`;
      searchParams.push(like, like, like);
    }

    let query = '';
    let queryParams = [];
    let resumenQuery = '';
    let resumenParams = [];

    if (esTodas) {
      query = `
        SELECT 
            a.id_articulo, a.codigo, a.nombre, a.categoria, a.clave_prod_serv, a.id_proveedor, a.precio_venta, a.costo,
            IFNULL(SUM(CASE WHEN s.id_sucursal IS NOT NULL THEN inv.stock_actual ELSE 0 END), 0) AS stock_actual, 
            IFNULL(MIN(inv.stock_minimo), 1) AS stock_minimo, 
            det.marca, det.color, det.material, det.estilo, det.base
        FROM articulos a
        LEFT JOIN inventario_sucursal inv ON a.id_articulo = inv.id_articulo
        LEFT JOIN sucursales s ON inv.id_sucursal = s.id_sucursal AND s.activo = 1
        LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
        WHERE a.activo = 1 ${filtroCatSql} ${filtroSearchSql}
      `;
      queryParams.push(...searchParams);
      query += ` GROUP BY a.id_articulo, a.codigo, a.nombre, a.categoria, a.clave_prod_serv, a.id_proveedor, a.precio_venta, a.costo, det.marca, det.color, det.material, det.estilo, det.base`;
      if (soloAlertasBool) {
        query += ` HAVING a.categoria != 'SERVICIO' AND (stock_actual = 0 OR stock_actual < stock_minimo)`;
      }

      resumenQuery = `
        SELECT
          COUNT(*) AS total_articulos,
          COALESCE(SUM(CASE WHEN t.categoria != 'SERVICIO' THEN t.stock_total ELSE 0 END), 0) AS total_piezas,
          COALESCE(SUM(t.stock_total * t.precio_venta), 0) AS valor_total,
          COALESCE(SUM(CASE WHEN t.categoria != 'SERVICIO' AND (t.stock_total = 0 OR t.stock_total < t.stock_minimo) THEN 1 ELSE 0 END), 0) AS stock_critico_total
        FROM (
          SELECT
            a.id_articulo,
            a.categoria,
            COALESCE(a.precio_venta, 0) AS precio_venta,
            IFNULL(SUM(CASE WHEN s.id_sucursal IS NOT NULL THEN inv.stock_actual ELSE 0 END), 0) AS stock_total,
            IFNULL(MIN(inv.stock_minimo), 1) AS stock_minimo
          FROM articulos a
          LEFT JOIN inventario_sucursal inv ON a.id_articulo = inv.id_articulo
          LEFT JOIN sucursales s ON inv.id_sucursal = s.id_sucursal AND s.activo = 1
          LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
          WHERE a.activo = 1 ${filtroCatSql} ${filtroSearchSql}
          GROUP BY a.id_articulo, a.categoria, a.precio_venta
        ) t
      `;
      resumenParams.push(...searchParams);
    } else {
      query = `
        SELECT 
            a.id_articulo, a.codigo, a.nombre, a.categoria, a.clave_prod_serv, a.id_proveedor, a.precio_venta, a.costo,
            IFNULL(inv.stock_actual, 0) AS stock_actual, 
            IFNULL(inv.stock_minimo, 1) AS stock_minimo, 
            det.marca, det.color, det.material, det.estilo, det.base
        FROM articulos a
        LEFT JOIN inventario_sucursal inv ON a.id_articulo = inv.id_articulo AND inv.id_sucursal = ?
        LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
        WHERE a.activo = 1 ${filtroCatSql} ${filtroSearchSql}
      `;
      queryParams.push(id_sucursal, ...searchParams);
      if (soloAlertasBool) {
        query += ` AND a.categoria != 'SERVICIO' AND (IFNULL(inv.stock_actual, 0) = 0 OR IFNULL(inv.stock_actual, 0) < IFNULL(inv.stock_minimo, 1))`;
      }
      query += ` GROUP BY a.id_articulo, a.codigo, a.nombre, a.categoria, a.clave_prod_serv, a.id_proveedor, a.precio_venta, a.costo, det.marca, det.color, det.material, det.estilo, det.base`;

      resumenQuery = `
        SELECT
          COUNT(*) AS total_articulos,
          COALESCE(SUM(CASE WHEN a.categoria != 'SERVICIO' THEN IFNULL(inv.stock_actual, 0) ELSE 0 END), 0) AS total_piezas,
          COALESCE(SUM(IFNULL(inv.stock_actual, 0) * COALESCE(a.precio_venta, 0)), 0) AS valor_total,
          COALESCE(SUM(CASE WHEN a.categoria != 'SERVICIO' AND (IFNULL(inv.stock_actual, 0) = 0 OR IFNULL(inv.stock_actual, 0) < IFNULL(inv.stock_minimo, 1)) THEN 1 ELSE 0 END), 0) AS stock_critico_total
        FROM articulos a
        LEFT JOIN inventario_sucursal inv ON a.id_articulo = inv.id_articulo AND inv.id_sucursal = ?
        LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
        WHERE a.activo = 1 ${filtroCatSql} ${filtroSearchSql}
      `;
      resumenParams.push(id_sucursal, ...searchParams);
    }

    query += ` ORDER BY a.id_articulo DESC LIMIT ? OFFSET ?`;
    queryParams.push(limit, offset);

    const [[articulos], [resumenRows]] = await Promise.all([
      pool.query(query, queryParams),
      page === 1
        ? pool.query(resumenQuery, resumenParams).catch(() => [[]])
        : Promise.resolve([[]])
    ]);

    let stocksPorArticulo = {};
    if (articulos.length > 0) {
      const ids = articulos.map(a => a.id_articulo);
      const [branchStocks] = await pool.query(
        `SELECT inv.id_articulo, inv.id_sucursal, inv.stock_actual 
         FROM inventario_sucursal inv 
         JOIN sucursales s ON inv.id_sucursal = s.id_sucursal AND s.activo = 1 
         WHERE inv.id_articulo IN (?)`,
        [ids]
      ).catch(() => [[]]);

      (branchStocks || []).forEach(row => {
        if (!stocksPorArticulo[row.id_articulo]) stocksPorArticulo[row.id_articulo] = {};
        stocksPorArticulo[row.id_articulo][row.id_sucursal] = Number(row.stock_actual || 0);
      });
    }

    const datosMapeados = articulos.map((art) => {
      let catLimpia = art.categoria ? art.categoria.toUpperCase().trim() : "Z";
      return {
        ...art,
        categoria: catLimpia,
        precio_venta: Number(art.precio_venta) || 0,
        costo: Number(art.costo) || 0,
        stock_actual: Number(art.stock_actual) || 0,
        stock_minimo: Number(art.stock_minimo) || 1,
        marca: art.marca || "Sin Marca",
        color: art.color || "N/A",
        material: art.material || "N/A",
        stocks_sucursales: stocksPorArticulo[art.id_articulo] || {}
      };
    });

    const resumenRow = resumenRows && resumenRows[0] ? resumenRows[0] : null;
    const resumen = resumenRow
      ? {
          total_articulos: Number(resumenRow.total_articulos) || 0,
          total_piezas: Number(resumenRow.total_piezas) || 0,
          valor_total: Number(resumenRow.valor_total) || 0,
          stock_critico_total: Number(resumenRow.stock_critico_total) || 0
        }
      : undefined;

    const totalParaPaginacion = resumen
      ? (soloAlertasBool ? resumen.stock_critico_total : resumen.total_articulos)
      : null;

    res.status(200).json({
      success: true,
      data: datosMapeados,
      resumen,
      has_more: totalParaPaginacion !== null
        ? offset + datosMapeados.length < totalParaPaginacion
        : datosMapeados.length === limit
    });
  } catch (error) {
    console.error("Error al obtener inventario general:", error);
    res.status(500).json({ success: false, message: "Error interno del servidor.", detalle: error.message });
  }
};

const obtenerSucursales = async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id_sucursal, nombre, telefono, direccion FROM sucursales WHERE activo = 1 ORDER BY id_sucursal ASC');
    res.status(200).json({ success: true, data: rows || [] });
  } catch (error) {
    console.error('Error al obtener sucursales:', error);
    res.status(500).json({ success: false, message: 'Error al consultar sucursales.', detalle: error.message });
  }
};

// ==========================================
// BÚSQUEDA DE PRODUCTOS PARA CAJA / MOSTRADOR
// ==========================================
const buscarProductosCaja = async (req, res) => {
  const termino = req.query.search || req.query.q || '';

  if (!termino || termino.trim() === '') {
    return res.status(200).json([]);
  }

  try {
    const filtro = `%${termino.trim()}%`;
    const query = `
      SELECT 
        a.id_articulo AS id_inventario,
        a.codigo AS codigo_barras,
        a.nombre,
        a.nombre AS descripcion,
        a.precio_venta AS precio,
        IFNULL(SUM(inv.stock_actual), 0) AS stock
      FROM articulos a
      LEFT JOIN inventario_sucursal inv ON a.id_articulo = inv.id_articulo
      WHERE a.activo = 1 
        AND (a.codigo LIKE ? OR a.nombre LIKE ?)
      GROUP BY a.id_articulo, a.codigo, a.nombre, a.precio_venta
      LIMIT 15
    `;

    const [productos] = await pool.query(query, [filtro, filtro]);

    const resultado = productos.map(p => ({
      ...p,
      precio: Number(p.precio) || 0,
      stock: Number(p.stock) || 0
    }));

    res.status(200).json(resultado);
  } catch (error) {
    console.error("Error al buscar productos para caja:", error);
    res.status(500).json({ success: false, message: "Error al consultar inventario.", detalle: error.message });
  }
};

/**
 * Ejecuta una búsqueda transversal de artículos por código, nombre, marca o categoría,
 * devolviendo la matriz completa de existencias por cada sucursal activa para coordinar traslados.
 *
 * @param {import('express').Request} req - Petición con término de búsqueda en `query.q` o `query.search`.
 * @param {import('express').Response} res - Catálogo de sucursales activas y artículos con mapa de stock.
 * @returns {Promise<void>}
 */
const buscadorUniversal = async (req, res) => {
  const query = req.query.q || req.query.search || '';

  try {
    let sql = `
      SELECT 
        a.id_articulo,
        a.codigo,
        a.nombre,
        a.categoria,
        a.precio_venta,
        a.costo,
        det.marca,
        det.color,
        det.material
      FROM articulos a
      LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
      WHERE a.activo = 1
    `;
    const params = [];

    if (query && query.trim() !== '') {
      sql += ` AND (a.codigo LIKE ? OR a.nombre LIKE ? OR det.marca LIKE ? OR a.categoria LIKE ?)`;
      const term = `%${query.trim()}%`;
      params.push(term, term, term, term);
    }

    sql += ` ORDER BY a.id_articulo DESC LIMIT 50`;

    const [articulos] = await pool.query(sql, params);

    // Obtener catálogo completo de sucursales activas
    const [sucursales] = await pool.query('SELECT id_sucursal, nombre, telefono, direccion FROM sucursales WHERE activo = 1 ORDER BY id_sucursal ASC');

    if (articulos.length === 0) {
      return res.status(200).json({ success: true, sucursales, data: [] });
    }

    const ids = articulos.map(a => a.id_articulo);
    const [stocks] = await pool.query(
      `SELECT inv.id_articulo, inv.id_sucursal, inv.stock_actual, inv.stock_minimo 
       FROM inventario_sucursal inv 
       WHERE inv.id_articulo IN (?)`,
      [ids]
    );

    const stockMap = {};
    (stocks || []).forEach(st => {
      if (!stockMap[st.id_articulo]) stockMap[st.id_articulo] = {};
      stockMap[st.id_articulo][st.id_sucursal] = Number(st.stock_actual || 0);
    });

    const resultado = articulos.map(art => {
      const stocksPorSucursal = {};
      let stockTotal = 0;
      sucursales.forEach(suc => {
        const cant = stockMap[art.id_articulo]?.[suc.id_sucursal] || 0;
        stocksPorSucursal[suc.id_sucursal] = {
          id_sucursal: suc.id_sucursal,
          nombre_sucursal: suc.nombre,
          telefono: suc.telefono || '',
          stock: cant
        };
        stockTotal += cant;
      });

      return {
        ...art,
        precio_venta: Number(art.precio_venta) || 0,
        costo: Number(art.costo) || 0,
        stock_total: stockTotal,
        sucursales_stock: stocksPorSucursal
      };
    });

    res.status(200).json({ success: true, sucursales, data: resultado });
  } catch (error) {
    console.error('Error en buscadorUniversal:', error);
    res.status(500).json({ success: false, message: 'Error interno en búsqueda universal', detalle: error.message });
  }
};

// ==========================================
// 📦 SOLICITUDES DE TRASLADO ENTRE SUCURSALES
// ==========================================

let tablaSolicitudesLista = false;

const asegurarTablaSolicitudes = async () => {
  if (tablaSolicitudesLista) return;
  const createTableSQL = `
    CREATE TABLE IF NOT EXISTS solicitudes_traslado (
      id_solicitud INT AUTO_INCREMENT PRIMARY KEY,
      folio VARCHAR(50) UNIQUE NOT NULL,
      id_articulo INT NOT NULL,
      id_sucursal_origen VARCHAR(50) NOT NULL,
      id_sucursal_destino VARCHAR(50) NOT NULL,
      cantidad INT NOT NULL DEFAULT 1,
      id_operador_solicita INT NULL,
      id_operador_autoriza INT NULL,
      id_operador_recibe INT NULL,
      estatus ENUM('PENDIENTE', 'ACEPTADA', 'EN_CAMINO', 'RECHAZADA', 'RECIBIDA') DEFAULT 'PENDIENTE',
      motivo TEXT NULL,
      fecha_solicitud TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      fecha_autorizacion DATETIME NULL,
      fecha_recepcion DATETIME NULL,
      CONSTRAINT fk_traslado_art FOREIGN KEY (id_articulo) REFERENCES articulos(id_articulo),
      INDEX idx_traslado_orig (id_sucursal_origen),
      INDEX idx_traslado_dest (id_sucursal_destino)
    ) ENGINE=InnoDB;
  `;
  await pool.query(createTableSQL).catch(err => console.warn('Aviso crear solicitudes_traslado:', err.message));

  await pool.query(
    "ALTER TABLE solicitudes_traslado MODIFY COLUMN estatus ENUM('PENDIENTE', 'ACEPTADA', 'EN_CAMINO', 'RECHAZADA', 'RECIBIDA') DEFAULT 'PENDIENTE'"
  ).catch(() => {});

  const [colsRecibe] = await pool.query("SHOW COLUMNS FROM solicitudes_traslado LIKE 'id_operador_recibe'").catch(() => [[]]);
  if (!colsRecibe || colsRecibe.length === 0) {
    await pool.query('ALTER TABLE solicitudes_traslado ADD COLUMN id_operador_recibe INT NULL AFTER id_operador_autoriza').catch(() => {});
  }

  const createDetalleSQL = `
    CREATE TABLE IF NOT EXISTS solicitudes_traslado_detalle (
      id_detalle INT AUTO_INCREMENT PRIMARY KEY,
      id_solicitud INT NOT NULL,
      id_articulo INT NOT NULL,
      cantidad INT NOT NULL DEFAULT 1,
      INDEX idx_std_sol (id_solicitud),
      INDEX idx_std_art (id_articulo)
    ) ENGINE=InnoDB;
  `;
  await pool.query(createDetalleSQL).catch(err => console.warn('Aviso crear solicitudes_traslado_detalle:', err.message));
  tablaSolicitudesLista = true;
};

const obtenerItemsDeSolicitud = async (db, sol) => {
  const [detRows] = await db.query(
    `SELECT std.id_articulo, std.cantidad,
            COALESCE(a.codigo, '') AS codigo,
            COALESCE(a.nombre, '') AS nombre,
            COALESCE(a.precio_venta, 0) AS precio_venta,
            COALESCE(det.marca, '') AS marca,
            COALESCE(det.color, '') AS color,
            COALESCE(det.material, '') AS material
     FROM solicitudes_traslado_detalle std
     LEFT JOIN articulos a ON std.id_articulo = a.id_articulo
     LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
     WHERE std.id_solicitud = ?`,
    [sol.id_solicitud]
  ).catch(() => [[]]);

  if (detRows && detRows.length > 0) {
    return detRows.map(d => ({
      ...d,
      cantidad: Number(d.cantidad) || 1,
      precio_venta: Number(d.precio_venta) || 0
    }));
  }

  // Fallback para solicitudes antiguas de un solo artículo
  const [artRows] = await db.query(
    `SELECT a.id_articulo, COALESCE(a.codigo, '') AS codigo, COALESCE(a.nombre, '') AS nombre,
            COALESCE(a.precio_venta, 0) AS precio_venta,
            COALESCE(det.marca, '') AS marca, COALESCE(det.color, '') AS color, COALESCE(det.material, '') AS material
     FROM articulos a
     LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
     WHERE a.id_articulo = ?`,
    [sol.id_articulo]
  ).catch(() => [[]]);
  const art = artRows[0] || {};
  return [{
    id_articulo: sol.id_articulo,
    cantidad: Number(sol.cantidad) || 1,
    codigo: art.codigo || '',
    nombre: art.nombre || `Artículo #${sol.id_articulo}`,
    precio_venta: Number(art.precio_venta) || 0,
    marca: art.marca || '',
    color: art.color || '',
    material: art.material || ''
  }];
};

const crearSolicitudTraslado = async (req, res) => {
  const { id_articulo, id_sucursal_origen, id_sucursal_destino, cantidad, motivo, items } = req.body;
  const id_operador = req.usuario?.id_operador || req.user?.id_operador || 1;

  const listaItemsRaw = Array.isArray(items) && items.length > 0
    ? items
    : (id_articulo ? [{ id_articulo, cantidad: cantidad || 1 }] : []);

  if (listaItemsRaw.length === 0 || !id_sucursal_origen || !id_sucursal_destino) {
    return res.status(400).json({ success: false, message: 'Debe incluir al menos un artículo, sucursal origen y sucursal destino.' });
  }

  if (id_sucursal_origen === id_sucursal_destino) {
    return res.status(400).json({ success: false, message: 'La sucursal de origen y destino no pueden ser la misma.' });
  }

  // Agrupar cantidades si se repite el mismo artículo
  const itemsMap = new Map();
  for (const it of listaItemsRaw) {
    const idArt = Number(it.id_articulo);
    const cant = parseInt(it.cantidad, 10) || 0;
    if (!idArt || cant <= 0) {
      return res.status(400).json({ success: false, message: 'Todos los artículos deben tener ID válido y cantidad mayor a 0.' });
    }
    itemsMap.set(idArt, (itemsMap.get(idArt) || 0) + cant);
  }
  const listaItems = Array.from(itemsMap.entries()).map(([idArt, cant]) => ({ id_articulo: idArt, cantidad: cant }));
  const totalPiezas = listaItems.reduce((acc, it) => acc + it.cantidad, 0);

  const conexion = await pool.getConnection();
  try {
    await asegurarTablaSolicitudes();
    await conexion.beginTransaction();

    // Validar que la sucursal de origen tenga stock suficiente para todos los artículos
    for (const it of listaItems) {
      const [invRows] = await conexion.query(
        'SELECT stock_actual FROM inventario_sucursal WHERE id_articulo = ? AND id_sucursal = ?',
        [it.id_articulo, id_sucursal_origen]
      );
      const stockActual = invRows[0]?.stock_actual || 0;
      if (stockActual < it.cantidad) {
        await conexion.rollback();
        return res.status(400).json({
          success: false,
          message: `La sucursal origen solo cuenta con ${stockActual} unidades disponibles del artículo #${it.id_articulo}.`
        });
      }
    }

    const folio = `TRAS-${Date.now().toString().slice(-6)}`;

    const [result] = await conexion.query(
      `INSERT INTO solicitudes_traslado 
       (folio, id_articulo, id_sucursal_origen, id_sucursal_destino, cantidad, id_operador_solicita, motivo, estatus)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDIENTE')`,
      [folio, listaItems[0].id_articulo, id_sucursal_origen, id_sucursal_destino, totalPiezas, id_operador, motivo || null]
    );

    const idSolicitud = result.insertId;
    for (const it of listaItems) {
      await conexion.query(
        'INSERT INTO solicitudes_traslado_detalle (id_solicitud, id_articulo, cantidad) VALUES (?, ?, ?)',
        [idSolicitud, it.id_articulo, it.cantidad]
      );
    }

    await conexion.commit();

    res.status(201).json({
      success: true,
      message: `Solicitud de traslado (${listaItems.length} artículo${listaItems.length > 1 ? 's' : ''}) enviada exitosamente.`,
      id_solicitud: idSolicitud,
      folio
    });
  } catch (error) {
    await conexion.rollback();
    console.error('Error al crear solicitud de traslado:', error);
    res.status(500).json({ success: false, message: 'Error al registrar solicitud de traslado.', detalle: error.message });
  } finally {
    conexion.release();
  }
};

const obtenerSolicitudesTraslado = async (req, res) => {
  const { id_sucursal, estatus } = req.query;

  try {
    await asegurarTablaSolicitudes();

    let sql = `
      SELECT 
        st.id_solicitud,
        st.folio,
        st.id_articulo,
        st.id_sucursal_origen,
        st.id_sucursal_destino,
        st.cantidad,
        st.id_operador_solicita,
        st.id_operador_autoriza,
        st.estatus,
        st.motivo,
        st.fecha_solicitud,
        st.fecha_autorizacion,
        st.fecha_recepcion,
        COALESCE(a.codigo, '') AS codigo_articulo,
        COALESCE(a.nombre, 'Artículo #' + st.id_articulo) AS nombre_articulo,
        COALESCE(a.precio_venta, 0) AS precio_venta
      FROM solicitudes_traslado st
      LEFT JOIN articulos a ON st.id_articulo = a.id_articulo
      WHERE 1=1
    `;
    const params = [];

    if (id_sucursal && id_sucursal !== '0' && id_sucursal !== 'TODAS') {
      sql += ` AND (st.id_sucursal_origen = ? OR st.id_sucursal_destino = ?)`;
      params.push(String(id_sucursal).trim(), String(id_sucursal).trim());
    }

    if (estatus && estatus !== 'TODOS') {
      sql += ` AND st.estatus = ?`;
      params.push(String(estatus).trim());
    }

    sql += ` ORDER BY st.id_solicitud DESC LIMIT 100`;

    const [solicitudes] = await pool.query(sql, params);

    if (!solicitudes || solicitudes.length === 0) {
      return res.status(200).json({ success: true, data: [] });
    }

    // Mapear nombres de sucursales y operadores de forma segura en memoria (sin problemas de intercalación de MySQL)
    const [sucursales] = await pool.query('SELECT id_sucursal, nombre FROM sucursales').catch(() => [[]]);
    const sucMap = {};
    (sucursales || []).forEach(s => {
      sucMap[String(s.id_sucursal).trim()] = s.nombre;
    });

    const [operadores] = await pool.query('SELECT id_operador, nombre_completo FROM operadores').catch(() => [[]]);
    const opMap = {};
    (operadores || []).forEach(op => {
      opMap[op.id_operador] = op.nombre_completo;
    });

    const idsSolicitudes = solicitudes.map(s => s.id_solicitud);
    const [detallesRows] = await pool.query(
      `SELECT std.id_solicitud, std.id_articulo, std.cantidad,
              COALESCE(a.codigo, '') AS codigo,
              COALESCE(a.nombre, '') AS nombre,
              COALESCE(a.precio_venta, 0) AS precio_venta,
              COALESCE(det.marca, '') AS marca
       FROM solicitudes_traslado_detalle std
       LEFT JOIN articulos a ON std.id_articulo = a.id_articulo
       LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
       WHERE std.id_solicitud IN (?)`,
      [idsSolicitudes]
    ).catch(() => [[]]);

    const itemsPorSolicitud = {};
    for (const d of (detallesRows || [])) {
      if (!itemsPorSolicitud[d.id_solicitud]) itemsPorSolicitud[d.id_solicitud] = [];
      itemsPorSolicitud[d.id_solicitud].push({
        id_articulo: d.id_articulo,
        cantidad: Number(d.cantidad) || 1,
        codigo: d.codigo,
        nombre: d.nombre,
        precio_venta: Number(d.precio_venta) || 0,
        marca: d.marca || ''
      });
    }

    const dataFinal = solicitudes.map(s => {
      const origId = String(s.id_sucursal_origen || '').trim();
      const destId = String(s.id_sucursal_destino || '').trim();
      const itemsLista = itemsPorSolicitud[s.id_solicitud] || [{
        id_articulo: s.id_articulo,
        cantidad: Number(s.cantidad) || 1,
        codigo: s.codigo_articulo || '',
        nombre: s.nombre_articulo || `Artículo #${s.id_articulo}`,
        precio_venta: Number(s.precio_venta) || 0,
        marca: ''
      }];
      return {
        ...s,
        precio_venta: Number(s.precio_venta) || 0,
        items: itemsLista,
        sucursal_origen: sucMap[origId] || origId || 'Sucursal Origen',
        sucursal_destino: sucMap[destId] || destId || 'Sucursal Destino',
        operador_solicita: opMap[s.id_operador_solicita] || 'Operador',
        operador_autoriza: opMap[s.id_operador_autoriza] || (s.id_operador_autoriza ? 'Operador' : ''),
        operador_recibe: opMap[s.id_operador_recibe] || (s.id_operador_recibe ? 'Operador' : '')
      };
    });

    return res.status(200).json({ success: true, data: dataFinal });
  } catch (error) {
    console.error('Error al obtener solicitudes de traslado:', error);
    return res.status(500).json({ success: false, message: 'Error interno al consultar traslados.', detalle: error.message });
  }
};

/**
 * Autoriza (`ACEPTAR`) o rechaza (`RECHAZAR`) una solicitud de traslado pendiente bajo bloqueo
 * pesimista (`FOR UPDATE`). Al aceptar, descuenta atómicamente el inventario de la sucursal origen
 * y genera el registro de auditoría para la ficha de salida.
 *
 * @param {import('express').Request} req - Petición con `params.id` y `body.accion` (`ACEPTAR` | `RECHAZAR`).
 * @param {import('express').Response} res - Confirmación del cambio de estatus y folio de salida.
 * @returns {Promise<void>}
 */
const responderSolicitudTraslado = async (req, res) => {
  const { id } = req.params;
  const { accion } = req.body; // 'ACEPTAR' o 'RECHAZAR'
  const id_operador = req.usuario?.id_operador || req.user?.id_operador || 1;

  if (!accion || !['ACEPTAR', 'RECHAZAR'].includes(accion.toUpperCase())) {
    return res.status(400).json({ success: false, message: "Acción inválida. Use 'ACEPTAR' o 'RECHAZAR'." });
  }

  const conexion = await pool.getConnection();

  try {
    await conexion.beginTransaction();

    const [solRows] = await conexion.query(
      'SELECT * FROM solicitudes_traslado WHERE id_solicitud = ? FOR UPDATE',
      [id]
    );

    if (solRows.length === 0) {
      await conexion.rollback();
      return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    }

    const sol = solRows[0];
    if (sol.estatus !== 'PENDIENTE') {
      await conexion.rollback();
      return res.status(400).json({ success: false, message: `La solicitud ya fue procesada (Estatus: ${sol.estatus}).` });
    }

    if (accion.toUpperCase() === 'RECHAZAR') {
      await conexion.query(
        "UPDATE solicitudes_traslado SET estatus = 'RECHAZADA', id_operador_autoriza = ?, fecha_autorizacion = NOW() WHERE id_solicitud = ?",
        [id_operador, id]
      );
      await conexion.commit();
      return res.status(200).json({ success: true, message: 'Solicitud de traslado rechazada.' });
    }

    // ACEPTAR: Descontar todos los artículos de la sucursal de origen y generar ficha de salida
    const items = await obtenerItemsDeSolicitud(conexion, sol);
    for (const item of items) {
      const [resDescuento] = await conexion.execute(
        `UPDATE inventario_sucursal 
         SET stock_actual = stock_actual - ? 
         WHERE id_articulo = ? AND id_sucursal = ? AND stock_actual >= ?`,
        [item.cantidad, item.id_articulo, sol.id_sucursal_origen, item.cantidad]
      );

      if (resDescuento.affectedRows === 0) {
        await conexion.rollback();
        return res.status(400).json({
          success: false,
          message: `Stock insuficiente en la sucursal de origen para "${item.nombre || item.id_articulo}".`
        });
      }

      await registrarMovimientoKardex(conexion, {
        id_articulo: item.id_articulo,
        id_sucursal: sol.id_sucursal_origen,
        id_operador,
        tipo_movimiento: 'TRASLADO_SALIDA',
        cantidad: -Number(item.cantidad),
        stock_anterior: 0,
        stock_nuevo: 0,
        referencia: sol.folio,
        observaciones: `Salida autorizada hacia sucursal ${sol.id_sucursal_destino}`
      });
    }

    // Actualizar estatus a ACEPTADA
    await conexion.query(
      "UPDATE solicitudes_traslado SET estatus = 'ACEPTADA', id_operador_autoriza = ?, fecha_autorizacion = NOW() WHERE id_solicitud = ?",
      [id_operador, id]
    );

    // Registrar en auditoría
    await conexion.execute(
      `INSERT INTO audit_logs (id_usuario, accion, ruta_afectada, detalles)
       VALUES (?, 'FICHA_SALIDA_TRASLADO', '/api/inventario/solicitudes-traslado', ?)`,
      [id_operador, `Salida autorizada (${items.length} artículo(s), ${sol.cantidad} pzs) de sucursal ${sol.id_sucursal_origen} hacia ${sol.id_sucursal_destino}. Folio: ${sol.folio}`]
    );

    await conexion.commit();

    res.status(200).json({
      success: true,
      message: 'Solicitud aceptada. Se descontó del inventario de origen y se generó la ficha de salida.',
      folio: sol.folio
    });
  } catch (error) {
    await conexion.rollback();
    console.error('Error al responder solicitud traslado:', error);
    res.status(500).json({ success: false, message: 'Error interno al procesar traslado.', detalle: error.message });
  } finally {
    conexion.release();
  }
};

/**
 * Confirma la recepción física de un traslado en estatus `ACEPTADA`, ingresando las unidades
 * en la sucursal destino y cerrando el ciclo de la solicitud en estatus `RECIBIDA`.
 *
 * @param {import('express').Request} req - Petición con identificador de solicitud en `params.id`.
 * @param {import('express').Response} res - Respuesta de confirmación de ingreso a inventario.
 * @returns {Promise<void>}
 */
const marcarEnCaminoTraslado = async (req, res) => {
  const { id } = req.params;
  const conexion = await pool.getConnection();

  try {
    await asegurarTablaSolicitudes();
    await conexion.beginTransaction();

    const [solRows] = await conexion.query(
      'SELECT * FROM solicitudes_traslado WHERE id_solicitud = ? FOR UPDATE',
      [id]
    );

    if (solRows.length === 0) {
      await conexion.rollback();
      return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    }

    const sol = solRows[0];
    if (sol.estatus !== 'ACEPTADA') {
      await conexion.rollback();
      return res.status(400).json({ success: false, message: `Solo se puede marcar En Camino una solicitud ACEPTADA (actual: ${sol.estatus}).` });
    }

    await conexion.query(
      "UPDATE solicitudes_traslado SET estatus = 'EN_CAMINO' WHERE id_solicitud = ?",
      [id]
    );

    await conexion.commit();
    return res.status(200).json({ success: true, message: 'Traslado marcado como EN CAMINO hacia la sucursal destino.' });
  } catch (error) {
    await conexion.rollback();
    console.error('Error al marcar traslado en camino:', error);
    return res.status(500).json({ success: false, message: 'Error interno al actualizar estatus.', detalle: error.message });
  } finally {
    conexion.release();
  }
};

const recibirSolicitudTraslado = async (req, res) => {
  const { id } = req.params;
  const id_operador = req.usuario?.id_operador || req.user?.id_operador || 1;
  const conexion = await pool.getConnection();

  try {
    await asegurarTablaSolicitudes();
    await conexion.beginTransaction();

    const [solRows] = await conexion.query(
      'SELECT * FROM solicitudes_traslado WHERE id_solicitud = ? FOR UPDATE',
      [id]
    );

    if (solRows.length === 0) {
      await conexion.rollback();
      return res.status(404).json({ success: false, message: 'Solicitud no encontrada.' });
    }

    const sol = solRows[0];
    if (!['ACEPTADA', 'EN_CAMINO'].includes(sol.estatus)) {
      await conexion.rollback();
      return res.status(400).json({ success: false, message: 'Solo se pueden recibir solicitudes con estatus ACEPTADA o EN_CAMINO.' });
    }

    // Aumentar en inventario de destino para todos los artículos del traslado
    const items = await obtenerItemsDeSolicitud(conexion, sol);
    const queryAumento = `
      INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
      VALUES (?, ?, ?, 1)
      ON DUPLICATE KEY UPDATE stock_actual = stock_actual + ?
    `;
    for (const item of items) {
      await conexion.execute(queryAumento, [item.id_articulo, sol.id_sucursal_destino, item.cantidad, item.cantidad]);
      await registrarMovimientoKardex(conexion, {
        id_articulo: item.id_articulo,
        id_sucursal: sol.id_sucursal_destino,
        id_operador,
        tipo_movimiento: 'TRASLADO_ENTRADA',
        cantidad: Number(item.cantidad),
        stock_anterior: 0,
        stock_nuevo: 0,
        referencia: sol.folio,
        observaciones: `Recepción de traslado desde sucursal ${sol.id_sucursal_origen}`
      });
    }

    // Marcar como RECIBIDA
    await conexion.query(
      "UPDATE solicitudes_traslado SET estatus = 'RECIBIDA', id_operador_recibe = ?, fecha_recepcion = NOW() WHERE id_solicitud = ?",
      [id_operador, id]
    );

    await conexion.commit();

    res.status(200).json({ success: true, message: 'Mercancía recibida e ingresada al inventario de la sucursal destino.' });
  } catch (error) {
    await conexion.rollback();
    console.error('Error al recibir traslado:', error);
    res.status(500).json({ success: false, message: 'Error interno al confirmar recepción.', detalle: error.message });
  } finally {
    conexion.release();
  }
};

const construirFichaTraslado = async (id) => {
  await asegurarTablaSolicitudes();
  const [rows] = await pool.query(
    `SELECT 
      st.id_solicitud,
      st.folio,
      st.id_articulo,
      st.cantidad,
      st.estatus,
      st.motivo,
      st.fecha_solicitud,
      st.fecha_autorizacion,
      st.fecha_recepcion,
      st.id_sucursal_origen,
      st.id_sucursal_destino,
      st.id_operador_solicita,
      st.id_operador_autoriza,
      st.id_operador_recibe,
      COALESCE(a.codigo, '') AS codigo,
      COALESCE(a.nombre, '') AS nombre,
      COALESCE(a.precio_venta, 0) AS precio_venta,
      COALESCE(det.marca, '') AS marca,
      COALESCE(det.color, '') AS color,
      COALESCE(det.material, '') AS material
     FROM solicitudes_traslado st
     LEFT JOIN articulos a ON st.id_articulo = a.id_articulo
     LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
     WHERE st.id_solicitud = ? OR st.folio = ?`,
    [id, id]
  );

  if (rows.length === 0) return null;

  const sol = rows[0];
  const items = await obtenerItemsDeSolicitud(pool, sol);

  const [sucursales] = await pool.query('SELECT id_sucursal, nombre, direccion, telefono FROM sucursales').catch(() => [[]]);
  const sucMap = {};
  (sucursales || []).forEach(s => {
    sucMap[String(s.id_sucursal).trim()] = s;
  });

  const [operadores] = await pool.query('SELECT id_operador, nombre_completo FROM operadores').catch(() => [[]]);
  const opMap = {};
  (operadores || []).forEach(op => {
    opMap[op.id_operador] = op.nombre_completo;
  });

  const orig = sucMap[String(sol.id_sucursal_origen).trim()] || {};
  const dest = sucMap[String(sol.id_sucursal_destino).trim()] || {};

  return {
    ...sol,
    items,
    sucursal_origen_id: sol.id_sucursal_origen,
    sucursal_origen_nombre: orig.nombre || sol.id_sucursal_origen,
    sucursal_origen_direccion: orig.direccion || '',
    sucursal_origen_telefono: orig.telefono || '',
    sucursal_destino_id: sol.id_sucursal_destino,
    sucursal_destino_nombre: dest.nombre || sol.id_sucursal_destino,
    sucursal_destino_direccion: dest.direccion || '',
    sucursal_destino_telefono: dest.telefono || '',
    operador_solicita: opMap[sol.id_operador_solicita] || 'Operador',
    operador_autoriza: opMap[sol.id_operador_autoriza] || (sol.id_operador_autoriza ? 'Operador' : ''),
    operador_recibe: opMap[sol.id_operador_recibe] || (sol.id_operador_recibe ? 'Operador' : '')
  };
};

const obtenerFichaSalida = async (req, res) => {
  const { id } = req.params;
  try {
    const fichaFinal = await construirFichaTraslado(id);
    if (!fichaFinal) {
      return res.status(404).json({ success: false, message: 'Ficha de salida no encontrada.' });
    }
    res.status(200).json({ success: true, data: fichaFinal });
  } catch (error) {
    console.error('Error al obtener ficha de salida:', error);
    res.status(500).json({ success: false, message: 'Error al consultar la ficha de salida.', detalle: error.message });
  }
};

const obtenerFichaEntrada = async (req, res) => {
  const { id } = req.params;
  try {
    const fichaFinal = await construirFichaTraslado(id);
    if (!fichaFinal) {
      return res.status(404).json({ success: false, message: 'Ficha de entrada no encontrada.' });
    }
    res.status(200).json({ success: true, data: fichaFinal });
  } catch (error) {
    console.error('Error al obtener ficha de entrada:', error);
    res.status(500).json({ success: false, message: 'Error al consultar la ficha de entrada.', detalle: error.message });
  }
};

// ==========================================
// HISTORIAL KARDEX POR ARTÍCULO
// ==========================================
const obtenerKardexArticulo = async (req, res) => {
  const { id_articulo } = req.params;
  const { id_sucursal } = req.query;

  try {
    await asegurarTablaKardex();
    let query = `
      SELECT k.*,
             op.nombre_completo AS operador_nombre
      FROM inventario_kardex k
      LEFT JOIN operadores op ON k.id_operador = op.id_operador
      WHERE k.id_articulo = ?
    `;
    const params = [id_articulo];

    if (id_sucursal && id_sucursal !== 'TODAS') {
      query += ' AND k.id_sucursal = ?';
      params.push(id_sucursal);
    }

    query += ' ORDER BY k.fecha_movimiento DESC, k.id_movimiento DESC LIMIT 150';
    const [rows] = await pool.query(query, params);
    const [sucursales] = await pool.query('SELECT id_sucursal, nombre FROM sucursales').catch(() => [[]]);
    const sucMap = {};
    (sucursales || []).forEach(s => { sucMap[String(s.id_sucursal).trim()] = s.nombre; });
    const data = rows.map(r => ({
      ...r,
      sucursal_nombre: sucMap[String(r.id_sucursal || '').trim()] || r.id_sucursal
    }));
    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error al consultar kardex:', error);
    res.status(500).json({ success: false, message: 'Error al consultar historial de movimientos.', detalle: error.message });
  }
};

// ==========================================
// LOTES Y CADUCIDAD (LENTES DE CONTACTO)
// ==========================================
const obtenerAlertasCaducidad = async (req, res) => {
  const { id_sucursal, meses = 3 } = req.query;
  try {
    await asegurarTablaLotes();
    const mesesNum = Math.max(1, Math.min(24, Number(meses) || 3));
    let query = `
      SELECT l.*,
             a.codigo, a.nombre AS nombre_articulo, a.categoria,
             DATEDIFF(l.fecha_caducidad, CURDATE()) AS dias_restantes,
             CASE
               WHEN l.fecha_caducidad < CURDATE() THEN 'CADUCADO'
               WHEN l.fecha_caducidad <= DATE_ADD(CURDATE(), INTERVAL ? MONTH) THEN 'POR_CADUCAR'
               ELSE 'VIGENTE'
             END AS estado_caducidad
      FROM inventario_lotes l
      JOIN articulos a ON l.id_articulo = a.id_articulo AND a.activo = 1
      WHERE l.activo = 1 AND l.cantidad > 0
        AND l.fecha_caducidad <= DATE_ADD(CURDATE(), INTERVAL ? MONTH)
    `;
    const params = [mesesNum, mesesNum];
    if (id_sucursal && id_sucursal !== 'TODAS') {
      query += ' AND l.id_sucursal = ?';
      params.push(id_sucursal);
    }
    query += ' ORDER BY l.fecha_caducidad ASC';
    const [rows] = await pool.query(query, params);
    const [sucursales] = await pool.query('SELECT id_sucursal, nombre FROM sucursales').catch(() => [[]]);
    const sucMap = {};
    (sucursales || []).forEach(s => { sucMap[String(s.id_sucursal).trim()] = s.nombre; });
    const data = rows.map(r => ({
      ...r,
      sucursal_nombre: sucMap[String(r.id_sucursal || '').trim()] || r.id_sucursal
    }));
    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error al obtener alertas de caducidad:', error);
    res.status(500).json({ success: false, message: 'Error al consultar alertas de caducidad.', detalle: error.message });
  }
};

const obtenerLotesArticulo = async (req, res) => {
  const { id_articulo } = req.params;
  const { id_sucursal } = req.query;
  try {
    await asegurarTablaLotes();
    let query = `
      SELECT l.*,
             DATEDIFF(l.fecha_caducidad, CURDATE()) AS dias_restantes,
             CASE
               WHEN l.fecha_caducidad < CURDATE() THEN 'CADUCADO'
               WHEN l.fecha_caducidad <= DATE_ADD(CURDATE(), INTERVAL 3 MONTH) THEN 'POR_CADUCAR'
               ELSE 'VIGENTE'
             END AS estado_caducidad
      FROM inventario_lotes l
      WHERE l.id_articulo = ? AND l.activo = 1
    `;
    const params = [id_articulo];
    if (id_sucursal && id_sucursal !== 'TODAS') {
      query += ' AND l.id_sucursal = ?';
      params.push(id_sucursal);
    }
    query += ' ORDER BY l.fecha_caducidad ASC';
    const [rows] = await pool.query(query, params);
    const [sucursales] = await pool.query('SELECT id_sucursal, nombre FROM sucursales').catch(() => [[]]);
    const sucMap = {};
    (sucursales || []).forEach(s => { sucMap[String(s.id_sucursal).trim()] = s.nombre; });
    const data = rows.map(r => ({
      ...r,
      sucursal_nombre: sucMap[String(r.id_sucursal || '').trim()] || r.id_sucursal
    }));
    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('Error al consultar lotes:', error);
    res.status(500).json({ success: false, message: 'Error al consultar lotes del artículo.', detalle: error.message });
  }
};

const registrarLoteArticulo = async (req, res) => {
  const { id_articulo, id_sucursal, numero_lote, fecha_caducidad, cantidad = 1, notas = '' } = req.body;
  if (!id_articulo || !id_sucursal || !numero_lote || !fecha_caducidad) {
    return res.status(400).json({
      success: false,
      message: 'Artículo, sucursal, número de lote y fecha de caducidad son obligatorios.'
    });
  }
  try {
    await asegurarTablaLotes();
    const [resInsert] = await pool.query(
      `INSERT INTO inventario_lotes (id_articulo, id_sucursal, numero_lote, fecha_caducidad, cantidad, notas)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        Number(id_articulo),
        String(id_sucursal),
        String(numero_lote).trim().slice(0, 80),
        String(fecha_caducidad).slice(0, 10),
        Math.max(0, Number(cantidad) || 0),
        notas ? String(notas).trim().slice(0, 255) : null
      ]
    );
    res.status(201).json({ success: true, message: 'Lote registrado correctamente.', id_lote: resInsert.insertId });
  } catch (error) {
    console.error('Error al registrar lote:', error);
    res.status(500).json({ success: false, message: 'Error al registrar lote.', detalle: error.message });
  }
};

const eliminarLoteArticulo = async (req, res) => {
  const { id_lote } = req.params;
  try {
    await asegurarTablaLotes();
    await pool.query('UPDATE inventario_lotes SET activo = 0 WHERE id_lote = ?', [id_lote]);
    res.status(200).json({ success: true, message: 'Lote eliminado correctamente.' });
  } catch (error) {
    console.error('Error al eliminar lote:', error);
    res.status(500).json({ success: false, message: 'Error al eliminar lote.', detalle: error.message });
  }
};

module.exports = {
  obtenerAlertasStock,
  actualizarStock,
  trasladarStock,
  activarArticuloSucursal,
  consultarArmazones,
  obtenerInventarioGeneral,
  obtenerSucursales,
  buscarProductosCaja,
  buscadorUniversal,
  crearSolicitudTraslado,
  obtenerSolicitudesTraslado,
  responderSolicitudTraslado,
  marcarEnCaminoTraslado,
  recibirSolicitudTraslado,
  obtenerFichaSalida,
  obtenerFichaEntrada,
  obtenerKardexArticulo,
  obtenerAlertasCaducidad,
  obtenerLotesArticulo,
  registrarLoteArticulo,
  eliminarLoteArticulo
};
