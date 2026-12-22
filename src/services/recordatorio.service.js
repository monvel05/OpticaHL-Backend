const cron = require('node-cron');
const pool = require('../config/db');
const nodemailer = require('nodemailer');
const path = require('path');
const fs = require('fs');
const whatsappService = require('./whatsapp.service');

const LOGO_PATH = path.join(__dirname, '../assets/logo-hospital-de-lentes.png');
let tablaRecompraLista = false;

const asegurarTablaRecordatoriosRecompra = async (conn = pool) => {
  if (tablaRecompraLista) return;
  await conn.query(`
    CREATE TABLE IF NOT EXISTS recordatorios_recompra (
      id_recordatorio INT AUTO_INCREMENT PRIMARY KEY,
      folio_orden VARCHAR(60) NULL,
      id_cliente INT NOT NULL,
      id_articulo INT NULL,
      descripcion_producto VARCHAR(255) NULL,
      dias_ciclo INT NOT NULL DEFAULT 30,
      fecha_compra DATE NOT NULL,
      fecha_proximo_recordatorio DATE NOT NULL,
      enviado_correo TINYINT(1) NOT NULL DEFAULT 0,
      enviado_whatsapp TINYINT(1) NOT NULL DEFAULT 0,
      whatsapp_pendiente TINYINT(1) NOT NULL DEFAULT 1,
      estado VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
      fecha_envio DATETIME NULL,
      INDEX idx_recompra_fecha (estado, fecha_proximo_recordatorio),
      INDEX idx_recompra_cliente (id_cliente)
    )
  `);
  tablaRecompraLista = true;
};

/**
 * Programa un recordatorio automático de recompra cuando se vende un lente de contacto.
 */
const programarRecordatorioRecompra = async (connOrPool, datos) => {
  try {
    const target = connOrPool || pool;
    await asegurarTablaRecordatoriosRecompra(target);
    const {
      folio_orden = null,
      id_cliente,
      id_articulo = null,
      descripcion_producto = 'Lentes de Contacto',
      dias_ciclo = 30
    } = datos || {};

    if (!id_cliente || Number(id_cliente) <= 0) return;
    const ciclo = Math.max(7, Number(dias_ciclo) || 30);
    const diasAnticipacion = Math.max(1, ciclo - 5);

    await target.query(
      `INSERT INTO recordatorios_recompra
        (folio_orden, id_cliente, id_articulo, descripcion_producto, dias_ciclo, fecha_compra, fecha_proximo_recordatorio, whatsapp_pendiente, estado)
       VALUES (?, ?, ?, ?, ?, CURDATE(), DATE_ADD(CURDATE(), INTERVAL ? DAY), ?, 'PENDIENTE')`,
      [
        folio_orden ? String(folio_orden).slice(0, 60) : null,
        Number(id_cliente),
        id_articulo ? Number(id_articulo) : null,
        String(descripcion_producto || 'Lentes de Contacto').slice(0, 255),
        ciclo,
        diasAnticipacion,
        whatsappService.estaWhatsAppHabilitado() ? 0 : 1
      ]
    );
  } catch (err) {
    console.warn('[Recordatorios Recompra] No se pudo programar recordatorio:', err.message);
  }
};

/**
 * Escapa caracteres especiales HTML para evitar inyección en plantillas de correo.
 *
 * @param {string} texto - Texto sin escapar.
 * @returns {string} Cadena segura para interpolar en HTML.
 */
const escaparHtml = (texto) =>
  String(texto || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Construye el transporte SMTP para el envío automático de recordatorios de revisión anual.
 *
 * @returns {{ transporter: import('nodemailer').Transporter, user: string } | null} Configuración lista o `null` si faltan credenciales.
 */
const getRecordatorioTransporter = () => {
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

// Ejecución diaria a las 09:00 AM para notificar a pacientes cuya última orden cumplió 365 días
cron.schedule('0 9 * * *', async () => {
  try {
    const query = `
      SELECT c.email, c.nombre_completo, MAX(o.fecha_emision) AS ultima_visita
      FROM clientes c
      JOIN orden o ON c.id_cliente = o.id_cliente
      WHERE c.email IS NOT NULL AND c.email != ''
      GROUP BY c.id_cliente
      HAVING DATEDIFF(NOW(), ultima_visita) = 365
    `;

    const [pacientes] = await pool.query(query);
    const mailConfig = getRecordatorioTransporter();
    if (!mailConfig) {
      console.warn('[Recordatorios] Envío omitido: faltan credenciales de correo en .env');
      return;
    }

    const hasLogo = fs.existsSync(LOGO_PATH);
    for (const paciente of pacientes) {
      const mailOptions = {
        from: `"Hospital de Lentes" <${mailConfig.user}>`,
        to: paciente.email,
        subject: 'Hospital de Lentes - Es momento de tu revisión anual',
        attachments: hasLogo
          ? [{ filename: 'logo-hospital-de-lentes.png', path: LOGO_PATH, cid: 'logoHospitalLentes' }]
          : [],
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333; border: 1px solid #e2e8f0; border-radius: 10px; padding: 24px; background-color: #ffffff;">
            <div style="text-align: center; padding-bottom: 16px; margin-bottom: 18px; border-bottom: 2px solid #e2e8f0;">
              ${hasLogo ? '<img src="cid:logoHospitalLentes" alt="Hospital de Lentes" style="max-width: 170px; height: auto; display: inline-block;" />' : '<h2 style="margin: 0; color: #1e3a8a;">Hospital de Lentes</h2>'}
            </div>
            <h3 style="color: #1e3a8a; margin-top: 0;">Hola ${escaparHtml(paciente.nombre_completo)},</h3>
            <p>Ha pasado un año desde tu última visita a <b>Hospital de Lentes</b>.</p>
            <p>La salud visual es importante. Te invitamos a agendar tu examen de la vista gratuito hoy mismo.</p>
            <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
            <p style="font-size: 12px; color: #64748b; text-align: center;">Hospital de Lentes • Cuidando tu salud visual</p>
          </div>
        `
      };

      await mailConfig.transporter.sendMail(mailOptions);
    }
  } catch (error) {
    console.error('[Recordatorios] Error en la tarea programada:', error);
  }
});

/**
 * Envía un recordatorio individual de recompra de lentes de contacto por correo
 * y por WhatsApp (cuando el canal esté vinculado).
 */
const enviarNotificacionRecompra = async (registro) => {
  let correoEnviado = false;
  let whatsappEnviado = false;
  let whatsappPendiente = !whatsappService.estaWhatsAppHabilitado();

  const mailConfig = getRecordatorioTransporter();
  if (mailConfig && registro.email) {
    const hasLogo = fs.existsSync(LOGO_PATH);
    await mailConfig.transporter.sendMail({
      from: `"Hospital de Lentes" <${mailConfig.user}>`,
      to: registro.email,
      subject: 'Hospital de Lentes - Tu reposición de Lentes de Contacto',
      attachments: hasLogo
        ? [{ filename: 'logo-hospital-de-lentes.png', path: LOGO_PATH, cid: 'logoHospitalLentes' }]
        : [],
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333; border: 1px solid #e2e8f0; border-radius: 10px; padding: 24px; background-color: #ffffff;">
          <div style="text-align: center; padding-bottom: 16px; margin-bottom: 18px; border-bottom: 2px solid #e2e8f0;">
            ${hasLogo ? '<img src="cid:logoHospitalLentes" alt="Hospital de Lentes" style="max-width: 170px; height: auto; display: inline-block;" />' : '<h2 style="margin: 0; color: #1e3a8a;">Hospital de Lentes</h2>'}
          </div>
          <h3 style="color: #1e3a8a; margin-top: 0;">Hola ${escaparHtml(registro.nombre_completo || 'Paciente')},</h3>
          <p>Te recordamos que está próxima la fecha de reposición para tus <b>${escaparHtml(registro.descripcion_producto || 'Lentes de Contacto')}</b>.</p>
          <p>Para cuidar tu salud visual y evitar quedarte sin lentes, puedes pasar a tu sucursal de <b>Hospital de Lentes</b> o responder a este correo para apartar tu nueva caja.</p>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
          <p style="font-size: 12px; color: #64748b; text-align: center;">Hospital de Lentes • Cuidando tu salud visual</p>
        </div>
      `
    });
    correoEnviado = true;
  }

  const tel = registro.celular || registro.telefono;
  if (tel) {
    const waRes = await whatsappService.enviarMensajeWhatsApp({
      telefono: tel,
      mensaje: `Hola ${registro.nombre_completo || ''}, te recordamos desde Hospital de Lentes que está próxima la reposición de tus ${registro.descripcion_producto || 'Lentes de Contacto'}. ¿Te gustaría apartar tu nueva caja?`
    });
    whatsappEnviado = Boolean(waRes.enviado);
    whatsappPendiente = Boolean(waRes.pendienteConfiguracion);
  }

  const nuevoEstado = correoEnviado || whatsappEnviado ? 'ENVIADO' : 'PENDIENTE';
  await pool.query(
    `UPDATE recordatorios_recompra
     SET enviado_correo = GREATEST(enviado_correo, ?),
         enviado_whatsapp = GREATEST(enviado_whatsapp, ?),
         whatsapp_pendiente = ?,
         estado = ?,
         fecha_envio = IF(? = 'ENVIADO', NOW(), fecha_envio)
     WHERE id_recordatorio = ?`,
    [correoEnviado ? 1 : 0, whatsappEnviado ? 1 : 0, whatsappPendiente ? 1 : 0, nuevoEstado, nuevoEstado, registro.id_recordatorio]
  );

  return { correoEnviado, whatsappEnviado, whatsappPendiente, nuevoEstado };
};

// Ejecución diaria a las 10:00 AM para recordatorios de recompra de lentes de contacto
cron.schedule('0 10 * * *', async () => {
  try {
    await asegurarTablaRecordatoriosRecompra();
    const [pendientes] = await pool.query(`
      SELECT r.*, c.nombre_completo, c.email, c.telefono, c.celular
      FROM recordatorios_recompra r
      JOIN clientes c ON r.id_cliente = c.id_cliente
      WHERE r.estado = 'PENDIENTE' AND r.fecha_proximo_recordatorio <= CURDATE()
      LIMIT 100
    `);

    for (const reg of pendientes) {
      await enviarNotificacionRecompra(reg).catch((e) =>
        console.error('[Recordatorios Recompra] Error al notificar:', e.message)
      );
    }
  } catch (error) {
    console.error('[Recordatorios Recompra] Error en cron diario:', error);
  }
});

module.exports = {
  asegurarTablaRecordatoriosRecompra,
  programarRecordatorioRecompra,
  enviarNotificacionRecompra,
  estaWhatsAppHabilitado: whatsappService.estaWhatsAppHabilitado
};
