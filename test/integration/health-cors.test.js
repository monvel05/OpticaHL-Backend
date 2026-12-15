const { expect } = require('chai');
const request = require('supertest');
const app = require('../../src/server');

describe('[Integration] Salud del API, Helmet y política CORS', () => {
  it('GET /api/health debe responder 200 con estado OK', async () => {
    const res = await request(app).get('/api/health');

    expect(res.status).to.equal(200);
    expect(res.body).to.have.property('status', 'OK');
    expect(res.body).to.have.property('mensaje');
  });

  it('debe incluir cabeceras de seguridad Helmet y ocultar X-Powered-By', async () => {
    const res = await request(app).get('/api/health');

    expect(res.headers).to.not.have.property('x-powered-by');
    expect(res.headers['x-content-type-options']).to.equal('nosniff');
    expect(res.headers['x-frame-options']).to.equal('SAMEORIGIN');
    expect(res.headers['cross-origin-resource-policy']).to.equal('cross-origin');
  });

  it('debe permitir peticiones CORS desde orígenes autorizados (localhost:8100 y capacitor://)', async () => {
    const resWeb = await request(app)
      .get('/api/health')
      .set('Origin', 'http://localhost:8100');
    expect(resWeb.status).to.equal(200);
    expect(resWeb.headers['access-control-allow-origin']).to.equal('http://localhost:8100');

    const resMobile = await request(app)
      .get('/api/health')
      .set('Origin', 'capacitor://localhost');
    expect(resMobile.status).to.equal(200);
    expect(resMobile.headers['access-control-allow-origin']).to.equal('capacitor://localhost');
  });

  it('debe bloquear con 403 peticiones CORS desde un origen externo no autorizado', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('Origin', 'https://sitio-malicioso.example');

    expect(res.status).to.equal(403);
    expect(res.body.ok).to.equal(false);
    expect(res.body.error).to.include('política CORS');
  });
});
