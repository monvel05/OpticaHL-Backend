const express = require('express');
const router = express.Router();
const auditoriaController = require('../controllers/auditoria.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware');

router.use(verifyToken);

// Módulo exclusivo de Administrador
router.get('/', checkRole(['ADMINISTRADOR']), auditoriaController.obtenerAuditoria);

module.exports = router;
