// src/controllers/facturacion.controller.js
const pool = require('../config/db');
const pacService = require('../services/pac.service');
const pdfService = require('../services/pdf.service');
const correoService = require('../services/correo.service'); 
const cfdiService = require('../services/cfdi.service');
const path = require('path');
const fs = require('fs');
const {
  RFC_REGEX,
  CP_REGEX,
  resolverSucursalOperativa,
  resolverOperadorId
} = require('../utils/securityHelpers');

const TASA_IVA = 0.16;

const CLAVES_SAT_POR_CATEGORIA = {
  ARMAZON: '42142901',
  Z: '42142901',
  MICA: '42142902',
  S: '42142902',
  ACCESORIO: '42142904',
  A: '42142904',
  SERVICIO: '42142900',
  LENTE_CONTACTO: '42142913',
  LC: '42142913'
};

const obtenerClaveSatPorCategoria = (categoria) => {
  const cat = String(categoria || '').toUpperCase().trim();
  return CLAVES_SAT_POR_CATEGORIA[cat] || '42142901';
};

let columnaSatFactVerificada = false;
const asegurarColumnaSatFact = async () => {
  if (columnaSatFactVerificada) return;
  const [cols] = await pool.query("SHOW COLUMNS FROM articulos LIKE 'clave_prod_serv'").catch(() => [[]]);
  if (!cols || cols.length === 0) {
    await pool.query('ALTER TABLE articulos ADD COLUMN clave_prod_serv VARCHAR(15) NULL AFTER categoria').catch(() => {});
  }
  columnaSatFactVerificada = true;
};

/**
 * @function obtenerOrdenesParaFacturar
 * @description Obtiene órdenes de compra disponibles para facturación
 * @route GET /api/facturacion/ordenes-disponibles
 */
const obtenerOrdenesParaFacturar = async (req, res) => {
  let { busqueda } = req.query;
  if (typeof busqueda === 'string' && busqueda.includes('[object')) {
    busqueda = '';
  }

  try {
    let query = `
      SELECT o.folio_orden AS folio, o.fecha_emision, o.total, o.estatus, o.id_cliente, 
             COALESCE(c.nombre_completo, 'Cliente General') AS paciente_nombre, 
             COALESCE(c.rfc, 'XAXX010101000') AS rfc, 
             c.email, c.cp, c.domicilio
      FROM orden o 
      LEFT JOIN clientes c ON o.id_cliente = c.id_cliente
      WHERE o.folio_orden NOT LIKE 'RX-%'
    `;
    const params = [];

    if (busqueda && String(busqueda).trim().length > 0) {
      query += ` AND (o.folio_orden LIKE ? OR c.nombre_completo LIKE ? OR c.rfc LIKE ? OR o.estatus LIKE ?)`;
      const term = `%${String(busqueda).trim()}%`;
      params.push(term, term, term, term);
    }

    query += ` ORDER BY o.fecha_emision DESC LIMIT 100`;

    const [ordenes] = await pool.query(query, params);
    res.status(200).json({ exito: true, datos: ordenes });
  } catch (error) {
    console.error('Error al obtener órdenes para facturar:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al consultar órdenes disponibles.' });
  }
};

/**
 * Consolida los datos fiscales del receptor y los conceptos gravados de uno o múltiples
 * folios de orden, calculando el valor unitario sin IVA (16%) y asignando claves SAT
 * predeterminadas listas para su edición antes del timbrado CFDI 4.0.
 *
 * @param {import('express').Request} req - Petición con `query.folios` (cadena separada por comas o arreglo).
 * @param {import('express').Response} res - Respuesta con cliente consolidado, conceptos y encabezados.
 * @returns {Promise<void>}
 */
const obtenerDetallesOrdenes = async (req, res) => {
  const { folios } = req.query; // Puede ser un string separado por comas o array
  if (!folios) {
    return res.status(400).json({ exito: false, mensaje: 'Debe especificar al menos un folio de orden.' });
  }

  const listaFolios = Array.isArray(folios) ? folios : folios.split(',').map(f => f.trim()).filter(Boolean);

  try {
    // 1. Obtener datos de los clientes y encabezados de las órdenes
    const [ordenesRows] = await pool.query(
      `SELECT o.folio_orden AS folio, o.total, o.id_cliente, c.nombre_completo, c.rfc, c.email, c.cp, c.domicilio, c.colonia, c.estado, c.telefono
       FROM orden o 
       LEFT JOIN clientes c ON o.id_cliente = c.id_cliente 
       WHERE o.folio_orden IN (?)`,
      [listaFolios]
    );

    if (ordenesRows.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'No se encontraron las órdenes especificadas.' });
    }

    // 2. Obtener los conceptos/detalles de todas las órdenes seleccionadas
    await asegurarColumnaSatFact();
    const [detallesRows] = await pool.query(
      `SELECT dv.folio_orden, dv.id_articulo, dv.cantidad, dv.precio_unitario, a.nombre, a.codigo, a.unidad, a.categoria, a.clave_prod_serv
       FROM detalle_venta dv 
       JOIN articulos a ON dv.id_articulo = a.id_articulo 
       WHERE dv.folio_orden IN (?)`,
      [listaFolios]
    );

    // Mapear conceptos a un formato editable con valores predeterminados SAT
    const conceptos = detallesRows.map(d => {
      const precioUnitario = parseFloat(d.precio_unitario) || 0;
      const subtotalConcepto = (precioUnitario / (1 + TASA_IVA));
      return {
        id_articulo: d.id_articulo,
        folio_orden: d.folio_orden,
        descripcion: d.nombre,
        cantidad: d.cantidad || 1,
        valorUnitario: parseFloat(subtotalConcepto.toFixed(4)),
        precioPublico: precioUnitario,
        claveProdServ: d.clave_prod_serv || obtenerClaveSatPorCategoria(d.categoria),
        claveUnidad: d.unidad || 'H87', // H87 = Pieza
        descuento: 0,
        objImp: '02'
      };
    });

    // Cliente consolidado (usamos el primero o cliente general)
    const primerCliente = ordenesRows[0];
    const cliente = {
      id_cliente: primerCliente.id_cliente,
      nombre: primerCliente.nombre_completo || 'PUBLICO EN GENERAL',
      rfc: primerCliente.rfc || 'XAXX010101000',
      email: primerCliente.email || '',
      cp: primerCliente.cp || '20000',
      domicilio: primerCliente.domicilio || '',
      regimen_fiscal: (!primerCliente.rfc || primerCliente.rfc === 'XAXX010101000')
        ? '616'
        : (String(primerCliente.rfc).trim().length === 12 ? '601' : '612')
    };

    res.status(200).json({
      exito: true,
      datos: {
        folios: listaFolios,
        cliente,
        conceptos,
        ordenes: ordenesRows
      }
    });

  } catch (error) {
    console.error('Error al obtener detalles de órdenes:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al consultar los detalles de las órdenes.' });
  }
};

/**
 * Orquesta el timbrado CFDI 4.0 para uno o varios folios de orden:
 * valida RFC y código postal fiscal, desglosa IVA y totales, invoca al PAC FACTE
 * (con soporte de fallback simulado si `FACTE_ALLOW_MOCK=true`), genera o persiste el PDF,
 * guarda la factura y el registro en `cfdi_timbrado` de forma transaccional y dispara
 * el envío asíncrono por correo electrónico.
 *
 * @param {import('express').Request} req - Petición con folios, parámetros fiscales SAT y conceptos/cliente opcionales.
 * @param {import('express').Response} res - Respuesta con `num_factura`, `uuid`, `pdf_url` y totales fiscales.
 * @returns {Promise<void>}
 */
const timbrarFactura = async (req, res) => {
  const { 
      folio_orden, folios_orden, id_sucursal, id_operador, metodo_pago = 'PUE', forma_pago = '01', 
      uso_cfdi = 'G01', regimen_fiscal = '616', serie = 'FAC', cliente_custom, conceptos_custom
  } = req.body;
  
  // Unificar folios
  let foliosArray = [];
  if (Array.isArray(folios_orden) && folios_orden.length > 0) {
    foliosArray = folios_orden;
  } else if (folio_orden) {
    foliosArray = [folio_orden];
  }

  const folioPrincipal = foliosArray.length > 0 ? foliosArray.join(', ') : `ORD-${Date.now()}`;
  const connection = await pool.getConnection();

  try {
    // 1. Obtener datos base si no vienen cliente_custom o conceptos_custom
    let ordenCliente = {
      nombre_completo: cliente_custom?.razon_social || cliente_custom?.nombre || 'PUBLICO EN GENERAL',
      rfc: cliente_custom?.rfc || 'XAXX010101000',
      email: cliente_custom?.email || '',
      cp: cliente_custom?.cp || '20000',
      domicilio: cliente_custom?.domicilio || '',
      id_cliente: cliente_custom?.id_cliente || null
    };

    if (foliosArray.length > 0 && !cliente_custom?.rfc) {
      const [ordenRows] = await connection.query(
        `SELECT o.folio_orden, o.total, o.id_cliente, c.email, c.rfc, c.nombre_completo, c.cp, c.domicilio 
         FROM orden o LEFT JOIN clientes c ON o.id_cliente = c.id_cliente WHERE o.folio_orden = ?`, 
        [foliosArray[0]]
      );
      if (ordenRows.length > 0 && ordenRows[0].id_cliente) {
        ordenCliente = {
          nombre_completo: ordenRows[0].nombre_completo || ordenCliente.nombre_completo,
          rfc: ordenRows[0].rfc || ordenCliente.rfc,
          email: ordenRows[0].email || ordenCliente.email,
          cp: ordenRows[0].cp || ordenCliente.cp,
          domicilio: ordenRows[0].domicilio || ordenCliente.domicilio,
          id_cliente: ordenRows[0].id_cliente
        };
      }
    }

    const rfcLimpio = String(ordenCliente.rfc || '').trim().toUpperCase();
    const cpLimpio = String(ordenCliente.cp || '').trim();
    if (!RFC_REGEX.test(rfcLimpio)) {
      return res.status(400).json({ exito: false, mensaje: 'El RFC del receptor no tiene un formato fiscal válido.' });
    }
    if (!CP_REGEX.test(cpLimpio)) {
      return res.status(400).json({ exito: false, mensaje: 'El código postal del receptor debe tener exactamente 5 dígitos.' });
    }
    ordenCliente.rfc = rfcLimpio;
    ordenCliente.cp = cpLimpio;

    // 2. Determinar la lista de conceptos final
    let conceptosFinales = [];

    if (Array.isArray(conceptos_custom) && conceptos_custom.length > 0) {
      // Usar los conceptos personalizados (modificados o agregados como artículos de prueba/falsos)
      conceptosFinales = conceptos_custom.map((c, index) => {
        const cant = parseFloat(c.cantidad) || 1;
        const valUnit = parseFloat(c.valorUnitario) || parseFloat(c.precio_unitario) || 0;
        const desc = parseFloat(c.descuento) || 0;
        const imp = (cant * valUnit) - desc;
        return {
          NoIdentificacion: c.noIdentificacion || c.id_articulo || `ART-${index + 1}`,
          ClaveProdServ: c.claveProdServ || '42142901',
          ClaveUnidad: c.claveUnidad || 'H87',
          Cantidad: cant,
          Descripcion: c.descripcion || `Concepto ${index + 1}`,
          ValorUnitario: valUnit,
          Descuento: desc,
          Importe: parseFloat(imp.toFixed(2)),
          ObjImp: c.objImp || '02'
        };
      });
    } else if (foliosArray.length > 0) {
      // Cargar los productos reales de las órdenes seleccionadas
      await asegurarColumnaSatFact();
      const [detalles] = await connection.query(
        `SELECT d.id_articulo, d.cantidad, d.precio_unitario, a.nombre, a.codigo, a.unidad, a.categoria, a.clave_prod_serv
         FROM detalle_venta d JOIN articulos a ON d.id_articulo = a.id_articulo WHERE d.folio_orden IN (?)`,
        [foliosArray]
      );
      conceptosFinales = detalles.map((d, index) => {
        const cant = d.cantidad || 1;
        const precioUnitarioConIva = parseFloat(d.precio_unitario) || 0;
        const valUnitSinIva = precioUnitarioConIva / (1 + TASA_IVA);
        const imp = cant * valUnitSinIva;
        return {
          NoIdentificacion: d.codigo || `ART-${d.id_articulo}`,
          ClaveProdServ: d.clave_prod_serv || obtenerClaveSatPorCategoria(d.categoria),
          ClaveUnidad: d.unidad || 'H87',
          Cantidad: cant,
          Descripcion: d.nombre,
          ValorUnitario: parseFloat(valUnitSinIva.toFixed(4)),
          Descuento: 0,
          Importe: parseFloat(imp.toFixed(2)),
          ObjImp: '02'
        };
      });
    }

    if (conceptosFinales.length === 0) {
      return res.status(400).json({ exito: false, mensaje: 'La factura debe incluir al menos un concepto.' });
    }

    // 3. Totales fiscales
    const subtotal = conceptosFinales.reduce((acc, curr) => acc + curr.Importe, 0);
    const descuentoTotal = conceptosFinales.reduce((acc, curr) => acc + (curr.Descuento || 0), 0);
    const iva_trasladado = (subtotal - descuentoTotal) * TASA_IVA;
    const total = (subtotal - descuentoTotal) + iva_trasladado;

    // 4. Armar el payload para el PAC
    const folioSolicitud = Date.now().toString().slice(-6);
    const payloadFacte = {
      Serie: serie,
      Folio: folioSolicitud,
      RfcReceptor: ordenCliente.rfc,
      NombreReceptor: ordenCliente.nombre_completo,
      CPReceptor: ordenCliente.cp,
      RegimenFiscalReceptor: regimen_fiscal,
      email: ordenCliente.email || '',
      UsoCFDI: uso_cfdi,
      MetodoPago: metodo_pago,
      FormaPago: forma_pago,
      Moneda: 'MXN',
      SubTotal: subtotal.toFixed(2),
      Descuento: descuentoTotal.toFixed(2),
      IvaTrasladado: iva_trasladado.toFixed(2),
      Total: total.toFixed(2),
      TipoDeComprobante: 'I',
      Conceptos: conceptosFinales
    };

    // 5. Llamada a PAC (con mock de prueba automático si es sandbox)
    const respuestaPAC = await pacService.timbrarComprobante(payloadFacte);
    if (!respuestaPAC.exito) {
      return res.status(400).json({
        exito: false, mensaje: "El SAT/PAC rechazó la factura", detalle: respuestaPAC.mensaje
      });
    }

    const { uuid, xml: xml_sat, pdfBase64, folio_generado } = respuestaPAC;
    const num_factura = `FAC-${folioSolicitud}`;
    const folioXmlMatch = xml_sat ? String(xml_sat).match(/\bFolio="([^"]+)"/i) : null;
    const folioInterno = folio_generado || (folioXmlMatch ? folioXmlMatch[1] : folioSolicitud);

    // 6. Generación / guardado de PDF (priorizar el PDF oficial de FACTE si viene en base64)
    const nombrePdf = `${num_factura}.pdf`;
    let pdf_url = `/facturas/${nombrePdf}`;
    try {
      if (pdfBase64) {
        const facturasDir = path.join(__dirname, '../../public/facturas');
        if (!fs.existsSync(facturasDir)) {
          fs.mkdirSync(facturasDir, { recursive: true });
        }
        fs.writeFileSync(path.join(facturasDir, nombrePdf), Buffer.from(pdfBase64, 'base64'));
      } else {
        const datosParaPDF = {
          uuid,
          num_factura,
          serie,
          fecha: new Date().toLocaleDateString('es-MX'),
          cliente: { 
            nombre: ordenCliente.nombre_completo, 
            rfc: ordenCliente.rfc, 
            uso_cfdi, 
            regimen: regimen_fiscal,
            cp: ordenCliente.cp,
            domicilio: ordenCliente.domicilio 
          },
          conceptos: conceptosFinales.map(c => ({
              cantidad: c.Cantidad, 
              descripcion: c.Descripcion,
              precio_unitario: c.ValorUnitario.toFixed(2), 
              importe: c.Importe.toFixed(2)
          })),
          totales: { 
            subtotal: subtotal.toFixed(2), 
            descuento: descuentoTotal.toFixed(2),
            iva: iva_trasladado.toFixed(2), 
            total: total.toFixed(2) 
          }
        };
        pdf_url = await pdfService.generarFacturaPDF(datosParaPDF, nombrePdf);
      }
    } catch (pdfErr) {
      console.warn("Aviso al generar PDF:", pdfErr.message);
    }

    // 7. INICIAR TRANSACCIÓN EN BASE DE DATOS
    await connection.beginTransaction();

    // Resolver un id_cliente válido existente en `clientes` para respetar la FK `factura_ibfk_3`
    let idClienteFinal = ordenCliente.id_cliente ? Number(ordenCliente.id_cliente) : null;
    if (!idClienteFinal && foliosArray.length > 0) {
      const [ordCli] = await connection.query(
        'SELECT id_cliente FROM orden WHERE folio_orden = ? AND id_cliente IS NOT NULL LIMIT 1',
        [foliosArray[0]]
      ).catch(() => [[]]);
      if (ordCli && ordCli.length > 0) {
        idClienteFinal = Number(ordCli[0].id_cliente);
      }
    }

    if (idClienteFinal) {
      const [cliExiste] = await connection.query(
        'SELECT id_cliente FROM clientes WHERE id_cliente = ? LIMIT 1',
        [idClienteFinal]
      ).catch(() => [[]]);
      if (!cliExiste || cliExiste.length === 0) {
        idClienteFinal = null;
      }
    }

    if (!idClienteFinal && ordenCliente.rfc) {
      const [cliPorRfc] = await connection.query(
        'SELECT id_cliente FROM clientes WHERE UPPER(rfc) = ? ORDER BY id_cliente ASC LIMIT 1',
        [ordenCliente.rfc]
      ).catch(() => [[]]);
      if (cliPorRfc && cliPorRfc.length > 0) {
        idClienteFinal = Number(cliPorRfc[0].id_cliente);
      }
    }

    if (!idClienteFinal) {
      const [cliDefault] = await connection.query(
        'SELECT id_cliente FROM clientes ORDER BY id_cliente ASC LIMIT 1'
      ).catch(() => [[]]);
      if (cliDefault && cliDefault.length > 0) {
        idClienteFinal = Number(cliDefault[0].id_cliente);
      } else {
        const [insCli] = await connection.query(
          `INSERT INTO clientes (nombre_completo, rfc, cp) VALUES (?, ?, ?)`,
          [ordenCliente.nombre_completo || 'PUBLICO EN GENERAL', ordenCliente.rfc || 'XAXX010101000', ordenCliente.cp || '20000']
        ).catch(() => [null]);
        idClienteFinal = insCli?.insertId || null;
      }
    }

    // Verificar si el folio_orden es único y existe en la tabla orden para respetar la Foreign Key fk_factura_orden
    let folioOrdenFK = null;
    if (foliosArray.length === 1) {
      const [existeOrden] = await connection.query('SELECT folio_orden FROM orden WHERE folio_orden = ?', [foliosArray[0]]);
      if (existeOrden.length > 0) {
        folioOrdenFK = foliosArray[0];
      }
    }

    const sucursalSegura = resolverSucursalOperativa(req, id_sucursal);
    const idOperadorSeguro = resolverOperadorId(req, id_operador);

    await connection.query(
      `INSERT INTO factura 
       (num_factura, folio_interno, folio_orden, fecha, iva, subtotal, descuento, iva_trasladado, total, serie, metodo_pago, forma_pago, estatus, id_sucursal, id_cliente, id_operador) 
       VALUES (?, ?, ?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        num_factura, folioInterno, folioOrdenFK, iva_trasladado.toFixed(2), subtotal.toFixed(2), descuentoTotal.toFixed(2), iva_trasladado.toFixed(2), total.toFixed(2), 
        serie, metodo_pago, forma_pago, 'VIGENTE', sucursalSegura, idClienteFinal, idOperadorSeguro
      ]
    );

    await connection.query(
      `INSERT INTO cfdi_timbrado 
       (id_factura, uuid, rfc_receptor, razon_social_receptor, regimen_fiscal_receptor, cp_receptor, uso_cfdi, xml_sat, estatus_sat) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [num_factura, uuid, ordenCliente.rfc, ordenCliente.nombre_completo, regimen_fiscal, ordenCliente.cp, uso_cfdi, xml_sat, 'VIGENTE']
    );

    await connection.commit();

    // Enviar el correo al cliente de forma asíncrona (sin bloquear la respuesta HTTP)
    const tieneCorreoFacturacion = !!(
      (process.env.MAIL_FACTURACION_USER && process.env.MAIL_FACTURACION_PASS) ||
      (process.env.MAIL_FINANZAS_USER && process.env.MAIL_FINANZAS_PASS) ||
      (process.env.EMAIL_USER && process.env.EMAIL_PASS)
    );
    if (ordenCliente.email && tieneCorreoFacturacion) {
      correoService.enviarFactura(ordenCliente.email, ordenCliente.nombre_completo, uuid, pdf_url).catch(err => {
        console.warn('[Correo Service Notice] No se pudo enviar el correo:', err.message);
      });
    }

    res.status(200).json({
      exito: true, 
      mensaje: 'Factura timbrada y guardada correctamente.', 
      datos: { 
        num_factura, 
        uuid, 
        pdf_url,
        subtotal: subtotal.toFixed(2),
        iva: iva_trasladado.toFixed(2),
        total: total.toFixed(2)
      }
    });

  } catch (error) {
    await connection.rollback();
    console.error('Error al timbrar factura:', error);
    res.status(500).json({ exito: false, mensaje: error.message || 'Error interno al procesar la factura.' });
  } finally {
    connection.release();
  }
};

/**
 * @function obtenerFacturasConFiltros
 * @description Obtiene facturas filtradas por rango de fechas, estatus, id_cliente o término de búsqueda.
 * @route GET /api/facturacion/obtenerFacturas
 */
const obtenerFacturasConFiltros = async (req, res) => {
  const { fecha_inicio, fecha_fin, id_cliente, busqueda, estatus } = req.query;
  
  try {
    let query = `
      SELECT f.num_factura, cfdi.uuid, cfdi.uso_cfdi, cfdi.estatus_sat, f.folio_orden, f.fecha, 
             f.subtotal, f.descuento, f.iva_trasladado, f.total, f.estatus, f.serie, f.metodo_pago, f.forma_pago,
             COALESCE(cfdi.razon_social_receptor, c.nombre_completo, 'PUBLICO EN GENERAL') AS cliente, 
             COALESCE(cfdi.rfc_receptor, c.rfc, 'XAXX010101000') AS rfc, 
             f.id_cliente
      FROM factura f
      LEFT JOIN cfdi_timbrado cfdi ON f.num_factura = cfdi.id_factura
      LEFT JOIN clientes c ON f.id_cliente = c.id_cliente
      WHERE 1=1
    `;
    const params = [];

    if (id_cliente) {
      query += ` AND f.id_cliente = ?`;
      params.push(id_cliente);
    }

    if (estatus && estatus !== 'TODAS') {
      query += ` AND f.estatus = ?`;
      params.push(estatus);
    }

    if (busqueda) {
      query += ` AND (f.num_factura LIKE ? OR f.folio_orden LIKE ? OR cfdi.uuid LIKE ? OR cfdi.razon_social_receptor LIKE ? OR cfdi.rfc_receptor LIKE ?)`;
      const term = `%${busqueda}%`;
      params.push(term, term, term, term, term);
    }

    if (fecha_inicio && fecha_fin) {
      query += ` AND DATE(f.fecha) BETWEEN ? AND ?`;
      params.push(fecha_inicio, fecha_fin);
    }

    query += ` ORDER BY f.fecha DESC`;

    const [facturas] = await pool.query(query, params);
    res.status(200).json({ exito: true, datos: facturas });
  } catch (error) {
    console.error('Error al filtrar facturas:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al consultar las facturas filtradas.' });
  }
};

/**
 * @function cancelarFactura
 * @description Cancela el CFDI en el PAC y actualiza el estatus en la BD
 * @route PUT /api/facturacion/:num_factura/cancelar
 */
const cancelarFactura = async (req, res) => {
  const { num_factura } = req.params;
  const { motivo = '02', uuid_sustitucion } = req.body; 

  const id_operador = req.user?.id_operador || 1;
  const id_sucursal = req.user?.id_sucursal || req.user?.sucursal || 'HL01';

  let uuidFiscal = 'DESCONOCIDO'; 
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [cfdiRows] = await connection.query(
      `SELECT f.serie, f.num_factura, f.folio_interno, cfdi.uuid, cfdi.estatus_sat, cfdi.xml_sat
       FROM factura f
       JOIN cfdi_timbrado cfdi ON f.num_factura = cfdi.id_factura
       WHERE f.num_factura = ?`,
      [num_factura]
    );

    if (cfdiRows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ exito: false, mensaje: 'Datos fiscales de la factura no encontrados.' });
    }

    const cfdi = cfdiRows[0];
    uuidFiscal = cfdi.uuid;

    if (cfdi.estatus_sat === 'CANCELADO') {
      await connection.rollback();
      return res.status(400).json({ exito: false, mensaje: 'La factura ya se encuentra cancelada previamente.' });
    }

    const { serieFactura, folioFactura } = extraerSerieYFolioCfdi(cfdi);

    let folioSustitucion = '';
    if (motivo === '01') {
      if (!uuid_sustitucion) {
        await connection.rollback();
        return res.status(400).json({ exito: false, mensaje: 'El motivo 01 requiere el UUID de la factura de sustitución.' });
      }
      const [sustRows] = await connection.query(
        `SELECT f.serie, f.num_factura, f.folio_interno, cfdi.xml_sat
         FROM factura f
         JOIN cfdi_timbrado cfdi ON f.num_factura = cfdi.id_factura
         WHERE cfdi.uuid = ? LIMIT 1`,
        [uuid_sustitucion]
      );
      if (sustRows.length > 0) {
        const sustInfo = extraerSerieYFolioCfdi(sustRows[0]);
        folioSustitucion = `${sustInfo.serieFactura}|${sustInfo.folioFactura}`;
      } else {
        folioSustitucion = String(uuid_sustitucion).trim();
      }
    }

    const respuestaPAC = await pacService.cancelarComprobante({
      serie: serieFactura,
      folio: folioFactura,
      motivo,
      folioSustitucion
    });

    if (!respuestaPAC.exito) {
      if (respuestaPAC.enProcesoCancelacion) {
        await connection.query(
          `UPDATE cfdi_timbrado SET estatus_sat = 'EN_PROCESO_CANCELACION', codigo_estatus_sat = ? WHERE id_factura = ?`,
          [String(respuestaPAC.mensaje || '105 - Cancelación en proceso SAT').slice(0, 45), num_factura]
        );
        await connection.commit();
        return res.status(200).json({
          exito: true,
          enProceso: true,
          mensaje: `La cancelación ya fue enviada a FACTE/SAT y está en proceso (${respuestaPAC.mensaje}). Usa "Sincronizar FACTE" para confirmar el acuse final.`
        });
      }

      if (respuestaPAC.yaCancelado) {
        await connection.query(`UPDATE factura SET estatus = 'CANCELADA' WHERE num_factura = ?`, [num_factura]);
        await connection.query(
          `UPDATE cfdi_timbrado SET estatus_sat = 'CANCELADO', codigo_estatus_sat = '104 - Cancelado previamente' WHERE id_factura = ?`,
          [num_factura]
        );
        await connection.commit();
        return res.status(200).json({
          exito: true,
          mensaje: `La factura ${num_factura} ya estaba cancelada en FACTE/SAT; estatus actualizado.`
        });
      }

      await connection.rollback();
      return res.status(400).json({
        exito: false,
        mensaje: 'El SAT/PAC rechazó la cancelación',
        detalle: `${respuestaPAC.mensaje} (Serie: ${serieFactura}, Folio: ${folioFactura})`
      });
    }

    const codigoRespuestaSat = `${respuestaPAC.codigo || '201'} - Motivo ${motivo}`.slice(0, 45);
    const acuse_pac = JSON.stringify({
      mensaje: respuestaPAC.mensaje || 'Cancelación procesada ante el SAT',
      acuse: respuestaPAC.xml || `ACUSE_${Date.now()}`
    });

    await connection.query(
      `UPDATE factura SET estatus = 'CANCELADA' WHERE num_factura = ?`,
      [num_factura]
    );

    await connection.query(
      `UPDATE cfdi_timbrado SET estatus_sat = 'CANCELADO', codigo_estatus_sat = ? WHERE id_factura = ?`,
      [codigoRespuestaSat, num_factura]
    );

    await connection.query(
      `INSERT INTO bitacora_fiscal 
      (id_factura, uuid, fecha_hora, id_operador, id_sucursal, tipo_evento, motivo_cancelacion, estatus, respuesta_pac) 
      VALUES (?, ?, NOW(), ?, ?, 'CANCELACION', ?, 'EXITO', ?)`,
      [num_factura, uuidFiscal, id_operador, id_sucursal, motivo, acuse_pac]
    );

    await connection.commit();

    res.status(200).json({
      exito: true,
      mensaje: `La factura ${num_factura} (UUID: ${uuidFiscal}) fue cancelada correctamente.`
    });

  } catch (error) {
    await connection.rollback();
    console.error('Error al cancelar factura:', error);
    res.status(500).json({ exito: false, mensaje: error.message || 'Error interno al cancelar la factura.' });
  } finally {
    connection.release();
  }
};

/**
 * @function descargarXML
 * @description Recupera el XML de la factura para su descarga
 * @route GET /api/facturacion/:num_factura/xml
 */
const descargarXML = async (req, res) => {
  const { num_factura } = req.params;

  try {
    const [rows] = await pool.query(
      `SELECT xml_sat, uuid FROM cfdi_timbrado WHERE id_factura = ?`, 
      [num_factura]
    );

    if (rows.length === 0 || !rows[0].xml_sat) {
      return res.status(404).json({ exito: false, mensaje: 'El archivo XML no está disponible para esta factura.' });
    }

    const xmlData = rows[0].xml_sat;
    const uuid = rows[0].uuid || num_factura;

    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Content-Disposition', `attachment; filename=Factura_${uuid}.xml`);
    res.status(200).send(xmlData);

  } catch (error) {
    console.error('Error al descargar XML:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al generar el archivo XML.' });
  }
};

/**
 * @function descargarPDF
 * @description Descarga o visualiza el PDF de la factura
 * @route GET /api/facturacion/:num_factura/pdf
 */
const descargarPDF = async (req, res) => {
  const { num_factura } = req.params;

  if (!/^[A-Za-z0-9_-]+$/.test(num_factura)) {
    return res.status(400).json({ exito: false, mensaje: 'Número de factura inválido.' });
  }

  try {
    const facturasDir = path.resolve(__dirname, '../../public/facturas');
    const pdfPath = path.resolve(facturasDir, `${path.basename(num_factura)}.pdf`);
    if (!pdfPath.startsWith(facturasDir + path.sep)) {
      return res.status(400).json({ exito: false, mensaje: 'Ruta de factura inválida.' });
    }
    
    if (fs.existsSync(pdfPath)) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename=${num_factura}.pdf`);
      return res.sendFile(pdfPath);
    }

    // Si el archivo físico no existe en disco, se intenta reconstruir
    const [rows] = await pool.query(
      `SELECT f.num_factura, f.serie, f.fecha, f.subtotal, f.descuento, f.iva_trasladado, f.total,
              cfdi.uuid, cfdi.razon_social_receptor, cfdi.rfc_receptor, cfdi.uso_cfdi, cfdi.regimen_fiscal_receptor, cfdi.cp_receptor
       FROM factura f
       JOIN cfdi_timbrado cfdi ON f.num_factura = cfdi.id_factura
       WHERE f.num_factura = ?`,
      [num_factura]
    );

    if (rows.length === 0) {
      return res.status(404).json({ exito: false, mensaje: 'Factura no encontrada.' });
    }

    const f = rows[0];
    const datosPDF = {
      uuid: f.uuid,
      num_factura: f.num_factura,
      serie: f.serie || 'FAC',
      fecha: new Date(f.fecha).toLocaleDateString('es-MX'),
      cliente: {
        nombre: f.razon_social_receptor,
        rfc: f.rfc_receptor,
        uso_cfdi: f.uso_cfdi,
        regimen: f.regimen_fiscal_receptor,
        cp: f.cp_receptor
      },
      conceptos: [
        { cantidad: 1, descripcion: 'Consumo / Servicio óptico general', precio_unitario: parseFloat(f.subtotal).toFixed(2), importe: parseFloat(f.subtotal).toFixed(2) }
      ],
      totales: {
        subtotal: parseFloat(f.subtotal).toFixed(2),
        descuento: parseFloat(f.descuento).toFixed(2),
        iva: parseFloat(f.iva_trasladado).toFixed(2),
        total: parseFloat(f.total).toFixed(2)
      }
    };

    const nombrePdf = `${path.basename(num_factura)}.pdf`;
    await pdfService.generarFacturaPDF(datosPDF, nombrePdf);

    if (!pdfPath.startsWith(facturasDir + path.sep)) {
      return res.status(400).json({ exito: false, mensaje: 'Ruta de factura inválida.' });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=${nombrePdf}`);
    return res.sendFile(pdfPath);

  } catch (error) {
    console.error('Error al descargar PDF:', error);
    res.status(500).json({ exito: false, mensaje: 'Error al procesar el archivo PDF.' });
  }
};

/**
 * Lista los productos activos con su Clave SAT actual (para gestión de Contador/Admin).
 * @route GET /api/facturacion/productos-sat
 */
const obtenerProductosSat = async (req, res) => {
  const { busqueda } = req.query;
  try {
    await asegurarColumnaSatFact();
    let sql = `
      SELECT a.id_articulo, a.codigo, a.nombre, a.categoria, a.clave_prod_serv,
             COALESCE(det.marca, '') AS marca
      FROM articulos a
      LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
      WHERE a.activo = 1
    `;
    const params = [];
    if (busqueda && String(busqueda).trim() !== '') {
      sql += ' AND (a.codigo LIKE ? OR a.nombre LIKE ? OR a.categoria LIKE ? OR det.marca LIKE ?)';
      const t = `%${String(busqueda).trim()}%`;
      params.push(t, t, t, t);
    }
    sql += ' ORDER BY a.id_articulo DESC LIMIT 150';
    const [rows] = await pool.query(sql, params);
    const datos = (rows || []).map(r => ({
      ...r,
      clave_prod_serv: r.clave_prod_serv || obtenerClaveSatPorCategoria(r.categoria)
    }));
    return res.status(200).json({ exito: true, datos });
  } catch (error) {
    console.error('Error al consultar productos SAT:', error);
    return res.status(500).json({ exito: false, mensaje: 'Error al consultar claves SAT de productos.' });
  }
};

/**
 * Actualiza la clave SAT (clave_prod_serv) de un producto (solo Administrador/Contador).
 * @route PUT /api/facturacion/productos-sat/:id_articulo
 */
const actualizarClaveSatProducto = async (req, res) => {
  const { id_articulo } = req.params;
  const { clave_prod_serv } = req.body;
  if (!clave_prod_serv || !/^\d{6,10}$/.test(String(clave_prod_serv).trim())) {
    return res.status(400).json({ exito: false, mensaje: 'Clave SAT inválida (debe tener de 6 a 10 dígitos).' });
  }
  try {
    await asegurarColumnaSatFact();
    await pool.query(
      'UPDATE articulos SET clave_prod_serv = ? WHERE id_articulo = ?',
      [String(clave_prod_serv).trim(), Number(id_articulo)]
    );
    return res.status(200).json({ exito: true, mensaje: 'Clave SAT actualizada correctamente.' });
  } catch (error) {
    console.error('Error al actualizar clave SAT:', error);
    return res.status(500).json({ exito: false, mensaje: 'Error al actualizar la clave SAT del producto.' });
  }
};

/**
 * Extrae Serie y Folio reales del XML timbrado (fuente autoritativa de FACTE),
 * con respaldo en `folio_interno` o `num_factura`.
 */
function extraerSerieYFolioCfdi(cfdi) {
  const xmlStr = cfdi?.xml_sat ? String(cfdi.xml_sat) : '';
  const serieMatch = xmlStr.match(/<cfdi:Comprobante[^>]*\bSerie="([^"]+)"/i);
  const folioMatch = xmlStr.match(/<cfdi:Comprobante[^>]*\bFolio="([^"]+)"/i);

  const serieFactura = (serieMatch && serieMatch[1]) || cfdi?.serie || 'FAC';
  let folioFactura = '';

  if (folioMatch && folioMatch[1]) {
    folioFactura = String(folioMatch[1]).trim();
  } else if (cfdi?.folio_interno && !String(cfdi.folio_interno).toUpperCase().startsWith('FAC-')) {
    folioFactura = String(cfdi.folio_interno).trim();
  } else {
    folioFactura = String(cfdi?.folio_interno || cfdi?.num_factura || '').replace(/^[A-Za-z]+-/, '').trim();
  }

  return { serieFactura, folioFactura };
}

/**
 * Consulta en FACTE (`conectorcd.php?wsdl`, cancelacion=0) el estatus vigente/cancelado
 * de una factura y actualiza la base de datos y PDF/XML locales si aplica.
 */
async function consultarYActualizarRegistroFacte(cfdi) {
  const { serieFactura, folioFactura } = extraerSerieYFolioCfdi(cfdi);
  const resp = await pacService.consultarDocumento({ serie: serieFactura, folio: folioFactura });

  let nuevoEstatusFactura = cfdi.estatus || 'VIGENTE';
  let nuevoEstatusSat = cfdi.estatus_sat || 'VIGENTE';
  const codigoMsg = String(resp.mensaje || resp.codigo || '').slice(0, 45);

  if (resp.exito) {
    nuevoEstatusFactura = 'VIGENTE';
    nuevoEstatusSat = 'VIGENTE';
    if (resp.pdfBase64) {
      const facturasDir = path.join(__dirname, '../../public/facturas');
      if (!fs.existsSync(facturasDir)) fs.mkdirSync(facturasDir, { recursive: true });
      const pdfFile = path.join(facturasDir, `${path.basename(cfdi.num_factura)}.pdf`);
      if (!fs.existsSync(pdfFile)) {
        fs.writeFileSync(pdfFile, Buffer.from(resp.pdfBase64, 'base64'));
      }
    }
    if (resp.xml && !cfdi.xml_sat) {
      await pool.query('UPDATE cfdi_timbrado SET xml_sat = ? WHERE id_factura = ?', [resp.xml, cfdi.num_factura]);
    }
  } else if (resp.yaCancelado) {
    nuevoEstatusFactura = 'CANCELADA';
    nuevoEstatusSat = 'CANCELADO';
  } else if (resp.enProcesoCancelacion) {
    nuevoEstatusSat = 'EN_PROCESO_CANCELACION';
  }

  await pool.query('UPDATE factura SET estatus = ? WHERE num_factura = ?', [nuevoEstatusFactura, cfdi.num_factura]);
  await pool.query(
    'UPDATE cfdi_timbrado SET estatus_sat = ?, codigo_estatus_sat = ? WHERE id_factura = ?',
    [nuevoEstatusSat, codigoMsg || nuevoEstatusSat, cfdi.num_factura]
  );

  return {
    num_factura: cfdi.num_factura,
    serie: serieFactura,
    folio: folioFactura,
    estatus: nuevoEstatusFactura,
    estatus_sat: nuevoEstatusSat,
    detalle_facte: resp.mensaje || resp.codigo || 'Consultado'
  };
}

/**
 * Sincroniza el estatus de una factura individual directamente con la API de FACTE.
 * @route POST /api/facturacion/:num_factura/sincronizar-estatus
 */
const sincronizarEstatusFactura = async (req, res) => {
  const { num_factura } = req.params;
  try {
    const [rows] = await pool.query(
      `SELECT f.num_factura, f.serie, f.folio_interno, f.estatus, cfdi.estatus_sat, cfdi.xml_sat
       FROM factura f
       JOIN cfdi_timbrado cfdi ON f.num_factura = cfdi.id_factura
       WHERE f.num_factura = ? LIMIT 1`,
      [num_factura]
    );
    if (!rows.length) {
      return res.status(404).json({ exito: false, mensaje: 'Factura no encontrada.' });
    }
    const resultado = await consultarYActualizarRegistroFacte(rows[0]);
    return res.status(200).json({
      exito: true,
      mensaje: `Estatus FACTE: ${resultado.estatus_sat} (${resultado.detalle_facte})`,
      datos: resultado
    });
  } catch (error) {
    console.error('Error al sincronizar estatus FACTE:', error);
    return res.status(500).json({ exito: false, mensaje: 'Error al consultar estatus en FACTE.' });
  }
};

/**
 * Sincroniza el estatus contra FACTE de las facturas activas / en proceso más recientes.
 * @route POST /api/facturacion/sincronizar-lote
 */
const sincronizarEstatusLote = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT f.num_factura, f.serie, f.folio_interno, f.estatus, cfdi.estatus_sat, cfdi.xml_sat
       FROM factura f
       JOIN cfdi_timbrado cfdi ON f.num_factura = cfdi.id_factura
       WHERE f.estatus != 'CANCELADA' OR cfdi.estatus_sat = 'EN_PROCESO_CANCELACION'
       ORDER BY f.fecha DESC
       LIMIT 20`
    );

    const resultados = [];
    for (const row of rows) {
      const r = await consultarYActualizarRegistroFacte(row).catch((e) => ({
        num_factura: row.num_factura,
        error: e.message
      }));
      resultados.push(r);
    }

    return res.status(200).json({
      exito: true,
      mensaje: `Se consultaron ${resultados.length} factura(s) en FACTE.`,
      datos: resultados
    });
  } catch (error) {
    console.error('Error al sincronizar lote FACTE:', error);
    return res.status(500).json({ exito: false, mensaje: 'Error al sincronizar facturas con FACTE.' });
  }
};

module.exports = {
  obtenerOrdenesParaFacturar,
  obtenerDetallesOrdenes,
  timbrarFactura,
  obtenerFacturasConFiltros,
  cancelarFactura,
  sincronizarEstatusFactura,
  sincronizarEstatusLote,
  descargarXML,
  descargarPDF,
  obtenerProductosSat,
  actualizarClaveSatProducto
};