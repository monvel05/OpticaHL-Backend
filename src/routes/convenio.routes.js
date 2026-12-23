const express = require('express');
const router = express.Router();
const convenioController = require('../controllers/convenio.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware');

router.use(verifyToken);

// Consultas operativas para mostrador, caja, contador y administrador
const rolesLectura = ['ADMINISTRADOR', 'MOSTRADOR', 'CAJA', 'CAJERO', 'CAJER@', 'CONTADOR'];
const rolesAdminFinanzas = ['ADMINISTRADOR', 'CONTADOR'];

router.get('/', checkRole(rolesLectura), convenioController.obtenerTodos);
router.get('/vigentes', checkRole(rolesLectura), convenioController.obtenerVigentes);
router.get('/:id/validar-uso', checkRole(rolesLectura), convenioController.validarUsoCliente);
router.get('/:id/detalle', checkRole(rolesLectura), convenioController.obtenerDetalleYOrdenes);
router.post('/:id/simular', checkRole(rolesLectura), convenioController.simularAplicacion);

// Gestión administrativa del ciclo de vida del convenio
router.post('/', checkRole(['ADMINISTRADOR']), convenioController.crear);
router.put('/:id', checkRole(['ADMINISTRADOR']), convenioController.actualizar);
router.put('/:id/toggle', checkRole(['ADMINISTRADOR']), convenioController.cambiarEstado);
router.post('/:id/terminar', checkRole(['ADMINISTRADOR']), convenioController.terminar);

// Liquidación de cuentas por cobrar a empresas a crédito
router.post('/:id/pagos-empresa', checkRole(rolesAdminFinanzas), convenioController.registrarPagoEmpresa);

module.exports = router;
