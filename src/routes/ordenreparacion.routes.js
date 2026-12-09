const express = require('express');
const router = express.Router();
const controller = require('../controllers/ordenreparacion.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware');

router.use(verifyToken);
router.use(checkRole(['ADMINISTRADOR', 'MOSTRADOR', 'CAJA', 'CAJERO', 'CAJER@', 'OPTOMETRISTA', 'Optometrista']));

router.post('/', controller.crearOrdenReparacion);
router.get('/:id/pdf', controller.obtenerPdfReparacion);

module.exports = router;