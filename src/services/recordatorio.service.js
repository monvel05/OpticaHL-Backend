const cron = require('node-cron');
const pool = require('../config/db');
const nodemailer = require('nodemailer');
const path = require('path');
const fs = require('fs');

const LOGO_PATH = path.join(__dirname, '../assets/logo-hospital-de-lentes.png');

const escaparHtml = (texto) =>
  String(texto || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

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

// Esta función se ejecuta todos los días a las 9:00 AM
cron.schedule('0 9 * * *', async () => {
    console.log('Ejecutando tarea programada: Recordatorios a pacientes...');
    
    try {
        // Buscamos pacientes cuya última orden fue hace exactamente 1 año (365 días)
        const query = `
            SELECT c.email, c.nombre_completo, MAX(o.fecha_emision) as ultima_visita
            FROM clientes c
            JOIN orden o ON c.id_cliente = o.id_cliente
            WHERE c.email IS NOT NULL AND c.email != ''
            GROUP BY c.id_cliente
            HAVING DATEDIFF(NOW(), ultima_visita) = 365
        `;
        
        const [pacientes] = await pool.query(query);
        const mailConfig = getRecordatorioTransporter();
        if (!mailConfig) {
          console.warn('Recordatorios omitidos: Faltan credenciales de correo en .env');
          return;
        }

        for (let paciente of pacientes) {
            const hasLogo = fs.existsSync(LOGO_PATH);
            const mailOptions = {
                from: `"Hospital de Lentes" <${mailConfig.user}>`,
                to: paciente.email,
                subject: 'Hospital de Lentes - Es momento de tu revisión anual 👓',
                attachments: hasLogo ? [{ filename: 'logo-hospital-de-lentes.png', path: LOGO_PATH, cid: 'logoHospitalLentes' }] : [],
                html: `
                  <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333; border: 1px solid #e2e8f0; border-radius: 10px; padding: 24px; background-color: #ffffff;">
                    <div style="text-align: center; padding-bottom: 16px; margin-bottom: 18px; border-bottom: 2px solid #e2e8f0;">
                      ${hasLogo ? '<img src="cid:logoHospitalLentes" alt="Hospital de Lentes" style="max-width: 170px; height: auto; display: inline-block;" />' : '<h2 style="margin: 0; color: #1e3a8a;">Hospital de Lentes</h2>'}
                    </div>
                    <h3 style="color: #1e3a8a; margin-top: 0;">Hola ${escaparHtml(paciente.nombre_completo)},</h3>
                    <p>Ha pasado un año desde tu última visita a <b>Hospital de Lentes</b>.</p>
                    <p>La salud visual es importante. ¡Te invitamos a agendar tu examen de la vista gratuito hoy mismo!</p>
                    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
                    <p style="font-size: 12px; color: #64748b; text-align: center;">Hospital de Lentes • Cuidando tu salud visual</p>
                  </div>
                `
            };

            await mailConfig.transporter.sendMail(mailOptions);
            console.log(`Recordatorio enviado a: ${paciente.email}`);
        }
    } catch (error) {
        console.error('Error en el Cron de Recordatorios:', error);
    }
});