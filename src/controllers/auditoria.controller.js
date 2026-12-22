const pool = require('../config/db');

let columnasAuditCache = null;

/**
 * Detecta dinámicamente los nombres reales de la llave primaria y columna de fecha
 * de `audit_logs` para compatibilidad con distintos esquemas en MySQL.
 */
const obtenerColumnasAudit = async () => {
  if (columnasAuditCache) return columnasAuditCache;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id_audit INT AUTO_INCREMENT PRIMARY KEY,
      id_usuario INT NULL,
      accion VARCHAR(60) NOT NULL,
      ruta_afectada VARCHAR(255) NOT NULL,
      detalles TEXT NULL,
      direccion_ip VARCHAR(64) NULL,
      fecha_hora DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).catch(() => {});

  const [cols] = await pool.query('SHOW COLUMNS FROM audit_logs').catch(() => [[]]);
  const nombres = (cols || []).map((c) => c.Field);
  const pkCol = nombres.find((n) => /^id(_audit|_log)?$/i.test(n)) || nombres[0] || 'id_audit';
  const fechaCol = nombres.find((n) => /(fecha|created|timestamp|hora)/i.test(n)) || null;

  columnasAuditCache = { pkCol, fechaCol, nombres };
  return columnasAuditCache;
};

/**
 * Clasifica una ruta/acción en módulo legible y título descriptivo en español.
 */
const clasificarMovimientoAudit = (accionRaw, rutaRaw, bodyObj) => {
  const accion = String(accionRaw || '').toUpperCase();
  const ruta = String(rutaRaw || '').toLowerCase();

  let modulo = 'GENERAL';
  if (ruta.includes('/articulos')) modulo = 'ARTICULOS';
  else if (ruta.includes('/operadores')) modulo = 'USUARIOS';
  else if (ruta.includes('/inventario')) modulo = 'INVENTARIO';
  else if (ruta.includes('/facturacion')) modulo = 'FACTURACION';
  else if (ruta.includes('/ordenes/reparacion') || ruta.includes('/reparaciones')) modulo = 'REPARACIONES';
  else if (ruta.includes('/ordenes')) modulo = 'VENTAS';
  else if (ruta.includes('/descuento')) modulo = 'DESCUENTOS';
  else if (ruta.includes('/garantias')) modulo = 'GARANTIAS';
  else if (ruta.includes('/proveedores')) modulo = 'PROVEEDORES';
  else if (ruta.includes('/marcas')) modulo = 'MARCAS';
  else if (ruta.includes('/sucursales')) modulo = 'SUCURSALES';
  else if (ruta.includes('/caja')) modulo = 'CAJA';
  else if (ruta.includes('/clientes')) modulo = 'CLIENTES';

  let tipoOperacion = accion;
  if (accion === 'POST') tipoOperacion = 'CREACION';
  else if (accion === 'PUT' || accion === 'PATCH') tipoOperacion = 'MODIFICACION';
  else if (accion === 'DELETE' || ruta.includes('/desactivar') || ruta.includes('/cancel')) tipoOperacion = 'ELIMINACION';

  let titulo = `${tipoOperacion} en ${modulo}`;
  const nombreEntidad =
    bodyObj?.entidad ||
    bodyObj?.nombre ||
    bodyObj?.nombre_completo ||
    bodyObj?.usuario_login ||
    bodyObj?.folio_orden ||
    bodyObj?.codigo ||
    '';

  if (modulo === 'ARTICULOS') {
    if (ruta.includes('/importar-masivo')) titulo = `Importación masiva de artículos (${Array.isArray(bodyObj?.articulos) ? bodyObj.articulos.length : 0})`;
    else if (ruta.includes('/desactivar')) titulo = 'Eliminó / desactivó un artículo';
    else if (ruta.includes('/stock')) titulo = 'Ajustó stock rápido de artículo';
    else if (accion === 'POST') titulo = `Creó artículo${nombreEntidad ? ': ' + nombreEntidad : ''}`;
    else if (accion === 'PUT' || accion === 'PATCH') titulo = `Modificó artículo${nombreEntidad ? ': ' + nombreEntidad : ''}`;
  } else if (modulo === 'USUARIOS') {
    if (ruta.includes('/password')) titulo = 'Cambió contraseña de usuario';
    else if (ruta.includes('/estado') || ruta.includes('/desactivar')) titulo = 'Cambió estado de usuario';
    else if (accion === 'POST') titulo = `Creó usuario${nombreEntidad ? ': ' + nombreEntidad : ''}`;
    else if (accion === 'PUT' || accion === 'PATCH') titulo = `Modificó usuario${nombreEntidad ? ': ' + nombreEntidad : ''}`;
  } else if (modulo === 'INVENTARIO') {
    if (ruta.includes('/stock/')) titulo = 'Modificó existencia en sucursal';
    else if (ruta.includes('/lotes')) titulo = accion === 'DELETE' ? 'Eliminó lote de caducidad' : 'Registró lote de caducidad';
    else if (ruta.includes('traslado') || accion.includes('TRASLADO')) titulo = 'Operación de traslado entre sucursales';
  } else if (modulo === 'FACTURACION') {
    if (ruta.includes('/timbrar')) titulo = 'Timbró factura CFDI';
    else if (ruta.includes('/cancelar')) titulo = 'Canceló factura CFDI';
    else if (ruta.includes('/productos-sat')) titulo = 'Actualizó clave SAT de producto';
  } else if (modulo === 'DESCUENTOS') {
    titulo = accion === 'POST' ? `Creó promoción / descuento${nombreEntidad ? ': ' + nombreEntidad : ''}` : 'Modificó o eliminó descuento';
  } else if (modulo === 'GARANTIAS') {
    titulo = accion === 'POST' ? 'Registró garantía / devolución' : 'Actualizó estado de garantía';
  } else if (modulo === 'VENTAS') {
    if (ruta.includes('/cancel')) titulo = 'Canceló una orden de venta';
    else if (accion === 'POST') titulo = 'Registró orden de venta';
  } else if (modulo === 'PROVEEDORES') {
    titulo = accion === 'POST' ? `Creó proveedor${nombreEntidad ? ': ' + nombreEntidad : ''}` : `Modificó/eliminó proveedor${nombreEntidad ? ': ' + nombreEntidad : ''}`;
  } else if (modulo === 'MARCAS') {
    titulo = accion === 'POST' ? `Creó marca${nombreEntidad ? ': ' + nombreEntidad : ''}` : `Modificó/eliminó marca${nombreEntidad ? ': ' + nombreEntidad : ''}`;
  } else if (modulo === 'SUCURSALES') {
    titulo = accion === 'POST' ? `Creó sucursal${nombreEntidad ? ': ' + nombreEntidad : ''}` : `Modificó sucursal${nombreEntidad ? ': ' + nombreEntidad : ''}`;
  }

  // Extraer cambios destacados (incluyendo precios)
  const cambios = [];
  if (Array.isArray(bodyObj?.cambios) && bodyObj.cambios.length > 0) {
    cambios.push(...bodyObj.cambios);
  } else if (bodyObj && typeof bodyObj === 'object') {
    if (bodyObj.precio_venta !== undefined) cambios.push(`Precio venta: $${Number(bodyObj.precio_venta).toFixed(2)}`);
    if (bodyObj.costo !== undefined && modulo === 'ARTICULOS') cambios.push(`Costo: $${Number(bodyObj.costo).toFixed(2)}`);
    if (bodyObj.nuevo_stock !== undefined) cambios.push(`Nuevo stock: ${bodyObj.nuevo_stock}`);
    if (bodyObj.cantidad_ajuste !== undefined) cambios.push(`Ajuste stock: ${bodyObj.cantidad_ajuste >= 0 ? '+' : ''}${bodyObj.cantidad_ajuste}`);
    if (bodyObj.clave_prod_serv !== undefined) cambios.push(`Clave SAT: ${bodyObj.clave_prod_serv}`);
    if (bodyObj.porcentaje !== undefined) cambios.push(`Descuento: ${bodyObj.porcentaje}%`);
    if (Array.isArray(bodyObj.conceptos)) {
      const preciosFact = bodyObj.conceptos
        .filter((c) => c && c.valorUnitario !== undefined)
        .map((c) => `${c.descripcion || 'Concepto'}: $${Number(c.valorUnitario).toFixed(2)}`);
      if (preciosFact.length > 0) cambios.push(`Conceptos factura: ${preciosFact.join(', ')}`);
    }
  }

  const esCambioPrecio = Boolean(
    bodyObj?.es_cambio_precio ||
    cambios.some((c) => /precio|costo|descuento|valorUnitario/i.test(String(c))) ||
    (modulo === 'DESCUENTOS') ||
    (modulo === 'FACTURACION' && ruta.includes('/timbrar'))
  );

  return { modulo, tipoOperacion, titulo, cambios, esCambioPrecio };
};

/**
 * Obtiene el historial de auditoría enriquecido para el módulo exclusivo de Administrador.
 */
exports.obtenerAuditoria = async (req, res) => {
  try {
    const { pkCol, fechaCol } = await obtenerColumnasAudit();
    const { modulo, id_usuario, q, fecha_inicio, fecha_fin, limit = 120 } = req.query;

    const moduloNorm = String(modulo || 'TODOS').toUpperCase();
    const qNorm = String(q || '').trim().toLowerCase();

    const fechaSelect = fechaCol ? `a.\`${fechaCol}\` AS fecha_evento` : 'NULL AS fecha_evento';
    let query = `
      SELECT a.\`${pkCol}\` AS id_audit,
             a.id_usuario,
             a.accion,
             a.ruta_afectada,
             LEFT(COALESCE(a.detalles, ''), 12000) AS detalles,
             a.direccion_ip,
             ${fechaSelect}
      FROM audit_logs a
      WHERE 1=1
    `;
    const params = [];

    if (id_usuario && id_usuario !== 'TODOS') {
      query += ' AND a.id_usuario = ?';
      params.push(Number(id_usuario));
    }
    if (fechaCol && fecha_inicio) {
      query += ` AND a.\`${fechaCol}\` >= ?`;
      params.push(`${String(fecha_inicio).slice(0, 10)} 00:00:00`);
    }
    if (fechaCol && fecha_fin) {
      query += ` AND a.\`${fechaCol}\` <= ?`;
      params.push(`${String(fecha_fin).slice(0, 10)} 23:59:59`);
    }

    const moduloRutaFiltro = {
      ARTICULOS: '/articulos',
      USUARIOS: '/operadores',
      INVENTARIO: '/inventario',
      FACTURACION: '/facturacion',
      VENTAS: '/ordenes',
      DESCUENTOS: '/descuento',
      GARANTIAS: '/garantias',
      PROVEEDORES: '/proveedores',
      MARCAS: '/marcas',
      SUCURSALES: '/sucursales'
    };
    if (moduloRutaFiltro[moduloNorm]) {
      query += ' AND LOWER(a.ruta_afectada) LIKE ?';
      params.push(`%${moduloRutaFiltro[moduloNorm]}%`);
    }

    const limiteSeguro = Math.max(1, Math.min(250, Number(limit) || 120));
    query += ` ORDER BY a.\`${pkCol}\` DESC LIMIT ?`;
    params.push(limiteSeguro);

    const [[rows], [operadores]] = await Promise.all([
      pool.query(query, params),
      pool.query('SELECT id_operador, nombre_completo, usuario_login FROM operadores').catch(() => [[]])
    ]);

    const opMap = {};
    (operadores || []).forEach((op) => {
      opMap[Number(op.id_operador)] = op;
    });

    let registros = (rows || []).map((row) => {
      let bodyObj = null;
      const rawDetalles = typeof row.detalles === 'string' ? row.detalles : '';
      try {
        if (rawDetalles.trim().startsWith('{')) {
          bodyObj = JSON.parse(rawDetalles);
        }
      } catch {
        bodyObj = null;
      }

      const info = clasificarMovimientoAudit(row.accion, row.ruta_afectada, bodyObj);
      const op = row.id_usuario ? opMap[Number(row.id_usuario)] : null;

      return {
        id_audit: row.id_audit,
        id_usuario: row.id_usuario,
        usuario_nombre: op?.nombre_completo || (row.id_usuario ? `Operador #${row.id_usuario}` : 'Sistema'),
        usuario_login: op?.usuario_login || '',
        accion: row.accion,
        tipo_operacion: info.tipoOperacion,
        modulo: info.modulo,
        titulo: info.titulo,
        cambios: info.cambios,
        es_cambio_precio: info.esCambioPrecio,
        ruta_afectada: row.ruta_afectada,
        direccion_ip: row.direccion_ip || 'N/A',
        fecha_evento: row.fecha_evento,
        detalles_json: bodyObj,
        detalles_texto: bodyObj ? '' : rawDetalles.slice(0, 600)
      };
    });

    if (moduloNorm === 'SOLO_PRECIOS') {
      registros = registros.filter((r) => r.es_cambio_precio);
    } else if (moduloNorm !== 'TODOS') {
      registros = registros.filter((r) => r.modulo === moduloNorm);
    }

    if (qNorm) {
      registros = registros.filter((r) =>
        r.titulo.toLowerCase().includes(qNorm) ||
        r.usuario_nombre.toLowerCase().includes(qNorm) ||
        r.usuario_login.toLowerCase().includes(qNorm) ||
        r.ruta_afectada.toLowerCase().includes(qNorm) ||
        r.cambios.join(' ').toLowerCase().includes(qNorm) ||
        (r.detalles_texto ? r.detalles_texto.toLowerCase().includes(qNorm) : JSON.stringify(r.detalles_json || '').toLowerCase().includes(qNorm))
      );
    }

    res.status(200).json({
      success: true,
      data: registros,
      operadores: operadores || []
    });
  } catch (error) {
    console.error('[Auditoria] Error al consultar audit_logs:', error);
    res.status(500).json({ success: false, message: 'Error al consultar historial de auditoría.', detalle: error.message });
  }
};
