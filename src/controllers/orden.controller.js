// src/controllers/orden.controller.js
const pool = require('../config/db');
const { resolverSucursalOperativa, resolverOperadorId } = require('../utils/securityHelpers');
const { obtenerDatosSucursal, generarOrdenTresTalonesPDF } = require('../services/impresion');
const { registrarMovimientoKardex } = require('../utils/kardexHelper');
const { programarRecordatorioRecompra } = require('../services/recordatorio.service');
const {
  asegurarTablasConvenios,
  calcularFechaVencimiento,
  calcularAplicacionConvenio
} = require('../utils/convenioHelper');

/**
 * Crea una orden de venta de forma transaccional, registra su detalle de productos
 * y descuenta de manera atómica el stock en `inventario_sucursal` validando disponibilidad.
 *
 * @param {import('express').Request} req - Petición con cliente, sucursal, total y lista de artículos.
 * @param {import('express').Response} res - Respuesta con el folio generado (`ORD-<SUC>-<TS>`).
 * @returns {Promise<void>}
 */
const crearOrden = async (req, res) => {
  const { id_cliente, id_sucursal, total, folio_rx, notas, fecha_entrega_estimada, convenio } = req.body;
  const id_operador = resolverOperadorId(req);
  const sucursalSegura = resolverSucursalOperativa(req, id_sucursal);
  const idConvenioReq = convenio?.id_convenio ?? req.body.id_convenio ?? null;
  const numEmpleadoReq = convenio?.numero_empleado ?? req.body.numero_empleado ?? null;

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

    let convenioActivo = null;
    let calculoConvenio = null;
    let totalFinalOrden = totalNum;
    let estatusInicialOrden = 'PENDIENTE';

    if (idConvenioReq) {
      await asegurarTablasConvenios(connection);
      const [convRows] = await connection.query(
        `SELECT * FROM convenios
         WHERE id_convenio = ?
           AND estatus = 'ACTIVO'
           AND CURDATE() BETWEEN fecha_inicio AND fecha_fin
         LIMIT 1`,
        [idConvenioReq]
      );

      if (!convRows || convRows.length === 0) {
        await connection.rollback();
        return res.status(400).json({
          exito: false,
          mensaje: 'El convenio seleccionado no existe, está pausado/terminado o fuera de vigencia.'
        });
      }

      convenioActivo = convRows[0];
      const numEmpLimpio = numEmpleadoReq ? String(numEmpleadoReq).trim() : '';
      if (Number(convenioActivo.requiere_num_empleado) === 1 && !numEmpLimpio) {
        await connection.rollback();
        return res.status(400).json({
          exito: false,
          mensaje: `El convenio "${convenioActivo.nombre_empresa}" requiere número de empleado o folio de vale.`
        });
      }

      if (safeIdCliente && Number(convenioActivo.limite_usos_cliente) > 0) {
        const [[conteo]] = await connection.query(
          `SELECT COUNT(*) AS total
           FROM orden_convenios oc
           JOIN orden o ON oc.folio_orden = o.folio_orden
           WHERE oc.id_convenio = ?
             AND oc.id_cliente = ?
             AND o.estatus != 'CANCELADA'
             AND DATE(o.fecha_emision) BETWEEN ? AND ?`,
          [convenioActivo.id_convenio, safeIdCliente, convenioActivo.fecha_inicio, convenioActivo.fecha_fin]
        );
        if (Number(conteo?.total || 0) >= Number(convenioActivo.limite_usos_cliente)) {
          await connection.rollback();
          return res.status(400).json({
            exito: false,
            mensaje: `Este paciente ya alcanzó el límite de ${convenioActivo.limite_usos_cliente} uso(s) para el convenio "${convenioActivo.nombre_empresa}".`
          });
        }
      }

      const [reglas] = await connection.query(
        'SELECT * FROM convenio_reglas WHERE id_convenio = ?',
        [convenioActivo.id_convenio]
      ).catch(() => [[]]);

      // Enriquecer ítems con categoría/precio de catálogo si no vienen completos
      const itemsParaConvenio = [];
      for (const rawItem of listaArticulos) {
        const idArt = rawItem.id_articulo || rawItem.id || rawItem.codigo;
        const cantidad = Number(rawItem.cantidad ?? rawItem.qty ?? rawItem.cant ?? 1);
        const precioEnviado = Number(rawItem.precio_original ?? rawItem.precio_unitario ?? rawItem.precio ?? rawItem.precio_venta ?? rawItem.costo ?? 0);
        const [[catRow]] = await connection.query(
          'SELECT categoria, precio_venta FROM articulos WHERE id_articulo = ? LIMIT 1',
          [idArt]
        ).catch(() => [[null]]);

        itemsParaConvenio.push({
          id_articulo: idArt,
          categoria: rawItem.categoria || catRow?.categoria || null,
          cantidad,
          precio_base: precioEnviado > 0 ? precioEnviado : Number(catRow?.precio_venta || 0)
        });
      }

      calculoConvenio = calcularAplicacionConvenio(convenioActivo, reglas || [], itemsParaConvenio);
      totalFinalOrden = calculoConvenio.monto_copago_paciente;
      if (totalFinalOrden <= 0) {
        estatusInicialOrden = 'PAGADO';
      }
    }

    const folio_orden = `ORD-${sucursalSegura}-${Date.now()}`;

    try {
      await connection.query(
        `INSERT INTO orden (folio_orden, id_sucursal, fecha_emision, id_cliente, id_operador, total, estatus, folio_rx, notas, fecha_entrega_estimada) 
         VALUES (?, ?, NOW(), ?, ?, ?, ?, ?, ?, ?)`,
        [
          folio_orden,
          sucursalSegura,
          safeIdCliente,
          id_operador,
          totalFinalOrden,
          estatusInicialOrden,
          folio_rx ? String(folio_rx).trim() : null,
          notas ? String(notas).trim() : null,
          fecha_entrega_estimada ? String(fecha_entrega_estimada).trim() : null
        ]
      );
    } catch (insertErr) {
      // Respaldo compatible si la tabla aún no ha ejecutado la migración de columnas opcionales
      await connection.query(
        `INSERT INTO orden (folio_orden, id_sucursal, fecha_emision, id_cliente, id_operador, total, estatus) 
         VALUES (?, ?, NOW(), ?, ?, ?, ?)`,
        [folio_orden, sucursalSegura, safeIdCliente, id_operador, totalFinalOrden, estatusInicialOrden]
      );
    }

    if (convenioActivo && calculoConvenio) {
      const esCreditoEmpresa = convenioActivo.modalidad_financiera === 'CREDITO_EMPRESA' && calculoConvenio.monto_credito_empresa > 0;
      const estatusCobroEmpresa = esCreditoEmpresa ? 'PENDIENTE' : 'NO_APLICA';
      const fechaVencimiento = esCreditoEmpresa ? calcularFechaVencimiento(new Date(), convenioActivo.dias_credito) : null;

      await connection.query(
        `INSERT INTO orden_convenios (
          folio_orden, id_convenio, id_cliente, numero_empleado,
          subtotal_lista, monto_beneficio, monto_copago_paciente, monto_credito_empresa,
          modalidad_financiera, estatus_cobro_empresa, fecha_vencimiento_empresa
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          folio_orden,
          convenioActivo.id_convenio,
          safeIdCliente,
          numEmpleadoReq ? String(numEmpleadoReq).trim() : null,
          calculoConvenio.subtotal_lista,
          calculoConvenio.monto_beneficio,
          calculoConvenio.monto_copago_paciente,
          calculoConvenio.monto_credito_empresa,
          convenioActivo.modalidad_financiera,
          estatusCobroEmpresa,
          fechaVencimiento
        ]
      );
    }

    for (let idx = 0; idx < listaArticulos.length; idx++) {
      const item = listaArticulos[idx];
      const idArticulo = item.id_articulo || item.id || item.codigo;
      const cantidad = item.cantidad || item.qty || item.cant || 1;
      const itemCalc = calculoConvenio?.items_calculados?.[idx];
      const precio = itemCalc
        ? itemCalc.precio_unitario_paciente
        : (item.precio_unitario || item.precio || item.precio_venta || item.costo || 0);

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
        const idArticuloSeguro = String(idArticulo).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
        const sucursalLog = String(sucursalSegura).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
        await connection.rollback();
        return res.status(400).json({
          exito: false,
          mensaje: `Stock insuficiente para el artículo ${idArticuloSeguro} en la sucursal ${sucursalLog}.`
        });
      }

      const [[artInfo]] = await connection.query(
        `SELECT a.nombre, a.categoria, COALESCE(i.stock_actual, 0) AS stock_actual
         FROM articulos a
         LEFT JOIN inventario_sucursal i ON i.id_articulo = a.id_articulo AND i.id_sucursal = ?
         WHERE a.id_articulo = ? LIMIT 1`,
        [sucursalSegura, idArticulo]
      ).catch(() => [[null]]);

      const stockDespues = Number(artInfo?.stock_actual ?? 0);
      const tipoMovKardex = convenioActivo
        ? (convenioActivo.modalidad_financiera === 'ABSORBIDO_OPTICA' && totalFinalOrden <= 0
          ? 'CORTESIA_CONVENIO'
          : 'VENTA_CONVENIO')
        : 'VENTA';
      const obsKardex = convenioActivo
        ? `Convenio ${convenioActivo.nombre_empresa} (${artInfo?.nombre || idArticulo})`
        : `Venta en mostrador (${artInfo?.nombre || idArticulo})`;

      await registrarMovimientoKardex(connection, {
        id_articulo: idArticulo,
        id_sucursal: sucursalSegura,
        id_operador,
        tipo_movimiento: tipoMovKardex,
        cantidad: -Number(cantidad),
        stock_anterior: stockDespues + Number(cantidad),
        stock_nuevo: stockDespues,
        referencia: folio_orden,
        observaciones: obsKardex
      });

      const catUpper = String(artInfo?.categoria || '').toUpperCase();
      if (safeIdCliente && (catUpper === 'LENTE_CONTACTO' || catUpper === 'LC' || String(artInfo?.nombre || '').toLowerCase().includes('lente de contacto'))) {
        await programarRecordatorioRecompra(connection, {
          folio_orden,
          id_cliente: safeIdCliente,
          id_articulo: idArticulo,
          descripcion_producto: artInfo?.nombre || 'Lentes de Contacto',
          dias_ciclo: 30 * Math.max(1, Number(cantidad) || 1)
        });
      }
    }

    await connection.commit();
    res.status(201).json({
      exito: true,
      mensaje: 'Orden creada con éxito',
      folio: folio_orden,
      estatus: estatusInicialOrden,
      total: totalFinalOrden,
      convenio_aplicado: convenioActivo && calculoConvenio ? {
        id_convenio: convenioActivo.id_convenio,
        nombre_empresa: convenioActivo.nombre_empresa,
        modalidad_financiera: convenioActivo.modalidad_financiera,
        subtotal_lista: calculoConvenio.subtotal_lista,
        monto_beneficio: calculoConvenio.monto_beneficio,
        monto_copago_paciente: calculoConvenio.monto_copago_paciente,
        monto_credito_empresa: calculoConvenio.monto_credito_empresa
      } : null
    });
  } catch (error) {
    await connection.rollback();
    console.error('[Orden] Error en base de datos al crear orden:', error.code || error.name || 'DB_ERROR');
    res.status(500).json({ exito: false, mensaje: 'Error interno en la base de datos.' });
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
    await connection.query(
      `UPDATE orden_convenios SET estatus_cobro_empresa = 'CANCELADO' WHERE folio_orden = ?`,
      [folio]
    ).catch(() => {});

    const [detalles] = await connection.query('SELECT id_articulo, cantidad FROM detalle_venta WHERE folio_orden = ?', [folio]);
    const sucCancel = id_sucursal || 'HL01';
    for (let item of detalles) {
      await connection.query(
        'UPDATE inventario_sucursal SET stock_actual = stock_actual + ? WHERE id_articulo = ? AND id_sucursal = ?',
        [item.cantidad, item.id_articulo, sucCancel]
      );
      await registrarMovimientoKardex(connection, {
        id_articulo: item.id_articulo,
        id_sucursal: sucCancel,
        id_operador: usuarioId,
        tipo_movimiento: 'DEVOLUCION',
        cantidad: Number(item.cantidad),
        stock_anterior: 0,
        stock_nuevo: 0,
        referencia: folio,
        observaciones: 'Devolución por cancelación de orden'
      });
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
    // 1. Obtener los datos principales de la orden (incluyendo columnas opcionales si existen)
    let ordenes;
    try {
      [ordenes] = await pool.query(
        `SELECT o.folio_orden, o.id_sucursal, o.fecha_emision, o.total, o.id_operador, o.id_cliente,
                o.folio_rx, o.notas, o.fecha_entrega_estimada,
                COALESCE(c.nombre_completo, 'Cliente General') AS cliente_nombre,
                COALESCE(c.telefono, c.celular) AS cliente_telefono
         FROM orden o
         LEFT JOIN clientes c ON o.id_cliente = c.id_cliente
         WHERE TRIM(o.folio_orden) = ?`,
        [folioReal]
      );
    } catch {
      [ordenes] = await pool.query(
        `SELECT o.folio_orden, o.id_sucursal, o.fecha_emision, o.total, o.id_operador, o.id_cliente,
                COALESCE(c.nombre_completo, 'Cliente General') AS cliente_nombre,
                COALESCE(c.telefono, c.celular) AS cliente_telefono
         FROM orden o
         LEFT JOIN clientes c ON o.id_cliente = c.id_cliente
         WHERE TRIM(o.folio_orden) = ?`,
        [folioReal]
      );
    }

    if (ordenes.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'Orden no encontrada.' });
    }

    const orden = ordenes[0];

    // 2. Determinar quién atendió
    let nombreAtendio = req.query.operador ? decodeURIComponent(req.query.operador).trim() : '';

    if (!nombreAtendio || nombreAtendio.toLowerCase() === 'mostrador' || nombreAtendio === 'undefined') {
      if (orden.id_operador) {
        try {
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

    if (!nombreAtendio) {
      nombreAtendio = req.user?.nombre_completo || req.user?.nombre || 'Mostrador';
    }

    // 3. Obtener los productos de la orden (se mostrarán sin precios unitarios en los 3 talones)
    const [articulos] = await pool.query(
      `SELECT dv.cantidad, dv.precio_unitario, (dv.cantidad * dv.precio_unitario) AS subtotal,
              COALESCE(a.nombre, 'Artículo de Óptica') AS producto_nombre
       FROM detalle_venta dv
       LEFT JOIN articulos a ON dv.id_articulo = a.id_articulo
       WHERE TRIM(dv.folio_orden) = ?`,
      [folioReal]
    );

    // 4. Consultar anticipos/pagos registrados en caja para esta orden (opcional)
    let anticipo = 0;
    try {
      const [pagosRows] = await pool.query(
        `SELECT IFNULL(SUM(monto), 0) AS pagado
         FROM movimientos_caja
         WHERE TRIM(folio_orden) = ? AND UPPER(tipo_movimiento) = 'INGRESO'`,
        [folioReal]
      );
      anticipo = Number(pagosRows?.[0]?.pagado || 0);
    } catch {
      anticipo = 0;
    }

    // 5. Consultar examen de la vista (graduación) si existe vinculado a la orden o al paciente
    let graduacion = null;
    const incluirExamen = req.query.sin_rx !== 'true';
    if (incluirExamen) {
      const folioRxObjetivo = req.query.folio_rx ? String(req.query.folio_rx).trim() : orden.folio_rx;
      const consultarGradPorFolio = async (folioTarget) => {
        try {
          const [rows] = await pool.query(
            `SELECT od_esfera, od_cilindro, od_eje, od_adicion, od_prisma,
                    oi_esfera, oi_cilindro, oi_eje, oi_adicion, oi_prisma,
                    distancia_pupilar, observaciones
             FROM graduacion_orden WHERE TRIM(folio_orden) = ? LIMIT 1`,
            [folioTarget]
          );
          return rows?.[0] || null;
        } catch {
          const [rows] = await pool.query(
            `SELECT od_esfera, od_cilindro, od_eje, od_adicion,
                    oi_esfera, oi_cilindro, oi_eje, oi_adicion,
                    distancia_pupilar, observaciones
             FROM graduacion_orden WHERE TRIM(folio_orden) = ? LIMIT 1`,
            [folioTarget]
          );
          return rows?.[0] || null;
        }
      };

      if (folioRxObjetivo) {
        graduacion = await consultarGradPorFolio(folioRxObjetivo).catch(() => null);
      } else if (orden.id_cliente) {
        try {
          const [ultRx] = await pool.query(
            `SELECT o.folio_orden
             FROM orden o
             JOIN graduacion_orden g ON o.folio_orden = g.folio_orden
             WHERE o.id_cliente = ?
             ORDER BY o.fecha_emision DESC
             LIMIT 1`,
            [orden.id_cliente]
          );
          if (ultRx && ultRx.length > 0) {
            graduacion = await consultarGradPorFolio(ultRx[0].folio_orden).catch(() => null);
          }
        } catch {
          graduacion = null;
        }
      }
    }

    const sucursal = await obtenerDatosSucursal(pool, orden.id_sucursal || req.user?.id_sucursal);
    const notasFinales =
      (req.query.notas ? decodeURIComponent(req.query.notas).trim() : '') ||
      orden.notas ||
      graduacion?.observaciones ||
      '';
    const entregaFinal =
      (req.query.entrega ? decodeURIComponent(req.query.entrega).trim() : '') ||
      orden.fecha_entrega_estimada ||
      '';

    const folioArchivo = String(orden.folio_orden || 'orden').replace(/[^a-zA-Z0-9._-]/g, '_');
    let convenioInfo = null;
    try {
      const [convRows] = await pool.query(
        `SELECT oc.numero_empleado, oc.subtotal_lista, oc.monto_beneficio, oc.monto_copago_paciente,
                oc.monto_credito_empresa, oc.modalidad_financiera, c.nombre_empresa
         FROM orden_convenios oc
         JOIN convenios c ON oc.id_convenio = c.id_convenio
         WHERE TRIM(oc.folio_orden) = ?
         LIMIT 1`,
        [folioReal]
      );
      if (convRows && convRows.length > 0) {
        convenioInfo = convRows[0];
      }
    } catch {
      convenioInfo = null;
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=Orden_${folioArchivo}.pdf`);

    generarOrdenTresTalonesPDF(res, {
      tipo: 'ORDEN',
      folio: orden.folio_orden,
      fechaEmision: orden.fecha_emision,
      pacienteNombre: orden.cliente_nombre,
      pacienteTelefono: orden.cliente_telefono,
      operadorNombre: nombreAtendio,
      sucursal,
      graduacion,
      items: articulos,
      notas: notasFinales,
      fechaEntregaEstimada: entregaFinal,
      total: orden.total,
      anticipo,
      convenioInfo
    });
  } catch (error) {
    console.error("Error al generar el PDF de Orden (3 talones):", error);
    res.status(500).json({ exito: false, mensaje: "Error al generar la Orden de Trabajo PDF" });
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