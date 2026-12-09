// src/routes/soporte.routes.js
const express = require('express');
const router = express.Router();
const soporteController = require('../controllers/soporte.controller');
const { verifyToken } = require('../middlewares/auth.middleware');

// Ruta protegida para reportar falla o solicitar función
router.post('/reportar', verifyToken, soporteController.enviarReporte);

module.exports = router;
