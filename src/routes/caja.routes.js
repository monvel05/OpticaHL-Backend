const express = require('express');
const router = express.Router();
const cajaController = require('../controllers/caja.controller');

// Middlewares
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware');

// ==========================================
// MIDDLEWARES DE SEGURIDAD (PROTECCIÓN DE RUTAS REST Y PDFs)
// ==========================================
router.use(verifyToken);
router.use(checkRole(['CAJA', 'CAJERO', 'CAJER@', 'ADMINISTRADOR', 'MOSTRADOR']));

// ==========================================
// 🖨️ RUTAS DE IMPRESIÓN PDF
// ==========================================
router.get('/ticket-pdf/:folio', cajaController.descargarTicketPDF);
router.get('/ticket/:folio', cajaController.descargarTicketPDF);
router.get('/ticket-expres/pdf', cajaController.descargarTicketVentaExpresPDF);
router.get('/corte/pdf', cajaController.descargarTicketCortePDF);

// 💰 Rutas operativas de caja
router.get('/corte', cajaController.obtenerCorteCaja);
router.get('/orden/:folio', cajaController.obtenerOrdenParaCobro);
router.get('/caja/orden/:folio', cajaController.obtenerOrdenParaCobro);
router.post('/', cajaController.procesarPago);

module.exports = router;