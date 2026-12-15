const jwt = require('jsonwebtoken');

const generarToken = (overrides = {}, options = { expiresIn: '1h' }) => {
  const payload = {
    id_operador: 1,
    nombre: 'Operador Prueba',
    usuario: 'admin_test',
    id_sucursal: 'HL01',
    roles: ['ADMINISTRADOR'],
    ...overrides
  };
  return jwt.sign(payload, process.env.JWT_SECRET, options);
};

const generarTokenExpirado = (overrides = {}) => {
  return generarToken(overrides, { expiresIn: '-10s' });
};

const generarTokenSecretoInvalido = (overrides = {}) => {
  const payload = {
    id_operador: 99,
    usuario: 'atacante',
    roles: ['ADMINISTRADOR'],
    ...overrides
  };
  return jwt.sign(payload, 'clave_falsa_de_atacante', { expiresIn: '1h' });
};

module.exports = {
  generarToken,
  generarTokenExpirado,
  generarTokenSecretoInvalido
};
