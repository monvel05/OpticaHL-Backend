// src/utils/securityHelpers.js

const RFC_REGEX = /^([A-ZÑ&]{3,4})(\d{6})([A-Z\d]{3})$/i;
const CP_REGEX = /^\d{5}$/;

/**
 * Validación de correo en tiempo lineal O(n) inmune a ReDoS (CodeQL js/polynomial-redos).
 */
const esEmailValido = (email) => {
  if (typeof email !== 'string') return false;
  const valor = email.trim();
  if (valor.length === 0 || valor.length > 254 || /\s/.test(valor)) return false;

  const partes = valor.split('@');
  if (partes.length !== 2) return false;

  const [local, dominio] = partes;
  if (!local || local.length > 64 || !dominio || dominio.length > 253) return false;
  if (!dominio.includes('.') || dominio.startsWith('.') || dominio.endsWith('.')) return false;

  const etiquetas = dominio.split('.');
  return etiquetas.every((et) => et.length > 0 && et.length <= 63 && /^[a-zA-Z0-9-]+$/.test(et));
};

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
  esEmailValido,
  esAdministrador,
  resolverSucursalOperativa,
  resolverOperadorId,
  sanitizarPaginacion
};
