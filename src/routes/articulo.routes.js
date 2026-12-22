const express = require('express');
const router = express.Router();
const articuloController = require('../controllers/articulo.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { checkRole } = require('../middlewares/rol.middleware');

// 1. Crear un nuevo artículo 
router.post('/', verifyToken, checkRole(['ADMINISTRADOR', 'INVENTARIO']), articuloController.crearArticulo);

// 1.2 Importación masiva desde CSV / Excel
router.post('/importar-masivo', verifyToken, checkRole(['ADMINISTRADOR', 'INVENTARIO']), articuloController.importarMasivo);

// 1.5 Obtener siguiente código XXX-XXXXX por marca/prefijo
router.get('/siguiente-codigo', verifyToken, checkRole(['ADMINISTRADOR', 'INVENTARIO']), articuloController.obtenerSiguienteCodigo);

// 2. Obtener artículos activos 
router.get('/', verifyToken, articuloController.obtenerArticulos);

// 3. Actualizar datos de un articulo
router.put('/:id_articulo', verifyToken, checkRole(['ADMINISTRADOR', 'INVENTARIO']), articuloController.actualizarArticulo); 

// 4. Eliminar (Desactivar) un artículo
router.put('/:id_articulo/desactivar', verifyToken, checkRole(['ADMINISTRADOR', 'INVENTARIO']), articuloController.desactivarArticulo);

// 5. Ajustar stock rápidamente (Spinner) 
router.put('/:id_articulo/stock', verifyToken, checkRole(['ADMINISTRADOR', 'INVENTARIO']), articuloController.actualizarStock);

module.exports = router;