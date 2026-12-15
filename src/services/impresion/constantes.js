// src/services/impresion/constantes.js
const path = require('path');
const fs = require('fs');

/**
 * Conversión exacta de milímetros y centímetros a puntos PDF (1 in = 72 pt = 25.4 mm).
 */
const mmToPt = (mm) => (mm * 72) / 25.4;
const cmToPt = (cm) => (cm * 72) / 2.54;

const LOGO_PATH = path.resolve(__dirname, '../../assets/logo-hospital-de-lentes.png');

const EMPRESA = {
  nombre: 'Hospital de Lentes',
  razonSocial: 'ÓPTICA HL S.A. DE C.V.',
  rfc: (process.env.EMPRESA_RFC || 'OHL900101XYZ').trim().toUpperCase(),
  regimenFiscal: process.env.EMPRESA_REGIMEN_FISCAL || '601 - General de Ley Personas Morales'
};

/**
 * Dimensiones físicas estandarizadas de los 4 tipos de papel en puntos PDF (72 pt/in).
 */
const FORMATOS_PAPEL = {
  // Rollo térmico estándar de 80 mm (ancho fijo; alto calculado dinámicamente por contenido)
  TERMICO_80MM: {
    anchoPt: mmToPt(80), // ~226.77 pt
    margenX: mmToPt(4),  // ~11.34 pt
    margenY: mmToPt(4)
  },
  // Papel blanco pre-cortado en 3 talones iguales (21.6 cm x 11.2 cm)
  TALON_TRIPLE: {
    anchoPt: cmToPt(21.6), // ~612.28 pt
    altoPt: cmToPt(11.2),  // ~317.48 pt
    columnas: 3,
    anchoColumnaPt: cmToPt(21.6) / 3, // 7.2 cm = ~204.09 pt por talón
    paddingX: mmToPt(4.2), // ~11.9 pt de resguardo respecto a las líneas de corte
    paddingY: mmToPt(2.8)  // ~7.9 pt
  },
  // Receta médica estándar: Media Carta Horizontal (21.6 cm x 14.0 cm)
  RECETA_MEDIA_CARTA_H: {
    anchoPt: cmToPt(21.6), // ~612.28 pt
    altoPt: cmToPt(14.0),  // ~396.85 pt
    margenX: mmToPt(8),
    margenY: mmToPt(6.5)
  },
  // Hoja Carta estándar (Corte de caja, cotizaciones, facturas)
  CARTA: {
    size: 'LETTER',
    margen: 36
  }
};

/**
 * Leyendas obligatorias para el talón entregado al cliente.
 */
const LEYENDAS_CLIENTE_TALON = [
  'No hay cancelaciones ni devoluciones. En ajuste, reparación o cambio de micas en armazón bajo riesgo del cliente.',
  'La fecha de entrega es aproximada y puede variar hasta 30 días hábiles según el producto.'
];

const tieneLogo = () => fs.existsSync(LOGO_PATH);

const formatearMoneda = (valor) => {
  const num = Number(valor);
  const seguro = Number.isFinite(num) ? num : 0;
  return `$${seguro.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const formatearFecha = (fecha) => {
  const d = fecha ? new Date(fecha) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toLocaleDateString('es-MX');
  return d.toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

const formatearFechaHora = (fecha) => {
  const d = fecha ? new Date(fecha) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toLocaleString('es-MX');
  return d.toLocaleString('es-MX', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

/**
 * Consulta la información real de la sucursal en BD con respaldo seguro.
 *
 * @param {import('mysql2/promise').Pool} pool - Pool MySQL activo.
 * @param {string|number|null} idSucursal - Identificador de la sucursal.
 * @returns {Promise<{ id_sucursal: string, nombre: string, direccion: string, telefono: string }>}
 */
const obtenerDatosSucursal = async (pool, idSucursal) => {
  const sucursalDefault = {
    id_sucursal: idSucursal ? String(idSucursal) : 'HL01',
    nombre: idSucursal ? `Sucursal ${idSucursal}` : 'Sucursal Matriz',
    direccion: '',
    telefono: ''
  };

  if (!pool) return sucursalDefault;

  try {
    if (idSucursal) {
      const [rows] = await pool.query(
        'SELECT id_sucursal, nombre, direccion, telefono FROM sucursales WHERE id_sucursal = ? LIMIT 1',
        [idSucursal]
      );
      if (rows && rows.length > 0) {
        return {
          id_sucursal: String(rows[0].id_sucursal),
          nombre: rows[0].nombre || sucursalDefault.nombre,
          direccion: rows[0].direccion || '',
          telefono: rows[0].telefono || ''
        };
      }
    }

    const [fallback] = await pool.query(
      'SELECT id_sucursal, nombre, direccion, telefono FROM sucursales WHERE activo = 1 ORDER BY id_sucursal ASC LIMIT 1'
    );
    if (fallback && fallback.length > 0) {
      return {
        id_sucursal: String(fallback[0].id_sucursal),
        nombre: fallback[0].nombre || sucursalDefault.nombre,
        direccion: fallback[0].direccion || '',
        telefono: fallback[0].telefono || ''
      };
    }
  } catch (err) {
    console.warn('[Impresion] No se pudieron consultar datos de sucursal:', err.message);
  }

  return sucursalDefault;
};

module.exports = {
  mmToPt,
  cmToPt,
  LOGO_PATH,
  EMPRESA,
  FORMATOS_PAPEL,
  LEYENDAS_CLIENTE_TALON,
  tieneLogo,
  formatearMoneda,
  formatearFecha,
  formatearFechaHora,
  obtenerDatosSucursal
};
