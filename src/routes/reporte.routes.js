const express = require('express');
const router = express.Router();
const reporteController = require('../controllers/reporte.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware');
const pool = require('../config/db');
const recordatorioService = require('../services/recordatorio.service');

router.use(verifyToken);

// El reporte de stock solo lo podrán ver ADMINISTRADOR e INVENTARIO, ya que es información sensible pero no tan crítica como productividad o caja
router.get('/stock-critico', checkRole(['ADMINISTRADOR', 'INVENTARIO']), reporteController.obtenerReporteStockCritico);

// Productividad y Caja son sensibles, solo ADMINISTRADOR puede acceder a esos reportes
router.get('/productividad', checkRole(['ADMINISTRADOR']), reporteController.obtenerReporteProductividad);

router.get('/caja', checkRole(['ADMINISTRADOR', 'CONTADOR']), reporteController.obtenerReporteIngresosCaja);

// Ingresos por método de pago (Corte de caja)
router.get('/ingresos-metodo', checkRole(['ADMINISTRADOR']), reporteController.obtenerIngresosPorMetodo);

// Antigüedad de saldos (Cuentas por cobrar críticas)
router.get('/antiguedad-saldos', checkRole(['ADMINISTRADOR']), reporteController.obtenerAntiguedadSaldos);

// CRM de recordatorios de pacientes
router.get('/crm-recordatorios', checkRole(['ADMINISTRADOR']), reporteController.obtenerPacientesParaRecordatorio);

// Inventario de lento movimiento
router.get('/inventario-lento', checkRole(['ADMINISTRADOR', 'INVENTARIO']), reporteController.obtenerInventarioLentoMovimiento);

// Corte de inventario por fecha, marca y proveedor
router.get('/corte-inventario', checkRole(['ADMINISTRADOR', 'INVENTARIO', 'CONTADOR']), reporteController.obtenerCorteInventario);

// Productividad de operadores por mes y año
router.get('/productividad-operadores', checkRole(['ADMINISTRADOR']), reporteController.obtenerProductividadOperadores);

// Reporte de descuentos mensuales
router.get('/descuentos-mensuales', checkRole(['ADMINISTRADOR', 'CONTADOR']), reporteController.obtenerReporteDescuentos);

// Reporte completo de ventas (Cruce de datos entre órdenes, clientes y movimientos de caja)
router.get('/ventas-completo', checkRole(['ADMINISTRADOR', 'CONTADOR']), reporteController.obtenerReporteVentasCompleto);

// Rutas de Dashboard y Catálogos Operativos
const rolesDashboard = ['ADMINISTRADOR', 'MOSTRADOR', 'CAJA', 'CAJERO', 'CAJER@', 'OPTOMETRISTA', 'CONTADOR', 'INVENTARIO'];
router.get('/sucursales', checkRole(rolesDashboard), reporteController.obtenerSucursales);
router.get('/dashboard-multisucursal', checkRole(rolesDashboard), reporteController.obtenerDistribucionMultisucursal);
router.get('/dashboard-top-productos', checkRole(rolesDashboard), reporteController.obtenerTopProductosRotacion);
router.get('/dashboard-baja-rotacion', checkRole(rolesDashboard), reporteController.obtenerDashboardBajaRotacion);
router.get('/dashboard-metricas-financieras', checkRole(rolesDashboard), reporteController.obtenerDashboardMetricasFinancieras);
router.get('/dashboard-productividad-personal', checkRole(rolesDashboard), reporteController.obtenerDashboardProductividadPersonal);

// Recordatorios automáticos de recompra de Lentes de Contacto (Correo + WhatsApp preparado)
router.get('/recordatorios-recompra', checkRole(['ADMINISTRADOR', 'MOSTRADOR', 'INVENTARIO', 'OPTOMETRISTA']), async (req, res) => {
  try {
    await recordatorioService.asegurarTablaRecordatoriosRecompra();
    const [rows] = await pool.query(`
      SELECT r.*, c.nombre_completo AS cliente_nombre, c.email, c.telefono, c.celular
      FROM recordatorios_recompra r
      JOIN clientes c ON r.id_cliente = c.id_cliente
      ORDER BY r.fecha_proximo_recordatorio ASC, r.id_recordatorio DESC
      LIMIT 150
    `);
    res.status(200).json({
      success: true,
      whatsapp_habilitado: recordatorioService.estaWhatsAppHabilitado(),
      data: rows
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error al consultar recordatorios de recompra.', detalle: err.message });
  }
});

router.post('/recordatorios-recompra/:id/enviar', checkRole(['ADMINISTRADOR', 'MOSTRADOR']), async (req, res) => {
  try {
    await recordatorioService.asegurarTablaRecordatoriosRecompra();
    const [rows] = await pool.query(`
      SELECT r.*, c.nombre_completo, c.email, c.telefono, c.celular
      FROM recordatorios_recompra r
      JOIN clientes c ON r.id_cliente = c.id_cliente
      WHERE r.id_recordatorio = ? LIMIT 1
    `, [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Recordatorio no encontrado.' });
    const resultado = await recordatorioService.enviarNotificacionRecompra(rows[0]);
    res.status(200).json({ success: true, data: resultado });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error al enviar recordatorio.', detalle: err.message });
  }
});

module.exports = router;