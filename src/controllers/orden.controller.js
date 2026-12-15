// src/controllers/orden.controller.js
const pool = require('../config/db');
const PDFDocument = require('pdfkit');
const { resolverSucursalOperativa, resolverOperadorId } = require('../utils/securityHelpers');

/**
 * Crea una orden de venta de forma transaccional, registra su detalle de productos
 * y descuenta de manera atómica el stock en `inventario_sucursal` validando disponibilidad.
 *
 * @param {import('express').Request} req - Petición con cliente, sucursal, total y lista de artículos.
 * @param {import('express').Response} res - Respuesta con el folio generado (`ORD-<SUC>-<TS>`).
 * @returns {Promise<void>}
 */
const crearOrden = async (req, res) => {
  const { id_cliente, id_sucursal, total } = req.body;
  const id_operador = resolverOperadorId(req);
  const sucursalSegura = resolverSucursalOperativa(req, id_sucursal);

  let listaArticulos = null;
  for (const key in req.body) {
    if (Array.isArray(req.body[key])) {
      listaArticulos = req.body[key];
      break;
    }
  }

  if (!listaArticulos || !Array.isArray(listaArticulos) || listaArticulos.length === 0) {
    return res.status(400).json({
      exito: false,
      mensaje: 'El backend no recibió una lista de productos válida.'
    });
  }

  const totalNum = parseFloat(total || 0);
  if (!Number.isFinite(totalNum) || totalNum < 0) {
    return res.status(400).json({ exito: false, mensaje: 'El total de la orden no puede ser negativo.' });
  }

  for (const item of listaArticulos) {
    const cantidad = Number(item.cantidad ?? item.qty ?? item.cant ?? 1);
    const precio = Number(item.precio_unitario ?? item.precio ?? item.precio_venta ?? item.costo ?? 0);
    if (!Number.isFinite(cantidad) || cantidad <= 0 || !Number.isFinite(precio) || precio < 0) {
      return res.status(400).json({
        exito: false,
        mensaje: 'Cada artículo debe tener cantidad mayor a 0 y precio unitario mayor o igual a 0.'
      });
    }
  }

  const safeIdCliente = id_cliente || null;
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const folio_orden = `ORD-${sucursalSegura}-${Date.now()}`;

    await connection.query(
      `INSERT INTO orden (folio_orden, id_sucursal, fecha_emision, id_cliente, id_operador, total, estatus) 
       VALUES (?, ?, NOW(), ?, ?, ?, 'PENDIENTE')`,
      [folio_orden, sucursalSegura, safeIdCliente, id_operador, totalNum]
    );

    for (let item of listaArticulos) {
      const idArticulo = item.id_articulo || item.id || item.codigo;
      const cantidad = item.cantidad || item.qty || item.cant || 1;
      const precio = item.precio_unitario || item.precio || item.precio_venta || item.costo || 0;

      await connection.query(
        `INSERT INTO detalle_venta (folio_orden, id_articulo, cantidad, precio_unitario) 
         VALUES (?, ?, ?, ?)`,
        [folio_orden, idArticulo, cantidad, precio]
      );

      const [resStock] = await connection.query(
        `UPDATE inventario_sucursal 
         SET stock_actual = stock_actual - ? 
         WHERE id_articulo = ? AND id_sucursal = ? AND stock_actual >= ?`,
        [cantidad, idArticulo, sucursalSegura, cantidad]
      );

      if (resStock.affectedRows === 0) {
        const errStock = new Error(`Stock insuficiente para el artículo ${idArticulo} en la sucursal ${sucursalSegura}.`);
        errStock.statusCode = 400;
        throw errStock;
      }
    }

    await connection.commit();
    res.status(201).json({ exito: true, mensaje: 'Orden creada con éxito', folio: folio_orden });
  } catch (error) {
    await connection.rollback();
    console.error('[Orden] Error en base de datos al crear orden:', error);
    const status = error.statusCode || 500;
    res.status(status).json({ exito: false, mensaje: status === 400 ? error.message : 'Error interno en la base de datos.' });
  } finally {
    connection.release();
  }
};

// Obtener Órdenes (General y por Folio Individual)
const obtenerOrdenes = async (req, res) => {
  const { id } = req.params;
  const { fecha_inicio, fecha_fin, estatus, id_cliente } = req.query;

  if (id) {
    try {
      const queryOrden = `
        SELECT o.folio_orden AS folio, o.fecha_emision, o.total, o.estatus, 
               c.nombre_completo AS paciente_nombre, c.telefono, c.celular, c.email 
        FROM orden o 
        LEFT JOIN clientes c ON o.id_cliente = c.id_cliente
        WHERE o.folio_orden = ? AND o.folio_orden NOT LIKE 'RX-%'`;

      const [ordenRows] = await pool.query(queryOrden, [id]);

      if (ordenRows.length === 0) {
        return res.status(404).json({ exito: false, mensaje: 'Orden no encontrada.' });
      }

      const queryDetalles = `
        SELECT dv.id_articulo, dv.cantidad, dv.precio_unitario
        FROM detalle_venta dv
        WHERE dv.folio_orden = ?`;
      const [detalles] = await pool.query(queryDetalles, [id]);

      const ordenCompleta = { ...ordenRows[0], articulos: detalles };

      return res.status(200).json({ exito: true, datos: ordenCompleta });
    } catch (error) {
      console.error('Error al obtener orden por folio:', error);
      return res.status(500).json({ exito: false, mensaje: 'Error al obtener la orden.' });
    }
  }

  let query = `SELECT o.folio_orden AS folio, o.fecha_emision, o.total, o.estatus, 
                      c.nombre_completo AS paciente_nombre, c.telefono, c.celular, c.email 
               FROM orden o LEFT JOIN clientes c ON o.id_cliente = c.id_cliente WHERE o.folio_orden NOT LIKE 'RX-%'`;

  const params = [];
  if (fecha_inicio && fecha_fin) {
    query += ` AND DATE(o.fecha_emision) BETWEEN ? AND ?`;
    params.push(fecha_inicio, fecha_fin);
  }
  if (estatus) {
    query += ` AND o.estatus = ?`;
    params.push(estatus);
  }
  if (id_cliente) {
    query += ` AND o.id_cliente = ?`;
    params.push(id_cliente);
  }

  try {
    const [ordenes] = await pool.query(query, params);
    res.status(200).json({ exito: true, datos: ordenes });
  } catch (error) {
    console.error('Error al obtener órdenes:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al obtener las órdenes.' });
  }
};

// Modificar Orden
const modificarOrden = async (req, res) => {
  const folio = req.params.id;
  const { estatus } = req.body;

  try {
    await pool.query(
      `UPDATE orden SET estatus = ? WHERE folio_orden = ?`,
      [estatus, folio]
    );
    res.status(200).json({ exito: true, mensaje: 'Orden actualizada correctamente.' });
  } catch (error) {
    console.error('Error al modificar orden:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al actualizar la orden.' });
  }
};

/**
 * Registra un abono o liquidación contra una orden existente dentro de una transacción
 * con bloqueo pesimista (`FOR UPDATE`), actualizando su estatus a `ANTICIPO` o `PAGADO`.
 *
 * @param {import('express').Request} req - Petición con folio en `params.id` y monto/método en `body`.
 * @param {import('express').Response} res - Respuesta de confirmación del pago.
 * @returns {Promise<void>}
 */
const registrarPago = async (req, res) => {
  const folio = req.params.id;
  const { monto, metodo_pago, id_sucursal } = req.body;
  const usuarioId = resolverOperadorId(req);
  const sucursalSegura = resolverSucursalOperativa(req, id_sucursal);
  const montoNum = parseFloat(monto);

  if (!Number.isFinite(montoNum) || montoNum <= 0) {
    return res.status(400).json({ exito: false, mensaje: 'El monto del pago debe ser mayor a 0.' });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [orden] = await connection.query(
      `SELECT total, estatus FROM orden WHERE folio_orden = ? FOR UPDATE`,
      [folio]
    );

    if (orden.length === 0) {
      await connection.rollback();
      return res.status(404).json({ exito: false, mensaje: 'La orden no existe.' });
    }
    if (orden[0].estatus === 'CANCELADA') {
      await connection.rollback();
      return res.status(400).json({ exito: false, mensaje: 'No se puede registrar un pago en una orden cancelada.' });
    }
    if (orden[0].estatus === 'PAGADO') {
      await connection.rollback();
      return res.status(400).json({ exito: false, mensaje: 'Esta orden ya se encuentra pagada en su totalidad.' });
    }

    await connection.query(
      `INSERT INTO movimientos_caja (id_sucursal, id_operador, folio_orden, tipo_movimiento, metodo_pago, monto, fecha_hora, concepto) 
       VALUES (?, ?, ?, 'INGRESO', ?, ?, NOW(), 'Abono a Orden')`,
      [sucursalSegura, usuarioId, folio, metodo_pago, montoNum]
    );

    const [pagos] = await connection.query(
      `SELECT COALESCE(SUM(monto), 0) as totalPagado FROM movimientos_caja WHERE folio_orden = ? AND tipo_movimiento = 'INGRESO'`,
      [folio]
    );

    if (Number(pagos[0].totalPagado) >= Number(orden[0].total)) {
      await connection.query(`UPDATE orden SET estatus = 'PAGADO' WHERE folio_orden = ?`, [folio]);
    } else {
      await connection.query(`UPDATE orden SET estatus = 'ANTICIPO' WHERE folio_orden = ?`, [folio]);
    }

    await connection.commit();
    res.status(200).json({ exito: true, mensaje: 'Pago registrado correctamente.' });
  } catch (error) {
    await connection.rollback();
    console.error('Error al registrar pago:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al procesar el pago.' });
  } finally {
    connection.release();
  }
};

/**
 * Cancela una orden de manera atómica: marca estatus `CANCELADA`, reintegra el stock
 * de cada artículo en `inventario_sucursal` y registra el egreso de devolución en caja
 * si existían pagos previos.
 *
 * @param {import('express').Request} req - Petición con folio en `params.id`.
 * @param {import('express').Response} res - Respuesta de confirmación.
 * @returns {Promise<void>}
 */
const cancelarOrden = async (req, res) => {
  const folio = req.params.id;
  const usuarioId = req.user?.id_operador || req.usuario?.id || req.user?.id || 1;
  const { id_sucursal } = req.body;
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [ordenRows] = await connection.query('SELECT estatus FROM orden WHERE folio_orden = ? FOR UPDATE', [folio]);
    if (ordenRows.length === 0) throw new Error('La orden no existe.');
    if (ordenRows[0].estatus === 'CANCELADA') throw new Error('Esta orden ya fue cancelada previamente.');

    await connection.query('UPDATE orden SET estatus = "CANCELADA" WHERE folio_orden = ?', [folio]);

    const [detalles] = await connection.query('SELECT id_articulo, cantidad FROM detalle_venta WHERE folio_orden = ?', [folio]);
    for (let item of detalles) {
      await connection.query(
        'UPDATE inventario_sucursal SET stock_actual = stock_actual + ? WHERE id_articulo = ? AND id_sucursal = ?',
        [item.cantidad, item.id_articulo, id_sucursal || 'HL01']
      );
    }

    const [pagosRows] = await connection.query(
      'SELECT IFNULL(SUM(monto), 0) as totalPagado FROM movimientos_caja WHERE folio_orden = ? AND tipo_movimiento = "INGRESO"',
      [folio]
    );
    const totalDevolver = pagosRows[0].totalPagado;

    if (totalDevolver > 0) {
      await connection.query(
        `INSERT INTO movimientos_caja (id_sucursal, id_operador, folio_orden, tipo_movimiento, metodo_pago, monto, fecha_hora, concepto) 
         VALUES (?, ?, ?, 'SALIDA', 'EFECTIVO', ?, NOW(), 'Devolución por Cancelación')`,
        [id_sucursal || 'HL01', usuarioId, folio, totalDevolver]
      );
    }

    await connection.commit();
    res.status(200).json({ exito: true, mensaje: 'Orden cancelada, inventario restaurado y dinero devuelto en caja.' });
  } catch (error) {
    await connection.rollback();
    console.error('Error en cancelación:', error.message);
    res.status(500).json({ exito: false, mensaje: error.message });
  } finally {
    connection.release();
  }
};

// Obtener Cuentas por Cobrar
const obtenerCuentasPorCobrar = async (req, res) => {
  try {
    const query = `
      SELECT o.folio_orden AS orden_id, o.fecha_emision AS fecha, o.estatus, o.total, c.nombre_completo AS paciente_nombre,
             IFNULL(SUM(m.monto), 0) AS total_pagado,
             (o.total - IFNULL(SUM(m.monto), 0)) AS saldo_pendiente
      FROM orden o
      JOIN clientes c ON o.id_cliente = c.id_cliente
      LEFT JOIN movimientos_caja m ON o.folio_orden = m.folio_orden AND m.tipo_movimiento = 'INGRESO'
      WHERE o.estatus IN ('PENDIENTE', 'ANTICIPO', 'Pendiente', 'Con Anticipo')
      GROUP BY o.folio_orden
      HAVING saldo_pendiente > 0
      ORDER BY o.fecha_emision ASC
    `;

    const [cuentas] = await pool.query(query);
    res.status(200).json({ exito: true, datos: cuentas });
  } catch (error) {
    console.error('Error al obtener cuentas por cobrar:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al obtener las cuentas por cobrar.' });
  }
};

/**
 * @function generarPDFNotaVenta
 * @description Genera el PDF estilizado de la Nota de Venta / Orden de Trabajo
 */
const generarPDFNotaVenta = async (req, res) => {
  const paramFolio = req.params.folio || req.params.id;
  const folioReal = paramFolio ? String(paramFolio).trim() : '';

  try {
    // 1. Obtener los datos principales de la orden
    const [ordenes] = await pool.query(
      `SELECT o.folio_orden, o.fecha_emision, o.total, o.id_operador,
              COALESCE(c.nombre_completo, 'Cliente General') AS cliente_nombre
       FROM orden o
       LEFT JOIN clientes c ON o.id_cliente = c.id_cliente
       WHERE TRIM(o.folio_orden) = ?`,
      [folioReal]
    );

    if (ordenes.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'Orden no encontrada.' });
    }

    const orden = ordenes[0];

    // 2. Determinar quién atendió (Consulta directa a la tabla 'operadores')
    let nombreAtendio = req.query.operador ? decodeURIComponent(req.query.operador).trim() : '';

    if (!nombreAtendio || nombreAtendio.toLowerCase() === 'mostrador' || nombreAtendio === 'undefined') {
      if (orden.id_operador) {
        try {
          // Consulta exacta a la tabla operadores usando id_operador / id

          const [operadores] = await pool.query(
            `SELECT nombre_completo FROM operadores WHERE id_operador = ?`,
            [orden.id_operador]
          );

          if (operadores.length > 0 && operadores[0].nombre_completo) {
            nombreAtendio = operadores[0].nombre_completo;
          }
        } catch (dbErr) {
          console.warn('[Orden] No se pudo consultar el nombre del operador en BD:', dbErr.message);
        }
      }
    }

    // Valor por defecto si no se encuentra registrado el id
    if (!nombreAtendio) {
      nombreAtendio = 'Mostrador';
    }

    // 3. Obtener los productos de la orden
    const [articulos] = await pool.query(
      `SELECT dv.cantidad, dv.precio_unitario, (dv.cantidad * dv.precio_unitario) AS subtotal,
              COALESCE(a.nombre, 'Artículo de Óptica') AS producto_nombre
       FROM detalle_venta dv
       LEFT JOIN articulos a ON dv.id_articulo = a.id_articulo
       WHERE TRIM(dv.folio_orden) = ?`,
      [folioReal]
    );

    // 4. Configurar el PDF (Tamaño ticket)
    const doc = new PDFDocument({ margin: 15, size: [280, 470] });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=Nota_Venta_${folioReal}.pdf`);

    doc.pipe(res);

    // Encabezado principal
    doc.fontSize(16).font("Helvetica-Bold").text("ÓPTICA HL", { align: "center" });
    doc.moveDown(0.2);
    doc.fontSize(9).font("Helvetica").text("Nota de Venta / Orden de Trabajo", { align: "center" });

    // Folio y Fecha
    doc.moveDown(0.2);
    doc.fontSize(9).font("Helvetica-Bold").text(`Folio: ${orden.folio_orden}`, { align: "center" });

    const fechaObj = new Date(orden.fecha_emision);
    const fechaFormateada = `${fechaObj.getDate()}/${fechaObj.getMonth() + 1}/${fechaObj.getFullYear()}`;
    doc.fontSize(8).font("Helvetica").text(`Fecha: ${fechaFormateada}`, { align: "center" });

    doc.moveDown(0.8);

    // Datos del Cliente y Operador
    doc.fontSize(8.5).font("Helvetica").text(`Cliente: ${orden.cliente_nombre}`);
    doc.moveDown(0.2);
    doc.fontSize(8.5).font("Helvetica").text(`Atendió: ${nombreAtendio}`);
    doc.moveDown(0.6);

    // --- TABLA ESTILIZADA ---
    const startX = 15;
    const tableWidth = 250;
    const headerHeight = 18;
    const rowHeight = 20;
    let currentY = doc.y;

    // 1. Cabecera Verde
    doc.rect(startX, currentY, tableWidth, headerHeight).fill("#008020");

    doc.fillColor("#FFFFFF").fontSize(8.5).font("Helvetica-Bold");
    doc.text("Producto", startX + 8, currentY + 4, { width: 130 });
    doc.text("Cant.", startX + 140, currentY + 4, { width: 40, align: "center" });
    doc.text("Total", startX + 185, currentY + 4, { width: 55, align: "right" });

    currentY += headerHeight;

    // 2. Filas de Productos
    let totalCalculado = 0;

    articulos.forEach((item, index) => {
      const cant = item.cantidad || 1;
      const prod = item.producto_nombre;
      const subtotal = parseFloat(item.subtotal || 0);
      totalCalculado += subtotal;

      const rowBgColor = index % 2 === 0 ? "#F8F8F8" : "#FFFFFF";
      doc.rect(startX, currentY, tableWidth, rowHeight).fill(rowBgColor);

      doc.fillColor("#444444").fontSize(8).font("Helvetica");
      doc.text(prod, startX + 8, currentY + 5, { width: 130, height: 12, ellipsis: true });
      doc.text(cant.toString(), startX + 140, currentY + 5, { width: 40, align: "center" });
      doc.text(`$${subtotal.toFixed(2)}`, startX + 185, currentY + 5, { width: 55, align: "right" });

      currentY += rowHeight;
    });

    // 3. Sección Total
    doc.fillColor("#000000");
    currentY += 10;
    doc.fontSize(11).font("Helvetica-Bold");
    const totalMostrar = parseFloat(orden.total || totalCalculado).toFixed(2);
    doc.text(`TOTAL: $${totalMostrar}`, startX, currentY, { width: tableWidth, align: "right" });

    // Mensaje Final
    currentY += 25;
    doc.fontSize(8.5).font("Helvetica").text("¡Gracias por su preferencia!", startX, currentY, { width: tableWidth, align: "center" });

    doc.end();
  } catch (error) {
    console.error("Error al generar el PDF de Nota de Venta:", error);
    res.status(500).json({ exito: false, mensaje: "Error al generar la Nota de Venta PDF" });
  }
};

module.exports = {
  crearOrden,
  obtenerOrdenes,
  modificarOrden,
  registrarPago,
  cancelarOrden,
  obtenerCuentasPorCobrar,
  generarPDFNotaVenta
};