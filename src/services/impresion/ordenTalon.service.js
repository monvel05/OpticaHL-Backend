// src/services/impresion/ordenTalon.service.js
const PDFDocument = require('pdfkit');
const {
  LOGO_PATH,
  EMPRESA,
  FORMATOS_PAPEL,
  LEYENDAS_CLIENTE_TALON,
  tieneLogo,
  formatearMoneda,
  formatearFecha
} = require('./constantes');

const {
  anchoPt: ANCHO_HOJA,
  altoPt: ALTO_HOJA,
  anchoColumnaPt: ANCHO_COL,
  paddingX: PAD_X,
  paddingY: PAD_Y
} = FORMATOS_PAPEL.TALON_TRIPLE;

const ANCHO_UTIL = ANCHO_COL - PAD_X * 2; // ~180 pt centrado dentro de los 7.2 cm de cada talón

const limpiarValor = (val, fallback = '-') => {
  if (val === undefined || val === null) return fallback;
  const txt = String(val).trim();
  return txt.length > 0 ? txt : fallback;
};

/**
 * Dibuja una columna individual del papel pre-cortado de 3 talones (21.6 cm x 11.2 cm).
 *
 * @param {PDFDocument} doc - Documento PDFKit activo.
 * @param {number} indiceCol - Índice de columna (0: Laboratorio, 1: Copia Óptica, 2: Cliente).
 * @param {Object} datos - Datos unificados de orden de venta o reparación.
 */
const dibujarTalon = (doc, indiceCol, datos) => {
  const configuraciones = [
    { titulo: 'TALÓN LABORATORIO', mostrarPrecios: false, mostrarLeyendas: false },
    { titulo: 'COPIA ÓPTICA', mostrarPrecios: true, mostrarLeyendas: false },
    { titulo: 'TALÓN CLIENTE', mostrarPrecios: true, mostrarLeyendas: true }
  ];

  const cfg = configuraciones[indiceCol];
  const colInicioX = indiceCol * ANCHO_COL;
  const x = colInicioX + PAD_X;
  const limiteInferior = ALTO_HOJA - PAD_Y;
  let y = PAD_Y;

  // 1. Logo pequeño centrado + encabezado de talón
  const hayLogo = tieneLogo();
  if (hayLogo) {
    try {
      const logoAncho = 64;
      const logoAlto = 34;
      const logoX = colInicioX + (ANCHO_COL - logoAncho) / 2;
      doc.image(LOGO_PATH, logoX, y - 3, { fit: [logoAncho, logoAlto], align: 'center', valign: 'center' });
      y += logoAlto - 3;
    } catch {
      doc.fillColor('#111827').font('Helvetica-Bold').fontSize(8.5).text(EMPRESA.nombre, x, y, {
        width: ANCHO_UTIL,
        align: 'center'
      });
      y += 11;
    }
  } else {
    doc.fillColor('#111827').font('Helvetica-Bold').fontSize(8.5).text(EMPRESA.nombre, x, y, {
      width: ANCHO_UTIL,
      align: 'center'
    });
    y += 11;
  }

  // Etiqueta del talón + sucursal
  const subtituloTipo = datos.tipo === 'REPARACION' ? 'ORDEN DE REPARACIÓN' : 'ORDEN DE TRABAJO';
  doc.fillColor('#1e293b').font('Helvetica-Bold').fontSize(6.8).text(`${subtituloTipo} · ${cfg.titulo}`, x, y, {
    width: ANCHO_UTIL,
    align: 'center'
  });
  y += 8.5;

  if (datos.sucursal?.nombre) {
    doc.fillColor('#475569').font('Helvetica').fontSize(5.8).text(datos.sucursal.nombre, x, y, {
      width: ANCHO_UTIL,
      align: 'center',
      ellipsis: true,
      height: 8
    });
    y += 7.5;
  }

  // Línea divisoria superior
  doc.strokeColor('#94a3b8').lineWidth(0.5).moveTo(x, y).lineTo(x + ANCHO_UTIL, y).stroke();
  y += 3.5;

  // 2. Fecha y Folio
  const folioTexto = datos.folio || 'S/F';
  const fechaTexto = formatearFecha(datos.fechaEmision);
  doc.fillColor('#000000').font('Helvetica-Bold').fontSize(6.6);
  doc.text(`Folio: ${folioTexto}`, x, y, { width: ANCHO_UTIL * 0.62, ellipsis: true, height: 9 });
  doc.font('Helvetica').fontSize(6.4);
  doc.text(`Fecha: ${fechaTexto}`, x + ANCHO_UTIL * 0.62, y, { width: ANCHO_UTIL * 0.38, align: 'right' });
  y += 9.5;

  // 3. Paciente y Teléfono (si tiene)
  doc.font('Helvetica-Bold').fontSize(6.5).fillColor('#0f172a');
  doc.text(`Paciente: ${limpiarValor(datos.pacienteNombre, 'Cliente General')}`, x, y, {
    width: ANCHO_UTIL,
    ellipsis: true,
    height: 9
  });
  y += 8.5;

  if (datos.pacienteTelefono && String(datos.pacienteTelefono).trim()) {
    doc.font('Helvetica').fontSize(6.2).fillColor('#334155');
    doc.text(`Tel: ${String(datos.pacienteTelefono).trim()}`, x, y, {
      width: ANCHO_UTIL,
      ellipsis: true,
      height: 8.5
    });
    y += 8;
  }

  if (datos.convenioInfo?.nombre_empresa) {
    const empSuffix = datos.convenioInfo.numero_empleado
      ? ` (Emp/Vale: ${datos.convenioInfo.numero_empleado})`
      : '';
    doc.font('Helvetica-Bold').fontSize(5.9).fillColor('#1d4ed8');
    doc.text(`Convenio: ${datos.convenioInfo.nombre_empresa}${empSuffix}`, x, y, {
      width: ANCHO_UTIL,
      ellipsis: true,
      height: 8.5
    });
    y += 8;
  }

  // 4. Examen de la vista (Graduación) — solo si hubo examen y NO es orden de reparación
  const g = datos.tipo !== 'REPARACION' ? datos.graduacion : null;
  if (g) {
    y += 1.5;
    doc.rect(x, y, ANCHO_UTIL, 9).fill('#e2e8f0');
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(5.4);

    // 6 columnas: Ojo | Esf | Cil | Eje | Add | Pri
    const anchos = [18, 32, 32, 26, 32, ANCHO_UTIL - 140];
    const cabeceras = ['Ojo', 'Esf', 'Cil', 'Eje', 'Add', 'Pri'];
    let cx = x;
    cabeceras.forEach((cab, idx) => {
      doc.text(cab, cx, y + 2, { width: anchos[idx], align: 'center' });
      cx += anchos[idx];
    });
    y += 9;

    const filasRx = [
      [
        'OD',
        limpiarValor(g.od_esfera),
        limpiarValor(g.od_cilindro),
        g.od_eje !== undefined && g.od_eje !== null && String(g.od_eje).trim() !== '' ? `${g.od_eje}°` : '-',
        limpiarValor(g.od_adicion),
        limpiarValor(g.od_prisma)
      ],
      [
        'OI',
        limpiarValor(g.oi_esfera),
        limpiarValor(g.oi_cilindro),
        g.oi_eje !== undefined && g.oi_eje !== null && String(g.oi_eje).trim() !== '' ? `${g.oi_eje}°` : '-',
        limpiarValor(g.oi_adicion),
        limpiarValor(g.oi_prisma)
      ]
    ];

    filasRx.forEach((fila, fIdx) => {
      doc.rect(x, y, ANCHO_UTIL, 9.5).strokeColor('#cbd5e1').lineWidth(0.35).stroke();
      doc.fillColor('#111827').font(fIdx === 0 ? 'Helvetica' : 'Helvetica').fontSize(5.4);
      let fx = x;
      fila.forEach((celda, idx) => {
        if (idx === 0) doc.font('Helvetica-Bold');
        else doc.font('Helvetica');
        doc.text(celda, fx, y + 2, { width: anchos[idx], align: 'center', ellipsis: true, height: 7.5 });
        fx += anchos[idx];
      });
      y += 9.5;
    });

    if (g.distancia_pupilar) {
      doc.fillColor('#334155').font('Helvetica-Bold').fontSize(5.6).text(
        `DP: ${g.distancia_pupilar}`,
        x,
        y + 1.5,
        { width: ANCHO_UTIL }
      );
      y += 8.5;
    } else {
      y += 2;
    }
  }

  // Espacio reservado al pie según el tipo de talón (para nunca encimar leyendas o totales)
  const altoLeyendas = cfg.mostrarLeyendas ? 38 : 0;
  const altoTotales = cfg.mostrarPrecios ? 15 : 0;
  const altoMetaPie = 19; // Atendió + Entrega aprox.
  const yInicioPie = limiteInferior - altoLeyendas - altoTotales - altoMetaPie;

  // 5. Descripción de lo que se compró / reparación (SIN precios unitarios)
  y += 2;
  doc.strokeColor('#cbd5e1').lineWidth(0.4).moveTo(x, y).lineTo(x + ANCHO_UTIL, y).stroke();
  y += 3;

  const tituloDesc = datos.tipo === 'REPARACION' ? 'DETALLE DE REPARACIÓN:' : 'DESCRIPCIÓN:';
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(6.1).text(tituloDesc, x, y, {
    width: ANCHO_UTIL
  });
  y += 8;

  // Reservar espacio para notas debajo de la descripción
  const tieneNotas = Boolean(datos.notas && String(datos.notas).trim());
  const espacioNotas = tieneNotas ? 22 : 4;
  const limiteDescY = Math.max(y + 16, yInicioPie - espacioNotas);

  doc.fillColor('#1e293b').font('Helvetica').fontSize(6);
  const descripciones = Array.isArray(datos.items) ? datos.items : [];
  if (datos.tipo === 'REPARACION' && datos.armazon) {
    doc.font('Helvetica-Bold').text(`Armazón: `, x, y, { continued: true, width: ANCHO_UTIL });
    doc.font('Helvetica').text(String(datos.armazon), { width: ANCHO_UTIL, ellipsis: true, height: 9 });
    y += 8.5;
  }

  if (descripciones.length > 0) {
    for (let i = 0; i < descripciones.length; i++) {
      if (y + 8 > limiteDescY) {
        const restantes = descripciones.length - i;
        doc.font('Helvetica-Oblique').fontSize(5.5).fillColor('#475569')
          .text(`... y ${restantes} concepto(s) más.`, x, y, { width: ANCHO_UTIL });
        y += 7.5;
        break;
      }
      const item = descripciones[i];
      const cant = item.cantidad || 1;
      const nombre = limpiarValor(item.descripcion || item.producto_nombre || item.concepto || item.nombre, 'Concepto');
      const linea = `• ${cant}x ${nombre}`;
      doc.fillColor('#1e293b').font('Helvetica').fontSize(5.9).text(linea, x, y, {
        width: ANCHO_UTIL,
        ellipsis: true,
        height: 8.5
      });
      y += 8.2;
    }
  } else if (datos.tipo !== 'REPARACION') {
    doc.text('• Servicio / Lentes graduados', x, y, { width: ANCHO_UTIL });
    y += 8.5;
  }

  // 6. Notas debajo de la descripción
  if (tieneNotas && y + 10 < yInicioPie) {
    y += 2;
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(5.8).text('Notas: ', x, y, {
      continued: true,
      width: ANCHO_UTIL
    });
    const altoDispNotas = Math.max(8, yInicioPie - y - 2);
    doc.font('Helvetica-Oblique').fontSize(5.7).text(String(datos.notas).trim(), {
      width: ANCHO_UTIL,
      height: altoDispNotas,
      ellipsis: true
    });
  }

  // 7. Pie fijo por columna: Atendió + Entrega aproximada
  let yPie = yInicioPie;
  doc.strokeColor('#cbd5e1').lineWidth(0.4).moveTo(x, yPie).lineTo(x + ANCHO_UTIL, yPie).stroke();
  yPie += 2.5;

  doc.fillColor('#0f172a').font('Helvetica').fontSize(6);
  doc.text(`Atendió: ${limpiarValor(datos.operadorNombre, 'Mostrador')}`, x, yPie, {
    width: ANCHO_UTIL,
    ellipsis: true,
    height: 8.5
  });
  yPie += 8;

  const entregaTxt = datos.fechaEntregaEstimada && String(datos.fechaEntregaEstimada).trim()
    ? String(datos.fechaEntregaEstimada).trim()
    : 'Por confirmar / ________';
  doc.font('Helvetica-Bold').fontSize(6).text(`Entrega aprox.: ${entregaTxt}`, x, yPie, {
    width: ANCHO_UTIL,
    ellipsis: true,
    height: 8.5
  });
  yPie += 8.5;

  // 8. Total general (solo Copia Óptica y Talón Cliente — NUNCA Laboratorio)
  if (cfg.mostrarPrecios) {
    const totalNum = Number(datos.total || 0);
    const anticipoNum = Number(datos.anticipo || 0);
    const saldoNum = Math.max(0, totalNum - anticipoNum);

    doc.rect(x, yPie, ANCHO_UTIL, 12.5).fill('#f1f5f9');
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(6.3);
    if (datos.convenioInfo && totalNum === 0) {
      const etiquetaCero = datos.convenioInfo.modalidad_financiera === 'CREDITO_EMPRESA'
        ? 'CONVENIO CRÉDITO EMPRESA ($0.00 PACIENTE)'
        : 'CORTESÍA CONVENIO: $0.00';
      doc.text(etiquetaCero, x + 2, yPie + 3, { width: ANCHO_UTIL - 4, align: 'center', ellipsis: true });
    } else if (anticipoNum > 0) {
      doc.text(
        `Total: ${formatearMoneda(totalNum)} | Saldo: ${formatearMoneda(saldoNum)}`,
        x + 2,
        yPie + 3,
        { width: ANCHO_UTIL - 4, align: 'center' }
      );
    } else {
      doc.text(`TOTAL: ${formatearMoneda(totalNum)}`, x + 2, yPie + 3, {
        width: ANCHO_UTIL - 4,
        align: 'center'
      });
    }
    yPie += 14.5;
  }

  // 9. Leyendas obligatorias (exclusivo Talón Cliente)
  if (cfg.mostrarLeyendas) {
    doc.fillColor('#334155').font('Helvetica').fontSize(5.0);
    doc.text(LEYENDAS_CLIENTE_TALON[0], x, yPie, {
      width: ANCHO_UTIL,
      align: 'justify',
      lineGap: 0.6
    });
    const ySig = Math.max(doc.y + 1.5, yPie + 18);
    doc.font('Helvetica-Bold').fontSize(5.0).text(LEYENDAS_CLIENTE_TALON[1], x, ySig, {
      width: ANCHO_UTIL,
      align: 'justify',
      lineGap: 0.6
    });
  }
};

/**
 * Genera el PDF de orden de mostrador (trabajo/venta o reparación) en papel blanco
 * pre-cortado en 3 talones iguales de 21.6 cm × 11.2 cm.
 *
 * @param {import('stream').Writable} streamSalida - Flujo destino (ej. `res` de Express).
 * @param {Object} datos - Datos normalizados de la orden o reparación.
 */
const generarOrdenTresTalonesPDF = (streamSalida, datos) => {
  const doc = new PDFDocument({
    size: [ANCHO_HOJA, ALTO_HOJA],
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    autoFirstPage: true
  });

  doc.pipe(streamSalida);

  // Dibujar los 3 talones centrados en sus respectivos rectángulos de 7.2 cm x 11.2 cm
  dibujarTalon(doc, 0, datos); // Izquierda: Laboratorio (sin precios)
  dibujarTalon(doc, 1, datos); // Centro: Copia Óptica
  dibujarTalon(doc, 2, datos); // Derecha: Cliente (con leyendas)

  doc.end();
};

module.exports = {
  generarOrdenTresTalonesPDF
};
