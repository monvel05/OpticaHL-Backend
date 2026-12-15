const pool = require('../config/db');
const nodemailer = require('nodemailer');
const { resolverSucursalOperativa, resolverOperadorId } = require('../utils/securityHelpers');
const { obtenerDatosSucursal, generarOrdenTresTalonesPDF } = require('../services/impresion');

const getVentasTransporter = () => {
  const user = process.env.MAIL_VENTAS_USER || process.env.EMAIL_USER;
  const pass = process.env.MAIL_VENTAS_PASS || process.env.EMAIL_PASS;
  if (!user || !pass) return null;
  return {
    transporter: nodemailer.createTransport({
      service: 'gmail',
      auth: { user, pass }
    }),
    user
  };
};

/**
 * Crea una orden de servicio de reparación junto con sus detalles de refacciones
 * y envía una notificación por correo al cliente cuando se proporciona dirección.
 *
 * @param {import('express').Request} req - Petición con datos de reparación y arreglo `detalles` o `items`.
 * @param {import('express').Response} res - Respuesta con el `id_reparacion` generado.
 * @returns {Promise<void>}
 */
exports.crearOrdenReparacion = async (req, res) => {
  try {
    const {
      id_cliente,
      email_cliente,
      armazon,
      observaciones,
      descripcion_falla,
      mano_obra,
      total,
      detalles,
      items,
      id_sucursal,
      fecha_entrega_estimada
    } = req.body;

    const notasRep = observaciones || descripcion_falla || '';
    const listaDetalles = Array.isArray(detalles) ? detalles : (Array.isArray(items) ? items : []);
    const sucursalSegura = resolverSucursalOperativa(req, id_sucursal);
    const idOperador = resolverOperadorId(req);

    // Guardar en ordenes_reparacion (con soporte para columnas extendidas)
    let result;
    try {
      [result] = await pool.query(
        `INSERT INTO ordenes_reparacion
          (id_cliente, armazon, observaciones, mano_obra, total, estado, fecha_creacion, id_sucursal, id_operador, fecha_entrega_estimada)
         VALUES (?, ?, ?, ?, ?, 'PENDIENTE_PAGO', NOW(), ?, ?, ?)`,
        [
          id_cliente,
          armazon,
          notasRep,
          mano_obra || 0,
          total || 0,
          sucursalSegura,
          idOperador,
          fecha_entrega_estimada ? String(fecha_entrega_estimada).trim() : null
        ]
      );
    } catch {
      [result] = await pool.query(
        `INSERT INTO ordenes_reparacion (id_cliente, armazon, observaciones, mano_obra, total, estado, fecha_creacion) 
         VALUES (?, ?, ?, ?, ?, 'PENDIENTE_PAGO', NOW())`,
        [id_cliente, armazon, notasRep, mano_obra || 0, total || 0]
      );
    }

    const id_reparacion = result.insertId;

    // Guardar los detalles de piezas/refacciones
    if (listaDetalles.length > 0) {
      for (const item of listaDetalles) {
        const concepto = item.concepto || item.nombre || 'Refacción / Ajuste';
        const cantidad = Number(item.cantidad || 1);
        const precioUnit = Number(item.precio_unitario ?? item.precio ?? 0);
        const subtotal = Number(item.subtotal ?? (precioUnit * cantidad));

        await pool.query(
          `INSERT INTO ordenes_reparacion_detalles (id_reparacion, concepto, cantidad, precio_unitario, subtotal) 
           VALUES (?, ?, ?, ?, ?)`,
          [id_reparacion, concepto, cantidad, precioUnit, subtotal]
        );
      }
    }

    // Notificación por Correo
    if (email_cliente) {
      const mailConfig = getVentasTransporter();
      if (mailConfig) {
        const mailOptions = {
          from: `"Hospital de Lentes" <${mailConfig.user}>`,
          to: email_cliente,
          subject: `Orden de Reparación #${id_reparacion} - Hospital de Lentes`,
          html: `
            <div style="font-family: Arial, sans-serif; color: #333;">
              <h2 style="color: #008020;">¡Hola! Tu orden de reparación ha sido registrada</h2>
              <p><strong>Folio de Servicio:</strong> REP-${id_reparacion}</p>
              <p><strong>Armazón:</strong> ${armazon || 'Genérico'}</p>
              <p><strong>Detalles:</strong> ${notasRep}</p>
              <p style="font-size: 1.1em;"><strong>Total a pagar en Caja:</strong> $${Number(total || 0).toFixed(2)}</p>
              <hr>
              <p>Puedes pasar a caja para realizar tu pago. ¡Gracias por tu preferencia!</p>
            </div>
          `
        };

        mailConfig.transporter.sendMail(mailOptions, (err) => {
          if (err) {
            console.error('[OrdenReparacion] Error al enviar correo:', err);
          }
        });
      }
    }

    res.status(201).json({
      mensaje: 'Orden de reparación creada exitosamente',
      id_reparacion
    });

  } catch (error) {
    console.error('Error en crearOrdenReparacion:', error);
    res.status(500).json({ error: 'Error al registrar la orden de reparación en la base de datos' });
  }
};


/**
 * Genera y transmite el PDF de orden de reparación en papel pre-cortado de 3 talones
 * (21.6 cm × 11.2 cm), sin examen de la vista, sin precios unitarios ni precios en laboratorio,
 * y con leyendas legales en el talón del cliente.
 *
 * @param {import('express').Request} req - Petición con el identificador `params.id`.
 * @param {import('express').Response} res - Flujo binario `application/pdf`.
 * @returns {Promise<void>}
 */
exports.obtenerPdfReparacion = async (req, res) => {
  try {
    const { id } = req.params;

    const [filas] = await pool.query(
      `SELECT r.*, c.nombre_completo, COALESCE(c.telefono, c.celular) AS telefono, c.email
       FROM ordenes_reparacion r 
       LEFT JOIN clientes c ON r.id_cliente = c.id_cliente 
       WHERE r.id_reparacion = ?`, 
      [id]
    );

    if (filas.length === 0) {
      return res.status(404).json({ error: 'Orden de reparación no encontrada' });
    }

    const orden = filas[0];
    const [detalles] = await pool.query(
      `SELECT * FROM ordenes_reparacion_detalles WHERE id_reparacion = ?`, 
      [id]
    );

    let nombreAtendio = req.query.operador ? decodeURIComponent(req.query.operador).trim() : '';
    if (!nombreAtendio && orden.id_operador) {
      try {
        const [opRows] = await pool.query('SELECT nombre_completo FROM operadores WHERE id_operador = ?', [orden.id_operador]);
        if (opRows?.[0]?.nombre_completo) nombreAtendio = opRows[0].nombre_completo;
      } catch {
        // Ignorar si no existe
      }
    }
    if (!nombreAtendio) {
      nombreAtendio = req.user?.nombre_completo || req.user?.nombre || 'Mostrador';
    }

    const sucursal = await obtenerDatosSucursal(pool, orden.id_sucursal || req.user?.id_sucursal);

    const itemsRep = (detalles || []).map((item) => ({
      cantidad: item.cantidad || 1,
      descripcion: item.concepto || 'Refacción'
    }));

    if (Number(orden.mano_obra || 0) > 0) {
      itemsRep.push({ cantidad: 1, descripcion: 'Servicio de mano de obra / taller' });
    }

    const entregaFinal =
      (req.query.entrega ? decodeURIComponent(req.query.entrega).trim() : '') ||
      orden.fecha_entrega_estimada ||
      '';

    const idRepArchivo = Number.parseInt(orden.id_reparacion, 10) || 0;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=Orden_Reparacion_${idRepArchivo}.pdf`);

    generarOrdenTresTalonesPDF(res, {
      tipo: 'REPARACION',
      folio: `REP-${orden.id_reparacion}`,
      fechaEmision: orden.fecha_creacion || new Date(),
      pacienteNombre: orden.nombre_completo || 'Cliente General',
      pacienteTelefono: orden.telefono,
      operadorNombre: nombreAtendio,
      sucursal,
      graduacion: null, // En reparación NO se incluye examen de la vista
      armazon: orden.armazon || '',
      items: itemsRep,
      notas: orden.observaciones || '',
      fechaEntregaEstimada: entregaFinal,
      total: orden.total || 0,
      anticipo: 0
    });

  } catch (error) {
    console.error('Error al generar PDF de reparación:', error);
    res.status(500).json({ error: 'Error al generar el PDF de la orden de reparación' });
  }
};