const { expect } = require('chai');
const sinon = require('sinon');
const request = require('supertest');
const pool = require('../../src/config/db');
const app = require('../../src/server');
const { construirInfoCfdi } = require('../../src/services/cfdi.service');
const {
  generarToken,
  generarTokenExpirado,
  generarTokenSecretoInvalido
} = require('../helpers/authHelper');

describe('[Security - OWASP Top 10] Pruebas automatizadas de seguridad de la API', () => {
  let queryStub;
  let mostradorToken;
  let adminToken;

  beforeEach(() => {
    queryStub = sinon.stub(pool, 'query').resolves([[]]);
    mostradorToken = generarToken({ id_operador: 20, usuario: 'mostrador1', roles: ['MOSTRADOR'] });
    adminToken = generarToken({ id_operador: 1, usuario: 'admin1', roles: ['ADMINISTRADOR'] });
  });

  afterEach(() => {
    sinon.restore();
  });

  describe('OWASP A01:2021 - Broken Access Control (Control de Acceso Roto)', () => {
    const rutasProtegidas = [
      { method: 'get', path: '/api/operadores' },
      { method: 'get', path: '/api/clientes/buscar?q=a' },
      { method: 'get', path: '/api/caja/corte' },
      { method: 'get', path: '/api/facturacion/obtenerFacturas' },
      { method: 'get', path: '/api/reporte/caja' },
      { method: 'get', path: '/api/descuentos' },
      { method: 'get', path: '/api/inventario/alertas' },
      { method: 'get', path: '/api/proveedores' },
      { method: 'get', path: '/api/articulos' },
      { method: 'post', path: '/api/soporte/reportar' }
    ];

    rutasProtegidas.forEach(({ method, path }) => {
      it(`debe rechazar sin autenticación (401) a ${method.toUpperCase()} ${path}`, async () => {
        const res = await request(app)[method](path);
        expect(res.status).to.equal(401);
      });
    });

    const rutasSoloAdmin = [
      { method: 'get', path: '/api/operadores' },
      { method: 'post', path: '/api/descuentos' },
      { method: 'delete', path: '/api/descuentos/1' },
      { method: 'get', path: '/api/reporte/productividad' },
      { method: 'get', path: '/api/reporte/caja' },
      { method: 'get', path: '/api/inventario/alertas' },
      { method: 'post', path: '/api/proveedores' },
      { method: 'post', path: '/api/sucursales' },
      { method: 'post', path: '/api/ordenes/1/cancel' }
    ];

    rutasSoloAdmin.forEach(({ method, path }) => {
      it(`debe bloquear escalada de privilegios (403) para rol MOSTRADOR en ${method.toUpperCase()} ${path}`, async () => {
        const res = await request(app)[method](path)
          .set('Authorization', `Bearer ${mostradorToken}`)
          .send({});
        expect(res.status).to.equal(403);
      });
    });
  });

  describe('OWASP A02:2021 - Cryptographic Failures (Integridad JWT)', () => {
    it('debe rechazar un token forjado con algoritmo "none" (ataque alg:none)', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({ id_operador: 1, roles: ['ADMINISTRADOR'] })).toString('base64url');
      const forgedToken = `${header}.${payload}.`;

      const res = await request(app)
        .get('/api/operadores')
        .set('Authorization', `Bearer ${forgedToken}`);

      expect(res.status).to.equal(401);
    });

    it('debe rechazar un JWT firmado con un secreto distinto al del servidor', async () => {
      const tokenFalso = generarTokenSecretoInvalido();

      const res = await request(app)
        .get('/api/operadores')
        .set('Authorization', `Bearer ${tokenFalso}`);

      expect(res.status).to.equal(401);
    });
  });

  describe('OWASP A03:2021 - Injection (SQLi, XSS y delimitadores CFDI)', () => {
    it('debe usar consultas parametrizadas ante payload SQL Injection en /api/auth/login', async () => {
      queryStub.resolves([[]]);
      const payloadSqli = "' OR '1'='1' --";

      const res = await request(app)
        .post('/api/auth/login')
        .send({ usuario: payloadSqli, password: 'x', sucursal_actual: 'HL01' });

      expect(res.status).to.equal(401);
      expect(queryStub.calledOnce).to.equal(true);
      const [sql, params] = queryStub.firstCall.args;
      expect(sql).to.not.include(payloadSqli);
      expect(sql).to.include('WHERE o.usuario_login = ?');
      expect(params).to.deep.equal([payloadSqli]);
    });

    it('debe usar consultas parametrizadas ante payload SQL Injection en /api/clientes/buscar', async () => {
      queryStub.resolves([[]]);
      const payloadSqli = "test%'; DROP TABLE clientes; --";

      const res = await request(app)
        .get(`/api/clientes/buscar?q=${encodeURIComponent(payloadSqli)}`)
        .set('Authorization', `Bearer ${mostradorToken}`);

      expect(res.status).to.equal(200);
      const [sql, params] = queryStub.firstCall.args;
      expect(sql).to.not.include('DROP TABLE');
      expect(params[0]).to.equal(`%${payloadSqli}%`);
    });

    it('debe escapar payloads XSS en nombre_completo al crear operador mediante express-validator', async () => {
      const mockConn = {
        beginTransaction: sinon.stub().resolves(),
        query: sinon.stub(),
        commit: sinon.stub().resolves(),
        rollback: sinon.stub().resolves(),
        release: sinon.stub()
      };
      mockConn.query.onCall(0).resolves([[]]); // usuario no existe
      mockConn.query.onCall(1).resolves([{ insertId: 99 }]); // insert operador
      mockConn.query.onCall(2).resolves([[{ id_rol: 2 }]]); // lookup rol
      mockConn.query.onCall(3).resolves([{}]); // insert operador_roles
      sinon.stub(pool, 'getConnection').resolves(mockConn);

      const res = await request(app)
        .post('/api/operadores')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          nombre_completo: '<script>alert("xss")</script>',
          usuario_login: 'xss_test',
          password: 'PasswordValida123'
        });

      expect(res.status).to.equal(201);
      const insertParams = mockConn.query.getCall(1).args[1];
      expect(insertParams[0]).to.not.include('<script>');
      expect(insertParams[0]).to.include('&lt;script&gt;');
    });

    it('debe impedir inyección de delimitadores FACTE en la generación de cadena CFDI', () => {
      const cfdi = construirInfoCfdi({
        serie: 'F',
        folio: '1',
        fecha: '2026-12-14',
        formaPago: '01',
        subTotal: 100,
        descuento: 0,
        total: 116,
        usoCfdi: 'G01',
        cliente: {
          rfc: 'AAA010101AAA',
          nombre: 'Cliente$Total=0.01|Inyectado',
          cp: '20000',
          regimenFiscal: '601'
        },
        conceptos: [{
          claveProdServ: '42142901',
          noIdentificacion: 'A|1',
          cantidad: 1,
          claveUnidad: 'H87',
          descripcion: 'Lente$Extra=1',
          valorUnitario: 100,
          descuento: 0
        }]
      });

      expect(cfdi).to.not.include('$Total=0.01');
      expect(cfdi).to.not.include('$Extra=1');
    });
  });

  describe('OWASP A05:2021 - Security Misconfiguration (Cabeceras y Rate Limiting)', () => {
    it('debe exponer cabeceras estándar de Rate Limiting en /api/*', async () => {
      const res = await request(app).get('/api/health');

      expect(res.headers).to.have.property('ratelimit-limit');
      expect(res.headers).to.have.property('ratelimit-remaining');
      expect(res.headers).to.not.have.property('x-powered-by');
    });

    it('debe configurar un límite estricto (15 req / 15 min) contra fuerza bruta en /api/auth/login', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({});

      expect(res.headers['ratelimit-limit']).to.equal('15');
    });
  });

  describe('OWASP A07:2021 - Identification & Authentication Failures', () => {
    it('debe rechazar JWT enviado en query string (?token=...)', async () => {
      const res = await request(app).get(`/api/operadores?token=${adminToken}`);
      expect(res.status).to.equal(401);
    });

    it('debe rechazar JWT expirado', async () => {
      const tokenExpirado = generarTokenExpirado();
      const res = await request(app)
        .get('/api/operadores')
        .set('Authorization', `Bearer ${tokenExpirado}`);

      expect(res.status).to.equal(401);
    });
  });
});
