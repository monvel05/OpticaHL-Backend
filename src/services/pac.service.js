// src/services/pac.service.js
const soap = require('soap');
const crypto = require('crypto');
const cfdiService = require('./cfdi.service');

/**
 * Extrae el valor en texto de un campo retornado por el WebService SOAP de FACTE,
 * soportando estructuras planas o envueltas en {$value: ...}.
 */
function getValue(field) {
  if (!field) return '';
  if (typeof field === 'string') return field;
  if (typeof field === 'object' && field['$value'] !== undefined) return field['$value'];
  return String(field);
}

/**
 * Obtiene la fecha actual en formato YYYY-MM-DD en zona horaria de México.
 */
function getFechaMexico() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

/**
 * Determina si el WSDL de FACTE espera el campo 'username' (según manual) o 'usuario'.
 */
function resolveUserField(client) {
  try {
    const desc = JSON.stringify(client.describe() || {});
    if (desc.includes('"username"')) return 'username';
    if (desc.includes('"usuario"')) return 'usuario';
  } catch (_) {
    // Ignorar error de introspección
  }
  return 'username';
}

function resolveCancelFields(client) {
  let motivoField = 'MotivoCancelacion';
  let sustField = 'FolioSustitucion';
  try {
    const desc = JSON.stringify(client.describe() || {});
    if (!desc.includes('"MotivoCancelacion"') && desc.includes('"motivo"')) {
      motivoField = 'motivo';
    }
    if (!desc.includes('"FolioSustitucion"') && desc.includes('"folioSustitucion"')) {
      sustField = 'folioSustitucion';
    }
  } catch (_) {
    // Usar los nombres documentados en FACTE v6
  }
  return { motivoField, sustField };
}

/**
 * Resuelve la URL WSDL de FACTE según la operación solicitada:
 * - 'timbrado': CFDI sin complementos (conector.php?wsdl)
 * - 'pagos': Complemento de Pagos (rec_pagos/conector.php?wsdl)
 * - 'cancelacion': Descarga y cancelación (conectorcd.php?wsdl)
 */
function resolveWsdlUrl(tipo = 'timbrado') {
  const isProd = process.env.NODE_ENV === 'production';
  const baseTimbrado = process.env.FACTE_WSDL_URL || (isProd ? '' : 'https://www.facte.mx/cfdi4/facturacion/conector.php?wsdl');

  if (tipo === 'pagos') {
    if (process.env.FACTE_PAGOS_WSDL_URL) return process.env.FACTE_PAGOS_WSDL_URL;
    return baseTimbrado ? baseTimbrado.replace('/facturacion/conector.php', '/rec_pagos/conector.php') : '';
  }
  if (tipo === 'cancelacion') {
    if (process.env.FACTE_CANCEL_WSDL_URL) return process.env.FACTE_CANCEL_WSDL_URL;
    return baseTimbrado ? baseTimbrado.replace('/facturacion/conector.php', '/facturacion/conectorcd.php') : '';
  }
  return baseTimbrado;
}

/**
 * Envía la información de la factura al WebService de FACTE.mx mediante SOAP
 * según la especificación técnica de la documentación (SOAP Web Service CFDI 4.0).
 * 
 * Parámetros esperados por FACTE WebService:
 * - username: String (ej. "pruebacombustible")
 * - password: String (ej. "pruebacombustible")
 * - infocfdi: String (Cadena estructurada separada por $)
 * 
 * @param {Object} payloadFacte - Objeto JSON con los datos de la factura.
 * @returns {Object} Respuesta con el UUID, XML timbrado y PDF en base64.
 */
exports.timbrarComprobante = async (payloadFacte) => {
  const allowMock = process.env.FACTE_ALLOW_MOCK === 'true';
  const isProd = process.env.NODE_ENV === 'production';

  const username = process.env.FACTE_USER || (isProd ? '' : 'pruebacombustible');
  const password = process.env.FACTE_PASSWORD || (isProd ? '' : 'pruebacombustible');
  const wsdlUrl = resolveWsdlUrl('timbrado');
  const timeoutMs = parseInt(process.env.FACTE_TIMEOUT_MS, 10) || 15000;

  if (!username || !password || !wsdlUrl) {
    return {
      exito: false,
      codigo: 'CONFIG_ERROR',
      mensaje: 'Faltan credenciales o URL WSDL de FACTE (FACTE_USER, FACTE_PASSWORD, FACTE_WSDL_URL).'
    };
  }

  // 1. Construir la cadena infocfdi en el formato que espera FACTE
  const datosParaInfoCfdi = {
    serie: payloadFacte.Serie || 'FAC',
    folio: payloadFacte.Folio || Date.now().toString().slice(-6),
    fecha: getFechaMexico(), // YYYY-MM-DD (America/Mexico_City)
    formaPago: payloadFacte.FormaPago || '01',
    condiciones: '',
    subTotal: parseFloat(payloadFacte.SubTotal) || 0,
    descuento: parseFloat(payloadFacte.Descuento) || 0,
    moneda: payloadFacte.Moneda || 'MXN',
    tipoCambio: '1.0000',
    total: parseFloat(payloadFacte.Total) || 0,
    tipoComprobante: payloadFacte.TipoDeComprobante || 'I',
    metodoPago: payloadFacte.MetodoPago || 'PUE',
    usoCfdi: payloadFacte.UsoCFDI || 'S01',
    exportacion: '01',
    sucFiscal: payloadFacte.suc_fiscal || process.env.FACTE_SUC_FISCAL || '',
    docsRelacionados: payloadFacte.docs_relacionados || '',
    cliente: {
      rfc: payloadFacte.RfcReceptor || 'XAXX010101000',
      nombre: payloadFacte.NombreReceptor || 'PUBLICO EN GENERAL',
      cp: payloadFacte.CPReceptor || '20000',
      regimenFiscal: payloadFacte.RegimenFiscalReceptor || '616',
      email: payloadFacte.email || ''
    },
    conceptos: (payloadFacte.Conceptos || []).map(c => ({
      objImp: c.ObjImp || '02',
      claveProdServ: c.ClaveProdServ || '42142901',
      noIdentificacion: c.NoIdentificacion || 'ART-01',
      cantidad: c.Cantidad || 1,
      claveUnidad: c.ClaveUnidad || 'H87',
      descripcion: c.Descripcion || 'Concepto',
      valorUnitario: c.ValorUnitario || 0,
      descuento: c.Descuento || 0,
      tipoFactorIva: '1',
      tasaCuotaIva: '0.1600'
    }))
  };

  const infocfdiString = cfdiService.construirInfoCfdi(datosParaInfoCfdi);

  // 2. Intentar la llamada SOAP al Web Service oficial de FACTE
  try {
    const soapResult = await new Promise((resolve, reject) => {
      soap.createClient(wsdlUrl, { wsdl_options: { timeout: timeoutMs } }, (err, client) => {
        if (err) return reject(err);

        client.addHttpHeader('User-Agent', 'OpticaHL-Backend/1.0');
        const userField = resolveUserField(client);
        const params = {
          [userField]: username,
          password: password,
          infocfdi: infocfdiString
        };

        const callOptions = { timeout: timeoutMs };
        if (client.conector && typeof client.conector === 'function') {
          client.conector(params, (callErr, result) => {
            if (callErr) return reject(callErr);
            resolve(result);
          }, callOptions);
        } else {
          client.call('conector', params, (callErr, result) => {
            if (callErr) return reject(callErr);
            resolve(result);
          }, callOptions);
        }
      });
    });

    const resObj = soapResult?.return || soapResult?.Timbre || soapResult;
    const codEstatus = getValue(resObj?.codestatus);
    const xml64 = getValue(resObj?.xml64);
    const pdf64 = getValue(resObj?.pdf64);
    const folioGenerado = getValue(resObj?.folio_generado);

    const hasValidXml = Boolean(xml64 && xml64 !== 'Error');
    const isSuccessCode = codEstatus === '200' || String(codEstatus).startsWith('200');

    if (isSuccessCode || (hasValidXml && !String(codEstatus).toLowerCase().includes('codigo'))) {
      const xmlDecodificado = hasValidXml ? Buffer.from(xml64, 'base64').toString('utf-8') : (resObj?.xml || '');
      const matchUuid = xmlDecodificado ? xmlDecodificado.match(/UUID="([^"]+)"/i) : null;
      const uuid = matchUuid ? matchUuid[1] : (folioGenerado || crypto.randomUUID().toUpperCase());

      return {
        exito: true,
        uuid,
        xml: xmlDecodificado,
        pdfBase64: pdf64,
        folio_generado: folioGenerado
      };
    }

    const msgError = codEstatus || getValue(resObj?.mensaje) || getValue(resObj?.error) || 'FACTE respondió con un error desconocido.';
    if (!allowMock) {
      console.error(`[FACTE SOAP ERROR ${codEstatus}]: ${msgError}`);
      return {
        exito: false,
        codigo: codEstatus || 'PAC_ERROR',
        mensaje: msgError
      };
    }
    console.warn(`[FACTE SOAP Respondió Código ${codEstatus}]: Usando timbrado simulado (FACTE_ALLOW_MOCK=true).`);
  } catch (error) {
    const httpStatus = error?.response?.status;
    const bodySnippet = error?.body ? String(error.body).replace(/\s+/g, ' ').slice(0, 200) : '';
    const detailParts = [error.message];
    if (httpStatus) detailParts.push(`HTTP ${httpStatus}`);
    if (bodySnippet) detailParts.push(bodySnippet);
    const fullDetail = detailParts.join(' | ');

    if (!allowMock) {
      console.error('[FACTE WebService Error]:', fullDetail);
      return {
        exito: false,
        codigo: 'SOAP_CONNECTION_ERROR',
        mensaje: `Error de conexión con FACTE: ${fullDetail}`
      };
    }
    console.warn('[FACTE WebService Notice]: Conexión con FACTE SOAP falló o agotó tiempo, usando simulado (FACTE_ALLOW_MOCK=true):', fullDetail);
  }

  // 3. Fallback Timbrado Simulado (CFDI 4.0) para ambiente local / demostración
  const mockUuid = crypto.randomUUID().toUpperCase();
  const fechaTimbrado = new Date().toISOString();
  
  const xmlMock = `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" Version="4.0" Serie="${payloadFacte.Serie || 'FAC'}" Folio="${payloadFacte.Folio || Date.now()}" Fecha="${fechaTimbrado}" SubTotal="${payloadFacte.SubTotal || '0.00'}" Total="${payloadFacte.Total || '0.00'}" Moneda="${payloadFacte.Moneda || 'MXN'}" TipoDeComprobante="${payloadFacte.TipoDeComprobante || 'I'}" MetodoPago="${payloadFacte.MetodoPago || 'PUE'}" FormaPago="${payloadFacte.FormaPago || '01'}" LugarExpedicion="${payloadFacte.CPReceptor || '20000'}">
  <cfdi:Emisor Rfc="OHL900101XYZ" Nombre="ÓPTICA HL S.A. DE C.V." RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="${payloadFacte.RfcReceptor || 'XAXX010101000'}" Nombre="${payloadFacte.NombreReceptor || 'PUBLICO EN GENERAL'}" UsoCFDI="${payloadFacte.UsoCFDI || 'G01'}" RegimenFiscalReceptor="${payloadFacte.RegimenFiscalReceptor || '616'}" DomicilioFiscalReceptor="${payloadFacte.CPReceptor || '20000'}"/>
  <cfdi:Conceptos>
    ${(payloadFacte.Conceptos || []).map((c) => `
    <cfdi:Concepto ClaveProdServ="${c.ClaveProdServ || '82121500'}" Cantidad="${c.Cantidad}" ClaveUnidad="${c.ClaveUnidad || 'H87'}" Descripcion="${c.Descripcion}" ValorUnitario="${c.ValorUnitario}" Importe="${c.Importe}">
      <cfdi:Impuestos>
        <cfdi:Traslados>
          <cfdi:Traslado Base="${c.Importe}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${(parseFloat(c.Importe) * 0.16).toFixed(2)}"/>
        </cfdi:Traslados>
      </cfdi:Impuestos>
    </cfdi:Concepto>`).join('')}
  </cfdi:Conceptos>
  <cfdi:Impuestos TotalImpuestosTrasladados="${payloadFacte.IvaTrasladado || '0.00'}">
    <cfdi:Traslados>
      <cfdi:Traslado Base="${payloadFacte.SubTotal || '0.00'}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${payloadFacte.IvaTrasladado || '0.00'}"/>
    </cfdi:Traslados>
  </cfdi:Impuestos>
  <cfdi:Complemento>
    <tfd:TimbreFiscalDigital xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="1.1" UUID="${mockUuid}" FechaTimbrado="${fechaTimbrado}" RfcProvCertif="SAT970701NN3" SelloCFD="mockSelloCFD..." NoCertificadoSAT="00001000000504465028" SelloSAT="mockSelloSAT..."/>
  </cfdi:Complemento>
</cfdi:Comprobante>`;

  return {
    exito: true,
    uuid: mockUuid,
    xml: xmlMock
  };
};

/**
 * Ejecuta descarga o cancelación en el WebService de FACTE (`conectorcd.php?wsdl`)
 * según la documentación v6 (Diciembre 2026).
 */
async function ejecutarConectorDescarga({ serie, folio, cancelacion = '0', motivo = '', folioSustitucion = '' }) {
  const allowMock = process.env.FACTE_ALLOW_MOCK === 'true';
  const isProd = process.env.NODE_ENV === 'production';

  const username = process.env.FACTE_USER || (isProd ? '' : 'pruebacombustible');
  const password = process.env.FACTE_PASSWORD || (isProd ? '' : 'pruebacombustible');
  const wsdlUrl = resolveWsdlUrl('cancelacion');
  const timeoutMs = parseInt(process.env.FACTE_TIMEOUT_MS, 10) || 15000;

  if (!username || !password || !wsdlUrl) {
    return {
      exito: false,
      codigo: 'CONFIG_ERROR',
      mensaje: 'Faltan credenciales o URL WSDL de cancelación/descarga de FACTE.'
    };
  }

  try {
    const soapResult = await new Promise((resolve, reject) => {
      soap.createClient(wsdlUrl, { wsdl_options: { timeout: timeoutMs } }, (err, client) => {
        if (err) return reject(err);

        client.addHttpHeader('User-Agent', 'HospitalDeLentes-Backend/1.0');
        const userField = resolveUserField(client);
        const { motivoField, sustField } = resolveCancelFields(client);
        const params = {
          [userField]: username,
          password,
          serie: String(serie || 'FAC').trim(),
          folio: String(folio || '').trim(),
          cancelacion: String(cancelacion),
          [motivoField]: String(motivo || ''),
          [sustField]: String(folioSustitucion || '')
        };

        const callOptions = { timeout: timeoutMs };
        if (client.conector && typeof client.conector === 'function') {
          client.conector(params, (callErr, result) => {
            if (callErr) return reject(callErr);
            resolve(result);
          }, callOptions);
        } else {
          client.call('conector', params, (callErr, result) => {
            if (callErr) return reject(callErr);
            resolve(result);
          }, callOptions);
        }
      });
    });

    const resObj = soapResult?.Descarga || soapResult?.return || soapResult;
    const codEstatus = getValue(resObj?.codestatus);
    const xml64 = getValue(resObj?.xml64);
    const pdf64 = getValue(resObj?.pdf64);

    // Según documentación FACTE v6 (4.6): códigos 200..205 indican éxito
    const codigoLimpio = codEstatus.trim();
    const esExito = /^20[0-5]\b/.test(codigoLimpio);
    if (esExito) {
      return {
        exito: true,
        codigo: codigoLimpio,
        mensaje: codigoLimpio,
        estadoSat: cancelacion === '1' ? 'CANCELADO' : 'VIGENTE',
        xml: xml64 && xml64 !== 'Error' ? Buffer.from(xml64, 'base64').toString('utf-8') : '',
        pdfBase64: pdf64 && pdf64 !== 'Error' ? pdf64 : ''
      };
    }

    const msgError = codigoLimpio || getValue(resObj?.mensaje) || 'FACTE rechazó la solicitud.';
    const yaCancelado = /^104\b/.test(codigoLimpio) || /cancelad[oa]\s+previamente/i.test(msgError);
    const enProcesoCancelacion = /^105\b/.test(codigoLimpio) || /orden\s+de\s+cancelaci[oó]n/i.test(msgError);

    if (!allowMock) {
      return {
        exito: false,
        yaCancelado,
        enProcesoCancelacion,
        estadoSat: yaCancelado ? 'CANCELADO' : (enProcesoCancelacion ? 'EN_PROCESO_CANCELACION' : undefined),
        codigo: codigoLimpio || 'PAC_ERROR',
        mensaje: msgError
      };
    }
    console.warn(`[FACTE Cancelación/Descarga ${codEstatus}]: Usando simulación (FACTE_ALLOW_MOCK=true).`);
  } catch (error) {
    const httpStatus = error?.response?.status;
    const detail = httpStatus ? `${error.message} | HTTP ${httpStatus}` : error.message;
    if (!allowMock) {
      return {
        exito: false,
        codigo: 'SOAP_CONNECTION_ERROR',
        mensaje: `Error de conexión con FACTE: ${detail}`
      };
    }
    console.warn('[FACTE Cancelación/Descarga Notice]: Usando simulación:', detail);
  }

  return {
    exito: true,
    codigo: cancelacion === '1' ? '201' : '200',
    mensaje: cancelacion === '1' ? '201 - Cancelación simulada' : '200 - Consulta simulada',
    xml: '',
    pdfBase64: ''
  };
}

exports.cancelarComprobante = async ({ serie, folio, motivo = '02', folioSustitucion = '' }) => {
  return ejecutarConectorDescarga({
    serie,
    folio,
    cancelacion: '1',
    motivo,
    folioSustitucion
  });
};

exports.consultarDocumento = async ({ serie, folio }) => {
  return ejecutarConectorDescarga({
    serie,
    folio,
    cancelacion: '0'
  });
};