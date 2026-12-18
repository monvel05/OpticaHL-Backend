const express = require('express');
const router = express.Router();
const proveedorController = require('../controllers/proveedor.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware');

// Proteger todas las rutas con autenticación
router.use(verifyToken);

// ==================== PROVEEDORES (RUTAS ESTÁTICAS) ====================

// GET /api/proveedores - Obtener o buscar proveedores activos
router.get('/', checkRole(['ADMINISTRADOR', 'INVENTARIO', 'MOSTRADOR']), proveedorController.obtenerProveedores);

// POST /api/proveedores - Crear nuevo proveedor
router.post('/', checkRole(['ADMINISTRADOR', 'INVENTARIO']), proveedorController.crearProveedor);

// ==================== IMPRESIÓN ZEBRA ====================

// POST /api/proveedores/imprimir-etiquetas - Imprimir lote de etiquetas de una compra
router.post('/imprimir-etiquetas', checkRole(['ADMINISTRADOR', 'INVENTARIO']), proveedorController.imprimirEtiquetas);

// POST /api/proveedores/reimprimir-etiqueta - Reimprimir etiquetas individuales por código o ID
router.post('/reimprimir-etiqueta', checkRole(['ADMINISTRADOR', 'INVENTARIO']), proveedorController.reimprimirEtiquetaIndividual);

// ==================== COMPRAS Y VALES ====================

// POST /api/proveedores/compras - Registrar orden de compra y sus artículos
router.post('/compras', checkRole(['ADMINISTRADOR', 'INVENTARIO']), proveedorController.guardarCompra);

// POST /api/proveedores/vales - Registrar vale de entrada/salida
router.post('/vales', checkRole(['ADMINISTRADOR', 'INVENTARIO']), proveedorController.guardarVale);

// ==================== PROVEEDORES (RUTAS DINÁMICAS :id) ====================

// PUT /api/proveedores/:id - Actualizar datos del proveedor
router.put('/:id', checkRole(['ADMINISTRADOR', 'INVENTARIO']), proveedorController.actualizarProveedor);

// PUT /api/proveedores/:idProveedor/desactivar - Desactivación lógica de proveedor
router.put('/:idProveedor/desactivar', checkRole(['ADMINISTRADOR', 'INVENTARIO']), proveedorController.desactivarProveedor);

module.exports = router;