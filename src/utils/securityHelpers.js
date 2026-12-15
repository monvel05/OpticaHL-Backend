// src/utils/securityHelpers.js

const RFC_REGEX = /^([A-ZÑ&]{3,4})(\d{6})([A-Z\d]{3})$/i;
const CP_REGEX = /^\d{5}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const esAdministrador = (user) => {
  if (!user || !user.roles) return false;
  const roles = Array.isArray(user.roles) ? user.roles : [user.roles];
  return roles.some((r) => String(r).toUpperCase().trim() === 'ADMINISTRADOR');
};

/**
 * En operaciones de escritura financiera/operativa:
 * - Si el usuario es ADMINISTRADOR, puede especificar otra sucursal en el body.
 * - Si NO es ADMINISTRADOR, siempre se fuerza la sucursal del JWT (req.user.id_sucursal).
 */
const resolverSucursalOperativa = (req, bodySucursal, fallback = 'HL01') => {
  const jwtSucursal = req.user?.id_sucursal;
  if (esAdministrador(req.user)) {
    return bodySucursal || jwtSucursal || fallback;
  }
  return jwtSucursal || fallback;
};

/**
 * Obtiene el id_operador siempre desde el JWT verificado para evitar suplantación en req.body.
 */
const resolverOperadorId = (req, bodyOperadorId = null, fallback = 1) => {
  const jwtOperador = req.user?.id_operador || req.user?.id;
  if (jwtOperador) return jwtOperador;
  if (esAdministrador(req.user) && bodyOperadorId) return bodyOperadorId;
  return fallback;
};

/**
 * Limita page y limit para prevenir DoS por consultas sin tope (OWASP A04).
 */
const sanitizarPaginacion = (query = {}, defaultLimit = 50, maxLimit = 100) => {
  const rawPage = parseInt(query.page, 10);
  const rawLimit = parseInt(query.limit, 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, maxLimit)
    : defaultLimit;
  const offset = (page - 1) * limit;
  return { page, limit, offset };
};

module.exports = {
  RFC_REGEX,
  CP_REGEX,
  EMAIL_REGEX,
  esAdministrador,
  resolverSucursalOperativa,
  resolverOperadorId,
  sanitizarPaginacion
};
