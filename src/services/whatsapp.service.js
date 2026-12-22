const axios = require('axios');

/**
 * Servicio adaptador para envío de mensajes por WhatsApp.
 * Permanece en modo "pendiente de vinculación" hasta que se configure
 * `WHATSAPP_ENABLED=true` junto con `WHATSAPP_API_URL` y `WHATSAPP_TOKEN` en `.env`.
 */
const estaWhatsAppHabilitado = () => {
  return (
    String(process.env.WHATSAPP_ENABLED || '').toLowerCase() === 'true' &&
    Boolean(process.env.WHATSAPP_API_URL) &&
    Boolean(process.env.WHATSAPP_TOKEN)
  );
};

/**
 * Normaliza un número telefónico mexicano a formato E.164 básico (sin `+`) para APIs de WhatsApp.
 *
 * @param {string} telefono
 * @returns {string}
 */
const normalizarTelefonoWhatsApp = (telefono) => {
  const digitos = String(telefono || '').replace(/\D/g, '');
  if (!digitos) return '';
  if (digitos.length === 10) return `52${digitos}`;
  return digitos;
};

/**
 * Envía un mensaje de WhatsApp cuando el canal está vinculado; de lo contrario retorna estado pendiente.
 *
 * @param {{ telefono: string, mensaje: string, plantilla?: string, variables?: string[] }} params
 * @returns {Promise<{ enviado: boolean, pendienteConfiguracion?: boolean, detalle?: string }>}
 */
const enviarMensajeWhatsApp = async ({ telefono, mensaje, plantilla = null, variables = [] }) => {
  const numero = normalizarTelefonoWhatsApp(telefono);
  if (!numero) {
    return { enviado: false, detalle: 'Teléfono de cliente vacío o inválido' };
  }

  if (!estaWhatsAppHabilitado()) {
    return {
      enviado: false,
      pendienteConfiguracion: true,
      detalle: 'Canal WhatsApp pendiente de vinculación (configurar WHATSAPP_ENABLED=true en .env).'
    };
  }

  try {
    const payload = plantilla
      ? {
          messaging_product: 'whatsapp',
          to: numero,
          type: 'template',
          template: {
            name: plantilla,
            language: { code: 'es_MX' },
            components: variables.length
              ? [{ type: 'body', parameters: variables.map((v) => ({ type: 'text', text: String(v) })) }]
              : []
          }
        }
      : {
          messaging_product: 'whatsapp',
          to: numero,
          type: 'text',
          text: { body: String(mensaje || '') }
        };

    await axios.post(process.env.WHATSAPP_API_URL, payload, {
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      timeout: 10000
    });

    return { enviado: true };
  } catch (err) {
    console.error('[WhatsApp] Error al enviar mensaje:', err.response?.data || err.message);
    return { enviado: false, detalle: err.message };
  }
};

module.exports = {
  estaWhatsAppHabilitado,
  normalizarTelefonoWhatsApp,
  enviarMensajeWhatsApp
};
