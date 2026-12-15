/**
 * Sanitiza un código de artículo para prevenir inyección de comandos ZPL
 * antes de incrustarlo en instrucciones `^FD...^FS`.
 *
 * @param {string} codigo - Código o SKU original del artículo.
 * @returns {string} Código seguro restringido a caracteres alfanuméricos y separadores permitidos (máx. 64).
 */
const sanitizarCodigoZpl = (codigo) =>
  String(codigo || '')
    .replace(/[^a-zA-Z0-9\-_./ ]/g, '')
    .trim()
    .slice(0, 64);

/**
 * Genera el bloque de comandos ZPL para una etiqueta tipo mariposa de óptica
 * compatible con impresoras térmicas Zebra.
 *
 * @param {{ codigo?: string }} item - Datos del artículo a etiquetar.
 * @returns {string} Secuencia ZPL lista para enviarse al spooler o a Zebra Browser Print.
 */
const generarZPLEtiquetaOptica = (item) => {
  const codigoSeguro = sanitizarCodigoZpl(item && item.codigo);
  return `
^XA
^PW400
^LL120
^LH0,0

; --- CÓDIGO DE BARRAS Y TEXTO LEGIBLE ---
^FO220,15^BY1,2,35
^BCN,35,N,N,N
^FD${codigoSeguro}^FS

^FO220,55^A0N,18,18^FD${codigoSeguro}^FS

; --- IDENTIFICADOR DE MARCA ---
^FO220,85^A0N,22,22^FDPura OHL^FS

^XZ
  `.trim();
};

module.exports = { generarZPLEtiquetaOptica, sanitizarCodigoZpl };
