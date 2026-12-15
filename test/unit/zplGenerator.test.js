const { expect } = require('chai');
const { generarZPLEtiquetaOptica } = require('../../src/utils/zplGenerator');

describe('[Unit] utils/zplGenerator - Generador de etiquetas Zebra ZPL', () => {
  it('debe generar un bloque ZPL válido delimitado por ^XA y ^XZ', () => {
    const zpl = generarZPLEtiquetaOptica({ codigo: 'ARM-00123' });

    expect(zpl).to.be.a('string');
    expect(zpl.startsWith('^XA')).to.equal(true);
    expect(zpl.endsWith('^XZ')).to.equal(true);
  });

  it('debe incluir el código de barras (^BCN) y el texto legible del código', () => {
    const zpl = generarZPLEtiquetaOptica({ codigo: 'OHL-9988' });

    expect(zpl).to.include('^BCN,35,N,N,N');
    expect(zpl).to.include('^FDOHL-9988^FS');
    expect(zpl).to.include('^FDPura OHL^FS');
  });

  it('debe manejar un código faltante o vacío sin imprimir "undefined"', () => {
    const zpl = generarZPLEtiquetaOptica({});

    expect(zpl).to.not.include('undefined');
    expect(zpl).to.not.include('null');
    expect(zpl).to.include('^FD^FS');
  });
});
