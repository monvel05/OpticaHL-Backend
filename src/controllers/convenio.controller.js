const pool = require('../config/db');
const {
  MODALIDADES_VALIDAS,
  TIPOS_BENEFICIO_VALIDOS,
  FRECUENCIAS_VALIDAS,
  asegurarTablasConvenios,
  resolverDiasCredito,
  calcularAplicacionConvenio
} = require('../utils/convenioHelper');
const { resolverOperadorId, esEmailValido } = require('../utils/securityHelpers');

const calcularEstadoActualSQL = `
  CASE
    WHEN c.estatus = 'TERMINADO' THEN 'TERMINADO'
    WHEN c.estatus = 'PAUSADO' THEN 'PAUSADO'
    WHEN CURDATE() < c.fecha_inicio THEN 'PROGRAMADO'
    WHEN CURDATE() > c.fecha_fin THEN 'VENCIDO'
    ELSE 'VIGENTE'
  END
`;

/**
 * Valida los campos de creación/edición de un convenio empresarial.
 */
const validarPayloadConvenio = (body) => {
  const {
    nombre_empresa,
    contacto_email,
    modalidad_financiera = 'ABSORBIDO_OPTICA',
    tipo_beneficio = 'DESCUENTO_PORCENTAJE',
    valor_beneficio = 0,
    frecuencia_pago = 'NO_APLICA',
    dias_credito = 0,
    limite_usos_cliente = 1,
    fecha_inicio,
    fecha_fin
  } = body || {};

  if (!nombre_empresa || !String(nombre_empresa).trim()) {
    return 'El nombre de la empresa o institución es obligatorio.';
  }

  if (contacto_email && !esEmailValido(String(contacto_email))) {
    return 'El correo de contacto no tiene un formato válido.';
  }

  const modalidad = String(modalidad_financiera).toUpperCase().trim();
  if (!MODALIDADES_VALIDAS.has(modalidad)) {
    return 'La modalidad financiera debe ser ABSORBIDO_OPTICA o CREDITO_EMPRESA.';
  }

  const tipo = String(tipo_beneficio).toUpperCase().trim();
  if (!TIPOS_BENEFICIO_VALIDOS.has(tipo)) {
    return 'El tipo de beneficio debe ser DESCUENTO_PORCENTAJE, SUBSIDIO_TOPE o CORTESIA_100.';
  }

  const valor = Number(valor_beneficio);
  if (tipo === 'DESCUENTO_PORCENTAJE' && (!Number.isFinite(valor) || valor <= 0 || valor > 100)) {
    return 'El porcentaje de descuento debe ser mayor a 0 y menor o igual a 100.';
  }
  if (tipo === 'SUBSIDIO_TOPE' && (!Number.isFinite(valor) || valor <= 0)) {
    return 'El monto tope del subsidio debe ser mayor a $0.';
  }

  const freq = String(frecuencia_pago).toUpperCase().trim();
  if (modalidad === 'CREDITO_EMPRESA' && (!FRECUENCIAS_VALIDAS.has(freq) || freq === 'NO_APLICA')) {
    return 'Selecciona un periodo de pago válido (SEMANAL, QUINCENAL, MENSUAL, ANUAL, etc.).';
  }
  if (modalidad === 'CREDITO_EMPRESA' && freq === 'PERSONALIZADO') {
    const dias = parseInt(dias_credito, 10);
    if (!Number.isFinite(dias) || dias <= 0 || dias > 1825) {
      return 'Los días de crédito personalizados deben estar entre 1 y 1825.';
    }
  }

  const limite = parseInt(limite_usos_cliente, 10);
  if (!Number.isFinite(limite) || limite < 0) {
    return 'El límite de usos por cliente debe ser 0 (ilimitado) o un entero positivo.';
  }

  if (!fecha_inicio || !fecha_fin) {
    return 'Las fechas de inicio y fin del convenio son obligatorias.';
  }
  const inicio = new Date(fecha_inicio);
  const fin = new Date(fecha_fin);
  if (Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime()) || fin < inicio) {
    return 'Las fechas de vigencia son inválidas o la fecha de fin es anterior a la de inicio.';
  }

  return null;
};

/**
 * Normaliza y valida el arreglo opcional de reglas específicas por categoría/producto.
 */
const sanitizarReglas = (reglas) => {
  if (!Array.isArray(reglas)) return [];
  return reglas
    .filter((r) => r && (r.tipo_aplicacion === 'CATEGORIA' || r.tipo_aplicacion === 'PRODUCTO'))
    .map((r) => {
      const tipoBenef = TIPOS_BENEFICIO_VALIDOS.has(String(r.tipo_beneficio).toUpperCase())
        ? String(r.tipo_beneficio).toUpperCase()
        : 'DESCUENTO_PORCENTAJE';
      const val = tipoBenef === 'CORTESIA_100' ? 100 : Math.max(0, Number(r.valor_beneficio || 0));
      return {
        tipo_aplicacion: r.tipo_aplicacion,
        categoria: r.tipo_aplicacion === 'CATEGORIA' ? String(r.categoria || '').toUpperCase().trim() : null,
        id_articulo: r.tipo_aplicacion === 'PRODUCTO' && r.id_articulo ? parseInt(r.id_articulo, 10) : null,
        tipo_beneficio: tipoBenef,
        valor_beneficio: val
      };
    })
    .filter((r) => (r.tipo_aplicacion === 'CATEGORIA' && r.categoria) || (r.tipo_aplicacion === 'PRODUCTO' && r.id_articulo));
};

// 1. Obtener todos los convenios con métricas agregadas y reglas
const obtenerTodos = async (req, res) => {
  try {
    await asegurarTablasConvenios();

    const [convenios] = await pool.query(`
      SELECT
        c.*,
        ${calcularEstadoActualSQL} AS estado_actual,
        COALESCE(COUNT(DISTINCT CASE WHEN oc.estatus_cobro_empresa != 'CANCELADO' THEN oc.folio_orden END), 0) AS total_ordenes,
        COALESCE(SUM(CASE WHEN oc.estatus_cobro_empresa != 'CANCELADO' THEN oc.monto_beneficio ELSE 0 END), 0) AS total_beneficio_otorgado,
        COALESCE(SUM(CASE WHEN oc.estatus_cobro_empresa != 'CANCELADO' THEN oc.monto_copago_paciente ELSE 0 END), 0) AS total_copago_pacientes,
        COALESCE(SUM(CASE WHEN oc.estatus_cobro_empresa IN ('PENDIENTE', 'FACTURADO') THEN oc.monto_credito_empresa ELSE 0 END), 0) AS saldo_pendiente_empresa,
        COALESCE(SUM(CASE WHEN oc.estatus_cobro_empresa = 'PAGADO' THEN oc.monto_credito_empresa ELSE 0 END), 0) AS total_pagado_empresa
      FROM convenios c
      LEFT JOIN orden_convenios oc ON oc.id_convenio = c.id_convenio
      GROUP BY c.id_convenio
      ORDER BY FIELD(c.estatus, 'ACTIVO', 'PAUSADO', 'TERMINADO'), c.id_convenio DESC
    `);

    const [reglas] = await pool.query(`
      SELECT r.*, a.nombre AS articulo_nombre
      FROM convenio_reglas r
      LEFT JOIN articulos a ON r.id_articulo = a.id_articulo
      ORDER BY r.id_regla ASC
    `).catch(() => [[]]);

    const reglasPorConvenio = new Map();
    for (const r of reglas || []) {
      if (!reglasPorConvenio.has(r.id_convenio)) reglasPorConvenio.set(r.id_convenio, []);
      reglasPorConvenio.get(r.id_convenio).push(r);
    }

    const datos = (convenios || []).map((c) => ({
      ...c,
      reglas: reglasPorConvenio.get(c.id_convenio) || []
    }));

    res.json({ exito: true, datos });
  } catch (error) {
    console.error('[Convenios] Error al obtener convenios:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al obtener los convenios.' });
  }
};

// 2. Obtener convenios vigentes el día de hoy (para Mostrador / Carrito / Cotizador)
const obtenerVigentes = async (req, res) => {
  try {
    await asegurarTablasConvenios();

    const [vigentes] = await pool.query(`
      SELECT c.*
      FROM convenios c
      WHERE c.estatus = 'ACTIVO'
        AND CURDATE() BETWEEN c.fecha_inicio AND c.fecha_fin
      ORDER BY c.nombre_empresa ASC
    `);

    const ids = (vigentes || []).map((c) => c.id_convenio);
    let reglas = [];
    if (ids.length > 0) {
      [reglas] = await pool.query(
        `SELECT r.*, a.nombre AS articulo_nombre
         FROM convenio_reglas r
         LEFT JOIN articulos a ON r.id_articulo = a.id_articulo
         WHERE r.id_convenio IN (?)`,
        [ids]
      ).catch(() => [[]]);
    }

    const reglasMap = new Map();
    for (const r of reglas || []) {
      if (!reglasMap.has(r.id_convenio)) reglasMap.set(r.id_convenio, []);
      reglasMap.get(r.id_convenio).push(r);
    }

    const datos = (vigentes || []).map((c) => ({
      ...c,
      reglas: reglasMap.get(c.id_convenio) || []
    }));

    res.json({ exito: true, datos });
  } catch (error) {
    console.error('[Convenios] Error al obtener vigentes:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al obtener convenios vigentes.' });
  }
};

// 3. Validar si un cliente puede usar un convenio (vigencia y límite de usos)
const validarUsoCliente = async (req, res) => {
  const { id } = req.params;
  const { id_cliente } = req.query;

  try {
    await asegurarTablasConvenios();
    const [rows] = await pool.query(
      `SELECT c.*, ${calcularEstadoActualSQL} AS estado_actual
       FROM convenios c
       WHERE c.id_convenio = ? LIMIT 1`,
      [id]
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'Convenio no encontrado.' });
    }

    const conv = rows[0];
    if (conv.estado_actual !== 'VIGENTE') {
      return res.status(400).json({
        exito: false,
        valido: false,
        mensaje: `El convenio "${conv.nombre_empresa}" no está vigente actualmente (Estado: ${conv.estado_actual}).`
      });
    }

    let usosRealizados = 0;
    if (id_cliente && Number(conv.limite_usos_cliente) > 0) {
      const [[conteo]] = await pool.query(
        `SELECT COUNT(*) AS total
         FROM orden_convenios oc
         JOIN orden o ON oc.folio_orden = o.folio_orden
         WHERE oc.id_convenio = ?
           AND oc.id_cliente = ?
           AND o.estatus != 'CANCELADA'
           AND DATE(o.fecha_emision) BETWEEN ? AND ?`,
        [id, id_cliente, conv.fecha_inicio, conv.fecha_fin]
      );
      usosRealizados = Number(conteo?.total || 0);
      if (usosRealizados >= Number(conv.limite_usos_cliente)) {
        return res.status(400).json({
          exito: false,
          valido: false,
          usos_realizados: usosRealizados,
          limite: conv.limite_usos_cliente,
          mensaje: `Este paciente ya alcanzó el límite de ${conv.limite_usos_cliente} uso(s) permitido(s) en este convenio.`
        });
      }
    }

    res.json({
      exito: true,
      valido: true,
      usos_realizados: usosRealizados,
      limite: conv.limite_usos_cliente
    });
  } catch (error) {
    console.error('[Convenios] Error al validar uso de cliente:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al validar elegibilidad del convenio.' });
  }
};

// 4. Crear nuevo convenio
const crear = async (req, res) => {
  const errorValidacion = validarPayloadConvenio(req.body);
  if (errorValidacion) {
    return res.status(400).json({ exito: false, mensaje: errorValidacion });
  }

  const {
    nombre_empresa,
    rfc,
    contacto_nombre,
    contacto_telefono,
    contacto_email,
    modalidad_financiera = 'ABSORBIDO_OPTICA',
    tipo_beneficio = 'DESCUENTO_PORCENTAJE',
    valor_beneficio = 0,
    frecuencia_pago = 'NO_APLICA',
    dias_credito = 0,
    limite_usos_cliente = 1,
    requiere_num_empleado = true,
    acumulable_promociones = false,
    fecha_inicio,
    fecha_fin,
    observaciones,
    reglas = []
  } = req.body;

  const modalidad = String(modalidad_financiera).toUpperCase().trim();
  const tipo = String(tipo_beneficio).toUpperCase().trim();
  const freq = modalidad === 'CREDITO_EMPRESA'
    ? String(frecuencia_pago || 'MENSUAL').toUpperCase().trim()
    : 'NO_APLICA';
  const diasFinal = resolverDiasCredito(modalidad, freq, dias_credito);
  const valorFinal = tipo === 'CORTESIA_100' ? 100 : Number(valor_beneficio || 0);
  const reglasLimpias = sanitizarReglas(reglas);

  const connection = await pool.getConnection();
  try {
    await asegurarTablasConvenios(connection);
    await connection.beginTransaction();

    const [resultado] = await connection.query(
      `INSERT INTO convenios (
        nombre_empresa, rfc, contacto_nombre, contacto_telefono, contacto_email,
        modalidad_financiera, tipo_beneficio, valor_beneficio,
        frecuencia_pago, dias_credito, limite_usos_cliente,
        requiere_num_empleado, acumulable_promociones,
        fecha_inicio, fecha_fin, estatus, observaciones
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVO', ?)`,
      [
        String(nombre_empresa).trim(),
        rfc ? String(rfc).trim().toUpperCase() : null,
        contacto_nombre ? String(contacto_nombre).trim() : null,
        contacto_telefono ? String(contacto_telefono).trim() : null,
        contacto_email ? String(contacto_email).trim() : null,
        modalidad,
        tipo,
        valorFinal,
        freq,
        diasFinal,
        parseInt(limite_usos_cliente, 10) || 0,
        requiere_num_empleado ? 1 : 0,
        acumulable_promociones ? 1 : 0,
        fecha_inicio,
        fecha_fin,
        observaciones ? String(observaciones).trim() : null
      ]
    );

    const idConvenio = resultado.insertId;
    for (const r of reglasLimpias) {
      await connection.query(
        `INSERT INTO convenio_reglas (id_convenio, tipo_aplicacion, categoria, id_articulo, tipo_beneficio, valor_beneficio)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [idConvenio, r.tipo_aplicacion, r.categoria, r.id_articulo, r.tipo_beneficio, r.valor_beneficio]
      );
    }

    await connection.commit();
    res.status(201).json({
      exito: true,
      mensaje: 'Convenio empresarial creado correctamente.',
      id_convenio: idConvenio
    });
  } catch (error) {
    await connection.rollback();
    console.error('[Convenios] Error al crear convenio:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al guardar el convenio.' });
  } finally {
    connection.release();
  }
};

// 5. Editar un convenio existente (solo si no está TERMINADO)
const actualizar = async (req, res) => {
  const { id } = req.params;
  const errorValidacion = validarPayloadConvenio(req.body);
  if (errorValidacion) {
    return res.status(400).json({ exito: false, mensaje: errorValidacion });
  }

  const {
    nombre_empresa,
    rfc,
    contacto_nombre,
    contacto_telefono,
    contacto_email,
    modalidad_financiera = 'ABSORBIDO_OPTICA',
    tipo_beneficio = 'DESCUENTO_PORCENTAJE',
    valor_beneficio = 0,
    frecuencia_pago = 'NO_APLICA',
    dias_credito = 0,
    limite_usos_cliente = 1,
    requiere_num_empleado = true,
    acumulable_promociones = false,
    fecha_inicio,
    fecha_fin,
    observaciones,
    reglas
  } = req.body;

  const modalidad = String(modalidad_financiera).toUpperCase().trim();
  const tipo = String(tipo_beneficio).toUpperCase().trim();
  const freq = modalidad === 'CREDITO_EMPRESA'
    ? String(frecuencia_pago || 'MENSUAL').toUpperCase().trim()
    : 'NO_APLICA';
  const diasFinal = resolverDiasCredito(modalidad, freq, dias_credito);
  const valorFinal = tipo === 'CORTESIA_100' ? 100 : Number(valor_beneficio || 0);

  const connection = await pool.getConnection();
  try {
    await asegurarTablasConvenios(connection);
    await connection.beginTransaction();

    const [existentes] = await connection.query(
      'SELECT estatus FROM convenios WHERE id_convenio = ? FOR UPDATE',
      [id]
    );
    if (!existentes || existentes.length === 0) {
      await connection.rollback();
      return res.status(404).json({ exito: false, mensaje: 'Convenio no encontrado.' });
    }
    if (existentes[0].estatus === 'TERMINADO') {
      await connection.rollback();
      return res.status(400).json({
        exito: false,
        mensaje: 'No se puede editar un convenio que ya fue terminado definitivamente.'
      });
    }

    await connection.query(
      `UPDATE convenios SET
        nombre_empresa = ?, rfc = ?, contacto_nombre = ?, contacto_telefono = ?, contacto_email = ?,
        modalidad_financiera = ?, tipo_beneficio = ?, valor_beneficio = ?,
        frecuencia_pago = ?, dias_credito = ?, limite_usos_cliente = ?,
        requiere_num_empleado = ?, acumulable_promociones = ?,
        fecha_inicio = ?, fecha_fin = ?, observaciones = ?
       WHERE id_convenio = ?`,
      [
        String(nombre_empresa).trim(),
        rfc ? String(rfc).trim().toUpperCase() : null,
        contacto_nombre ? String(contacto_nombre).trim() : null,
        contacto_telefono ? String(contacto_telefono).trim() : null,
        contacto_email ? String(contacto_email).trim() : null,
        modalidad,
        tipo,
        valorFinal,
        freq,
        diasFinal,
        parseInt(limite_usos_cliente, 10) || 0,
        requiere_num_empleado ? 1 : 0,
        acumulable_promociones ? 1 : 0,
        fecha_inicio,
        fecha_fin,
        observaciones ? String(observaciones).trim() : null,
        id
      ]
    );

    if (Array.isArray(reglas)) {
      const reglasLimpias = sanitizarReglas(reglas);
      await connection.query('DELETE FROM convenio_reglas WHERE id_convenio = ?', [id]);
      for (const r of reglasLimpias) {
        await connection.query(
          `INSERT INTO convenio_reglas (id_convenio, tipo_aplicacion, categoria, id_articulo, tipo_beneficio, valor_beneficio)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [id, r.tipo_aplicacion, r.categoria, r.id_articulo, r.tipo_beneficio, r.valor_beneficio]
        );
      }
    }

    await connection.commit();
    res.json({ exito: true, mensaje: 'Convenio actualizado correctamente.' });
  } catch (error) {
    await connection.rollback();
    console.error('[Convenios] Error al actualizar convenio:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al actualizar el convenio.' });
  } finally {
    connection.release();
  }
};

// 6. Pausar / Reactivar convenio (no permite reactivar uno ya TERMINADO)
const cambiarEstado = async (req, res) => {
  const { id } = req.params;
  try {
    await asegurarTablasConvenios();
    const [rows] = await pool.query('SELECT estatus FROM convenios WHERE id_convenio = ? LIMIT 1', [id]);
    if (!rows || rows.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'Convenio no encontrado.' });
    }
    if (rows[0].estatus === 'TERMINADO') {
      return res.status(400).json({
        exito: false,
        mensaje: 'Este convenio ya fue terminado y no puede reactivarse.'
      });
    }

    const nuevoEstatus = rows[0].estatus === 'ACTIVO' ? 'PAUSADO' : 'ACTIVO';
    await pool.query('UPDATE convenios SET estatus = ? WHERE id_convenio = ?', [nuevoEstatus, id]);
    res.json({
      exito: true,
      estatus: nuevoEstatus,
      mensaje: nuevoEstatus === 'ACTIVO' ? 'Convenio reactivado.' : 'Convenio pausado.'
    });
  } catch (error) {
    console.error('[Convenios] Error al cambiar estado:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al cambiar el estado del convenio.' });
  }
};

// 7. Terminar convenio definitivamente (cierra vigencia y conserva historial intacto)
const terminar = async (req, res) => {
  const { id } = req.params;
  const { motivo_terminacion } = req.body || {};

  try {
    await asegurarTablasConvenios();
    const [rows] = await pool.query('SELECT estatus FROM convenios WHERE id_convenio = ? LIMIT 1', [id]);
    if (!rows || rows.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'Convenio no encontrado.' });
    }
    if (rows[0].estatus === 'TERMINADO') {
      return res.status(400).json({ exito: false, mensaje: 'El convenio ya estaba terminado.' });
    }

    await pool.query(
      `UPDATE convenios
       SET estatus = 'TERMINADO',
           fecha_terminacion = NOW(),
           motivo_terminacion = ?
       WHERE id_convenio = ?`,
      [motivo_terminacion ? String(motivo_terminacion).trim().slice(0, 255) : 'Terminado por administrador', id]
    );

    res.json({ exito: true, mensaje: 'Convenio terminado correctamente. El historial de órdenes se conserva.' });
  } catch (error) {
    console.error('[Convenios] Error al terminar convenio:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al terminar el convenio.' });
  }
};

// 8. Obtener estado de cuenta, órdenes y pagos de un convenio
const obtenerDetalleYOrdenes = async (req, res) => {
  const { id } = req.params;

  try {
    await asegurarTablasConvenios();
    const [convRows] = await pool.query(
      `SELECT c.*, ${calcularEstadoActualSQL} AS estado_actual
       FROM convenios c WHERE c.id_convenio = ? LIMIT 1`,
      [id]
    );
    if (!convRows || convRows.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'Convenio no encontrado.' });
    }

    const [ordenes] = await pool.query(
      `SELECT
         oc.*,
         o.fecha_emision,
         o.estatus AS estatus_orden,
         o.id_sucursal,
         COALESCE(cl.nombre_completo, 'Cliente General') AS cliente_nombre,
         COALESCE(cl.telefono, cl.celular) AS cliente_telefono
       FROM orden_convenios oc
       JOIN orden o ON oc.folio_orden = o.folio_orden
       LEFT JOIN clientes cl ON oc.id_cliente = cl.id_cliente
       WHERE oc.id_convenio = ?
       ORDER BY o.fecha_emision DESC`,
      [id]
    );

    const [pagosEmpresa] = await pool.query(
      `SELECT p.*, op.nombre_completo AS operador_nombre
       FROM convenio_pagos_empresa p
       LEFT JOIN operadores op ON p.id_operador = op.id_operador
       WHERE p.id_convenio = ?
       ORDER BY p.fecha_pago DESC`,
      [id]
    );

    const resumen = (ordenes || []).reduce(
      (acc, row) => {
        if (row.estatus_cobro_empresa === 'CANCELADO' || row.estatus_orden === 'CANCELADA') return acc;
        acc.total_ordenes += 1;
        acc.subtotal_lista += Number(row.subtotal_lista || 0);
        acc.monto_beneficio += Number(row.monto_beneficio || 0);
        acc.monto_copago_paciente += Number(row.monto_copago_paciente || 0);
        acc.monto_credito_empresa += Number(row.monto_credito_empresa || 0);
        if (row.estatus_cobro_empresa === 'PENDIENTE' || row.estatus_cobro_empresa === 'FACTURADO') {
          acc.saldo_pendiente_empresa += Number(row.monto_credito_empresa || 0);
        } else if (row.estatus_cobro_empresa === 'PAGADO') {
          acc.total_pagado_empresa += Number(row.monto_credito_empresa || 0);
        }
        return acc;
      },
      {
        total_ordenes: 0,
        subtotal_lista: 0,
        monto_beneficio: 0,
        monto_copago_paciente: 0,
        monto_credito_empresa: 0,
        saldo_pendiente_empresa: 0,
        total_pagado_empresa: 0
      }
    );

    res.json({
      exito: true,
      datos: {
        convenio: convRows[0],
        resumen,
        ordenes: ordenes || [],
        pagos_empresa: pagosEmpresa || []
      }
    });
  } catch (error) {
    console.error('[Convenios] Error al obtener detalle:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al consultar historial del convenio.' });
  }
};

// 9. Liquidar órdenes a crédito de empresa (total o lote de folios)
const registrarPagoEmpresa = async (req, res) => {
  const { id } = req.params;
  const { folios, metodo_pago = 'TRANSFERENCIA', referencia, observaciones } = req.body || {};
  const idOperador = resolverOperadorId(req);

  const connection = await pool.getConnection();
  try {
    await asegurarTablasConvenios(connection);
    await connection.beginTransaction();

    const [convRows] = await connection.query(
      'SELECT id_convenio, nombre_empresa, modalidad_financiera FROM convenios WHERE id_convenio = ? FOR UPDATE',
      [id]
    );
    if (!convRows || convRows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ exito: false, mensaje: 'Convenio no encontrado.' });
    }

    let queryPendientes = `
      SELECT folio_orden, monto_credito_empresa
      FROM orden_convenios
      WHERE id_convenio = ?
        AND modalidad_financiera = 'CREDITO_EMPRESA'
        AND estatus_cobro_empresa IN ('PENDIENTE', 'FACTURADO')
        AND monto_credito_empresa > 0
    `;
    const params = [id];

    if (Array.isArray(folios) && folios.length > 0) {
      const foliosLimpios = folios.map((f) => String(f).trim()).filter(Boolean);
      if (foliosLimpios.length === 0) {
        await connection.rollback();
        return res.status(400).json({ exito: false, mensaje: 'La lista de folios a liquidar está vacía.' });
      }
      queryPendientes += ` AND folio_orden IN (?)`;
      params.push(foliosLimpios);
    }

    queryPendientes += ' FOR UPDATE';
    const [pendientes] = await connection.query(queryPendientes, params);

    if (!pendientes || pendientes.length === 0) {
      await connection.rollback();
      return res.status(400).json({
        exito: false,
        mensaje: 'No hay órdenes pendientes de cobro a la empresa para liquidar.'
      });
    }

    const montoTotal = pendientes.reduce((acc, r) => acc + Number(r.monto_credito_empresa || 0), 0);
    const foliosCubiertos = pendientes.map((r) => r.folio_orden);

    await connection.query(
      `UPDATE orden_convenios
       SET estatus_cobro_empresa = 'PAGADO',
           fecha_liquidacion_empresa = NOW(),
           referencia_pago_empresa = ?
       WHERE id_convenio = ? AND folio_orden IN (?)`,
      [referencia ? String(referencia).trim() : null, id, foliosCubiertos]
    );

    await connection.query(
      `INSERT INTO convenio_pagos_empresa
       (id_convenio, monto, metodo_pago, referencia, observaciones, id_operador, folios_cubiertos)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        montoTotal,
        String(metodo_pago || 'TRANSFERENCIA').toUpperCase().trim(),
        referencia ? String(referencia).trim() : null,
        observaciones ? String(observaciones).trim() : null,
        idOperador,
        JSON.stringify(foliosCubiertos)
      ]
    );

    await connection.commit();
    res.json({
      exito: true,
      mensaje: `Liquidación registrada por $${montoTotal.toFixed(2)} (${foliosCubiertos.length} orden(es)).`,
      monto_liquidado: montoTotal,
      folios_cubiertos: foliosCubiertos
    });
  } catch (error) {
    await connection.rollback();
    console.error('[Convenios] Error al registrar pago empresa:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al registrar el pago de la empresa.' });
  } finally {
    connection.release();
  }
};

// 10. Simular cálculo de convenio para vista previa (cotizador/carrito)
const simularAplicacion = async (req, res) => {
  const { id } = req.params;
  const { items = [] } = req.body || {};

  try {
    await asegurarTablasConvenios();
    const [convRows] = await pool.query('SELECT * FROM convenios WHERE id_convenio = ? LIMIT 1', [id]);
    if (!convRows || convRows.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'Convenio no encontrado.' });
    }
    const [reglas] = await pool.query('SELECT * FROM convenio_reglas WHERE id_convenio = ?', [id]).catch(() => [[]]);
    const resultado = calcularAplicacionConvenio(convRows[0], reglas || [], items);
    res.json({ exito: true, datos: resultado });
  } catch (error) {
    console.error('[Convenios] Error al simular convenio:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al calcular el beneficio del convenio.' });
  }
};

module.exports = {
  obtenerTodos,
  obtenerVigentes,
  validarUsoCliente,
  crear,
  actualizar,
  cambiarEstado,
  terminar,
  obtenerDetalleYOrdenes,
  registrarPagoEmpresa,
  simularAplicacion
};
