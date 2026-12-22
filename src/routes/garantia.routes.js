const express = require('express');
const router = express.Router();
const garantiaController = require('../controllers/garantia.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware');

router.use(verifyToken);

const rolesGarantia = ['ADMINISTRADOR', 'INVENTARIO', 'MOSTRADOR', 'CAJA', 'CAJERO', 'CAJER@'];

router.get('/', checkRole(rolesGarantia), garantiaController.obtenerGarantias);
router.get('/buscar-orden/:folio', checkRole(rolesGarantia), garantiaController.buscarOrdenParaGarantia);
router.post('/', checkRole(rolesGarantia), garantiaController.crearGarantia);
router.put('/:id/estado', checkRole(rolesGarantia), garantiaController.actualizarEstadoGarantia);

module.exports = router;
