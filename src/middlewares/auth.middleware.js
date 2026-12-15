const jwt = require('jsonwebtoken');
const pool = require('../config/db');

const verifyToken = async (req, res, next) => {
    let token = null;
    const authHeader = req.header('Authorization');

    // Extracto de Bearer Header (no aceptar token en query string para evitar fugas en logs)
    if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.split(' ')[1];
    }

    // Si no hay token, rechazamos la petición silenciosamente (sin ensuciar la consola)
    if (!token) {
        return res.status(401).json({ message: "Acceso Denegado. Token requerido." });
    }

    if (!process.env.JWT_SECRET) {
        console.error('❌ JWT_SECRET no configurado.');
        return res.status(500).json({ message: "Error de configuración de autenticación." });
    }

    try {
        const verified = jwt.verify(token, process.env.JWT_SECRET);

        // Revocación inmediata de sesiones mediante token_version y estado activo (OWASP A07)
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
                        message: "Sesión revocada o usuario inactivo. Inicia sesión nuevamente."
                    });
                }
            } catch (dbErr) {
                // Si la columna aún no existe antes de correr la migración, no tumbar el servicio en caliente
                if (dbErr && dbErr.code !== 'ER_BAD_FIELD_ERROR') {
                    console.error('⚠️ Error validando estado de sesión:', dbErr.message);
                    return res.status(500).json({ message: "Error al validar la sesión activa." });
                }
            }
        }

        req.user = verified;
        next();
    } catch (error) {
        // Mantenemos solo el log cuando el token sea FALSO o haya EXPIRADO para depurar intentos de hackeo o sesiones caducadas
        console.log('⚠️ TOKEN INVÁLIDO O EXPIRADO:', error.message);
        return res.status(401).json({ message: "Token inválido o expirado. Inicia sesión nuevamente." });
    }
};

module.exports = { verifyToken };