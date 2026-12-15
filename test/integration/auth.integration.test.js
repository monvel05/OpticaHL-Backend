const { expect } = require('chai');
const sinon = require('sinon');
const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const pool = require('../../src/config/db');
const app = require('../../src/server');

describe('[Integration] POST /api/auth/login - Flujo de autenticación', () => {
  let queryStub;
  let passwordHashReal;

  before(async () => {
    passwordHashReal = await bcrypt.hash('ClaveSegura2026!', 4);
  });

  beforeEach(() => {
    queryStub = sinon.stub(pool, 'query');
  });

  afterEach(() => {
    sinon.restore();
  });

  it('debe responder 400 cuando faltan credenciales o sucursal', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'admin' });

    expect(res.status).to.equal(400);
    expect(res.body.message).to.include('Faltan credenciales');
    expect(queryStub.called).to.equal(false);
  });

  it('debe responder 401 si el usuario no existe o está inactivo', async () => {
    queryStub.onFirstCall().resolves([[]]);

    const res = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'inexistente', password: 'abc', sucursal_actual: 'HL01' });

    expect(res.status).to.equal(401);
  });

  it('debe responder 400 si la sucursal seleccionada no existe o está inactiva', async () => {
    queryStub.onFirstCall().resolves([[{
      id_operador: 1,
      nombre_completo: 'Ana López',
      usuario_login: 'alopez',
      password_hash: passwordHashReal,
      id_sucursal: 'HL01',
      activo: 1,
      roles: 'ADMINISTRADOR'
    }]]);
    queryStub.onSecondCall().resolves([[]]);

    const res = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'alopez', password: 'ClaveSegura2026!', sucursal_actual: 'SUC_INVALIDA' });

    expect(res.status).to.equal(400);
    expect(res.body.message).to.include('sucursal');
  });

  it('debe responder 401 cuando la contraseña no coincide con el hash bcrypt', async () => {
    queryStub.onFirstCall().resolves([[{
      id_operador: 1,
      nombre_completo: 'Ana López',
      usuario_login: 'alopez',
      password_hash: passwordHashReal,
      id_sucursal: 'HL01',
      activo: 1,
      roles: 'ADMINISTRADOR'
    }]]);
    queryStub.onSecondCall().resolves([[{ id_sucursal: 'HL01', activo: 1 }]]);

    const res = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'alopez', password: 'PasswordIncorrecta', sucursal_actual: 'HL01' });

    expect(res.status).to.equal(401);
  });

  it('debe responder 403 si el operador no tiene roles asignados', async () => {
    queryStub.onFirstCall().resolves([[{
      id_operador: 2,
      nombre_completo: 'Sin Rol',
      usuario_login: 'sinrol',
      password_hash: passwordHashReal,
      id_sucursal: 'HL01',
      activo: 1,
      roles: null
    }]]);
    queryStub.onSecondCall().resolves([[{ id_sucursal: 'HL01', activo: 1 }]]);

    const res = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'sinrol', password: 'ClaveSegura2026!', sucursal_actual: 'HL01' });

    expect(res.status).to.equal(403);
  });

  it('debe responder 200 con JWT válido y sin filtrar password_hash al autenticarse correctamente', async () => {
    queryStub.onFirstCall().resolves([[{
      id_operador: 1,
      nombre_completo: 'Ana López',
      usuario_login: 'alopez',
      password_hash: passwordHashReal,
      id_sucursal: 'HL01',
      activo: 1,
      roles: 'ADMINISTRADOR,CAJA'
    }]]);
    queryStub.onSecondCall().resolves([[{ id_sucursal: 'HL01', activo: 1 }]]);
    // Audit log insert
    queryStub.resolves([{ insertId: 100 }]);

    const res = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'alopez', password: 'ClaveSegura2026!', sucursal_actual: 'HL01' });

    expect(res.status).to.equal(200);
    expect(res.body).to.have.property('token').that.is.a('string');
    expect(res.body.operador).to.not.have.property('password_hash');
    expect(res.body.operador).to.not.have.property('password');
    expect(res.body.operador.roles).to.deep.equal(['ADMINISTRADOR', 'CAJA']);

    const decoded = jwt.verify(res.body.token, process.env.JWT_SECRET);
    expect(decoded.id_operador).to.equal(1);
    expect(decoded.id_sucursal).to.equal('HL01');
  });
});
