const { expect } = require('chai');
const {
  generarZPLEtiquetaOptica,
  sanitizarCodigoZpl,
  sanitizarTextoZpl,
  ETIQUETA_ZEBRA_CONFIG
} = require('../../src/utils/zplGenerator');

describe('[Unit] utils/zplGenerator - Generador de etiquetas Zebra ZPL (6.3 × 2.2 cm doblable)', () => {
  it('debe configurar las medidas exactas de 6.3 × 2.2 cm a 203 DPI (504 × 176 dots)', () => {
    const zpl = generarZPLEtiquetaOptica({
      codigo: 'JLB-2020',
      nombre: 'Armazon Aviador',
      marca: 'Ray-Ban',
      color: 'Dorado',
      precio_venta: 1850
    });

    expect(ETIQUETA_ZEBRA_CONFIG.anchoTotalDots).to.equal(504);
    expect(ETIQUETA_ZEBRA_CONFIG.altoTotalDots).to.equal(176);
    expect(zpl).to.be.a('string');
    expect(zpl.startsWith('^XA')).to.equal(true);
    expect(zpl.endsWith('^XZ')).to.equal(true);
    expect(zpl).to.include('^PW504');
    expect(zpl).to.include('^LL176');
  });

  it('debe generar Lado A normal (código de barras + SKU) y Lado B invertido 180° (Nombre, Marca/Color y Precio)', () => {
    const zpl = generarZPLEtiquetaOptica({
      codigo: 'OHL-9988',
      nombre: 'Lente Oftalmico Pro',
      marca: 'Oakley',
      color: 'Negro',
      precio_venta: 2499.5
    });

    // Lado A: código de barras Code 128 normal + SKU centrado
    expect(zpl).to.include('^BCN,44,N,N,N^FDOHL-9988^FS');
    expect(zpl).to.include('^FO256,58^FB240,1,0,C^A0N,22,20^FDOHL-9988^FS');

    // Lado B: invertido 180° (^A0I) con prioridad visual para Nombre y Precio
    expect(zpl).to.include('^A0I,24,20^FDLente Oftalmico Pro^FS');
    expect(zpl).to.include('^A0I,15,14^FDOakley - Negro^FS');
    expect(zpl).to.include('^A0I,28,26^FD$2499.50^FS');
  });

  it('debe sanitizar intentos de inyección ZPL y caracteres especiales', () => {
    const codigoLimpio = sanitizarCodigoZpl('ABC^FDINJECT~HS-01');
    const textoLimpio = sanitizarTextoZpl('Óptica ^XA~Test Ñandú');

    expect(codigoLimpio).to.not.include('^');
    expect(codigoLimpio).to.not.include('~');
    expect(textoLimpio).to.not.include('^');
    expect(textoLimpio).to.not.include('~');
    expect(textoLimpio).to.include('Optica');
    expect(textoLimpio).to.include('Nandu');
  });

  it('debe manejar un artículo vacío sin imprimir "undefined" ni "null"', () => {
    const zpl = generarZPLEtiquetaOptica({});

    expect(zpl).to.not.include('undefined');
    expect(zpl).to.not.include('null');
    expect(zpl).to.include('^FD^FS');
  });
});
