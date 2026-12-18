/**
 * Sanitiza texto libre para cumplir con las restricciones del conector FACTE,
 * eliminando comillas, símbolos prohibidos y delimitadores estructurales (`$`, `|`, `=`).
 *
 * @param {string} texto - Cadena original proveniente del cliente o concepto.
 * @returns {string} Texto sanitizado y con espacios normalizados.
 */
const limpiarTextoFacte = (texto) =>
  String(texto || '')
    .replace(/["'°´‘’$|=\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Serializa los datos fiscales de una venta u orden en la cadena `infocfdi`
 * delimitada por `$` y `|` exigida por el WebService SOAP de FACTE (CFDI 4.0).
 * Incluye automáticamente los nodos de Factura Global cuando el RFC es `XAXX010101000`.
 *
 * @param {Object} datos - Datos estructurados de cabecera, receptor y conceptos.
 * @param {string} datos.serie - Serie del comprobante (ej. `FAC`).
 * @param {string|number} datos.folio - Folio interno del comprobante.
 * @param {string} datos.fecha - Fecha de emisión en formato `YYYY-MM-DD`.
 * @param {Object} datos.cliente - Datos fiscales del receptor (RFC, nombre, CP, régimen fiscal).
 * @param {Array<Object>} datos.conceptos - Lista de conceptos gravados a facturar.
 * @returns {string} Cadena `infocfdi` lista para transmitirse al PAC.
 */
const construirInfoCfdi = (datos) => {
  const esFacturaGlobal = datos.cliente.rfc === 'XAXX010101000';

  const cabecera = [
    `Serie=${limpiarTextoFacte(datos.serie).slice(0, 5)}`,
    `Folio=${datos.folio !== undefined && datos.folio !== null ? String(datos.folio).trim() : ''}`,
    `Fecha=${datos.fecha}`,
    `FormaPago=${datos.formaPago}`,
    `CondicionesDePago=${limpiarTextoFacte(datos.condiciones).slice(0, 300)}`,
    `SubTotal=${parseFloat(datos.subTotal).toFixed(2)}`,
    `Descuento=${parseFloat(datos.descuento).toFixed(2)}`,
    `Moneda=${datos.moneda || 'MXN'}`,
    `TipoCambio=${datos.tipoCambio || '1.0000'}`,
    `Total=${parseFloat(datos.total).toFixed(2)}`,
    `TipoDeComprobante=${datos.tipoComprobante || 'I'}`,
    `MetodoPago=${datos.metodoPago || 'PUE'}`,
    'Confirmacion=',
    'LeyendasFiscales=',
    `pagare=${datos.pagare === 'Si' ? 'Si' : 'No'}`,
    `UsoCFDI=${datos.usoCfdi}`,
    `exportacion=${datos.exportacion || '01'}`
  ];

  if (esFacturaGlobal) {
    cabecera.push(`meses=${datos.meses || '01'}`);
    cabecera.push(`periodicidad=${datos.periodicidad || '01'}`);
    cabecera.push(`ano=${datos.ano || new Date().getFullYear()}`);
  }

  const nombreSano = limpiarTextoFacte(datos.cliente.nombre).toUpperCase();

  const receptor = [
    `rfc_receptor=${limpiarTextoFacte(datos.cliente.rfc).toUpperCase()}`,
    `nombre_receptor=${nombreSano}`,
    `calle_receptor=${limpiarTextoFacte(datos.cliente.calle)}`,
    `no_calle_receptor=${limpiarTextoFacte(datos.cliente.noExterior)}`,
    `no_calle_int_receptor=${limpiarTextoFacte(datos.cliente.noInterior)}`,
    `colonia_receptor=${limpiarTextoFacte(datos.cliente.colonia)}`,
    `ciudad_receptor=${limpiarTextoFacte(datos.cliente.ciudad)}`,
    `estado_receptor=${limpiarTextoFacte(datos.cliente.estado)}`,
    'pais_receptor=Mexico',
    `cp_receptor=${limpiarTextoFacte(datos.cliente.cp)}`,
    `RegimenFiscal_receptor=${limpiarTextoFacte(datos.cliente.regimenFiscal)}`,
    'nota_totales1=',
    'nota_totales2=',
    'nota_general=Factura generada por Hospital de Lentes',
    `cant_conceptos=${datos.conceptos.length}`
  ];

  const conceptosString = datos.conceptos.map((c, index) => {
    const descSana = limpiarTextoFacte(c.descripcion);
    const noIdentSano = limpiarTextoFacte(c.noIdentificacion);

    const partesConcepto = [
      c.objImp || '02',
      c.claveProdServ,
      noIdentSano,
      parseFloat(c.cantidad).toFixed(4),
      c.claveUnidad,
      descSana,
      parseFloat(c.valorUnitario).toFixed(4),
      parseFloat(c.descuento).toFixed(2),
      c.tipoFactorDesc || '0',
      c.tasaCuotaDesc || '0.0000',
      c.tipoFactorIva || '1',
      c.tasaCuotaIva || '0.1600',
      c.tipoFactorRetIva || '0',
      c.tasaCuotaRetIva || '0.0000',
      c.tipoFactorRetIsr || '0',
      c.tasaCuotaRetIsr || '0.0000',
      c.tipoFactorIeps || '0',
      c.tasaCuotaIeps || '0.0000',
      c.especialIeps || '0',
      c.causaIva || '',
      c.tipoFactorRetIeps || '0',
      c.tasaCuotaRetIeps || '0.0000',
      c.cuentaPredial || ''
    ];

    return `concepto${index + 1}=${partesConcepto.join('|')}|`;
  });

  const pie = [
    'carta_porte=',
    `email=${limpiarTextoFacte(datos.cliente.email)}`,
    `suc_fiscal=${limpiarTextoFacte(datos.sucFiscal)}`,
    `docs_relacionados=${datos.docsRelacionados || ''}`
  ];

  const infocfdi = [...cabecera, ...receptor, ...conceptosString, ...pie].join('$');
  return `$${infocfdi}`;
};

module.exports = {
  construirInfoCfdi
};
