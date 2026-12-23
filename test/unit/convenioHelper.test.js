const { expect } = require('chai');
const {
  resolverDiasCredito,
  calcularFechaVencimiento,
  calcularAplicacionConvenio
} = require('../../src/utils/convenioHelper');

describe('[Unit] utils/convenioHelper - Lógica financiera de convenios', () => {
  it('debe resolver días de crédito según frecuencia de pago o valor personalizado', () => {
    expect(resolverDiasCredito('ABSORBIDO_OPTICA', 'MENSUAL', 30)).to.equal(0);
    expect(resolverDiasCredito('CREDITO_EMPRESA', 'SEMANAL')).to.equal(7);
    expect(resolverDiasCredito('CREDITO_EMPRESA', 'QUINCENAL')).to.equal(15);
    expect(resolverDiasCredito('CREDITO_EMPRESA', 'MENSUAL')).to.equal(30);
    expect(resolverDiasCredito('CREDITO_EMPRESA', 'ANUAL')).to.equal(365);
    expect(resolverDiasCredito('CREDITO_EMPRESA', 'PERSONALIZADO', 45)).to.equal(45);
  });

  it('debe calcular fecha de vencimiento correctamente cuando hay días de crédito', () => {
    expect(calcularFechaVencimiento('2026-01-01', 0)).to.equal(null);
    expect(calcularFechaVencimiento('2026-01-01', 15)).to.equal('2026-01-16');
  });

  it('debe calcular cortesía 100% absorbida por la óptica ($0 paciente, $0 empresa)', () => {
    const conv = {
      modalidad_financiera: 'ABSORBIDO_OPTICA',
      tipo_beneficio: 'CORTESIA_100',
      valor_beneficio: 100
    };
    const items = [
      { id_articulo: 1, categoria: 'ARMAZON', cantidad: 1, precio_base: 850 },
      { id_articulo: 2, categoria: 'MICA', cantidad: 1, precio_base: 650 }
    ];

    const res = calcularAplicacionConvenio(conv, [], items);
    expect(res.subtotal_lista).to.equal(1500);
    expect(res.monto_beneficio).to.equal(1500);
    expect(res.monto_copago_paciente).to.equal(0);
    expect(res.monto_credito_empresa).to.equal(0);
  });

  it('debe calcular subsidio con tope en modalidad CREDITO_EMPRESA (excedente lo paga el paciente)', () => {
    const conv = {
      modalidad_financiera: 'CREDITO_EMPRESA',
      tipo_beneficio: 'SUBSIDIO_TOPE',
      valor_beneficio: 1000
    };
    const items = [
      { id_articulo: 1, categoria: 'ARMAZON', cantidad: 1, precio_base: 1200 },
      { id_articulo: 2, categoria: 'MICA', cantidad: 1, precio_base: 500 }
    ];

    const res = calcularAplicacionConvenio(conv, [], items);
    expect(res.subtotal_lista).to.equal(1700);
    expect(res.monto_beneficio).to.equal(1000);
    expect(res.monto_credito_empresa).to.equal(1000);
    expect(res.monto_copago_paciente).to.equal(700);
  });

  it('debe calcular descuento porcentual en modalidad CREDITO_EMPRESA (neto a crédito empresa)', () => {
    const conv = {
      modalidad_financiera: 'CREDITO_EMPRESA',
      tipo_beneficio: 'DESCUENTO_PORCENTAJE',
      valor_beneficio: 20
    };
    const items = [{ id_articulo: 1, categoria: 'ARMAZON', cantidad: 2, precio_base: 500 }];

    const res = calcularAplicacionConvenio(conv, [], items);
    expect(res.subtotal_lista).to.equal(1000);
    expect(res.monto_beneficio).to.equal(200);
    expect(res.monto_credito_empresa).to.equal(800);
    expect(res.monto_copago_paciente).to.equal(0);
  });

  it('debe priorizar reglas específicas por producto y categoría sobre la regla general', () => {
    const conv = {
      modalidad_financiera: 'ABSORBIDO_OPTICA',
      tipo_beneficio: 'DESCUENTO_PORCENTAJE',
      valor_beneficio: 10
    };
    const reglas = [
      { tipo_aplicacion: 'CATEGORIA', categoria: 'MICA', tipo_beneficio: 'CORTESIA_100', valor_beneficio: 100 },
      { tipo_aplicacion: 'PRODUCTO', id_articulo: 99, tipo_beneficio: 'DESCUENTO_PORCENTAJE', valor_beneficio: 50 }
    ];
    const items = [
      { id_articulo: 99, categoria: 'ARMAZON', cantidad: 1, precio_base: 1000 },
      { id_articulo: 50, categoria: 'MICA', cantidad: 1, precio_base: 600 },
      { id_articulo: 70, categoria: 'ACCESORIO', cantidad: 1, precio_base: 200 }
    ];

    const res = calcularAplicacionConvenio(conv, reglas, items);
    expect(res.subtotal_lista).to.equal(1800);
    // 500 (50% de 1000) + 600 (100% mica) + 20 (10% accesorio) = 1120
    expect(res.monto_beneficio).to.equal(1120);
    expect(res.monto_copago_paciente).to.equal(680);
  });
});
