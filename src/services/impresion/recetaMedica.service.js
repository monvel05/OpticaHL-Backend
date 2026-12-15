// src/services/impresion/recetaMedica.service.js
const PDFDocument = require('pdfkit');
const {
  LOGO_PATH,
  EMPRESA,
  FORMATOS_PAPEL,
  tieneLogo,
  formatearFecha
} = require('./constantes');

const {
  anchoPt: ANCHO,
  altoPt: ALTO,
  margenX: MX,
  margenY: MY
} = FORMATOS_PAPEL.RECETA_MEDIA_CARTA_H;

const ANCHO_UTIL = ANCHO - MX * 2;

const valSeguro = (v, fallback = '-') => {
  if (v === undefined || v === null) return fallback;
  const s = String(v).trim();
  return s.length > 0 ? s : fallback;
};

/**
 * Genera la Receta Optométrica en formato Media Carta Horizontal (21.6 cm × 14.0 cm)
 * con tabla completa OD/OI incluyendo Prisma, DP, observaciones y firma del optometrista.
 *
 * @param {import('stream').Writable} streamSalida - Flujo destino (`res` de Express).
 * @param {Object} datos - Datos clínicos de la receta, paciente, sucursal y optometrista.
 */
const generarRecetaMedicaPDF = (streamSalida, datos) => {
  const doc = new PDFDocument({
    size: [ANCHO, ALTO],
    margins: { top: MY, bottom: MY, left: MX, right: MX },
    autoFirstPage: true
  });

  doc.pipe(streamSalida);

  const primary = '#1e3a8a';
  const accent = '#0f172a';
  const muted = '#475569';
  const border = '#cbd5e1';

  let y = MY;

  // 1. Encabezado: Logo + Hospital de Lentes / RFC / Sucursal + Folio RX
  const hayLogo = tieneLogo();
  if (hayLogo) {
    try {
      doc.image(LOGO_PATH, MX - 4, y - 6, { fit: [82, 58], valign: 'center' });
    } catch {
      // Continuar sin imagen si falla la lectura
    }
  }

  const centroX = hayLogo ? MX + 80 : MX;
  const centroAncho = ANCHO_UTIL - (hayLogo ? 220 : 140);

  doc.fillColor(primary).font('Helvetica-Bold').fontSize(16).text(EMPRESA.nombre, centroX, y + 2, {
    width: centroAncho
  });
  doc.fillColor(muted).font('Helvetica-Bold').fontSize(8).text(`RFC: ${EMPRESA.rfc}`, centroX, y + 20, {
    width: centroAncho
  });

  const lineaSucursal = [
    datos.sucursal?.nombre,
    datos.sucursal?.direccion,
    datos.sucursal?.telefono ? `Tel: ${datos.sucursal.telefono}` : ''
  ].filter(Boolean).join(' · ');

  if (lineaSucursal) {
    doc.fillColor(muted).font('Helvetica').fontSize(7.5).text(lineaSucursal, centroX, y + 31, {
      width: centroAncho,
      height: 18,
      ellipsis: true
    });
  }

  // Bloque derecho: Título + Folio + Fecha
  const derX = MX + ANCHO_UTIL - 135;
  doc.roundedRect(derX, y, 135, 46, 4).fillAndStroke('#eff6ff', '#bfdbfe');
  doc.fillColor(primary).font('Helvetica-Bold').fontSize(9.5).text('RECETA OPTOMÉTRICA', derX + 6, y + 6, {
    width: 123,
    align: 'center'
  });
  doc.fillColor(accent).font('Helvetica-Bold').fontSize(8.5).text(`Folio: ${valSeguro(datos.folio)}`, derX + 6, y + 20, {
    width: 123,
    align: 'center'
  });
  doc.fillColor(muted).font('Helvetica').fontSize(8).text(`Fecha: ${formatearFecha(datos.fechaEmision)}`, derX + 6, y + 32, {
    width: 123,
    align: 'center'
  });

  y += 54;
  doc.strokeColor(primary).lineWidth(1.2).moveTo(MX, y).lineTo(MX + ANCHO_UTIL, y).stroke();
  y += 8;

  // 2. Datos del Paciente
  doc.roundedRect(MX, y, ANCHO_UTIL, 28, 4).fillAndStroke('#f8fafc', border);
  doc.fillColor(accent).font('Helvetica-Bold').fontSize(8.5);
  doc.text('PACIENTE:', MX + 10, y + 9, { continued: true });
  doc.font('Helvetica').text(` ${valSeguro(datos.pacienteNombre, 'Paciente')}`, { width: 270 });

  doc.font('Helvetica-Bold').text('TELÉFONO:', MX + 310, y + 9, { continued: true });
  doc.font('Helvetica').text(` ${valSeguro(datos.pacienteTelefono, 'N/A')}`, { width: 120 });

  doc.font('Helvetica-Bold').text('EXP.:', MX + 465, y + 9, { continued: true });
  doc.font('Helvetica').text(` #${valSeguro(datos.pacienteId, '-')}`, { width: 85 });

  y += 38;

  // 3. Tabla de Graduación (OD / OI con Esfera, Cilindro, Eje, Adición, Prisma)
  const colAnchos = [86, 96, 96, 86, 96, ANCHO_UTIL - 460];
  const headers = ['OJO', 'ESFERA', 'CILINDRO', 'EJE', 'ADICIÓN', 'PRISMA'];

  // Cabecera
  doc.rect(MX, y, ANCHO_UTIL, 22).fill(primary);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5);
  let cx = MX;
  headers.forEach((h, i) => {
    doc.text(h, cx, y + 7, { width: colAnchos[i], align: 'center' });
    cx += colAnchos[i];
  });
  y += 22;

  const g = datos.graduacion || {};
  const ejeOD = g.od_eje !== undefined && g.od_eje !== null && String(g.od_eje).trim() !== '' ? `${g.od_eje}°` : '-';
  const ejeOI = g.oi_eje !== undefined && g.oi_eje !== null && String(g.oi_eje).trim() !== '' ? `${g.oi_eje}°` : '-';

  const filas = [
    {
      etiqueta: 'OD (Derecho)',
      colorEtiqueta: '#b91c1c',
      valores: [
        valSeguro(g.od_esfera),
        valSeguro(g.od_cilindro),
        ejeOD,
        valSeguro(g.od_adicion),
        valSeguro(g.od_prisma)
      ]
    },
    {
      etiqueta: 'OI (Izquierdo)',
      colorEtiqueta: '#1d4ed8',
      valores: [
        valSeguro(g.oi_esfera),
        valSeguro(g.oi_cilindro),
        ejeOI,
        valSeguro(g.oi_adicion),
        valSeguro(g.oi_prisma)
      ]
    }
  ];

  filas.forEach((fila, idx) => {
    const bg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
    doc.rect(MX, y, ANCHO_UTIL, 26).fillAndStroke(bg, border);

    let fx = MX;
    doc.fillColor(fila.colorEtiqueta).font('Helvetica-Bold').fontSize(8.5)
      .text(fila.etiqueta, fx + 4, y + 9, { width: colAnchos[0] - 8, align: 'center' });
    fx += colAnchos[0];

    doc.fillColor(accent).font('Helvetica-Bold').fontSize(9.5);
    fila.valores.forEach((v, i) => {
      doc.strokeColor(border).lineWidth(0.5).moveTo(fx, y).lineTo(fx, y + 26).stroke();
      doc.text(v, fx + 2, y + 8.5, { width: colAnchos[i + 1] - 4, align: 'center' });
      fx += colAnchos[i + 1];
    });
    y += 26;
  });

  y += 10;

  // 4. Distancia Pupilar y Observaciones / Indicaciones
  const dpAncho = 145;
  const obsX = MX + dpAncho + 10;
  const obsAncho = ANCHO_UTIL - dpAncho - 10;
  const altoBloque = 62;

  doc.roundedRect(MX, y, dpAncho, altoBloque, 4).fillAndStroke('#f8fafc', border);
  doc.fillColor(primary).font('Helvetica-Bold').fontSize(8).text('DISTANCIA PUPILAR (DP)', MX + 8, y + 8, {
    width: dpAncho - 16,
    align: 'center'
  });
  doc.fillColor(accent).font('Helvetica-Bold').fontSize(13).text(valSeguro(g.distancia_pupilar, 'N/A'), MX + 8, y + 28, {
    width: dpAncho - 16,
    align: 'center'
  });

  doc.roundedRect(obsX, y, obsAncho, altoBloque, 4).fillAndStroke('#ffffff', border);
  doc.fillColor(primary).font('Helvetica-Bold').fontSize(8).text('INDICACIONES Y OBSERVACIONES CLÍNICAS', obsX + 10, y + 8, {
    width: obsAncho - 20
  });
  doc.fillColor(accent).font('Helvetica').fontSize(8.5).text(
    valSeguro(g.observaciones, 'Sin observaciones adicionales.'),
    obsX + 10,
    y + 22,
    { width: obsAncho - 20, height: altoBloque - 26, ellipsis: true }
  );

  // 5. Firma y datos del Optometrista al pie
  const yFirma = ALTO - MY - 52;
  doc.strokeColor(border).lineWidth(0.6).moveTo(MX, yFirma - 8).lineTo(MX + ANCHO_UTIL, yFirma - 8).stroke();

  const firmaCentroX = MX + ANCHO_UTIL - 210;
  doc.strokeColor('#334155').lineWidth(0.8).moveTo(firmaCentroX, yFirma + 22).lineTo(MX + ANCHO_UTIL - 10, yFirma + 22).stroke();

  const nombreOptRaw = valSeguro(datos.optometristaNombre, 'Optometrista Responsable');
  const tienePrefijoTitulo = /^(opt\.?|lic\.?|dr\.?|dra\.?)\b/i.test(nombreOptRaw);
  const nombreOptMostrar = tienePrefijoTitulo ? nombreOptRaw : `Opt. ${nombreOptRaw}`;

  doc.fillColor(accent).font('Helvetica-Bold').fontSize(8.5).text(
    nombreOptMostrar,
    firmaCentroX,
    yFirma + 26,
    { width: 200, align: 'center' }
  );

  const cedulaTxt = datos.optometristaCedula
    ? `Cédula Profesional: ${datos.optometristaCedula}`
    : 'Optometrista · Firma y Sello';
  doc.fillColor(muted).font('Helvetica').fontSize(7.5).text(cedulaTxt, firmaCentroX, yFirma + 38, {
    width: 200,
    align: 'center'
  });

  // Nota informativa a la izquierda del pie
  doc.fillColor(muted).font('Helvetica').fontSize(7).text(
    'Receta emitida exclusivamente por personal optometrista autorizado.\n' +
    'Se recomienda revisión optométrica anual.',
    MX,
    yFirma + 18,
    { width: ANCHO_UTIL - 230 }
  );

  doc.end();
};

module.exports = {
  generarRecetaMedicaPDF
};
