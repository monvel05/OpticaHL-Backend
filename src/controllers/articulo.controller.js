// src/controllers/articulo.controller.js
const pool = require("../config/db");
const { registrarMovimientoKardex } = require("../utils/kardexHelper");

/**
 * Registra un nuevo artículo dentro de una transacción SQL: resuelve proveedor y operador válidos
 * para preservar integridad referencial, crea la cabecera en `articulos` y, salvo para servicios,
 * inserta especificaciones técnicas en `articulo_detalle` e inicializa el stock por sucursal.
 *
 * @param {import('express').Request} req - Petición con datos comerciales, técnicos y mapa `stocks_sucursales`.
 * @param {import('express').Response} res - Respuesta con el `id_articulo` creado.
 * @returns {Promise<void>}
 */
const CLAVES_SAT_CATEGORIA = {
  ARMAZON: '42142901',
  Z: '42142901',
  MICA: '42142902',
  S: '42142902',
  ACCESORIO: '42142904',
  A: '42142904',
  SERVICIO: '42142900',
  LENTE_CONTACTO: '42142913',
  LC: '42142913'
};

const obtenerClaveSatPorCategoria = (categoria) => {
  const cat = String(categoria || '').toUpperCase().trim();
  return CLAVES_SAT_CATEGORIA[cat] || '42142901';
};

let columnaSatVerificada = false;
const asegurarColumnaClaveSat = async () => {
  if (columnaSatVerificada) return;
  const [cols] = await pool.query("SHOW COLUMNS FROM articulos LIKE 'clave_prod_serv'").catch(() => [[]]);
  if (!cols || cols.length === 0) {
    await pool.query('ALTER TABLE articulos ADD COLUMN clave_prod_serv VARCHAR(15) NULL AFTER categoria').catch(() => {});
  }
  columnaSatVerificada = true;
};

const usuarioPuedeEditarSat = (req) => {
  const roles = (req.user?.roles || req.usuario?.roles || []).map(r => String(r).toUpperCase());
  return roles.some(r => r.includes('ADMIN') || r.includes('CONTADOR'));
};

const resolverPrefijoCodigo = async (db, { id_marca, marca, prefijo, categoria }) => {
  if (prefijo && String(prefijo).trim()) {
    return String(prefijo).toUpperCase().replace(/[^A-Z0-9]/g, '').padEnd(3, 'X').slice(0, 3);
  }
  if (String(categoria || '').toUpperCase() === 'SERVICIO') {
    return 'SRV';
  }
  if (id_marca) {
    const [rows] = await db.query('SELECT prefijo_codigo, nombre FROM marcas WHERE id_marca = ? LIMIT 1', [Number(id_marca)]).catch(() => [[]]);
    if (rows && rows.length > 0) {
      const p = rows[0].prefijo_codigo || rows[0].nombre;
      return String(p || 'ART').toUpperCase().replace(/[^A-Z0-9]/g, '').padEnd(3, 'X').slice(0, 3);
    }
  }
  if (marca && String(marca).trim()) {
    const [rows] = await db.query('SELECT prefijo_codigo, nombre FROM marcas WHERE LOWER(nombre) = LOWER(?) LIMIT 1', [String(marca).trim()]).catch(() => [[]]);
    if (rows && rows.length > 0) {
      const p = rows[0].prefijo_codigo || rows[0].nombre;
      return String(p || 'ART').toUpperCase().replace(/[^A-Z0-9]/g, '').padEnd(3, 'X').slice(0, 3);
    }
    return String(marca).toUpperCase().replace(/[^A-Z0-9]/g, '').padEnd(3, 'X').slice(0, 3);
  }
  return 'ART';
};

const calcularSiguienteCodigo = async (db, opts = {}) => {
  const prefijo = await resolverPrefijoCodigo(db, opts);
  const [rows] = await db.query(
    `SELECT codigo FROM articulos WHERE codigo LIKE ?`,
    [`${prefijo}-%`]
  ).catch(() => [[]]);

  const usados = new Set();
  const regex = new RegExp(`^${prefijo}-(\\d+)$`, 'i');
  for (const r of (rows || [])) {
    const m = String(r.codigo || '').match(regex);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > 0) usados.add(n);
    }
  }
  let siguiente = 1;
  while (usados.has(siguiente)) {
    siguiente++;
  }
  return {
    prefijo,
    siguiente_numero: siguiente,
    codigo: `${prefijo}-${String(siguiente).padStart(5, '0')}`
  };
};

/**
 * Calcula el siguiente código XXX-XXXXX disponible para una marca o categoría.
 * @route GET /api/articulos/siguiente-codigo
 */
const obtenerSiguienteCodigo = async (req, res) => {
  const { id_marca, marca, prefijo, categoria } = req.query;
  try {
    const data = await calcularSiguienteCodigo(pool, { id_marca, marca, prefijo, categoria });
    return res.status(200).json({ success: true, exito: true, ...data });
  } catch (error) {
    console.error('Error al calcular siguiente código:', error);
    return res.status(500).json({ success: false, message: 'Error al generar siguiente código.', detalle: error.message });
  }
};

const crearArticulo = async (req, res) => {
  const { 
    codigo, nombre, categoria, id_proveedor, costo, precio_venta, unidad, clave_prod_serv,
    marca, id_marca, prefijo_codigo, color, material, estilo, puente, diagonal, base, 
    id_sucursal, stock_inicial, stock_minimo, stocks_sucursales,
    creado_por 
  } = req.body;

  let safeCodigo = codigo && String(codigo).trim() !== '' && String(codigo).toUpperCase() !== 'AUTO'
    ? String(codigo).trim().toUpperCase()
    : null;
  const safeNombre = nombre || null;
  const safeCategoria = categoria || 'GENERAL';
  const defaultClaveSat = obtenerClaveSatPorCategoria(safeCategoria);
  const safeClaveSat = (usuarioPuedeEditarSat(req) && clave_prod_serv && String(clave_prod_serv).trim())
    ? String(clave_prod_serv).trim()
    : defaultClaveSat;
  let safeIdProveedor = (id_proveedor !== undefined && id_proveedor !== null) ? Number(id_proveedor) : null;
  const safeCosto = Number(costo) || 0.00;
  const safePrecioVenta = Number(precio_venta) || 0.00;
  const safeUnidad = unidad || 'H87';
  let safeCreadoPor = (req.user && (req.user.id_operador || req.user.id)) || creado_por || null;

  const safeMarca = marca || null;
  const safeColor = color || null;
  const safeMaterial = material || null;
  const safeEstilo = estilo || null;
  const safePuente = (puente !== undefined && puente !== null && puente !== '') ? Number(puente) : 0;
  const safeDiagonal = (diagonal !== undefined && diagonal !== null && diagonal !== '') ? Number(diagonal) : 0;
  const safeBase = base || null;

  const safeIdSucursal = id_sucursal || 'HL01';
  const safeStockInicial = Number(stock_inicial) || 0;
  const safeStockMinimo = (stock_minimo !== undefined && stock_minimo !== null && stock_minimo !== '') ? Number(stock_minimo) : 1;

  await asegurarColumnaClaveSat();
  const conexion = await pool.getConnection();

  try {
    await conexion.beginTransaction();

    // 1. Resolver y validar id_proveedor para evitar fallos de Foreign Key
    if (safeIdProveedor) {
      const [provRows] = await conexion.query(
        'SELECT id_proveedor FROM proveedores WHERE id_proveedor = ?',
        [safeIdProveedor]
      ).catch(() => [[]]);
      if (!provRows || provRows.length === 0) {
        safeIdProveedor = null;
      }
    }

    if (!safeIdProveedor) {
      const [primerProv] = await conexion.query(
        'SELECT id_proveedor FROM proveedores WHERE activo = 1 ORDER BY id_proveedor ASC LIMIT 1'
      ).catch(async () => await conexion.query('SELECT id_proveedor FROM proveedores ORDER BY id_proveedor ASC LIMIT 1'))
       .catch(() => [[]]);

      if (primerProv && primerProv.length > 0) {
        safeIdProveedor = primerProv[0].id_proveedor;
      } else {
        try {
          const [resNuevoProv] = await conexion.query(
            "INSERT INTO proveedores (nombre, activo) VALUES ('Proveedor General', 1)"
          );
          safeIdProveedor = resNuevoProv.insertId;
        } catch {
          safeIdProveedor = null;
        }
      }
    }

    // 2. Resolver y validar creado_por (operador existente)
    if (safeCreadoPor) {
      const [opRows] = await conexion.query(
        'SELECT id_operador FROM operadores WHERE id_operador = ?',
        [safeCreadoPor]
      ).catch(() => [[]]);
      if (!opRows || opRows.length === 0) {
        safeCreadoPor = null;
      }
    }

    if (!safeCreadoPor) {
      const [primerOp] = await conexion.query(
        'SELECT id_operador FROM operadores WHERE activo = 1 ORDER BY id_operador ASC LIMIT 1'
      ).catch(() => [[]]);
      safeCreadoPor = (primerOp && primerOp.length > 0) ? primerOp[0].id_operador : 1;
    }

    if (!safeCodigo) {
      const gen = await calcularSiguienteCodigo(conexion, { id_marca, marca: safeMarca, prefijo: prefijo_codigo, categoria: safeCategoria });
      safeCodigo = gen.codigo;
    }

    const queryArticulo = `
            INSERT INTO articulos (codigo, nombre, categoria, clave_prod_serv, id_proveedor, costo, precio_venta, unidad, creado_por)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;
    const [resultArticulo] = await conexion.execute(queryArticulo, [
      safeCodigo,
      safeNombre,
      safeCategoria,
      safeClaveSat,
      safeIdProveedor,
      safeCosto,
      safePrecioVenta,
      safeUnidad,
      safeCreadoPor,
    ]);
    const idNuevoArticulo = resultArticulo.insertId;

    if (safeCategoria !== 'SERVICIO') { 
      const queryDetalle = `
                INSERT INTO articulo_detalle (id_articulo, marca, color, material, estilo, puente, diagonal, base)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `;
      await conexion.execute(queryDetalle, [
        idNuevoArticulo,
        safeMarca,
        safeColor,
        safeMaterial,
        safeEstilo,
        safePuente,
        safeDiagonal,
        safeBase,
      ]);

      const [dbSucursales] = await conexion.query('SELECT id_sucursal FROM sucursales WHERE activo = 1')
        .catch(() => [[]]);
      const validSucIds = (dbSucursales && dbSucursales.length > 0)
        ? new Set(dbSucursales.map(s => String(s.id_sucursal)))
        : null;

      const sucursalesProcesar = stocks_sucursales && typeof stocks_sucursales === 'object'
        ? Object.keys(stocks_sucursales)
        : [safeIdSucursal];

      for (const sucId of sucursalesProcesar) {
        if (validSucIds && !validSucIds.has(String(sucId))) {
          console.warn('[Articulo] Omitiendo sucursal no registrada en BD al inicializar inventario.');
          continue;
        }

        const cantStock = stocks_sucursales && stocks_sucursales[sucId] !== undefined
          ? Number(stocks_sucursales[sucId])
          : safeStockInicial;
        const queryInventario = `
                  INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
                  VALUES (?, ?, ?, ?)
                  ON DUPLICATE KEY UPDATE stock_actual = VALUES(stock_actual), stock_minimo = VALUES(stock_minimo)
              `;
        await conexion.execute(queryInventario, [
          idNuevoArticulo,
          sucId,
          cantStock,
          safeStockMinimo,
        ]);

        if (cantStock > 0) {
          await registrarMovimientoKardex(conexion, {
            id_articulo: idNuevoArticulo,
            id_sucursal: sucId,
            id_operador: safeCreadoPor,
            tipo_movimiento: 'ALTA_INICIAL',
            cantidad: cantStock,
            stock_anterior: 0,
            stock_nuevo: cantStock,
            referencia: safeCodigo || `ART-${idNuevoArticulo}`,
            observaciones: `Alta inicial de artículo (${safeNombre || ''})`
          });
        }

        if (req.body.numero_lote && req.body.fecha_caducidad && cantStock > 0) {
          await conexion.query(`
            CREATE TABLE IF NOT EXISTS inventario_lotes (
              id_lote INT AUTO_INCREMENT PRIMARY KEY,
              id_articulo INT NOT NULL,
              id_sucursal VARCHAR(20) NOT NULL,
              numero_lote VARCHAR(80) NOT NULL,
              fecha_caducidad DATE NOT NULL,
              cantidad INT NOT NULL DEFAULT 0,
              notas VARCHAR(255) NULL,
              activo TINYINT(1) NOT NULL DEFAULT 1,
              fecha_registro DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
          `).catch(() => {});
          await conexion.query(
            `INSERT INTO inventario_lotes (id_articulo, id_sucursal, numero_lote, fecha_caducidad, cantidad, notas)
             VALUES (?, ?, ?, ?, ?, 'Registrado al dar de alta artículo')`,
            [
              idNuevoArticulo,
              String(sucId),
              String(req.body.numero_lote).trim().slice(0, 80),
              String(req.body.fecha_caducidad).slice(0, 10),
              cantStock
            ]
          ).catch(() => {});
        }
      }
    }

    await conexion.commit();

    res.status(201).json({
      success: true,
      message: 'Registro guardado correctamente.',
      id_articulo: idNuevoArticulo
    });

  } catch (error) {
    await conexion.rollback();
    console.error('Error en la transacción de creación:', error);
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ success: false, message: 'El código ya existe.' });
    }
    res.status(500).json({ success: false, message: "Error interno al registrar.", detalle: error.message });
  } finally {
    conexion.release();
  }
};

// ==========================================
// READ: Obtener artículos activos
// ==========================================
const obtenerArticulos = async (req, res) => {
  const id_sucursal = req.query.id_sucursal || 'HL01';

  try {
    let query = `
            SELECT 
                a.id_articulo, a.codigo, a.nombre, a.categoria, a.clave_prod_serv, a.id_proveedor, a.precio_venta, a.costo,
                d.marca, d.color, d.material, d.estilo,
                COALESCE(i.stock_actual, 0) as stock_actual, 
                COALESCE(i.stock_minimo, 1) as stock_minimo
            FROM articulos a
            LEFT JOIN articulo_detalle d ON a.id_articulo = d.id_articulo
            LEFT JOIN inventario_sucursal i ON a.id_articulo = i.id_articulo AND i.id_sucursal = ?
            WHERE a.activo = 1
        `;

    const queryParams = [id_sucursal];

    if (req.query.id_sucursal) {
      query += ` AND i.id_sucursal = ?`;
      queryParams.push(id_sucursal);
    }

    const [articulos] = await pool.query(query, queryParams);

    res.status(200).json({
      success: true,
      data: articulos
    });

  } catch (error) {
    console.error('Error al obtener artículos:', error);
    res.status(500).json({ success: false, message: 'Error al consultar los artículos.' });
  }
};

/**
 * Actualiza transaccionalmente los datos generales, especificaciones técnicas y existencias
 * por sucursal de un artículo existente.
 *
 * @param {import('express').Request} req - Petición con `params.id_articulo` y campos actualizados.
 * @param {import('express').Response} res - Confirmación de actualización.
 * @returns {Promise<void>}
 */
const actualizarArticulo = async (req, res) => {
  const { id_articulo } = req.params;
  const { 
    codigo, nombre, categoria, id_proveedor, costo, precio_venta, unidad, clave_prod_serv,
    marca, id_marca, prefijo_codigo, color, material, estilo, puente, diagonal, base,
    id_sucursal, stock_inicial, stock_minimo, stocks_sucursales
  } = req.body;

  let safeCodigo = (codigo && String(codigo).trim() !== '' && String(codigo).toUpperCase() !== 'AUTO')
    ? String(codigo).trim().toUpperCase()
    : null;
  const safeClaveSat = (usuarioPuedeEditarSat(req) && clave_prod_serv && String(clave_prod_serv).trim())
    ? String(clave_prod_serv).trim()
    : null;
  const safeIdProveedor = (id_proveedor !== undefined && id_proveedor !== null && id_proveedor !== '') ? Number(id_proveedor) : null;
  const safeUnidad = unidad || 'H87';
  const safeMarca = marca || null;
  const safeColor = color || null;
  const safeMaterial = material || null;
  const safeEstilo = estilo || null;
  const safePuente = (puente !== undefined && puente !== null && puente !== '') ? Number(puente) : 0;
  const safeDiagonal = (diagonal !== undefined && diagonal !== null && diagonal !== '') ? Number(diagonal) : 0;
  const safeBase = base || null;

  await asegurarColumnaClaveSat();
  const conexion = await pool.getConnection();

  try {
    await conexion.beginTransaction();

    const [[prevArt]] = await conexion.query(
      'SELECT codigo, nombre, categoria, clave_prod_serv, costo, precio_venta, id_proveedor FROM articulos WHERE id_articulo = ? LIMIT 1',
      [id_articulo]
    ).catch(() => [[null]]);

    if (String(codigo || '').toUpperCase() === 'AUTO') {
      const gen = await calcularSiguienteCodigo(conexion, { id_marca, marca: safeMarca, prefijo: prefijo_codigo, categoria });
      safeCodigo = gen.codigo;
    }

    const cambiosAudit = [];
    let esCambioPrecio = false;
    if (prevArt) {
      if (Number(prevArt.precio_venta || 0) !== Number(precio_venta || 0)) {
        cambiosAudit.push(`Precio venta: $${Number(prevArt.precio_venta || 0).toFixed(2)} → $${Number(precio_venta || 0).toFixed(2)}`);
        esCambioPrecio = true;
      }
      if (Number(prevArt.costo || 0) !== Number(costo || 0)) {
        cambiosAudit.push(`Costo: $${Number(prevArt.costo || 0).toFixed(2)} → $${Number(costo || 0).toFixed(2)}`);
        esCambioPrecio = true;
      }
      if (nombre && prevArt.nombre !== nombre) {
        cambiosAudit.push(`Nombre: "${prevArt.nombre}" → "${nombre}"`);
      }
      if (safeCodigo && prevArt.codigo !== safeCodigo) {
        cambiosAudit.push(`Código: ${prevArt.codigo} → ${safeCodigo}`);
      }
      if (safeClaveSat && prevArt.clave_prod_serv !== safeClaveSat) {
        cambiosAudit.push(`Clave SAT: ${prevArt.clave_prod_serv || 'N/A'} → ${safeClaveSat}`);
      }
    }
    res.locals = res.locals || {};
    res.locals.auditMeta = {
      entidad: nombre || prevArt?.nombre || `Artículo #${id_articulo}`,
      cambios: cambiosAudit,
      es_cambio_precio: esCambioPrecio
    };

    const queryArticulo = `
            UPDATE articulos 
            SET codigo = COALESCE(?, codigo), nombre = ?, categoria = ?, clave_prod_serv = COALESCE(?, clave_prod_serv), id_proveedor = COALESCE(?, id_proveedor), costo = ?, precio_venta = ?, unidad = ?
            WHERE id_articulo = ?
        `;
    await conexion.execute(queryArticulo, [
      safeCodigo,
      nombre,
      categoria,
      safeClaveSat,
      safeIdProveedor,
      costo,
      precio_venta,
      safeUnidad,
      id_articulo,
    ]);

    if (categoria !== 'SERVICIO') {
      const queryDetalle = `
                INSERT INTO articulo_detalle (id_articulo, marca, color, material, estilo, puente, diagonal, base)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE 
                  marca = VALUES(marca), color = VALUES(color), material = VALUES(material),
                  estilo = VALUES(estilo), puente = VALUES(puente), diagonal = VALUES(diagonal), base = VALUES(base)
            `;
      await conexion.execute(queryDetalle, [
        id_articulo,
        safeMarca,
        safeColor,
        safeMaterial,
        safeEstilo,
        safePuente,
        safeDiagonal,
        safeBase,
      ]);

      const [dbSucursales] = await conexion.query('SELECT id_sucursal FROM sucursales WHERE activo = 1')
        .catch(() => [[]]);
      const validSucIds = (dbSucursales && dbSucursales.length > 0)
        ? new Set(dbSucursales.map(s => String(s.id_sucursal)))
        : null;

      if (stocks_sucursales && typeof stocks_sucursales === 'object') {
        for (const [sucId, cant] of Object.entries(stocks_sucursales)) {
          if (validSucIds && !validSucIds.has(String(sucId))) {
            console.warn(`Omitiendo sucursal no registrada en BD: ${sucId}`);
            continue;
          }
          const queryInventario = `
            INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
            VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE stock_actual = VALUES(stock_actual), stock_minimo = VALUES(stock_minimo)
          `;
          await conexion.execute(queryInventario, [
            id_articulo,
            sucId,
            Number(cant) || 0,
            (stock_minimo !== undefined && stock_minimo !== null && stock_minimo !== '') ? Number(stock_minimo) : 1
          ]);
        }
      } else if (id_sucursal && stock_inicial !== undefined) {
        if (!validSucIds || validSucIds.has(String(id_sucursal))) {
          const queryInventario = `
            INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
            VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE stock_actual = VALUES(stock_actual), stock_minimo = VALUES(stock_minimo)
          `;
          await conexion.execute(queryInventario, [
            id_articulo,
            id_sucursal,
            Number(stock_inicial) || 0,
            (stock_minimo !== undefined && stock_minimo !== null && stock_minimo !== '') ? Number(stock_minimo) : 1
          ]);
        }
      }
    }

    await conexion.commit();

    res.status(200).json({
      success: true,
      message: "Artículo actualizado correctamente.",
    });
  } catch (error) {
    await conexion.rollback();
    console.error("Error al actualizar artículo:", error);
    res.status(500).json({ success: false, message: "Error interno al actualizar.", detalle: error.message });
  } finally {
    conexion.release();
  }
};

// ==========================================
// DELETE: Desactivar un artículo (Soft Delete)
// ==========================================
const desactivarArticulo = async (req, res) => {
  const { id_articulo } = req.params;

  try {
    const query = 'UPDATE articulos SET activo = 0 WHERE id_articulo = ?';
    const [result] = await pool.execute(query, [id_articulo]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Artículo no encontrado." });
    }

    res.status(200).json({
      success: true,
      message: "Artículo desactivado correctamente.",
    });
  } catch (error) {
    console.error("Error al desactivar artículo:", error);
    res.status(500).json({ success: false, message: "Error interno al desactivar.", detalle: error.message });
  }
};

// ==========================================
// Ajustar el stock rápidamente
// ==========================================
const actualizarStock = async (req, res) => {
  const { id_articulo } = req.params;
  const { id_sucursal, cantidad_ajuste } = req.body;

  try {
    const queryCheck = `SELECT stock_actual FROM inventario_sucursal WHERE id_articulo = ? AND id_sucursal = ?`;
    const [rows] = await pool.execute(queryCheck, [id_articulo, id_sucursal]);

    if (rows.length === 0) {
      const stockInicialSeguro = cantidad_ajuste > 0 ? cantidad_ajuste : 0;
      const queryInsert = `
                INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
                VALUES (?, ?, ?, 1)
            `;
      await pool.execute(queryInsert, [id_articulo, id_sucursal, stockInicialSeguro]);
      await registrarMovimientoKardex(pool, {
        id_articulo,
        id_sucursal,
        id_operador: req.user?.id_operador || req.user?.id || null,
        tipo_movimiento: 'AJUSTE_MANUAL',
        cantidad: stockInicialSeguro,
        stock_anterior: 0,
        stock_nuevo: stockInicialSeguro,
        referencia: `SUC-${id_sucursal}`,
        observaciones: 'Ajuste rápido en inventario'
      });
    } else {
      const stockPrev = Number(rows[0].stock_actual || 0);
      const stockNew = stockPrev + Number(cantidad_ajuste || 0);
      const queryUpdate = `
                UPDATE inventario_sucursal 
                SET stock_actual = stock_actual + ? 
                WHERE id_articulo = ? AND id_sucursal = ?
            `;
      await pool.execute(queryUpdate, [cantidad_ajuste, id_articulo, id_sucursal]);
      await registrarMovimientoKardex(pool, {
        id_articulo,
        id_sucursal,
        id_operador: req.user?.id_operador || req.user?.id || null,
        tipo_movimiento: 'AJUSTE_MANUAL',
        cantidad: Number(cantidad_ajuste || 0),
        stock_anterior: stockPrev,
        stock_nuevo: stockNew,
        referencia: `SUC-${id_sucursal}`,
        observaciones: 'Ajuste rápido en inventario'
      });
    }

    res.status(200).json({ success: true, message: "Stock actualizado correctamente." });
  } catch (error) {
    console.error("Error al actualizar stock:", error);
    res.status(500).json({ success: false, message: "Error interno al actualizar inventario.", detalle: error.message });
  }
};

// ==========================================
// IMPORTACIÓN MASIVA DESDE CSV / EXCEL
// ==========================================
const importarMasivo = async (req, res) => {
  const { articulos, id_sucursal = 'HL01' } = req.body;
  if (!Array.isArray(articulos) || articulos.length === 0) {
    return res.status(400).json({ success: false, message: 'No se recibieron artículos para importar.' });
  }

  await asegurarColumnaClaveSat();
  const idOperador = (req.user && (req.user.id_operador || req.user.id)) || null;
  const conexion = await pool.getConnection();
  let insertados = 0;
  let actualizados = 0;
  const errores = [];

  try {
    const [provDefaultRows] = await conexion.query('SELECT id_proveedor FROM proveedores WHERE activo = 1 ORDER BY id_proveedor ASC LIMIT 1').catch(() => [[]]);
    const idProvDefault = provDefaultRows?.[0]?.id_proveedor || 1;
    const [marcasDb] = await conexion.query('SELECT id_marca, nombre, prefijo_codigo, id_proveedor FROM marcas WHERE activo = 1').catch(() => [[]]);
    const [provsDb] = await conexion.query('SELECT id_proveedor, nombre FROM proveedores WHERE activo = 1').catch(() => [[]]);

    for (let i = 0; i < articulos.length; i++) {
      const row = articulos[i] || {};
      const nombre = String(row.nombre || '').trim();
      if (!nombre) {
        errores.push(`Fila ${i + 1}: falta el nombre del artículo.`);
        continue;
      }

      const categoriaRaw = String(row.categoria || 'ARMAZON').trim().toUpperCase();
      const categoria = ['ARMAZON', 'MICA', 'LENTE_CONTACTO', 'ACCESORIO', 'SERVICIO'].includes(categoriaRaw)
        ? categoriaRaw
        : 'ARMAZON';

      const marcaNombre = String(row.marca || 'Varias Marcas').trim();
      const marcaMatch = marcasDb.find((m) => String(m.nombre || '').toLowerCase() === marcaNombre.toLowerCase());
      const provNombre = String(row.proveedor || '').trim();
      const provMatch = provsDb.find((p) => String(p.nombre || '').toLowerCase() === provNombre.toLowerCase());
      const idProveedor = provMatch?.id_proveedor || marcaMatch?.id_proveedor || idProvDefault;

      let codigo = String(row.codigo || '').trim().toUpperCase();
      if (!codigo || codigo === 'AUTO') {
        const prefijo = (marcaMatch?.prefijo_codigo || marcaNombre.replace(/[^A-Za-z0-9]/g, '').slice(0, 3) || 'GEN').toUpperCase().padEnd(3, 'X').slice(0, 3);
        const [ult] = await conexion.query(
          `SELECT codigo FROM articulos WHERE codigo LIKE ? ORDER BY codigo DESC LIMIT 1`,
          [`${prefijo}-%`]
        );
        let nextNum = 1;
        if (ult.length > 0) {
          const m = String(ult[0].codigo).match(/-(\d+)$/);
          if (m) nextNum = Number(m[1]) + 1;
        }
        codigo = `${prefijo}-${String(nextNum).padStart(5, '0')}`;
      }

      const costo = Number(row.costo) || 0;
      const precioVenta = Number(row.precio_venta) || 0;
      const stock = Math.max(0, Number(row.stock) || 0);
      const stockMinimo = Math.max(1, Number(row.stock_minimo) || 1);
      const claveSat = String(row.clave_prod_serv || '').trim() || obtenerClaveSatPorCategoria(categoria);

      try {
        await conexion.beginTransaction();
        const [exist] = await conexion.query('SELECT id_articulo FROM articulos WHERE codigo = ? LIMIT 1', [codigo]);
        let idArt;

        if (exist.length > 0) {
          idArt = exist[0].id_articulo;
          await conexion.query(
            `UPDATE articulos SET nombre = ?, categoria = ?, costo = ?, precio_venta = ?, id_proveedor = ?, activo = 1 WHERE id_articulo = ?`,
            [nombre, categoria, costo, precioVenta, idProveedor, idArt]
          );
          actualizados++;
        } else {
          const [ins] = await conexion.query(
            `INSERT INTO articulos (codigo, nombre, categoria, clave_prod_serv, id_proveedor, costo, precio_venta, unidad, creado_por, activo)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'H87', ?, 1)`,
            [codigo, nombre, categoria, claveSat, idProveedor, costo, precioVenta, idOperador]
          );
          idArt = ins.insertId;
          if (categoria !== 'SERVICIO') {
            await conexion.query(
              `INSERT INTO articulo_detalle (id_articulo, marca, color, material, estilo, puente, diagonal, base)
               VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
              [idArt, marcaNombre, row.color || null, row.material || null, row.estilo || null, row.base || null]
            );
          }
          insertados++;
        }

        if (categoria !== 'SERVICIO') {
          await conexion.query(
            `INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE stock_actual = stock_actual + VALUES(stock_actual), stock_minimo = VALUES(stock_minimo)`,
            [idArt, id_sucursal, stock, stockMinimo]
          );
          if (stock > 0) {
            await registrarMovimientoKardex(conexion, {
              id_articulo: idArt,
              id_sucursal,
              id_operador: idOperador,
              tipo_movimiento: 'ALTA_MASIVA',
              cantidad: stock,
              stock_anterior: 0,
              stock_nuevo: stock,
              referencia: codigo,
              observaciones: `Importación masiva (${nombre})`
            });
          }
        }
        await conexion.commit();
      } catch (rowErr) {
        await conexion.rollback();
        errores.push(`Fila ${i + 1} (${nombre}): ${rowErr.message}`);
      }
    }

    res.status(200).json({
      success: true,
      message: `Importación completada: ${insertados} nuevos, ${actualizados} actualizados.`,
      data: { insertados, actualizados, errores }
    });
  } catch (error) {
    console.error('Error en importación masiva:', error);
    res.status(500).json({ success: false, message: 'Error al importar artículos.', detalle: error.message });
  } finally {
    conexion.release();
  }
};

module.exports = {
  crearArticulo,
  obtenerArticulos,
  obtenerSiguienteCodigo,
  actualizarArticulo,
  desactivarArticulo,
  actualizarStock,
  importarMasivo,
};