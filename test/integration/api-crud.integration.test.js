const { expect } = require('chai');
const sinon = require('sinon');
const request = require('supertest');
const pool = require('../../src/config/db');
const correoService = require('../../src/services/correo.service');
const app = require('../../src/server');
const { generarToken } = require('../helpers/authHelper');

describe('[Integration] Endpoints CRUD y validaciones de API', () => {
  let queryStub;
  let adminToken;
  let mostradorToken;

  beforeEach(() => {
    queryStub = sinon.stub(pool, 'query').resolves([[]]);
    adminToken = generarToken({ id_operador: 1, roles: ['ADMINISTRADOR'] });
    mostradorToken = generarToken({ id_operador: 5, roles: ['MOSTRADOR'] });
  });

  afterEach(() => {
    sinon.restore();
  });

  it('GET /api/sucursales debe devolver sucursales formateadas con activo booleano', async () => {
    queryStub.resolves([[
      { id_sucursal: 'HL01', nombre: 'Matriz Centro', direccion: 'Av. Principal 10', telefono: null, activo: 1 }
    ]]);

    const res = await request(app).get('/api/sucursales');

    expect(res.status).to.equal(200);
    expect(res.body.exito).to.equal(true);
    expect(res.body.datos[0]).to.deep.include({
      id_sucursal: 'HL01',
      nombre: 'Matriz Centro',
      telefono: '',
      activo: true
    });
  });

  it('POST /api/sucursales debe rechazar con 400 (express-validator) si falta id_sucursal o nombre', async () => {
    const res = await request(app)
      .post('/api/sucursales')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id_sucursal: '' });

    expect(res.status).to.equal(400);
    expect(res.body.exito).to.equal(false);
    expect(res.body.errores).to.have.property('id_sucursal');
    expect(res.body.errores).to.have.property('nombre');
  });

  it('POST /api/operadores debe rechazar contraseñas menores a 6 caracteres (400)', async () => {
    const res = await request(app)
      .post('/api/operadores')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ nombre_completo: 'Carlos Ruiz', usuario_login: 'cruiz', password: '123' });

    expect(res.status).to.equal(400);
    expect(res.body.ok).to.equal(false);
    expect(res.body.errores).to.have.property('password');
  });

  it('GET /api/clientes/buscar debe requerir parámetro q (400) y devolver coincidencias (200)', async () => {
    const resSinQ = await request(app)
      .get('/api/clientes/buscar')
      .set('Authorization', `Bearer ${mostradorToken}`);
    expect(resSinQ.status).to.equal(400);

    queryStub.resolves([[{ id_cliente: 10, nombre_completo: 'María García', rfc: 'GARM900101XXX' }]]);
    const resConQ = await request(app)
      .get('/api/clientes/buscar?q=Maria')
      .set('Authorization', `Bearer ${mostradorToken}`);

    expect(resConQ.status).to.equal(200);
    expect(resConQ.body.success).to.equal(true);
    expect(resConQ.body.data).to.have.lengthOf(1);
  });

  it('POST /api/clientes debe validar nombre_completo obligatorio y crear cliente', async () => {
    const resInvalido = await request(app)
      .post('/api/clientes')
      .set('Authorization', `Bearer ${mostradorToken}`)
      .send({ nombre_completo: '   ' });
    expect(resInvalido.status).to.equal(400);

    queryStub.onFirstCall().resolves([{ insertId: 77 }]);
    const resValido = await request(app)
      .post('/api/clientes')
      .set('Authorization', `Bearer ${mostradorToken}`)
      .send({ nombre_completo: 'Luis Morales', telefono: '4491112233' });

    expect(resValido.status).to.equal(201);
    expect(resValido.body.id_cliente).to.equal(77);
  });

  it('POST /api/descuentos debe validar campos obligatorios (400) y permitir creación a ADMINISTRADOR (201)', async () => {
    const resFaltante = await request(app)
      .post('/api/descuentos')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ nombre: 'Promo Navidad' });
    expect(resFaltante.status).to.equal(400);

    queryStub.onFirstCall().resolves([{ insertId: 12 }]);
    const resOk = await request(app)
      .post('/api/descuentos')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nombre: 'Promo Navidad',
        porcentaje_descuento: 15,
        fecha_inicio: '2026-12-01',
        fecha_fin: '2026-12-31'
      });

    expect(resOk.status).to.equal(201);
    expect(resOk.body.id_promocion).to.equal(12);
  });

  it('POST /api/soporte/reportar debe validar tipo/descripción y delegar al servicio de correo', async () => {
    const mailStub = sinon.stub(correoService, 'enviarReporteUsuario').resolves({ ok: true });

    const res400 = await request(app)
      .post('/api/soporte/reportar')
      .set('Authorization', `Bearer ${mostradorToken}`)
      .send({ tipo: 'BUG', descripcion: '   ' });
    expect(res400.status).to.equal(400);

    const res200 = await request(app)
      .post('/api/soporte/reportar')
      .set('Authorization', `Bearer ${mostradorToken}`)
      .send({ tipo: 'BUG', descripcion: 'Error al imprimir ticket' });

    expect(res200.status).to.equal(200);
    expect(res200.body.ok).to.equal(true);
    expect(mailStub.calledOnce).to.equal(true);
  });
});
