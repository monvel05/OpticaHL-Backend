const db = require('../config/db');

/**
 * Middleware de auditoría que registra en `audit_logs` las operaciones de escritura
 * (POST, PUT, PATCH, DELETE) completadas con éxito (HTTP 2xx), omitiendo credenciales
 * y campos sensibles del payload antes de persistirlos (OWASP A09).
 *
 * @param {import('express').Request} req - Petición HTTP entrante.
 * @param {import('express').Response} res - Respuesta HTTP.
 * @param {import('express').NextFunction} next - Siguiente middleware en la cadena.
 */
const auditLogger = async (req, res, next) => {
  res.on('finish', async () => {
    const metodosAfectados = ['POST', 'PUT', 'PATCH', 'DELETE'];

    if (metodosAfectados.includes(req.method) && res.statusCode >= 200 && res.statusCode < 300) {
      try {
        const idUsuario = req.user ? (req.user.id_operador || req.user.id) : null;
        const accion = req.method;
        const rutaAfectada = req.originalUrl;
        const ip = req.ip || req.connection.remoteAddress;

        const copiaBody = req.body && typeof req.body === 'object' ? { ...req.body } : {};
        if (res.locals && res.locals.auditMeta && typeof res.locals.auditMeta === 'object') {
          Object.assign(copiaBody, res.locals.auditMeta);
        }
        const camposSensibles = ['password', 'nueva_password', 'confirmar_password', 'password_hash', 'token'];
        for (const campo of camposSensibles) {
          if (campo in copiaBody) {
            delete copiaBody[campo];
          }
        }

        let detalles = JSON.stringify(copiaBody);
        if (detalles.length > 8192) {
          const resumen = {
            _truncado: true,
            longitud_original: detalles.length,
            entidad: copiaBody.entidad || copiaBody.nombre || copiaBody.folio_orden || undefined,
            cambios: Array.isArray(copiaBody.cambios) ? copiaBody.cambios.slice(0, 20) : undefined,
            es_cambio_precio: copiaBody.es_cambio_precio || undefined,
            total_articulos: Array.isArray(copiaBody.articulos) ? copiaBody.articulos.length : undefined
          };
          detalles = JSON.stringify(resumen);
        }
        const query = `
          INSERT INTO audit_logs (id_usuario, accion, ruta_afectada, detalles, direccion_ip)
          VALUES (?, ?, ?, ?, ?)
        `;

        await db.query(query, [idUsuario, accion, rutaAfectada, detalles, ip]);
      } catch (error) {
        console.error('[Audit] Error crítico al escribir en audit_logs:', error);
      }
    }
  });

  next();
};

module.exports = auditLogger;
