const { expect } = require('chai');
const sinon = require('sinon');
const pool = require('../../src/config/db');
const { verifyToken } = require('../../src/middlewares/auth.middleware');
const {
  generarToken,
  generarTokenExpirado,
  generarTokenSecretoInvalido
} = require('../helpers/authHelper');

describe('[Unit] middlewares/auth.middleware - verifyToken', () => {
  let req;
  let res;
  let next;
  let originalSecret;

  beforeEach(() => {
    originalSecret = process.env.JWT_SECRET;
    req = {
      header: sinon.stub().returns(undefined),
      query: {}
    };
    res = {
      status: sinon.stub().returnsThis(),
      json: sinon.stub().returnsThis()
    };
    next = sinon.spy();
  });

  afterEach(() => {
    process.env.JWT_SECRET = originalSecret;
    sinon.restore();
  });

  it('debe responder 401 si no existe cabecera Authorization', () => {
    verifyToken(req, res, next);

    expect(res.status.calledOnceWith(401)).to.equal(true);
    expect(next.called).to.equal(false);
  });

  it('debe responder 401 si Authorization no usa esquema Bearer', () => {
    req.header.withArgs('Authorization').returns('Basic dXNlcjpwYXNz');

    verifyToken(req, res, next);

    expect(res.status.calledOnceWith(401)).to.equal(true);
    expect(next.called).to.equal(false);
  });

  it('debe rechazar tokens enviados únicamente en query string (?token=...) por seguridad', () => {
    req.query.token = generarToken();

    verifyToken(req, res, next);

    expect(res.status.calledOnceWith(401)).to.equal(true);
    expect(next.called).to.equal(false);
  });

  it('debe responder 500 si JWT_SECRET no está configurado en el servidor', () => {
    const token = generarToken();
    req.header.withArgs('Authorization').returns(`Bearer ${token}`);
    delete process.env.JWT_SECRET;

    verifyToken(req, res, next);

    expect(res.status.calledOnceWith(500)).to.equal(true);
    expect(next.called).to.equal(false);
  });

  it('debe responder 401 si el token está firmado con un secreto incorrecto', () => {
    const tokenFalso = generarTokenSecretoInvalido();
    req.header.withArgs('Authorization').returns(`Bearer ${tokenFalso}`);

    verifyToken(req, res, next);

    expect(res.status.calledOnceWith(401)).to.equal(true);
    expect(next.called).to.equal(false);
  });

  it('debe responder 401 si el token ha expirado', () => {
    const tokenExpirado = generarTokenExpirado();
    req.header.withArgs('Authorization').returns(`Bearer ${tokenExpirado}`);

    verifyToken(req, res, next);

    expect(res.status.calledOnceWith(401)).to.equal(true);
    expect(next.called).to.equal(false);
  });

  it('debe aceptar un token válido, asignar req.user y llamar a next()', async () => {
    const tokenValido = generarToken({ id_operador: 42, usuario: 'optico1', roles: ['OPTOMETRISTA'] });
    req.header.withArgs('Authorization').returns(`Bearer ${tokenValido}`);

    await verifyToken(req, res, next);

    expect(next.calledOnce).to.equal(true);
    expect(req.user).to.be.an('object');
    expect(req.user.id_operador).to.equal(42);
    expect(req.user.roles).to.deep.equal(['OPTOMETRISTA']);
  });

  it('debe rechazar con 401 un token cuya token_version fue revocada en base de datos', async () => {
    sinon.stub(pool, 'query').resolves([[{ activo: 1, token_version: 2 }]]);
    const tokenViejo = generarToken({ id_operador: 42, token_version: 1 });
    req.header.withArgs('Authorization').returns(`Bearer ${tokenViejo}`);

    await verifyToken(req, res, next);

    expect(res.status.calledOnceWith(401)).to.equal(true);
    expect(next.called).to.equal(false);
  });

  it('debe rechazar con 401 un token si el operador fue desactivado (activo = 0)', async () => {
    sinon.stub(pool, 'query').resolves([[{ activo: 0, token_version: 1 }]]);
    const token = generarToken({ id_operador: 42, token_version: 1 });
    req.header.withArgs('Authorization').returns(`Bearer ${token}`);

    await verifyToken(req, res, next);

    expect(res.status.calledOnceWith(401)).to.equal(true);
    expect(next.called).to.equal(false);
  });
});
