const pool = require('../config/db');

let tablasConveniosListas = false;

const FRECUENCIAS_DIAS = {
  NO_APLICA: 0,
  SEMANAL: 7,
  QUINCENAL: 15,
  MENSUAL: 30,
  BIMESTRAL: 60,
  TRIMESTRAL: 90,
  SEMESTRAL: 180,
  ANUAL: 365
};

const MODALIDADES_VALIDAS = new Set(['ABSORBIDO_OPTICA', 'CREDITO_EMPRESA']);
const TIPOS_BENEFICIO_VALIDOS = new Set(['DESCUENTO_PORCENTAJE', 'SUBSIDIO_TOPE', 'CORTESIA_100']);
const FRECUENCIAS_VALIDAS = new Set([...Object.keys(FRECUENCIAS_DIAS), 'PERSONALIZADO']);
const ESTATUS_VALIDOS = new Set(['ACTIVO', 'PAUSADO', 'TERMINADO']);

/**
 * Crea de forma idempotente las tablas requeridas por el módulo de convenios empresariales.
 *
 * @param {import('mysql2/promise').Pool | import('mysql2/promise').PoolConnection} [conn=pool]
 * @returns {Promise<void>}
 */
const asegurarTablasConvenios = async (conn = pool) => {
  if (tablasConveniosListas) return;
  const target = conn || pool;

  await target.query(`
    CREATE TABLE IF NOT EXISTS convenios (
      id_convenio INT AUTO_INCREMENT PRIMARY KEY,
      nombre_empresa VARCHAR(150) NOT NULL,
      rfc VARCHAR(20) NULL,
      contacto_nombre VARCHAR(120) NULL,
      contacto_telefono VARCHAR(30) NULL,
      contacto_email VARCHAR(150) NULL,
      modalidad_financiera ENUM('ABSORBIDO_OPTICA', 'CREDITO_EMPRESA') NOT NULL DEFAULT 'ABSORBIDO_OPTICA',
      tipo_beneficio ENUM('DESCUENTO_PORCENTAJE', 'SUBSIDIO_TOPE', 'CORTESIA_100') NOT NULL DEFAULT 'DESCUENTO_PORCENTAJE',
      valor_beneficio DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      frecuencia_pago ENUM('NO_APLICA', 'SEMANAL', 'QUINCENAL', 'MENSUAL', 'BIMESTRAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL', 'PERSONALIZADO') NOT NULL DEFAULT 'NO_APLICA',
      dias_credito INT NOT NULL DEFAULT 0,
      limite_usos_cliente INT NOT NULL DEFAULT 1,
      requiere_num_empleado TINYINT(1) NOT NULL DEFAULT 1,
      acumulable_promociones TINYINT(1) NOT NULL DEFAULT 0,
      fecha_inicio DATE NOT NULL,
      fecha_fin DATE NOT NULL,
      estatus ENUM('ACTIVO', 'PAUSADO', 'TERMINADO') NOT NULL DEFAULT 'ACTIVO',
      fecha_terminacion DATETIME NULL,
      motivo_terminacion VARCHAR(255) NULL,
      observaciones TEXT NULL,
      fecha_creacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      fecha_actualizacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_conv_estatus (estatus, fecha_inicio, fecha_fin),
      INDEX idx_conv_empresa (nombre_empresa)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await target.query(`
    CREATE TABLE IF NOT EXISTS convenio_reglas (
      id_regla INT AUTO_INCREMENT PRIMARY KEY,
      id_convenio INT NOT NULL,
      tipo_aplicacion ENUM('CATEGORIA', 'PRODUCTO') NOT NULL,
      categoria VARCHAR(50) NULL,
      id_articulo INT NULL,
      tipo_beneficio ENUM('DESCUENTO_PORCENTAJE', 'SUBSIDIO_TOPE', 'CORTESIA_100') NOT NULL,
      valor_beneficio DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      INDEX idx_conv_reglas_conv (id_convenio)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await target.query(`
    CREATE TABLE IF NOT EXISTS orden_convenios (
      id_orden_convenio INT AUTO_INCREMENT PRIMARY KEY,
      folio_orden VARCHAR(60) UNIQUE NOT NULL,
      id_convenio INT NOT NULL,
      id_cliente INT NULL,
      numero_empleado VARCHAR(80) NULL,
      subtotal_lista DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      monto_beneficio DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      monto_copago_paciente DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      monto_credito_empresa DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      modalidad_financiera ENUM('ABSORBIDO_OPTICA', 'CREDITO_EMPRESA') NOT NULL DEFAULT 'ABSORBIDO_OPTICA',
      estatus_cobro_empresa ENUM('NO_APLICA', 'PENDIENTE', 'FACTURADO', 'PAGADO', 'CANCELADO') NOT NULL DEFAULT 'NO_APLICA',
      fecha_vencimiento_empresa DATE NULL,
      fecha_liquidacion_empresa DATETIME NULL,
      referencia_pago_empresa VARCHAR(120) NULL,
      fecha_registro DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_oc_convenio (id_convenio, estatus_cobro_empresa),
      INDEX idx_oc_cliente (id_cliente, id_convenio)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await target.query(`
    CREATE TABLE IF NOT EXISTS convenio_pagos_empresa (
      id_pago_empresa INT AUTO_INCREMENT PRIMARY KEY,
      id_convenio INT NOT NULL,
      monto DECIMAL(10,2) NOT NULL,
      metodo_pago VARCHAR(40) NOT NULL DEFAULT 'TRANSFERENCIA',
      referencia VARCHAR(120) NULL,
      observaciones VARCHAR(255) NULL,
      id_operador INT NULL,
      folios_cubiertos TEXT NULL,
      fecha_pago DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cpe_convenio (id_convenio, fecha_pago)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  tablasConveniosListas = true;
};

/**
 * Resuelve los días de crédito a partir de la frecuencia de pago seleccionada.
 *
 * @param {string} modalidad
 * @param {string} frecuencia
 * @param {number|string} diasPersonalizados
 * @returns {number}
 */
const resolverDiasCredito = (modalidad, frecuencia, diasPersonalizados = 0) => {
  if (modalidad !== 'CREDITO_EMPRESA') return 0;
  const freq = String(frecuencia || 'MENSUAL').toUpperCase().trim();
  if (freq === 'PERSONALIZADO') {
    const n = parseInt(diasPersonalizados, 10);
    return Number.isFinite(n) && n > 0 ? Math.min(n, 1825) : 30;
  }
  return FRECUENCIAS_DIAS[freq] ?? 30;
};

/**
 * Calcula fecha de vencimiento YYYY-MM-DD sumando `diasCredito` a `fechaBase`.
 *
 * @param {Date|string} fechaBase
 * @param {number} diasCredito
 * @returns {string|null}
 */
const calcularFechaVencimiento = (fechaBase, diasCredito) => {
  const dias = Number(diasCredito || 0);
  if (!Number.isFinite(dias) || dias <= 0) return null;
  const base = fechaBase ? new Date(fechaBase) : new Date();
  if (Number.isNaN(base.getTime())) return null;
  base.setDate(base.getDate() + dias);
  return base.toISOString().split('T')[0];
};

const redondear2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

/**
 * Evalúa la aplicación financiera de un convenio (y sus reglas opcionales por producto/categoría)
 * sobre los artículos de una orden o cotización.
 *
 * @param {Object} convenio - Registro de convenio.
 * @param {Array} reglas - Lista de reglas específicas de `convenio_reglas`.
 * @param {Array} items - Artículos con `{ id_articulo, categoria, cantidad, precio_base }`.
 * @returns {Object} Desglose financiero (`subtotal_lista`, `monto_beneficio`, `monto_copago_paciente`, `monto_credito_empresa`, `items_calculados`).
 */
const calcularAplicacionConvenio = (convenio, reglas = [], items = []) => {
  const modalidad = MODALIDADES_VALIDAS.has(convenio?.modalidad_financiera)
    ? convenio.modalidad_financiera
    : 'ABSORBIDO_OPTICA';

  const tipoGeneral = TIPOS_BENEFICIO_VALIDOS.has(convenio?.tipo_beneficio)
    ? convenio.tipo_beneficio
    : 'DESCUENTO_PORCENTAJE';

  const valorGeneral = Math.max(0, Number(convenio?.valor_beneficio || 0));
  const listaReglas = Array.isArray(reglas) ? reglas : [];

  let subtotalLista = 0;
  let beneficioAcumulado = 0;
  let copagoPorcentajeCredito = 0;
  let montoCreditoEmpresa = 0;

  // Para SUBSIDIO_TOPE general controlamos el tope disponible restante entre todos los ítems sin regla específica
  let topeGeneralRestante = tipoGeneral === 'SUBSIDIO_TOPE' ? valorGeneral : 0;

  const itemsCalculados = (Array.isArray(items) ? items : []).map((raw) => {
    const cantidad = Math.max(1, Number(raw.cantidad ?? raw.qty ?? raw.cant ?? 1));
    const precioBase = Math.max(0, Number(raw.precio_base ?? raw.precio_original ?? raw.precio_unitario ?? raw.precio ?? raw.precio_venta ?? 0));
    const subtotalItem = redondear2(precioBase * cantidad);
    subtotalLista = redondear2(subtotalLista + subtotalItem);

    const idArtStr = raw.id_articulo !== undefined && raw.id_articulo !== null ? String(raw.id_articulo) : '';
    const catUpper = String(raw.categoria || '').toUpperCase().trim();

    const reglaProducto = idArtStr
      ? listaReglas.find((r) => r.tipo_aplicacion === 'PRODUCTO' && String(r.id_articulo) === idArtStr)
      : null;
    const reglaCategoria = !reglaProducto && catUpper
      ? listaReglas.find((r) => r.tipo_aplicacion === 'CATEGORIA' && String(r.categoria || '').toUpperCase().trim() === catUpper)
      : null;

    const reglaAplicada = reglaProducto || reglaCategoria;
    const tipoItem = reglaAplicada ? reglaAplicada.tipo_beneficio : tipoGeneral;
    const valorItem = reglaAplicada ? Math.max(0, Number(reglaAplicada.valor_beneficio || 0)) : valorGeneral;

    let descuentoItem = 0;
    let copagoItem = 0;
    let creditoItem = 0;

    if (tipoItem === 'CORTESIA_100') {
      descuentoItem = subtotalItem;
      if (modalidad === 'CREDITO_EMPRESA') {
        creditoItem = subtotalItem;
        copagoItem = 0;
      } else {
        creditoItem = 0;
        copagoItem = 0;
      }
    } else if (tipoItem === 'SUBSIDIO_TOPE') {
      const topeDisponible = reglaAplicada ? valorItem : topeGeneralRestante;
      const subsidioAplicado = redondear2(Math.min(subtotalItem, Math.max(0, topeDisponible)));
      if (!reglaAplicada) {
        topeGeneralRestante = redondear2(Math.max(0, topeGeneralRestante - subsidioAplicado));
      }
      descuentoItem = subsidioAplicado;
      if (modalidad === 'CREDITO_EMPRESA') {
        creditoItem = subsidioAplicado;
        copagoItem = redondear2(subtotalItem - subsidioAplicado);
      } else {
        creditoItem = 0;
        copagoItem = redondear2(subtotalItem - subsidioAplicado);
      }
    } else {
      // DESCUENTO_PORCENTAJE
      const pct = Math.min(100, Math.max(0, valorItem));
      descuentoItem = redondear2(subtotalItem * (pct / 100));
      const neto = redondear2(Math.max(0, subtotalItem - descuentoItem));
      if (modalidad === 'CREDITO_EMPRESA') {
        // Descuento preferencial corporativo: el neto se carga a crédito de la empresa; paciente paga $0
        creditoItem = neto;
        copagoItem = 0;
      } else {
        creditoItem = 0;
        copagoItem = neto;
      }
    }

    beneficioAcumulado = redondear2(beneficioAcumulado + descuentoItem);
    copagoPorcentajeCredito = redondear2(copagoPorcentajeCredito + copagoItem);
    montoCreditoEmpresa = redondear2(montoCreditoEmpresa + creditoItem);

    const precioUnitarioPaciente = cantidad > 0 ? redondear2(copagoItem / cantidad) : 0;

    return {
      id_articulo: raw.id_articulo ?? raw.id ?? null,
      cantidad,
      precio_lista_unitario: precioBase,
      subtotal_lista: subtotalItem,
      monto_beneficio: descuentoItem,
      monto_copago_paciente: copagoItem,
      monto_credito_empresa: creditoItem,
      precio_unitario_paciente: precioUnitarioPaciente,
      tipo_beneficio_aplicado: tipoItem,
      valor_beneficio_aplicado: valorItem
    };
  });

  return {
    modalidad_financiera: modalidad,
    subtotal_lista: redondear2(subtotalLista),
    monto_beneficio: redondear2(beneficioAcumulado),
    monto_copago_paciente: redondear2(copagoPorcentajeCredito),
    monto_credito_empresa: redondear2(montoCreditoEmpresa),
    items_calculados: itemsCalculados
  };
};

module.exports = {
  FRECUENCIAS_DIAS,
  MODALIDADES_VALIDAS,
  TIPOS_BENEFICIO_VALIDOS,
  FRECUENCIAS_VALIDAS,
  ESTATUS_VALIDOS,
  asegurarTablasConvenios,
  resolverDiasCredito,
  calcularFechaVencimiento,
  calcularAplicacionConvenio
};
