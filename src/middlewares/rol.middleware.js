/**
 * Fábrica de middleware de autorización basada en roles (RBAC).
 * Normaliza los roles del token JWT y los roles autorizados de la ruta
 * para evitar discrepancias de formato o mayúsculas/minúsculas.
 *
 * @param {string[]} rolesPermitidos - Lista de roles autorizados para acceder al endpoint.
 * @returns {import('express').RequestHandler} Middleware de validación de permisos.
 */
const checkRole = (rolesPermitidos) => {
  return (req, res, next) => {
    if (!req.user || !req.user.roles) {
      return res.status(403).json({
        message: 'Acceso denegado. Permisos no encontrados en la sesión.'
      });
    }

    const userRoles = Array.isArray(req.user.roles) ? req.user.roles : [req.user.roles];
    const rolesUsuarioNormalizados = userRoles.map((rol) => rol.toUpperCase().trim());
    const rolesRutaNormalizados = rolesPermitidos.map((rol) => rol.toUpperCase().trim());

    const tienePermiso = rolesUsuarioNormalizados.some((rol) => rolesRutaNormalizados.includes(rol));

    if (!tienePermiso) {
      return res.status(403).json({
        message: 'Acceso denegado. No tienes los permisos necesarios para esta acción.'
      });
    }

    next();
  };
};

module.exports = { checkRole };
