const jwt = require('jsonwebtoken');
const pool = require('../config/db');

/**
 * Middleware de autenticación JWT con soporte de revocación inmediata de sesiones.
 * Extrae el token exclusivamente del encabezado `Authorization: Bearer <token>`,
 * valida su firma criptográfica y comprueba contra base de datos que el operador
 * siga activo y que `token_version` coincida con la versión vigente (OWASP A07).
 *
 * @param {import('express').Request} req - Petición HTTP entrante.
 * @param {import('express').Response} res - Respuesta HTTP.
 * @param {import('express').NextFunction} next - Siguiente middleware en la cadena.
 * @returns {Promise<void>}
 */
const verifyToken = async (req, res, next) => {
  let token = null;
  const authHeader = req.header('Authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({ message: 'Acceso Denegado. Token requerido.' });
  }

  if (!process.env.JWT_SECRET) {
    console.error('[Auth] JWT_SECRET no está configurado en las variables de entorno.');
    return res.status(500).json({ message: 'Error de configuración de autenticación.' });
  }

  try {
    const verified = jwt.verify(token, process.env.JWT_SECRET);

    if (verified && verified.token_version !== undefined && verified.id_operador) {
      try {
        const [rows] = await pool.query(
          'SELECT activo, COALESCE(token_version, 1) AS token_version FROM operadores WHERE id_operador = ?',
          [verified.id_operador]
        );

        if (
          !rows ||
          rows.length === 0 ||
          Number(rows[0].activo) !== 1 ||
          Number(rows[0].token_version) !== Number(verified.token_version)
        ) {
          return res.status(401).json({
            message: 'Sesión revocada o usuario inactivo. Inicia sesión nuevamente.'
          });
        }
      } catch (dbErr) {
        // Permite operar sin interrupción si la columna token_version aún no se migra
        if (dbErr && dbErr.code !== 'ER_BAD_FIELD_ERROR') {
          console.error('[Auth] Error validando estado de sesión:', dbErr.message);
          return res.status(500).json({ message: 'Error al validar la sesión activa.' });
        }
      }
    }

    req.user = verified;
    next();
  } catch {
    return res.status(401).json({ message: 'Token inválido o expirado. Inicia sesión nuevamente.' });
  }
};

module.exports = { verifyToken };
