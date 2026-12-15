const { expect } = require('chai');
const { Writable } = require('stream');
const {
  FORMATOS_PAPEL,
  LEYENDAS_CLIENTE_TALON,
  generarTicketOrdenTermico,
  generarTicketVentaExpresTermico,
  generarCorteCajaCartaPDF,
  generarOrdenTresTalonesPDF,
  generarRecetaMedicaPDF
} = require('../../src/services/impresion');

const capturarBufferPDF = (generarFn) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.from(chunk));
        cb();
      }
    });
    stream.on('finish', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
    try {
      generarFn(stream);
    } catch (err) {
      reject(err);
    }
  });

describe('[Unit] services/impresion - Generadores PDF por tipo de papel', () => {
  const sucursalDemo = {
    id_sucursal: 'HL01',
    nombre: 'Matriz Centro',
    direccion: 'Cosío Norte 214, Centro',
    telefono: '449-123-4567'
  };

  it('debe configurar las medidas físicas exactas de los 4 formatos de papel', () => {
    // 80 mm térmico ≈ 226.77 pt
    expect(FORMATOS_PAPEL.TERMICO_80MM.anchoPt).to.be.closeTo(226.77, 0.2);
    // 21.6 × 11.2 cm papel 3 talones ≈ 612.28 × 317.48 pt
    expect(FORMATOS_PAPEL.TALON_TRIPLE.anchoPt).to.be.closeTo(612.28, 0.2);
    expect(FORMATOS_PAPEL.TALON_TRIPLE.altoPt).to.be.closeTo(317.48, 0.2);
    expect(FORMATOS_PAPEL.TALON_TRIPLE.anchoColumnaPt).to.be.closeTo(204.09, 0.2);
    // 21.6 × 14.0 cm media carta horizontal ≈ 612.28 × 396.85 pt
    expect(FORMATOS_PAPEL.RECETA_MEDIA_CARTA_H.anchoPt).to.be.closeTo(612.28, 0.2);
    expect(FORMATOS_PAPEL.RECETA_MEDIA_CARTA_H.altoPt).to.be.closeTo(396.85, 0.2);
    expect(LEYENDAS_CLIENTE_TALON).to.have.lengthOf(2);
  });

  it('debe generar un PDF válido para Ticket de Orden en rollo térmico de 80 mm', async () => {
    const buf = await capturarBufferPDF((stream) =>
      generarTicketOrdenTermico(stream, {
        folio: 'ORD-HL01-12345',
        fechaEmision: new Date(),
        estatus: 'PAGADA',
        clienteNombre: 'Juan Pérez',
        clienteTelefono: '4499876543',
        operadorNombre: 'Ana Cajera',
        sucursal: sucursalDemo,
        articulos: [
          { cantidad: 1, producto_nombre: 'Armazón Ray-Ban', subtotal: 2100 },
          { cantidad: 1, producto_nombre: 'Micas Policarbonato AR', subtotal: 1400 }
        ],
        pagos: [{ metodo_pago: 'TARJETA', monto: 3500, fecha_hora: new Date() }],
        totalOrden: 3500
      })
    );

    expect(buf.slice(0, 5).toString('ascii')).to.equal('%PDF-');
    expect(buf.length).to.be.greaterThan(1000);
  });

  it('debe generar un PDF válido para Venta Exprés en rollo térmico de 80 mm', async () => {
    const buf = await capturarBufferPDF((stream) =>
      generarTicketVentaExpresTermico(stream, {
        concepto: 'Líquido limpiador + microfibra',
        monto: 120,
        metodoPago: 'EFECTIVO',
        operadorNombre: 'Ana Cajera',
        sucursal: sucursalDemo
      })
    );

    expect(buf.slice(0, 5).toString('ascii')).to.equal('%PDF-');
    expect(buf.length).to.be.greaterThan(1000);
  });

  it('debe generar un PDF válido de Corte de Caja en tamaño Carta', async () => {
    const buf = await capturarBufferPDF((stream) =>
      generarCorteCajaCartaPDF(stream, {
        operadorNombre: 'Ana Cajera',
        sucursal: sucursalDemo,
        efectivo: 1500,
        tarjeta: 2300,
        transferencia: 800,
        totalEgresos: 200,
        saldoNeto: 4400,
        movimientos: [
          { fecha_hora: new Date(), tipo_movimiento: 'INGRESO', folio_orden: 'ORD-HL01-1', metodo_pago: 'EFECTIVO', monto: 1500 }
        ]
      })
    );

    expect(buf.slice(0, 5).toString('ascii')).to.equal('%PDF-');
    expect(buf.length).to.be.greaterThan(1000);
  });

  it('debe generar un PDF válido de 3 talones (21.6 × 11.2 cm) para Orden con examen y para Reparación sin examen', async () => {
    const bufOrden = await capturarBufferPDF((stream) =>
      generarOrdenTresTalonesPDF(stream, {
        tipo: 'ORDEN',
        folio: 'ORD-HL01-777',
        fechaEmision: new Date(),
        pacienteNombre: 'María López',
        pacienteTelefono: '4491112233',
        operadorNombre: 'Carlos Mostrador',
        sucursal: sucursalDemo,
        graduacion: {
          od_esfera: '-1.50',
          od_cilindro: '-0.75',
          od_eje: '90',
          od_adicion: '+1.50',
          od_prisma: '1.0 BI',
          oi_esfera: '-1.25',
          oi_cilindro: '-0.50',
          oi_eje: '85',
          oi_adicion: '+1.50',
          oi_prisma: '-',
          distancia_pupilar: '62/60'
        },
        items: [
          { cantidad: 1, producto_nombre: 'Armazón Vogue Negro' },
          { cantidad: 1, producto_nombre: 'Micas Antirreflejante Blue Block' }
        ],
        notas: 'Entregar con estuche rígido',
        fechaEntregaEstimada: '5 días hábiles',
        total: 2800,
        anticipo: 1000
      })
    );

    const bufReparacion = await capturarBufferPDF((stream) =>
      generarOrdenTresTalonesPDF(stream, {
        tipo: 'REPARACION',
        folio: 'REP-42',
        fechaEmision: new Date(),
        pacienteNombre: 'Roberto Díaz',
        pacienteTelefono: '4495556677',
        operadorNombre: 'Carlos Mostrador',
        sucursal: sucursalDemo,
        graduacion: null,
        armazon: 'Titanio metálico gris',
        items: [
          { cantidad: 2, descripcion: 'Plaquetas de silicón' },
          { cantidad: 1, descripcion: 'Soldadura de varilla' }
        ],
        notas: 'Ajuste de bisagra izquierda',
        fechaEntregaEstimada: '2 días hábiles',
        total: 350,
        anticipo: 0
      })
    );

    expect(bufOrden.slice(0, 5).toString('ascii')).to.equal('%PDF-');
    expect(bufReparacion.slice(0, 5).toString('ascii')).to.equal('%PDF-');
    expect(bufOrden.length).to.be.greaterThan(2000);
    expect(bufReparacion.length).to.be.greaterThan(2000);
  });

  it('debe generar un PDF válido de Receta Médica en Media Carta Horizontal incluyendo Prisma', async () => {
    const buf = await capturarBufferPDF((stream) =>
      generarRecetaMedicaPDF(stream, {
        folio: 'RX-15-90812',
        fechaEmision: new Date(),
        pacienteId: 15,
        pacienteNombre: 'Sofía Martínez',
        pacienteTelefono: '4492223344',
        optometristaNombre: 'Lic. Opt. Laura Gómez',
        optometristaCedula: 'CED-9876543',
        sucursal: sucursalDemo,
        graduacion: {
          od_esfera: '-2.00',
          od_cilindro: '-0.50',
          od_eje: '180',
          od_adicion: '+1.25',
          od_prisma: '1.5 BD',
          oi_esfera: '-1.75',
          oi_cilindro: '-0.25',
          oi_eje: '175',
          oi_adicion: '+1.25',
          oi_prisma: '1.5 BU',
          distancia_pupilar: '63 mm',
          observaciones: 'Uso permanente. Recomendar filtro luz azul.'
        }
      })
    );

    expect(buf.slice(0, 5).toString('ascii')).to.equal('%PDF-');
    expect(buf.length).to.be.greaterThan(2000);
  });
});
