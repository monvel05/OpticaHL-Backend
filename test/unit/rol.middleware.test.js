const { expect } = require('chai');
const sinon = require('sinon');
const { checkRole } = require('../../src/middlewares/rol.middleware');

describe('[Unit] middlewares/rol.middleware - checkRole', () => {
  let res;
  let next;

  beforeEach(() => {
    res = {
      status: sinon.stub().returnsThis(),
      json: sinon.stub().returnsThis()
    };
    next = sinon.spy();
  });

  it('debe responder 403 si req.user o req.user.roles no existe', () => {
    const middleware = checkRole(['ADMINISTRADOR']);
    middleware({}, res, next);

    expect(res.status.calledOnceWith(403)).to.equal(true);
    expect(next.called).to.equal(false);
  });

  it('debe permitir acceso cuando el usuario tiene el rol requerido en un arreglo', () => {
    const middleware = checkRole(['ADMINISTRADOR', 'INVENTARIO']);
    const req = { user: { roles: ['INVENTARIO'] } };

    middleware(req, res, next);

    expect(next.calledOnce).to.equal(true);
    expect(res.status.called).to.equal(false);
  });

  it('debe soportar roles guardados como string plano y normalizar mayúsculas y espacios', () => {
    const middleware = checkRole(['ADMINISTRADOR']);
    const req = { user: { roles: '  administrador  ' } };

    middleware(req, res, next);

    expect(next.calledOnce).to.equal(true);
  });

  it('debe denegar acceso (403) cuando ningún rol del usuario coincide con los permitidos', () => {
    const middleware = checkRole(['ADMINISTRADOR', 'CONTADOR']);
    const req = { user: { roles: ['MOSTRADOR', 'OPTOMETRISTA'] } };

    middleware(req, res, next);

    expect(res.status.calledOnceWith(403)).to.equal(true);
    expect(next.called).to.equal(false);
  });
});
