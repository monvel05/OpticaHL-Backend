const { expect } = require('chai');
const sinon = require('sinon');
const request = require('supertest');
const bcrypt = require('bcrypt');
const pool = require('../../src/config/db');
const app = require('../../src/server');

describe('[Functional] Flujo operativo multi-rol (Admin vs Mostrador)', () => {
  let queryStub;
  let passHash;

  before(async () => {
    passHash = await bcrypt.hash('Operacion2026!', 4);
  });

  beforeEach(() => {
    queryStub = sinon.stub(pool, 'query');
    // Verificación de sesión activa (token_version) en auth.middleware
    queryStub
      .withArgs(sinon.match(/SELECT activo, COALESCE\(token_version/))
      .resolves([[{ activo: 1, token_version: 1 }]]);
    // Bitácora de auditoría
    queryStub
      .withArgs(sinon.match(/INSERT INTO audit_logs/))
      .resolves([{ insertId: 1 }]);
  });

  afterEach(() => {
    sinon.restore();
  });

  it('flujo completo: Admin inicia sesión, crea cliente y promoción; Mostrador consulta pero no puede borrar promoción', async () => {
    // 1. Login como ADMINISTRADOR
    queryStub
      .withArgs(sinon.match(/FROM operadores o/), ['admin'])
      .resolves([[{
        id_operador: 1,
        nombre_completo: 'Admin Central',
        usuario_login: 'admin',
        password_hash: passHash,
        id_sucursal: 'HL01',
        activo: 1,
        token_version: 1,
        roles: 'ADMINISTRADOR'
      }]]);
    queryStub
      .withArgs(sinon.match(/FROM sucursales WHERE id_sucursal/))
      .resolves([[{ id_sucursal: 'HL01', activo: 1 }]]);

    const loginAdmin = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'admin', password: 'Operacion2026!', sucursal_actual: 'HL01' });

    expect(loginAdmin.status).to.equal(200);
    const adminJwt = loginAdmin.body.token;

    // 2. Admin registra cliente
    queryStub
      .withArgs(sinon.match(/INSERT INTO clientes/))
      .resolves([{ insertId: 501 }]);

    const nuevoCliente = await request(app)
      .post('/api/clientes')
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ nombre_completo: 'Roberto Díaz', celular: '4499001122' });

    expect(nuevoCliente.status).to.equal(201);
    expect(nuevoCliente.body.id_cliente).to.equal(501);

    // 3. Admin crea descuento vigente
    queryStub
      .withArgs(sinon.match(/INSERT INTO promociones/))
      .resolves([{ insertId: 30 }]);

    const nuevaPromo = await request(app)
      .post('/api/descuentos')
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({
        nombre: 'Descuento Estudiantes',
        porcentaje_descuento: 10,
        fecha_inicio: '2026-01-01',
        fecha_fin: '2026-12-31'
      });

    expect(nuevaPromo.status).to.equal(201);
    expect(nuevaPromo.body.id_promocion).to.equal(30);

    // 4. Login como MOSTRADOR
    queryStub
      .withArgs(sinon.match(/FROM operadores o/), ['mostrador'])
      .resolves([[{
        id_operador: 9,
        nombre_completo: 'Vendedor Mostrador',
        usuario_login: 'mostrador',
        password_hash: passHash,
        id_sucursal: 'HL01',
        activo: 1,
        token_version: 1,
        roles: 'MOSTRADOR'
      }]]);

    const loginMostrador = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'mostrador', password: 'Operacion2026!', sucursal_actual: 'HL01' });

    expect(loginMostrador.status).to.equal(200);
    const mostradorJwt = loginMostrador.body.token;

    // 5. Mostrador consulta descuentos vigentes (permitido)
    queryStub
      .withArgs(sinon.match(/FROM promociones p/))
      .resolves([[{ id_promocion: 30, nombre: 'Descuento Estudiantes', porcentaje_descuento: 10 }]]);

    const consultaVigentes = await request(app)
      .get('/api/descuentos/vigentes')
      .set('Authorization', `Bearer ${mostradorJwt}`);

    expect(consultaVigentes.status).to.equal(200);
    expect(consultaVigentes.body.datos).to.have.lengthOf(1);

    // 6. Mostrador intenta eliminar la promoción (bloqueado por RBAC -> 403)
    const intentoBorrado = await request(app)
      .delete('/api/descuentos/30')
      .set('Authorization', `Bearer ${mostradorJwt}`);

    expect(intentoBorrado.status).to.equal(403);
  });
});
