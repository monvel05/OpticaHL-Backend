const express = require('express');
const router = express.Router();
const reporteController = require('../controllers/reporte.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware'); 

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

module.exports = router;