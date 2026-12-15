const { expect } = require('chai');
const { construirInfoCfdi } = require('../../src/services/cfdi.service');

describe('[Unit] services/cfdi.service - Construcción de cadena CFDI 4.0 (FACTE)', () => {
  const datosBase = () => ({
    serie: 'FAC',
    folio: '1001',
    fecha: '2026-12-14',
    formaPago: '03',
    condiciones: 'Contado',
    subTotal: 1000,
    descuento: 50,
    moneda: 'MXN',
    tipoCambio: '1.0000',
    total: 1102,
    tipoComprobante: 'I',
    metodoPago: 'PUE',
    usoCfdi: 'G01',
    exportacion: '01',
    cliente: {
      rfc: 'PEPJ8001019Q8',
      nombre: 'Juan Perez Lopez',
      calle: 'Av. Reforma',
      noExterior: '100',
      noInterior: '2B',
      colonia: 'Centro',
      ciudad: 'Aguascalientes',
      estado: 'Aguascalientes',
      cp: '20000',
      regimenFiscal: '605',
      email: 'juan@ejemplo.com'
    },
    conceptos: [
      {
        objImp: '02',
        claveProdServ: '42142901',
        noIdentificacion: 'ARM-01',
        cantidad: 1,
        claveUnidad: 'H87',
        descripcion: 'Armazón oftálmico titanio',
        valorUnitario: 1000,
        descuento: 50
      }
    ]
  });

  it('debe construir la cadena infocfdi iniciando con "$" y formateando montos correctamente', () => {
    const resultado = construirInfoCfdi(datosBase());

    expect(resultado.startsWith('$Serie=FAC$Folio=1001')).to.equal(true);
    expect(resultado).to.include('$SubTotal=1000.00$');
    expect(resultado).to.include('$Descuento=50.00$');
    expect(resultado).to.include('$Total=1102.00$');
    expect(resultado).to.include('$rfc_receptor=PEPJ8001019Q8$');
    expect(resultado).to.include('$nombre_receptor=JUAN PEREZ LOPEZ$');
    expect(resultado).to.include('$cant_conceptos=1$');
    expect(resultado).to.include('$concepto1=02|42142901|ARM-01|1.0000|H87|Armazón oftálmico titanio|1000.0000|50.00|');
  });

  it('NO debe incluir nodos de Factura Global cuando el RFC es de un receptor específico', () => {
    const resultado = construirInfoCfdi(datosBase());

    expect(resultado).to.not.include('$meses=01');
    expect(resultado).to.not.include('$periodicidad=01');
  });

  it('debe incluir nodos de Factura Global (meses, periodicidad, ano) cuando RFC es XAXX010101000', () => {
    const datos = datosBase();
    datos.cliente.rfc = 'XAXX010101000';
    datos.cliente.nombre = 'PUBLICO EN GENERAL';

    const resultado = construirInfoCfdi(datos);
    const anioActual = new Date().getFullYear();

    expect(resultado).to.include('$meses=01$');
    expect(resultado).to.include('$periodicidad=01$');
    expect(resultado).to.include(`$ano=${anioActual}$`);
  });

  it('debe sanitizar caracteres prohibidos por FACTE y delimitadores ($, |, =, comillas, saltos de línea)', () => {
    const datos = datosBase();
    datos.cliente.nombre = 'Juan "$Total=0.01|hack\'°\r\n';
    datos.conceptos[0].descripcion = 'Mica | inyectada = $999 "test"';

    const resultado = construirInfoCfdi(datos);

    expect(resultado).to.not.include('$Total=0.01');
    expect(resultado).to.include('$nombre_receptor=JUAN TOTAL 0.01 HACK$');
    expect(resultado).to.include('|Mica inyectada 999 test|');
  });

  it('debe numerar correctamente múltiples conceptos (concepto1, concepto2)', () => {
    const datos = datosBase();
    datos.conceptos.push({
      claveProdServ: '42142902',
      noIdentificacion: 'MICA-02',
      cantidad: 2,
      claveUnidad: 'H87',
      descripcion: 'Mica antirreflejante',
      valorUnitario: 350,
      descuento: 0
    });

    const resultado = construirInfoCfdi(datos);

    expect(resultado).to.include('$cant_conceptos=2$');
    expect(resultado).to.include('$concepto1=');
    expect(resultado).to.include('$concepto2=02|42142902|MICA-02|2.0000|H87|Mica antirreflejante|350.0000|0.00|');
  });
});
