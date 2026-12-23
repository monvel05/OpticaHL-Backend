const { expect } = require('chai');
const sinon = require('sinon');
const request = require('supertest');
const pool = require('../../src/config/db');
const app = require('../../src/server');
const { generarToken } = require('../helpers/authHelper');

describe('[Integration] Endpoints /api/convenios y creación de orden con convenio', () => {
  let queryStub;
  let adminToken;
  let mostradorToken;

  beforeEach(() => {
    queryStub = sinon.stub(pool, 'query').resolves([[]]);
    adminToken = generarToken({ id_operador: 1, roles: ['ADMINISTRADOR'], id_sucursal: 'HL01' });
    mostradorToken = generarToken({ id_operador: 5, roles: ['MOSTRADOR'], id_sucursal: 'HL01' });
  });

  afterEach(() => {
    sinon.restore();
  });

  it('POST /api/convenios debe rechazar acceso a MOSTRADOR (403) y validar campos obligatorios en ADMIN (400)', async () => {
    const resForbidden = await request(app)
      .post('/api/convenios')
      .set('Authorization', `Bearer ${mostradorToken}`)
      .send({ nombre_empresa: 'Empresa X' });
    expect(resForbidden.status).to.equal(403);

    const resInvalid = await request(app)
      .post('/api/convenios')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nombre_empresa: 'ACME SA',
        modalidad_financiera: 'CREDITO_EMPRESA',
        tipo_beneficio: 'SUBSIDIO_TOPE',
        valor_beneficio: 1500,
        frecuencia_pago: 'NO_APLICA',
        fecha_inicio: '2026-01-01',
        fecha_fin: '2026-12-31'
      });
    expect(resInvalid.status).to.equal(400);
    expect(resInvalid.body.exito).to.equal(false);
  });

  it('POST /api/convenios debe crear convenio con crédito empresarial y periodo quincenal', async () => {
    const fakeConn = {
      beginTransaction: sinon.stub().resolves(),
      commit: sinon.stub().resolves(),
      rollback: sinon.stub().resolves(),
      release: sinon.stub(),
      query: sinon.stub().resolves([{ insertId: 42 }])
    };
    sinon.stub(pool, 'getConnection').resolves(fakeConn);

    const res = await request(app)
      .post('/api/convenios')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nombre_empresa: 'Industrias del Norte',
        rfc: 'IDN900101ABC',
        modalidad_financiera: 'CREDITO_EMPRESA',
        tipo_beneficio: 'SUBSIDIO_TOPE',
        valor_beneficio: 1200,
        frecuencia_pago: 'QUINCENAL',
        limite_usos_cliente: 1,
        fecha_inicio: '2026-01-01',
        fecha_fin: '2026-12-31'
      });

    expect(res.status).to.equal(201);
    expect(res.body.exito).to.equal(true);
    expect(res.body.id_convenio).to.equal(42);
  });

  it('PUT /api/convenios/:id debe impedir editar un convenio TERMINADO', async () => {
    const fakeConn = {
      beginTransaction: sinon.stub().resolves(),
      commit: sinon.stub().resolves(),
      rollback: sinon.stub().resolves(),
      release: sinon.stub(),
      query: sinon.stub().resolves([[{ estatus: 'TERMINADO' }]])
    };
    sinon.stub(pool, 'getConnection').resolves(fakeConn);

    const res = await request(app)
      .put('/api/convenios/7')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nombre_empresa: 'Empresa Cerrada',
        modalidad_financiera: 'ABSORBIDO_OPTICA',
        tipo_beneficio: 'CORTESIA_100',
        valor_beneficio: 100,
        fecha_inicio: '2026-01-01',
        fecha_fin: '2026-12-31'
      });

    expect(res.status).to.equal(400);
    expect(res.body.exito).to.equal(false);
  });

  it('POST /api/convenios/:id/terminar debe marcar el convenio como TERMINADO', async () => {
    queryStub.onCall(0).resolves([[{ estatus: 'ACTIVO' }]]);
    queryStub.onCall(1).resolves([{ affectedRows: 1 }]);

    const res = await request(app)
      .post('/api/convenios/3/terminar')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ motivo_terminacion: 'Fin de contrato anual' });

    expect(res.status).to.equal(200);
    expect(res.body.exito).to.equal(true);
  });

  it('POST /api/ordenes con convenio CORTESIA_100 debe crear la orden como PAGADO en $0 y registrar KARDEX de cortesía', async () => {
    const fakeConn = {
      beginTransaction: sinon.stub().resolves(),
      commit: sinon.stub().resolves(),
      rollback: sinon.stub().resolves(),
      release: sinon.stub(),
      query: sinon.stub()
    };

    // Secuencia de queries dentro de crearOrden con convenio:
    // 0: SELECT convenio activo
    fakeConn.query.onCall(0).resolves([[{
      id_convenio: 9,
      nombre_empresa: 'Fundación Visión',
      modalidad_financiera: 'ABSORBIDO_OPTICA',
      tipo_beneficio: 'CORTESIA_100',
      valor_beneficio: 100,
      dias_credito: 0,
      limite_usos_cliente: 1,
      requiere_num_empleado: 1,
      fecha_inicio: '2026-01-01',
      fecha_fin: '2026-12-31'
    }]]);
    // 1: COUNT usos previos del cliente
    fakeConn.query.onCall(1).resolves([[{ total: 0 }]]);
    // 2: SELECT convenio_reglas
    fakeConn.query.onCall(2).resolves([[]]);
    // 3: SELECT categoria, precio_venta del artículo
    fakeConn.query.onCall(3).resolves([[{ categoria: 'ARMAZON', precio_venta: 900 }]]);
    // 4: INSERT INTO orden
    fakeConn.query.onCall(4).resolves([{ affectedRows: 1 }]);
    // 5: INSERT INTO orden_convenios
    fakeConn.query.onCall(5).resolves([{ affectedRows: 1 }]);
    // 6: INSERT INTO detalle_venta
    fakeConn.query.onCall(6).resolves([{ affectedRows: 1 }]);
    // 7: UPDATE inventario_sucursal
    fakeConn.query.onCall(7).resolves([{ affectedRows: 1 }]);
    // 8: SELECT artInfo para kardex
    fakeConn.query.onCall(8).resolves([[{ nombre: 'Armazón Básico', categoria: 'ARMAZON', stock_actual: 4 }]]);
    // 9+: kardex CREATE/INSERT
    fakeConn.query.resolves([{ affectedRows: 1 }]);

    sinon.stub(pool, 'getConnection').resolves(fakeConn);

    const res = await request(app)
      .post('/api/ordenes')
      .set('Authorization', `Bearer ${mostradorToken}`)
      .send({
        id_cliente: 12,
        total: 0,
        convenio: { id_convenio: 9, numero_empleado: 'EMP-104' },
        detalle: [{ id_articulo: 15, cantidad: 1, precio_unitario: 900 }]
      });

    expect(res.status).to.equal(201);
    expect(res.body.exito).to.equal(true);
    expect(res.body.estatus).to.equal('PAGADO');
    expect(res.body.total).to.equal(0);
    expect(res.body.convenio_aplicado).to.deep.include({
      id_convenio: 9,
      nombre_empresa: 'Fundación Visión',
      monto_beneficio: 900,
      monto_copago_paciente: 0,
      monto_credito_empresa: 0
    });
  });
});
