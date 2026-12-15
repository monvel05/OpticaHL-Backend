const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const pool = require('../config/db');

/**
 * Autentica a un operador mediante usuario, contraseña (bcrypt) y sucursal activa.
 * Emite un JWT firmado con vigencia de 8 horas que incluye roles y `token_version`
 * para soportar revocación inmediata de sesiones.
 *
 * @param {import('express').Request} req - Petición con `{ usuario, password, sucursal_actual }`.
 * @param {import('express').Response} res - Respuesta con el token JWT y perfil del operador.
 * @returns {Promise<void>}
 */
const login = async (req, res) => {
  const { usuario, password, sucursal_actual } = req.body;

  if (!usuario || !password || !sucursal_actual) {
    return res.status(400).json({ message: 'Faltan credenciales o sucursal.' });
  }

  try {
    const [usuarios] = await pool.query(
      `SELECT o.id_operador, o.nombre_completo, o.usuario_login, o.password_hash,
              o.id_sucursal, o.activo, COALESCE(o.token_version, 1) AS token_version,
              GROUP_CONCAT(r.nombre_rol) AS roles
       FROM operadores o
       LEFT JOIN operador_roles opr ON o.id_operador = opr.id_operador
       LEFT JOIN roles r ON opr.id_rol = r.id_rol
       WHERE o.usuario_login = ? AND o.activo = 1
       GROUP BY o.id_operador`,
      [usuario]
    );

    if (usuarios.length === 0) {
      return res.status(401).json({ message: 'Credenciales inválidas.' });
    }

    const operador = usuarios[0];

    const [sucursales] = await pool.query(
      'SELECT id_sucursal, activo FROM sucursales WHERE id_sucursal = ? AND activo = 1',
      [sucursal_actual]
    );

    if (sucursales.length === 0) {
      return res.status(400).json({ message: 'La sucursal seleccionada no existe o está inactiva.' });
    }

    const passwordValido = await bcrypt.compare(password, operador.password_hash);
    if (!passwordValido) {
      return res.status(401).json({ message: 'Credenciales inválidas.' });
    }

    const rolesArray = operador.roles
      ? operador.roles.split(',').map((r) => r.trim()).filter(Boolean)
      : [];

    if (rolesArray.length === 0) {
      return res.status(403).json({
        message: 'El operador no tiene roles asignados. Contacte al administrador.'
      });
    }

    const payload = {
      id_operador: operador.id_operador,
      nombre: operador.nombre_completo,
      usuario: operador.usuario_login,
      id_sucursal: sucursal_actual,
      roles: rolesArray,
      token_version: Number(operador.token_version ?? 1)
    };

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      console.error('[Auth] JWT_SECRET no está configurado en las variables de entorno.');
      return res.status(500).json({ message: 'Error de configuración del servidor de autenticación.' });
    }

    const token = jwt.sign(payload, secret, { expiresIn: '8h' });

    return res.status(200).json({
      message: 'Autenticación exitosa.',
      token,
      operador: {
        id_operador: operador.id_operador,
        nombre: operador.nombre_completo,
        nombre_completo: operador.nombre_completo,
        usuario: operador.usuario_login,
        usuario_login: operador.usuario_login,
        id_sucursal: sucursal_actual,
        roles: rolesArray
      }
    });
  } catch (error) {
    console.error('[Auth] Error en login:', error);
    return res.status(500).json({
      message: 'Error interno en el servidor de autenticación.',
      detalle: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

module.exports = { login };
