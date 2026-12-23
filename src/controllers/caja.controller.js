const pool = require('../config/db');
const correoService = require('../services/correo.service');
const {
  obtenerDatosSucursal,
  generarTicketOrdenTermico,
  generarTicketVentaExpresTermico,
  generarCorteCajaCartaPDF
} = require('../services/impresion');
const { resolverSucursalOperativa, resolverOperadorId } = require('../utils/securityHelpers');

/**
 * @function enviarReciboPago
 * @description Envía el ticket de compra con formato estilo recibo impreso al correo del cliente.
 */
const enviarReciboPago = async (
  emailDestino,
  nombreCliente,
  folioOrden,
  montoPagado,
  saldoRestante
) => {
  if (!emailDestino) {
    return;
  }

  try {
    const [ordenes] = await pool.query(
      `SELECT total, estatus FROM orden WHERE TRIM(folio_orden) = ?`,
      [folioOrden]
    );
    const orden = ordenes[0] || { total: 0, estatus: 'PENDIENTE' };

    let articulos = [];
    try {
      const [filas] = await pool.query(
        `SELECT dv.cantidad, dv.precio_unitario, (dv.cantidad * dv.precio_unitario) AS subtotal, a.nombre AS producto_nombre
         FROM detalle_venta dv
         LEFT JOIN articulos a ON dv.id_articulo = a.id_articulo
         WHERE TRIM(dv.folio_orden) = ?`,
        [folioOrden]
      );
      articulos = filas;
    } catch (e) {
      console.warn("Error consultando articulos para correo:", e.message);
    }

    const [pagos] = await pool.query(
      `SELECT metodo_pago, monto, fecha_hora 
       FROM movimientos_caja 
       WHERE TRIM(folio_orden) = ? AND UPPER(tipo_movimiento) = 'INGRESO'
       ORDER BY fecha_hora ASC`,
      [folioOrden]
    );

    await correoService.enviarTicketVenta({
      emailDestino,
      folioOrden,
      nombreCliente,
      orden,
      articulos,
      pagos,
      saldoRestante
    });
  } catch (error) {
    console.error("Error enviando recibo estilo ticket:", error.message);
  }
};

/**
 * @function obtenerOrdenParaCobro
 * @description Permite buscar orden por Folio y devuelve el saldo pendiente exacto.
 */
const obtenerOrdenParaCobro = async (req, res) => {
  const param = req.params.folio || req.params.id || "";
  const busquedaLimpia = String(param).trim();

  if (!busquedaLimpia) {
    return res.status(400).json({ exito: false, mensaje: "Debe proporcionar un ID o Folio." });
  }

  try {
    const [ordenes] = await pool.query(
      `SELECT o.folio_orden AS folio, o.total, o.estatus, COALESCE(c.nombre_completo, 'Cliente General') AS paciente 
       FROM orden o 
       LEFT JOIN clientes c ON o.id_cliente = c.id_cliente 
       WHERE TRIM(o.folio_orden) = ? AND o.folio_orden NOT LIKE 'RX-%'`,
      [busquedaLimpia]
    );

    if (ordenes.length === 0) {
      return res.status(404).json({ exito: false, mensaje: `Orden con Folio '${busquedaLimpia}' no encontrada.` });
    }

    const orden = ordenes[0];
    const folioReal = orden.folio;

    const [pagos] = await pool.query(
      `SELECT IFNULL(SUM(monto), 0) AS anticipo 
       FROM movimientos_caja 
       WHERE TRIM(folio_orden) = ? AND UPPER(tipo_movimiento) = 'INGRESO'`,
      [folioReal]
    );

    let articulos = [];
    try {
      const [detalles] = await pool.query(
        `SELECT dv.id_articulo, dv.cantidad, dv.precio_unitario, 
                (dv.cantidad * dv.precio_unitario) AS subtotal, 
                a.nombre AS producto_nombre
         FROM detalle_venta dv
         LEFT JOIN articulos a ON dv.id_articulo = a.id_articulo
         WHERE TRIM(dv.folio_orden) = ?`,
        [folioReal]
      );
      articulos = detalles;
    } catch (e) {
      console.warn("Aviso al consultar detalle_venta:", e.message);
    }

    const anticipo = parseFloat(pagos[0].anticipo || 0);
    const total = parseFloat(orden.total || 0);
    const saldo = Math.max(0, total - anticipo);

    let convenioInfo = null;
    try {
      const [convRows] = await pool.query(
        `SELECT oc.id_convenio, oc.numero_empleado, oc.subtotal_lista, oc.monto_beneficio,
                oc.monto_copago_paciente, oc.monto_credito_empresa, oc.modalidad_financiera,
                oc.estatus_cobro_empresa, c.nombre_empresa
         FROM orden_convenios oc
         JOIN convenios c ON oc.id_convenio = c.id_convenio
         WHERE TRIM(oc.folio_orden) = ? LIMIT 1`,
        [folioReal]
      );
      if (convRows && convRows.length > 0) {
        convenioInfo = convRows[0];
      }
    } catch {
      convenioInfo = null;
    }

    const respuestaDatos = {
      id_orden: folioReal,
      folio: folioReal,
      total: total,
      anticipo: anticipo,
      saldo: saldo,
      estatus: (saldo <= 0 || orden.estatus === 'PAGADO') ? 'PAGADO' : orden.estatus,
      paciente: orden.paciente,
      paciente_nombre: orden.paciente,
      articulos: articulos,
      convenio: convenioInfo
    };

    res.json({
      exito: true,
      datos: respuestaDatos,
      ...respuestaDatos
    });
  } catch (error) {
    console.error("Error al buscar orden para cobro:", error);
    res.status(500).json({ exito: false, mensaje: "Error interno del servidor" });
  }
};

/**
 * Procesa los tres flujos financieros de caja:
 * 1) Egresos / gastos operativos.
 * 2) Ventas exprés de mostrador sin folio previo (con descuento transaccional de stock).
 * 3) Pagos y abonos vinculados a una orden de cliente (con bloqueo `FOR UPDATE` y envío de recibo).
 *
 * @param {import('express').Request} req - Petición con tipo de movimiento, monto, método y datos de orden/artículos.
 * @param {import('express').Response} res - Respuesta con el resumen del recibo generado.
 * @returns {Promise<void>}
 */
const procesarPago = async (req, res) => {
  const {
    folio,
    folio_orden,
    folioOrden,
    id_orden,
    monto,
    metodo_pago,
    id_sucursal,
    tipo_movimiento,
    concepto,
    id_gasto,
    items // Arreglo de artículos enviado desde el frontend
  } = req.body;

  const tipoMov = (tipo_movimiento || 'INGRESO').toUpperCase();
  const id_operador = resolverOperadorId(req);
  const sucursalSegura = resolverSucursalOperativa(req, id_sucursal);
  const pagoIngresado = parseFloat(monto);

  if (!Number.isFinite(pagoIngresado) || pagoIngresado <= 0) {
    return res.status(400).json({ mensaje: "El monto debe ser un número mayor a $0." });
  }

  // 1. SI ES UN EGRESO / GASTO DE CAJA
  if (tipoMov === 'EGRESO' || tipoMov === 'GASTO') {
    try {
      await pool.query(
        `INSERT INTO movimientos_caja 
         (id_sucursal, id_operador, folio_orden, id_gasto, tipo_movimiento, metodo_pago, monto, fecha_hora, concepto) 
         VALUES (?, ?, ?, ?, 'EGRESO', ?, ?, NOW(), ?)`,
        [
          sucursalSegura,
          id_operador,
          null,
          id_gasto || 1,
          (metodo_pago || 'EFECTIVO').toUpperCase(),
          pagoIngresado,
          concepto || 'Gasto General'
        ]
      );

      return res.status(200).json({
        success: true,
        mensaje: "Gasto registrado correctamente"
      });
    } catch (error) {
      console.error("Error al registrar gasto en caja:", error);
      return res.status(500).json({ mensaje: "Error interno al procesar el gasto." });
    }
  }

  // 2. SI ES VENTA EXPRÉS / COBRO RÁPIDO (SIN FOLIO DE ORDEN)
  const busqueda = folio || folio_orden || folioOrden || id_orden || "";
  const busquedaLimpia = String(busqueda).trim();

  if (!busquedaLimpia) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      // a) Insertar el movimiento en caja
      await connection.query(
        `INSERT INTO movimientos_caja 
         (id_sucursal, id_operador, folio_orden, tipo_movimiento, metodo_pago, monto, fecha_hora, concepto) 
         VALUES (?, ?, NULL, 'INGRESO', ?, ?, NOW(), ?)`,
        [
          sucursalSegura,
          id_operador,
          (metodo_pago || 'EFECTIVO').toUpperCase(),
          pagoIngresado,
          concepto || 'COBRO RÁPIDO / MOSTRADOR'
        ]
      );

      // b) Descontar stock_actual de la tabla inventario_sucursal
      if (Array.isArray(items) && items.length > 0) {
        const sucursalActual = sucursalSegura;

        for (const item of items) {
          const cant = parseInt(item.cantidad || 1, 10);
          const idArt = item.id_articulo || item.id_producto || item.id;

          if (idArt) {
            try {
              // Descontamos directamente de inventario_sucursal usando stock_actual solo en la sucursal actual
              const [resultado] = await connection.query(
                `UPDATE inventario_sucursal 
                 SET stock_actual = GREATEST(0, stock_actual - ?) 
                 WHERE id_articulo = ? AND id_sucursal = ?`,
                [cant, idArt, sucursalActual]
              );

              if (resultado.affectedRows === 0) {
                console.warn('[Caja] Sin registro de inventario en la sucursal para el artículo indicado.');
              }
            } catch (errStock) {
              console.error('[Caja] Error descontando stock de artículo:', errStock.code || errStock.message);
            }
          }
        }
      }

      await connection.commit();

      return res.status(200).json({
        success: true,
        mensaje: "Venta rápida registrada correctamente y stock actualizado",
        recibo: {
          folio: 'VENTA_EXPRES',
          monto_pagado: pagoIngresado,
          saldo_restante: 0,
          estatus: 'PAGADO'
        }
      });
    } catch (error) {
      await connection.rollback();
      console.error("Error al registrar venta exprés:", error);
      return res.status(500).json({ mensaje: "Error interno al procesar la venta exprés." });
    } finally {
      connection.release();
    }
  }

  // 3. SI ES UN INGRESO VINCULADO A UNA ORDEN DE CLIENTE
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [ordenes] = await connection.query(
      `SELECT o.folio_orden, o.total, o.estatus, c.email, COALESCE(c.nombre_completo, 'Cliente General') AS nombre_completo 
       FROM orden o 
       LEFT JOIN clientes c ON o.id_cliente = c.id_cliente 
       WHERE TRIM(o.folio_orden) = ? FOR UPDATE`,
      [busquedaLimpia]
    );

    if (ordenes.length === 0) {
      throw new Error(`Orden '${busquedaLimpia}' no existe en la base de datos.`);
    }

    const orden = ordenes[0];
    const folioReal = orden.folio_orden;

    const [pagos] = await connection.query(
      `SELECT IFNULL(SUM(monto), 0) AS anticipo 
       FROM movimientos_caja 
       WHERE TRIM(folio_orden) = ? AND UPPER(tipo_movimiento) = 'INGRESO'`,
      [folioReal]
    );

    const anticipoActual = parseFloat(pagos[0].anticipo || 0);
    const total = parseFloat(orden.total || 0);
    const saldoActual = Math.max(0, total - anticipoActual);

    if (saldoActual <= 0) {
      throw new Error("Esta orden ya se encuentra liquidada completamente.");
    }

    if (pagoIngresado > saldoActual) {
      throw new Error(`El monto ($${pagoIngresado.toFixed(2)}) supera el saldo pendiente ($${saldoActual.toFixed(2)}).`);
    }

    await connection.query(
      `INSERT INTO movimientos_caja 
       (id_sucursal, id_operador, folio_orden, tipo_movimiento, metodo_pago, monto, fecha_hora, concepto) 
       VALUES (?, ?, ?, 'INGRESO', ?, ?, NOW(), ?)`,
      [
        sucursalSegura,
        id_operador,
        folioReal,
        (metodo_pago || 'EFECTIVO').toUpperCase(),
        pagoIngresado,
        concepto || 'Pago en caja'
      ]
    );

    const nuevoSaldo = Math.max(0, saldoActual - pagoIngresado);
    const nuevoEstatus = nuevoSaldo === 0 ? "PAGADO" : "PENDIENTE";

    await connection.query(
      `UPDATE orden SET estatus = ? WHERE TRIM(folio_orden) = ?`,
      [nuevoEstatus, folioReal]
    );

    await connection.commit();

    enviarReciboPago(orden.email, orden.nombre_completo, folioReal, pagoIngresado, nuevoSaldo);

    res.status(200).json({
      success: true,
      mensaje: "Pago procesado correctamente",
      recibo: {
        folio: folioReal,
        monto_pagado: pagoIngresado,
        saldo_restante: nuevoSaldo,
        estatus: nuevoEstatus,
      },
    });
  } catch (error) {
    await connection.rollback();
    res.status(400).json({ mensaje: error.message || "Error al procesar el pago" });
  } finally {
    connection.release();
  }
};

/**
 * @function descargarTicketPDF
 * @description Genera un Ticket PDF individual para impresión en miniprinter
 */
const descargarTicketPDF = async (req, res) => {
  const { folio } = req.params;
  const { operador } = req.query; // 1. Obtenemos el parámetro 'operador' enviado por URL

  const busquedaLimpia = folio ? String(folio).trim() : "";

  // 2. Extraemos el nombre del operador que atiende
  const nombreAtendio = 
    operador || 
    req.user?.nombre || 
    req.user?.nombre_completo || 
    req.usuario?.nombre || 
    'Cajero';

  try {
    const [ordenes] = await pool.query(
      `SELECT o.folio_orden, o.id_sucursal, o.fecha_emision, o.total, o.estatus,
              COALESCE(c.nombre_completo, 'Cliente General') AS nombre_completo,
              COALESCE(c.telefono, c.celular) AS telefono
       FROM orden o 
       LEFT JOIN clientes c ON o.id_cliente = c.id_cliente 
       WHERE TRIM(o.folio_orden) = ? AND o.folio_orden NOT LIKE 'RX-%'`,
      [busquedaLimpia]
    );

    if (ordenes.length === 0) {
      return res.status(404).json({ mensaje: "Orden no encontrada" });
    }

    const orden = ordenes[0];
    const folioReal = orden.folio_orden;

    let articulos = [];
    try {
      const [filas] = await pool.query(
        `SELECT dv.*, (dv.cantidad * dv.precio_unitario) AS subtotal, a.nombre AS producto_nombre
         FROM detalle_venta dv
         LEFT JOIN articulos a ON dv.id_articulo = a.id_articulo
         WHERE TRIM(dv.folio_orden) = ?`,
        [folioReal]
      );
      articulos = filas;
    } catch (errDetalle) {
      console.warn("Aviso al consultar detalle_venta:", errDetalle.message);
    }

    const [pagos] = await pool.query(
      `SELECT metodo_pago, monto, fecha_hora 
       FROM movimientos_caja 
       WHERE TRIM(folio_orden) = ? AND UPPER(tipo_movimiento) = 'INGRESO'
       ORDER BY fecha_hora ASC`,
      [folioReal]
    );

    const sucursal = await obtenerDatosSucursal(pool, orden.id_sucursal || req.user?.id_sucursal);

    const folioArchivo = String(folioReal || 'orden').replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=Ticket_${folioArchivo}.pdf`);

    generarTicketOrdenTermico(res, {
      folio: folioReal,
      fechaEmision: orden.fecha_emision || new Date(),
      estatus: orden.estatus,
      clienteNombre: orden.nombre_completo,
      clienteTelefono: orden.telefono,
      operadorNombre: nombreAtendio,
      sucursal,
      articulos,
      pagos,
      totalOrden: orden.total
    });
  } catch (error) {
    console.error("Error al generar PDF:", error);
    res.status(500).json({ mensaje: "Error generando el ticket en PDF" });
  }
};

/**
 * @function obtenerCorteCaja
 * @description Obtiene el resumen del dinero en caja que aún NO se ha cortado
 */
const obtenerCorteCaja = async (req, res) => {
  try {
    const [movimientos] = await pool.query(`
      SELECT 
        m.id_movimiento,
        m.folio_orden,
        m.fecha_hora,
        m.concepto,
        m.tipo_movimiento,
        m.metodo_pago,
        m.monto,
        o.total AS total_orden
      FROM movimientos_caja m
      LEFT JOIN orden o ON TRIM(m.folio_orden) = TRIM(o.folio_orden)
      WHERE DATE(m.fecha_hora) = CURDATE() AND (m.corte_realizado = 0 OR m.corte_realizado IS NULL)
      ORDER BY m.id_movimiento DESC
    `);

    let totalEfectivo = 0;
    let totalTarjeta = 0;
    let totalTransferencia = 0;
    let totalIngresos = 0;
    let totalEgresos = 0;

    movimientos.forEach((mov) => {
      const monto = parseFloat(mov.monto) || 0;
      const metodo = (mov.metodo_pago || "").toUpperCase();

      if (mov.tipo_movimiento === "INGRESO") {
        totalIngresos += monto;
        if (metodo.includes("EFECTIVO")) totalEfectivo += monto;
        else if (metodo.includes("TARJETA") || metodo.includes("DEBITO") || metodo.includes("CREDITO")) totalTarjeta += monto;
        else if (metodo.includes("TRANSF") || metodo.includes("TRANSFERENCIA")) totalTransferencia += monto;
      } else if (mov.tipo_movimiento === "EGRESO") {
        totalEgresos += monto;
      }
    });

    res.json({
      resumen: {
        totalIngresos,
        totalEgresos,
        saldoNeto: totalIngresos - totalEgresos,
        desglose: {
          efectivo: totalEfectivo,
          tarjeta: totalTarjeta,
          transferencia: totalTransferencia,
        },
      },
      movimientos,
    });
  } catch (error) {
    console.error("Error al generar corte de caja:", error);
    res.status(500).json({ mensaje: "Error al generar corte de caja" });
  }
};

/**
 * @function descargarTicketCortePDF
 * @description Genera el reporte PDF y MARCA los movimientos como cortados en la BD
 */
const descargarTicketCortePDF = async (req, res) => {
  const { operador } = req.query;

  try {
    const [movimientos] = await pool.query(`
      SELECT m.* FROM movimientos_caja m
      WHERE DATE(m.fecha_hora) = CURDATE() AND (m.corte_realizado = 0 OR m.corte_realizado IS NULL)
      ORDER BY m.id_movimiento ASC
    `);

    let efectivo = 0, tarjeta = 0, transferencia = 0, totalIngresos = 0, totalEgresos = 0;

    movimientos.forEach((m) => {
      const monto = parseFloat(m.monto) || 0;
      const metodo = (m.metodo_pago || "").toUpperCase();

      if (m.tipo_movimiento === "INGRESO") {
        totalIngresos += monto;
        if (metodo.includes("EFECTIVO")) efectivo += monto;
        else if (metodo.includes("TARJETA") || metodo.includes("DEBITO") || metodo.includes("CREDITO")) tarjeta += monto;
        else if (metodo.includes("TRANSF")) transferencia += monto;
      } else if (m.tipo_movimiento === "EGRESO") {
        totalEgresos += monto;
      }
    });

    const saldoNeto = totalIngresos - totalEgresos;

    // Marcar como cortados para limpiar caja
    await pool.query(`
      UPDATE movimientos_caja 
      SET corte_realizado = 1 
      WHERE DATE(fecha_hora) = CURDATE() AND (corte_realizado = 0 OR corte_realizado IS NULL)
    `);

    const sucursal = await obtenerDatosSucursal(pool, req.query.id_sucursal || req.user?.id_sucursal);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=Corte_Caja_${new Date().toISOString().split("T")[0]}.pdf`);

    generarCorteCajaCartaPDF(res, {
      operadorNombre: operador || req.user?.nombre || req.usuario?.nombre || 'Cajero de Turno',
      sucursal,
      efectivo,
      tarjeta,
      transferencia,
      totalEgresos,
      saldoNeto,
      movimientos,
      fechaEmision: new Date()
    });
  } catch (error) {
    console.error("Error generando PDF de corte de caja:", error);
    res.status(500).json({ mensaje: "Error al generar el PDF de corte de caja" });
  }
};

/**
 * @function descargarTicketVentaExpresPDF
 * @description Genera un ticket térmico de 80 mm para Ventas Exprés / Cobro Rápido
 */
const descargarTicketVentaExpresPDF = async (req, res) => {
  const { concepto, monto, metodo_pago, fecha, operador, id_sucursal } = req.query;

  const nombreAtendio =
    operador ||
    req.user?.nombre ||
    req.user?.nombre_completo ||
    req.usuario?.nombre ||
    'Cajero';

  try {
    const sucursal = await obtenerDatosSucursal(pool, id_sucursal || req.user?.id_sucursal);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=Ticket_Venta_Expres.pdf`);

    generarTicketVentaExpresTermico(res, {
      concepto,
      monto: parseFloat(monto || 0),
      metodoPago: metodo_pago || 'EFECTIVO',
      fechaEmision: fecha || new Date(),
      operadorNombre: nombreAtendio,
      sucursal
    });
  } catch (error) {
    console.error("Error al generar PDF de venta exprés:", error);
    res.status(500).json({ mensaje: "Error al generar el ticket" });
  }
};

module.exports = {
  obtenerOrdenParaCobro,
  procesarPago,
  enviarReciboPago,
  descargarTicketVentaExpresPDF,
  descargarTicketPDF,
  obtenerCorteCaja,
  descargarTicketCortePDF,
};