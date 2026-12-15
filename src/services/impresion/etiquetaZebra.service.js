// src/services/impresion/etiquetaZebra.service.js

/**
 * Especificación física de la etiqueta doblable de óptica (cola de rata / banderita)
 * calibrada para Zebra GK420t a 203 DPI (8 dots/mm):
 *  - Largo total (con tirita a la izquierda): 6.3 cm = 63 mm = 504 dots
 *  - Largo área imprimible (sin tirita):      3.2 cm = 32 mm = 256 dots (X: 248..504)
 *  - Alto total:                              2.2 cm = 22 mm = 176 dots
 *  - Alto por cara (se dobla a la mitad):     1.1 cm = 11 mm =  88 dots
 *      * Cara A (superior, Y: 0..88):   orientación normal (N) — Código de barras + SKU
 *      * Cara B (inferior, Y: 88..176): invertida 180° (I)     — Nombre, Marca/Color y Precio
 */
const ETIQUETA_ZEBRA_CONFIG = {
  dpi: 203,
  dotsPorMm: 8,
  anchoTotalDots: 504,       // 63 mm
  inicioImprimibleX: 248,    // 31 mm (tirita a la izquierda)
  margenInternoX: 8,         // 1 mm de resguardo por lado
  xContenido: 256,           // 248 + 8
  anchoContenido: 240,       // 30 mm útiles (256..496)
  altoTotalDots: 176,        // 22 mm
  altoPorLadoDots: 88        // 11 mm por cara
};

/**
 * Elimina acentos y caracteres no seguros para comandos ZPL (`^`, `~`, control chars)
 * evitando inyección ZPL y garantizando compatibilidad con spooler Windows y Browser Print.
 *
 * @param {string} valor - Texto original.
 * @param {number} maxLen - Longitud máxima permitida.
 * @returns {string} Texto seguro para incrustar en `^FD...^FS`.
 */
const sanitizarTextoZpl = (valor, maxLen = 40) => {
  return String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\^~\\\r\n\t]/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
};

/**
 * Sanitiza un código/SKU para Code 128 y texto legible previniendo inyección ZPL.
 *
 * @param {string} codigo - Código o SKU original del artículo.
 * @returns {string} Código seguro restringido a caracteres alfanuméricos y separadores (máx. 32).
 */
const sanitizarCodigoZpl = (codigo) =>
  String(codigo || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\-_./ ]/g, '')
    .trim()
    .slice(0, 32);

const formatearPrecioZpl = (precio) => {
  const num = Number(precio);
  if (!Number.isFinite(num) || num <= 0) return '';
  return `$${num.toFixed(2)}`;
};

/**
 * Genera el bloque de comandos ZPL para una etiqueta doblable de armazón (6.3 × 2.2 cm,
 * tirita a la izquierda, 203 DPI):
 *  - Lado A (superior, normal): Código de barras Code 128 centrado y escaneable + SKU legible.
 *  - Lado B (inferior, rotado 180° para lectura derecha al doblar): Nombre (grande),
 *    Marca/Color (secundario) y Precio (grande destacado).
 *
 * @param {{
 *   codigo?: string,
 *   sku?: string,
 *   id_articulo?: string|number,
 *   nombre?: string,
 *   marca?: string,
 *   color?: string,
 *   precio_venta?: number|string,
 *   precio?: number|string
 * }} item - Datos del artículo a etiquetar.
 * @returns {string} Secuencia ZPL lista para spooler o Zebra Browser Print.
 */
const generarZPLEtiquetaOptica = (item = {}) => {
  const { anchoTotalDots, altoTotalDots, xContenido, anchoContenido } = ETIQUETA_ZEBRA_CONFIG;

  const codigoFuente = item?.codigo ?? item?.sku ?? (item?.id_articulo !== undefined && item?.id_articulo !== null ? String(item.id_articulo) : '');
  const codigoSeguro = sanitizarCodigoZpl(codigoFuente);

  // Ancho de módulo dinámico para maximizar legibilidad del escáner dentro de 240 dots (30 mm)
  const byWidth = codigoSeguro.length > 0 && codigoSeguro.length <= 6 ? 2 : 1;
  const anchoEstimado = (Math.max(1, codigoSeguro.length) * 11 + 35) * byWidth;
  const barcodeX = Math.max(
    xContenido + 4,
    Math.round(xContenido + (anchoContenido - Math.min(anchoContenido - 8, anchoEstimado)) / 2)
  );

  // Datos de Lado B (prioridad en tamaño a Nombre y Precio)
  const nombreSeguro = sanitizarTextoZpl(item?.nombre || 'Hospital de Lentes', 22);
  const marcaSegura = sanitizarTextoZpl(item?.marca || '', 14);
  const colorSeguro = sanitizarTextoZpl(item?.color || '', 12);
  const detalleSecundario = [marcaSegura, colorSeguro].filter(Boolean).join(' - ').slice(0, 26);

  const precioRaw = item?.precio_venta ?? item?.precio;
  const precioTexto = formatearPrecioZpl(precioRaw);

  const lineas = [
    '^XA',
    '^CI28',
    `^PW${anchoTotalDots}`,
    `^LL${altoTotalDots}`,
    '^LH0,0',
    '',
    '; === LADO A (Superior, Y: 0..88, orientacion normal N): Codigo de barras + SKU ===',
    `^FO${barcodeX},10^BY${byWidth},2,44^BCN,44,N,N,N^FD${codigoSeguro}^FS`,
    `^FO${xContenido},58^FB${anchoContenido},1,0,C^A0N,22,20^FD${codigoSeguro}^FS`,
    '',
    '; === LADO B (Inferior, Y: 88..176, invertido 180 deg I para lectura derecha al doblar) ===',
    '; Orden visual al doblar (arriba -> abajo): Nombre -> Marca/Color -> Precio'
  ];

  if (detalleSecundario) {
    // 3 líneas con prioridad visual para Nombre (24) y Precio (28)
    lineas.push(`^FO${xContenido},144^FB${anchoContenido},1,0,C^A0I,24,20^FD${nombreSeguro}^FS`);
    lineas.push(`^FO${xContenido},124^FB${anchoContenido},1,0,C^A0I,15,14^FD${detalleSecundario}^FS`);
    if (precioTexto) {
      lineas.push(`^FO${xContenido},93^FB${anchoContenido},1,0,C^A0I,28,26^FD${precioTexto}^FS`);
    }
  } else {
    // Sin marca/color: aprovechar altura para Nombre y Precio todavía más legibles
    lineas.push(`^FO${xContenido},138^FB${anchoContenido},1,0,C^A0I,26,22^FD${nombreSeguro}^FS`);
    if (precioTexto) {
      lineas.push(`^FO${xContenido},98^FB${anchoContenido},1,0,C^A0I,30,28^FD${precioTexto}^FS`);
    }
  }

  lineas.push('^XZ');
  return lineas.join('\n');
};

module.exports = {
  ETIQUETA_ZEBRA_CONFIG,
  generarZPLEtiquetaOptica,
  sanitizarCodigoZpl,
  sanitizarTextoZpl
};
