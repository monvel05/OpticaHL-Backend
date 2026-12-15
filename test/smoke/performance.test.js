const { expect } = require('chai');
const request = require('supertest');
const app = require('../../src/server');

describe('[Smoke & Performance] Disponibilidad y tiempos de respuesta', () => {
  it('GET /api/health debe responder en menos de 150ms con Content-Type JSON', async () => {
    const inicio = Date.now();
    const res = await request(app).get('/api/health');
    const duracionMs = Date.now() - inicio;

    expect(res.status).to.equal(200);
    expect(res.headers['content-type']).to.include('application/json');
    expect(duracionMs).to.be.below(150);
  });

  it('debe atender correctamente una ráfaga concurrente de 10 peticiones simultáneas', async () => {
    const promesas = Array.from({ length: 10 }, () => request(app).get('/api/health'));
    const respuestas = await Promise.all(promesas);

    respuestas.forEach((res) => {
      expect(res.status).to.equal(200);
      expect(res.body.status).to.equal('OK');
    });
  });
});
