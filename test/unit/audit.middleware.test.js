const { expect } = require('chai');
const sinon = require('sinon');
const EventEmitter = require('events');
const db = require('../../src/config/db');
const auditLogger = require('../../src/middlewares/audit.middleware');

describe('[Unit] middlewares/audit.middleware - auditLogger', () => {
  let queryStub;

  beforeEach(() => {
    queryStub = sinon.stub(db, 'query').resolves([{ insertId: 1 }]);
  });

  afterEach(() => {
    sinon.restore();
  });

  it('debe registrar en audit_logs las peticiones POST exitosas (2xx) y ocultar el campo password', async () => {
    const req = {
      method: 'POST',
      originalUrl: '/api/operadores',
      ip: '127.0.0.1',
      user: { id_operador: 7 },
      body: { usuario_login: 'nuevo_op', password: 'MiPasswordSecreto123' }
    };
    const res = new EventEmitter();
    res.statusCode = 201;
    const next = sinon.spy();

    await auditLogger(req, res, next);
    expect(next.calledOnce).to.equal(true);

    res.emit('finish');
    await new Promise((r) => setImmediate(r));

    expect(queryStub.calledOnce).to.equal(true);
    const [sql, params] = queryStub.firstCall.args;
    expect(sql).to.include('INSERT INTO audit_logs');
    expect(params[0]).to.equal(7);
    expect(params[1]).to.equal('POST');
    expect(params[2]).to.equal('/api/operadores');
    expect(params[3]).to.not.include('MiPasswordSecreto123');
    expect(params[3]).to.include('nuevo_op');
  });

  it('NO debe registrar peticiones de lectura (GET)', async () => {
    const req = { method: 'GET', originalUrl: '/api/clientes', ip: '127.0.0.1', body: {} };
    const res = new EventEmitter();
    res.statusCode = 200;
    const next = sinon.spy();

    await auditLogger(req, res, next);
    res.emit('finish');
    await new Promise((r) => setImmediate(r));

    expect(queryStub.called).to.equal(false);
  });

  it('NO debe registrar escrituras que terminaron en error (4xx o 5xx)', async () => {
    const req = { method: 'DELETE', originalUrl: '/api/descuentos/5', ip: '127.0.0.1', body: {} };
    const res = new EventEmitter();
    res.statusCode = 403;
    const next = sinon.spy();

    await auditLogger(req, res, next);
    res.emit('finish');
    await new Promise((r) => setImmediate(r));

    expect(queryStub.called).to.equal(false);
  });
});
