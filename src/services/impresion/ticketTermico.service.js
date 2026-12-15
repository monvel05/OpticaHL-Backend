// src/services/impresion/ticketTermico.service.js
const PDFDocument = require('pdfkit');
const {
  EMPRESA,
  FORMATOS_PAPEL,
  formatearMoneda,
  formatearFecha,
  formatearFechaHora
} = require('./constantes');

const { anchoPt: ANCHO_80MM, margenX: MARGEN_X, margenY: MARGEN_Y } = FORMATOS_PAPEL.TERMICO_80MM;
const ANCHO_CONTENIDO = ANCHO_80MM - MARGEN_X * 2;

const dibujarSeparador = (doc, y, punteado = true) => {
  doc.save();
  doc.strokeColor('#444444').lineWidth(0.6);
  if (punteado) {
    doc.dash(2, { space: 2 });
  }
  doc.moveTo(MARGEN_X, y).lineTo(ANCHO_80MM - MARGEN_X, y).stroke();
  doc.undash();
  doc.restore();
  return y + 5;
};

/**
 * Dibuja el encabezado unificado de rollo térmico 80mm:
 * "Hospital de Lentes" en fuente grande destacada, RFC empresarial debajo y datos de sucursal.
 */
const dibujarEncabezadoTermico = (doc, sucursal, subtitulo) => {
  doc.fillColor('#000000');
  doc.font('Helvetica-Bold').fontSize(15).text(EMPRESA.nombre, MARGEN_X, MARGEN_Y, {
    width: ANCHO_CONTENIDO,
    align: 'center'
  });

  doc.font('Helvetica-Bold').fontSize(7.5).text(`RFC: ${EMPRESA.rfc}`, {
    width: ANCHO_CONTENIDO,
    align: 'center'
  });

  if (sucursal) {
    const nombreSuc = sucursal.nombre
      ? `${sucursal.nombre}${sucursal.id_sucursal ? ` (${sucursal.id_sucursal})` : ''}`
      : '';
    if (nombreSuc) {
      doc.font('Helvetica-Bold').fontSize(8).text(nombreSuc, {
        width: ANCHO_CONTENIDO,
        align: 'center'
      });
    }
    if (sucursal.direccion) {
      doc.font('Helvetica').fontSize(7).text(sucursal.direccion, {
        width: ANCHO_CONTENIDO,
        align: 'center'
      });
    }
    if (sucursal.telefono) {
      doc.font('Helvetica').fontSize(7).text(`Tel: ${sucursal.telefono}`, {
        width: ANCHO_CONTENIDO,
        align: 'center'
      });
    }
  }

  if (subtitulo) {
    doc.moveDown(0.25);
    doc.font('Helvetica-Bold').fontSize(8.5).text(subtitulo.toUpperCase(), {
      width: ANCHO_CONTENIDO,
      align: 'center'
    });
  }

  doc.y = dibujarSeparador(doc, doc.y + 4, true);
};

/**
 * Calcula una altura adecuada para rollo térmico 80mm evitando cortes de página o papel desperdiciado.
 */
const calcularAltoTicketOrden = (articulos = [], pagos = []) => {
  const base = 290;
  const altoArticulos = Math.max(1, articulos.length) * 20;
  const altoPagos = Math.max(1, pagos.length) * 14;
  return Math.max(360, base + altoArticulos + altoPagos);
};

/**
 * Genera el Ticket de Venta y Comprobante de Pago en rollo térmico de 80 mm.
 *
 * @param {import('stream').Writable} streamSalida - Flujo destino (ej. `res` de Express).
 * @param {Object} datos - Información de orden, artículos, pagos y sucursal.
 */
const generarTicketOrdenTermico = (streamSalida, datos) => {
  const {
    folio,
    fechaEmision,
    estatus,
    clienteNombre,
    clienteTelefono,
    operadorNombre,
    sucursal,
    articulos = [],
    pagos = [],
    totalOrden = 0
  } = datos;

  const altoDinamico = calcularAltoTicketOrden(articulos, pagos);

  const doc = new PDFDocument({
    size: [ANCHO_80MM, altoDinamico],
    margins: { top: MARGEN_Y, bottom: MARGEN_Y, left: MARGEN_X, right: MARGEN_X },
    autoFirstPage: true
  });

  doc.pipe(streamSalida);

  dibujarEncabezadoTermico(doc, sucursal, 'Ticket de Venta y Comprobante de Pago');

  // Datos generales
  doc.font('Helvetica-Bold').fontSize(8).text(`Folio: ${folio || 'N/A'}`, MARGEN_X, doc.y, {
    width: ANCHO_CONTENIDO
  });
  doc.font('Helvetica').fontSize(7.5);
  doc.text(`Fecha: ${formatearFechaHora(fechaEmision)}`, { width: ANCHO_CONTENIDO });
  doc.text(`Cliente: ${clienteNombre || 'Cliente General'}`, { width: ANCHO_CONTENIDO });
  if (clienteTelefono) {
    doc.text(`Teléfono: ${clienteTelefono}`, { width: ANCHO_CONTENIDO });
  }
  if (estatus) {
    doc.text(`Estado: ${estatus}`, { width: ANCHO_CONTENIDO });
  }
  doc.text(`Atendió: ${operadorNombre || 'Cajero'}`, { width: ANCHO_CONTENIDO });

  doc.y = dibujarSeparador(doc, doc.y + 4, true);

  // Detalle de compra
  doc.font('Helvetica-Bold').fontSize(8).text('DETALLE DE COMPRA', MARGEN_X, doc.y, {
    width: ANCHO_CONTENIDO
  });
  doc.moveDown(0.2);

  // Encabezado de columnas
  const yCol = doc.y;
  doc.font('Helvetica-Bold').fontSize(7);
  doc.text('Cant. / Concepto', MARGEN_X, yCol, { width: ANCHO_CONTENIDO - 54 });
  doc.text('Importe', MARGEN_X + ANCHO_CONTENIDO - 54, yCol, { width: 54, align: 'right' });
  doc.y = yCol + 11;

  doc.font('Helvetica').fontSize(7.5);
  if (Array.isArray(articulos) && articulos.length > 0) {
    articulos.forEach((item) => {
      const cant = item.cantidad || 1;
      const prod = item.producto_nombre || item.nombre || 'Artículo';
      const importe = Number(item.subtotal ?? (Number(item.precio_unitario || 0) * cant));
      const yFila = doc.y;
      const textoDesc = `${cant}x ${prod}`;

      doc.text(textoDesc, MARGEN_X, yFila, { width: ANCHO_CONTENIDO - 56 });
      const yFinDesc = doc.y;
      doc.text(formatearMoneda(importe), MARGEN_X + ANCHO_CONTENIDO - 54, yFila, {
        width: 54,
        align: 'right'
      });
      doc.y = Math.max(yFinDesc, yFila + 10) + 2;
    });
  } else {
    doc.text('Servicio óptico / Graduación', MARGEN_X, doc.y, { width: ANCHO_CONTENIDO });
    doc.moveDown(0.2);
  }

  doc.y = dibujarSeparador(doc, doc.y + 3, true);

  // Formas de pago aplicadas
  doc.font('Helvetica-Bold').fontSize(8).text('FORMAS DE PAGO APLICADAS', MARGEN_X, doc.y, {
    width: ANCHO_CONTENIDO
  });
  doc.moveDown(0.2);

  let totalPagado = 0;
  doc.font('Helvetica').fontSize(7.5);
  if (Array.isArray(pagos) && pagos.length > 0) {
    pagos.forEach((pago) => {
      const monto = Number(pago.monto || 0);
      totalPagado += monto;
      const metodo = (pago.metodo_pago || 'EFECTIVO').toUpperCase();
      const fechaPago = pago.fecha_hora ? ` (${formatearFecha(pago.fecha_hora)})` : '';
      const yFila = doc.y;

      doc.text(`• ${metodo}${fechaPago}`, MARGEN_X, yFila, { width: ANCHO_CONTENIDO - 56 });
      const yFin = doc.y;
      doc.text(formatearMoneda(monto), MARGEN_X + ANCHO_CONTENIDO - 54, yFila, {
        width: 54,
        align: 'right'
      });
      doc.y = Math.max(yFin, yFila + 10) + 1;
    });
  } else {
    doc.text('Sin pagos registrados aún.', MARGEN_X, doc.y, { width: ANCHO_CONTENIDO });
  }

  const totalNum = Number(totalOrden || 0);
  const saldoPendiente = Math.max(0, totalNum - totalPagado);

  doc.y = dibujarSeparador(doc, doc.y + 4, false);

  // Totales
  const dibujarLineaTotal = (etiqueta, monto, destacado = false) => {
    const yFila = doc.y;
    doc.font(destacado ? 'Helvetica-Bold' : 'Helvetica').fontSize(destacado ? 9.5 : 8);
    doc.text(etiqueta, MARGEN_X, yFila, { width: ANCHO_CONTENIDO - 65 });
    doc.text(formatearMoneda(monto), MARGEN_X + ANCHO_CONTENIDO - 65, yFila, {
      width: 65,
      align: 'right'
    });
    doc.y = yFila + (destacado ? 13 : 11);
  };

  dibujarLineaTotal('TOTAL GENERAL:', totalNum, true);
  dibujarLineaTotal('TOTAL PAGADO:', totalPagado, false);
  dibujarLineaTotal('SALDO PENDIENTE:', saldoPendiente, saldoPendiente > 0);

  doc.y = dibujarSeparador(doc, doc.y + 3, true);

  // Pie de ticket
  doc.font('Helvetica-Bold').fontSize(8).text('¡Gracias por su compra!', MARGEN_X, doc.y + 2, {
    width: ANCHO_CONTENIDO,
    align: 'center'
  });
  doc.font('Helvetica').fontSize(6.8).text('Conserve este ticket para cualquier aclaración.', {
    width: ANCHO_CONTENIDO,
    align: 'center'
  });

  doc.end();
};

/**
 * Genera el Ticket de Venta Exprés / Cobro Rápido en rollo térmico de 80 mm.
 *
 * @param {import('stream').Writable} streamSalida - Flujo destino.
 * @param {Object} datos - Concepto, monto, método de pago, operador y sucursal.
 */
const generarTicketVentaExpresTermico = (streamSalida, datos) => {
  const {
    concepto,
    monto = 0,
    metodoPago = 'EFECTIVO',
    fechaEmision,
    operadorNombre,
    sucursal
  } = datos;

  const doc = new PDFDocument({
    size: [ANCHO_80MM, 340],
    margins: { top: MARGEN_Y, bottom: MARGEN_Y, left: MARGEN_X, right: MARGEN_X },
    autoFirstPage: true
  });

  doc.pipe(streamSalida);

  dibujarEncabezadoTermico(doc, sucursal, 'Ticket de Venta Exprés');

  doc.font('Helvetica').fontSize(7.5);
  doc.text('Tipo: VENTA EXPRÉS / MOSTRADOR', MARGEN_X, doc.y, { width: ANCHO_CONTENIDO });
  doc.text(`Fecha/Hora: ${formatearFechaHora(fechaEmision)}`, { width: ANCHO_CONTENIDO });
  doc.text(`Atendió: ${operadorNombre || 'Cajero'}`, { width: ANCHO_CONTENIDO });

  doc.y = dibujarSeparador(doc, doc.y + 4, true);

  doc.font('Helvetica-Bold').fontSize(8).text('DETALLE DE COMPRA', MARGEN_X, doc.y, {
    width: ANCHO_CONTENIDO
  });
  doc.moveDown(0.2);

  const montoNum = Number(monto || 0);
  const yItem = doc.y;
  doc.font('Helvetica').fontSize(7.8).text(`1x ${concepto || 'Artículo de Mostrador'}`, MARGEN_X, yItem, {
    width: ANCHO_CONTENIDO - 58
  });
  const yFinItem = doc.y;
  doc.text(formatearMoneda(montoNum), MARGEN_X + ANCHO_CONTENIDO - 56, yItem, {
    width: 56,
    align: 'right'
  });
  doc.y = Math.max(yFinItem, yItem + 12) + 3;

  doc.y = dibujarSeparador(doc, doc.y + 2, true);

  doc.font('Helvetica-Bold').fontSize(8).text('PAGO', MARGEN_X, doc.y, { width: ANCHO_CONTENIDO });
  doc.font('Helvetica').fontSize(7.5).text(`Forma de Pago: ${String(metodoPago).toUpperCase()}`, {
    width: ANCHO_CONTENIDO
  });

  doc.y = dibujarSeparador(doc, doc.y + 4, false);

  const yTotal = doc.y;
  doc.font('Helvetica-Bold').fontSize(10);
  doc.text('TOTAL PAGADO:', MARGEN_X, yTotal, { width: ANCHO_CONTENIDO - 68 });
  doc.text(formatearMoneda(montoNum), MARGEN_X + ANCHO_CONTENIDO - 68, yTotal, {
    width: 68,
    align: 'right'
  });
  doc.y = yTotal + 16;

  doc.y = dibujarSeparador(doc, doc.y, true);

  doc.font('Helvetica-Bold').fontSize(8).text('¡Gracias por su compra!', MARGEN_X, doc.y + 2, {
    width: ANCHO_CONTENIDO,
    align: 'center'
  });
  doc.font('Helvetica').fontSize(6.8).text('Conserve este ticket para cualquier aclaración.', {
    width: ANCHO_CONTENIDO,
    align: 'center'
  });

  doc.end();
};

/**
 * Genera el Reporte Oficial de Corte de Caja en tamaño Carta (LETTER).
 *
 * @param {import('stream').Writable} streamSalida - Flujo destino.
 * @param {Object} datos - Resumen de caja, movimientos, operador y sucursal.
 */
const generarCorteCajaCartaPDF = (streamSalida, datos) => {
  const {
    operadorNombre,
    sucursal,
    efectivo = 0,
    tarjeta = 0,
    transferencia = 0,
    totalEgresos = 0,
    saldoNeto = 0,
    movimientos = [],
    fechaEmision
  } = datos;

  const doc = new PDFDocument({ margin: 40, size: FORMATOS_PAPEL.CARTA.size });
  doc.pipe(streamSalida);

  doc.fillColor('#1e293b').font('Helvetica-Bold').fontSize(22).text(EMPRESA.nombre, { align: 'center' });
  doc.fillColor('#475569').font('Helvetica').fontSize(9).text(`RFC: ${EMPRESA.rfc}`, { align: 'center' });
  if (sucursal && sucursal.nombre) {
    const infoSuc = [sucursal.nombre, sucursal.direccion, sucursal.telefono ? `Tel: ${sucursal.telefono}` : '']
      .filter(Boolean)
      .join('  |  ');
    doc.fontSize(8.5).text(infoSuc, { align: 'center' });
  }

  doc.moveDown(0.5);
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(13).text('REPORTE OFICIAL DE CORTE DE CAJA', { align: 'center' });
  doc.fillColor('#64748b').font('Helvetica').fontSize(9).text(`Fecha y Hora: ${formatearFechaHora(fechaEmision)}`, { align: 'center' });
  doc.fillColor('#1e293b').font('Helvetica-Bold').fontSize(10).text(`Realizado por: ${operadorNombre || 'Cajero de Turno'}`, { align: 'center' });
  doc.moveDown(1);

  doc.moveTo(40, doc.y).lineTo(572, doc.y).strokeColor('#334155').lineWidth(1.2).stroke();
  doc.moveDown(1);

  doc.fillColor('#1e293b').font('Helvetica-Bold').fontSize(11).text('RESUMEN DE CAJA', { underline: true });
  doc.moveDown(0.6);

  doc.font('Helvetica').fontSize(10).fillColor('#1e293b');
  doc.text(`(+) Efectivo en Caja:       ${formatearMoneda(efectivo)}`);
  doc.text(`(+) Pagos con Tarjeta:    ${formatearMoneda(tarjeta)}`);
  doc.text(`(+) Transferencias:       ${formatearMoneda(transferencia)}`);
  doc.text(`(-) Egresos / Retiros:    ${formatearMoneda(totalEgresos)}`);
  doc.moveDown(0.5);

  doc.fillColor('#15803d').font('Helvetica-Bold').fontSize(13).text(`TOTAL NETO EN CAJA: ${formatearMoneda(saldoNeto)}`);
  doc.moveDown(1);

  doc.moveTo(40, doc.y).lineTo(572, doc.y).strokeColor('#cbd5e1').lineWidth(1).stroke();
  doc.moveDown(1);

  doc.fillColor('#1e293b').font('Helvetica-Bold').fontSize(11).text('DETALLE DE MOVIMIENTOS DEL DÍA');
  doc.moveDown(0.8);

  if (Array.isArray(movimientos) && movimientos.length > 0) {
    let y = doc.y;
    const dibujarCabeceraTabla = () => {
      doc.rect(40, y - 3, 532, 18).fill('#1e3a8a');
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5);
      doc.text('HORA', 46, y + 2, { width: 64 });
      doc.text('TIPO', 112, y + 2, { width: 76 });
      doc.text('FOLIO / CONCEPTO', 190, y + 2, { width: 170 });
      doc.text('MÉTODO', 362, y + 2, { width: 96 });
      doc.text('MONTO', 460, y + 2, { width: 106, align: 'right' });
      y += 20;
    };

    dibujarCabeceraTabla();

    movimientos.forEach((mov, idx) => {
      if (y > 720) {
        doc.addPage();
        y = 50;
        dibujarCabeceraTabla();
      }

      if (idx % 2 === 1) {
        doc.rect(40, y - 2, 532, 17).fill('#f8fafc');
      }

      const hora = mov.fecha_hora
        ? new Date(mov.fecha_hora).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })
        : '--:--';

      doc.fillColor('#1e293b').font('Helvetica').fontSize(8.5);
      doc.text(hora, 46, y + 2, { width: 64 });
      doc.text(mov.tipo_movimiento || '-', 112, y + 2, { width: 76 });
      doc.text(mov.folio_orden || mov.concepto || 'GASTO GENERAL', 190, y + 2, { width: 170, ellipsis: true, height: 12 });
      doc.text(mov.metodo_pago || '-', 362, y + 2, { width: 96 });
      doc.text(formatearMoneda(mov.monto), 460, y + 2, { width: 106, align: 'right' });

      y += 18;
    });
  } else {
    doc.font('Helvetica').fontSize(9).fillColor('#64748b').text('No se registraron movimientos en este corte.');
  }

  doc.end();
};

module.exports = {
  generarTicketOrdenTermico,
  generarTicketVentaExpresTermico,
  generarCorteCajaCartaPDF
};
