const { expect } = require('chai');
const sinon = require('sinon');
const request = require('supertest');
const EventEmitter = require('events');
const pool = require('../../src/config/db');
const app = require('../../src/server');
const pdfService = require('../../src/services/pdf.service');
const auditLogger = require('../../src/middlewares/audit.middleware');
const { generarToken } = require('../helpers/authHelper');

describe('[Security - Regresión OWASP] Verificación de parches aplicados', () => {
  let queryStub;
  let adminToken;
  let mostradorToken;

  beforeEach(() => {
    queryStub = sinon.stub(pool, 'query').resolves([[]]);
    adminToken = generarToken({ id_operador: 1, usuario: 'admin', roles: ['ADMINISTRADOR'] });
    mostradorToken = generarToken({ id_operador: 8, usuario: 'mostrador', roles: ['MOSTRADOR'] });
  });

  afterEach(() => {
    sinon.restore();
  });

  it('A03 [Crítico] - POST /api/proveedores/imprimir-etiquetas debe rechazar payloads de OS Command Injection (400)', async () => {
    const res = await request(app)
      .post('/api/proveedores/imprimir-etiquetas')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        items: [{ codigo: 'ARM-01', cantidad: 1 }],
        nombreImpresora: 'Zebra" & calc.exe & echo "'
      });

    expect(res.status).to.equal(400);
    expect(res.body.success).to.equal(false);
    expect(res.body.message).to.include('inválido');
  });

  it('A03 [Crítico] - POST /api/proveedores/reimprimir-etiqueta debe rechazar payloads de OS Command Injection (400)', async () => {
    queryStub.resolves([[{ id_articulo: 1, codigo: 'ARM-01', nombre: 'Armazón' }]]);

    const res = await request(app)
      .post('/api/proveedores/reimprimir-etiqueta')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        codigo: 'ARM-01',
        cantidad: 1,
        nombreImpresora: 'Zebra; rm -rf /'
      });

    expect(res.status).to.equal(400);
    expect(res.body.success).to.equal(false);
  });

  it('A03 [Alto] - pdf.service.generarFacturaPDF debe bloquear intentos de Path Traversal (../)', async () => {
    let errorCapturado = null;
    try {
      await pdfService.generarFacturaPDF({ cliente: {}, conceptos: [], totales: {} }, '../../evil.pdf');
    } catch (err) {
      errorCapturado = err;
    }

    expect(errorCapturado).to.be.an('error');
    expect(errorCapturado.message).to.include('inválido');
  });

  it('A07 [Alto] - PATCH /api/operadores/:id/password debe rechazar contraseñas menores a 6 caracteres (400)', async () => {
    const res = await request(app)
      .patch('/api/operadores/5/password')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ nueva_password: '123' });

    expect(res.status).to.equal(400);
    expect(res.body.exito).to.equal(false);
    expect(queryStub.called).to.equal(false);
  });

  it('A07 [Alto] - POST /api/auth/login debe devolver mensaje genérico "Credenciales inválidas." para evitar enumeración', async () => {
    queryStub.onFirstCall().resolves([[]]);

    const res = await request(app)
      .post('/api/auth/login')
      .send({ usuario: 'usuario_fantasma', password: 'Password123', sucursal_actual: 'HL01' });

    expect(res.status).to.equal(401);
    expect(res.body.message).to.equal('Credenciales inválidas.');
  });

  it('A05 [Medio] - CORS debe bloquear dominios que solo contienen la subcadena "localhost" (ej. evil-localhost.com)', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-localhost.com');

    expect(res.status).to.equal(403);
    expect(res.body.ok).to.equal(false);
    expect(res.body.error).to.include('política CORS');
  });

  it('A01 [Medio] - DELETE /api/clientes/:id debe estar restringido a ADMINISTRADOR (403 para MOSTRADOR)', async () => {
    const res = await request(app)
      .delete('/api/clientes/99')
      .set('Authorization', `Bearer ${mostradorToken}`);

    expect(res.status).to.equal(403);
  });

  it('A09 [Medio] - auditLogger debe auditar peticiones PATCH y redactar nueva_password', async () => {
    const req = {
      method: 'PATCH',
      originalUrl: '/api/operadores/5/password',
      ip: '127.0.0.1',
      user: { id_operador: 1 },
      body: { nueva_password: 'SuperSecretPassword99!', usuario_afectado: 'op5' }
    };
    const res = new EventEmitter();
    res.statusCode = 200;
    const next = sinon.spy();

    await auditLogger(req, res, next);
    res.emit('finish');
    await new Promise((r) => setImmediate(r));

    expect(queryStub.calledOnce).to.equal(true);
    const [, params] = queryStub.firstCall.args;
    expect(params[1]).to.equal('PATCH');
    expect(params[3]).to.not.include('SuperSecretPassword99!');
    expect(params[3]).to.include('op5');
  });

  it('A05 [Medio] - GET /api/clientes/:id/historial en error 500 NO debe exponer detalles SQL en entornos no development', async () => {
    queryStub.rejects(new Error('ER_ACCESS_DENIED_ERROR: secret_db_host'));

    const res = await request(app)
      .get('/api/clientes/1/historial')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).to.equal(500);
    expect(res.body).to.not.have.property('details');
  });

  it('A05 - Express debe tener trust proxy = 1 habilitado para obtener la IP real detrás de Nginx/ALB', () => {
    expect(app.get('trust proxy')).to.equal(1);
  });

  it('A07 - Debe revocar inmediatamente un JWT si token_version cambió tras cambio de contraseña o baja', async () => {
    queryStub
      .withArgs(sinon.match(/SELECT activo, COALESCE\(token_version/))
      .resolves([[{ activo: 1, token_version: 3 }]]);

    const tokenRevocado = generarToken({ id_operador: 5, roles: ['ADMINISTRADOR'], token_version: 2 });

    const res = await request(app)
      .get('/api/descuentos')
      .set('Authorization', `Bearer ${tokenRevocado}`);

    expect(res.status).to.equal(401);
    expect(res.body.message).to.include('revocada');
  });

  it('A04 - POST /api/descuentos debe rechazar porcentajes fuera de (0, 100] o fecha_fin anterior a fecha_inicio', async () => {
    const resPorcentaje = await request(app)
      .post('/api/descuentos')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nombre: 'Promo Inválida',
        porcentaje_descuento: 150,
        fecha_inicio: '2026-12-01',
        fecha_fin: '2026-12-31'
      });
    expect(resPorcentaje.status).to.equal(400);

    const resFechas = await request(app)
      .post('/api/descuentos')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nombre: 'Promo Fechas Invertidas',
        porcentaje_descuento: 20,
        fecha_inicio: '2026-12-31',
        fecha_fin: '2026-12-01'
      });
    expect(resFechas.status).to.equal(400);
  });

  it('A04 - GET /api/clientes/buscar debe acotar limit máximo a 100 ante solicitudes excesivas (?limit=999999)', async () => {
    queryStub.resolves([[]]);

    const res = await request(app)
      .get('/api/clientes/buscar?q=Juan&limit=999999')
      .set('Authorization', `Bearer ${mostradorToken}`);

    expect(res.status).to.equal(200);
    const params = queryStub.firstCall.args[1];
    expect(params[4]).to.equal(100);
  });

  it('A03 - POST /api/clientes debe rechazar un correo electrónico con formato inválido (400)', async () => {
    const res = await request(app)
      .post('/api/clientes')
      .set('Authorization', `Bearer ${mostradorToken}`)
      .send({ nombre_completo: 'Pedro Sánchez', email: 'correo-no-valido' });

    expect(res.status).to.equal(400);
    expect(queryStub.called).to.equal(false);
  });

  it('A01 - POST /api/caja debe forzar id_sucursal del JWT (HL02) aunque un CAJERO envíe otra sucursal (HL99)', async () => {
    const cajeroToken = generarToken({ id_operador: 14, id_sucursal: 'HL02', roles: ['CAJERO'] });
    queryStub.resolves([{ insertId: 1 }]);

    const res = await request(app)
      .post('/api/caja')
      .set('Authorization', `Bearer ${cajeroToken}`)
      .send({
        tipo_movimiento: 'EGRESO',
        monto: 250,
        metodo_pago: 'EFECTIVO',
        id_sucursal: 'HL99',
        concepto: 'Compra papelería'
      });

    expect(res.status).to.equal(200);
    const insertParams = queryStub.firstCall.args[1];
    expect(insertParams[0]).to.equal('HL02');
    expect(insertParams[1]).to.equal(14);
  });

  it('A04 - POST /api/ordenes debe rechazar cantidades o totales negativos (400)', async () => {
    const res = await request(app)
      .post('/api/ordenes')
      .set('Authorization', `Bearer ${mostradorToken}`)
      .send({
        total: -100,
        articulos: [{ id_articulo: 1, cantidad: 1, precio_unitario: 100 }]
      });

    expect(res.status).to.equal(400);
  });

  it('A03 - POST /api/facturacion/timbrar debe validar formato RFC y CP de 5 dígitos antes de invocar al PAC', async () => {
    const mockConn = {
      query: sinon.stub().resolves([[]]),
      beginTransaction: sinon.stub().resolves(),
      commit: sinon.stub().resolves(),
      rollback: sinon.stub().resolves(),
      release: sinon.stub()
    };
    sinon.stub(pool, 'getConnection').resolves(mockConn);

    const resRfc = await request(app)
      .post('/api/facturacion/timbrar')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        cliente_custom: { rfc: 'RFC_INVALIDO', cp: '20000', nombre: 'Test' },
        conceptos_custom: [{ cantidad: 1, valorUnitario: 100, descripcion: 'Lente' }]
      });
    expect(resRfc.status).to.equal(400);

    const resCp = await request(app)
      .post('/api/facturacion/timbrar')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        cliente_custom: { rfc: 'XAXX010101000', cp: 'ABC', nombre: 'Test' },
        conceptos_custom: [{ cantidad: 1, valorUnitario: 100, descripcion: 'Lente' }]
      });
    expect(resCp.status).to.equal(400);
  });
});
