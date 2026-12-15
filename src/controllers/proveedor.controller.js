const pool = require('../config/db');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { generarZPLEtiquetaOptica } = require('../utils/zplGenerator');

// Validación estricta del nombre de impresora para prevenir OS Command Injection (OWASP A03)
const PRINTER_NAME_REGEX = /^[a-zA-Z0-9_\-. ]{1,64}$/;
const MAX_ETIQUETAS_LOTE = 500;

const sanitizarErrorDetalle = (error) =>
    process.env.NODE_ENV === 'development' ? error.message : undefined;

const enviarZplAlSpooler = (zplCompleto, printer, callback) => {
    // Subdirectorio temporal atómico con permisos 0o700 (previene js/insecure-temporary-file)
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opticahl-zpl-'));
    const tempFile = path.join(tempDir, 'etiquetas.zpl');

    // Solo permitir caracteres ASCII imprimibles de ZPL en el buffer escrito al spooler
    const zplSanitizado = String(zplCompleto || '').replace(/[^\x20-\x7E\r\n]/g, '').slice(0, 262144);
    fs.writeFileSync(tempFile, zplSanitizado, { encoding: 'utf8', mode: 0o600, flag: 'wx' });

    const cmd = process.platform === 'win32' ? 'print' : 'lpr';
    const args = process.platform === 'win32'
        ? [`/D:${printer}`, tempFile]
        : ['-P', printer, tempFile];

    execFile(cmd, args, { windowsHide: true, timeout: 10000 }, (error) => {
        fs.rm(tempDir, { recursive: true, force: true }, () => {});
        callback(error);
    });
};

// Obtener o buscar proveedores activos
const obtenerProveedores = async (req, res) => {
    try {
        const { q, buscarPor } = req.query;
        let query = 'SELECT * FROM proveedores WHERE activo = 1';
        let params = [];

        if (q) {
            if (buscarPor === 'CVEP') {
                query += ' AND id_proveedor = ?';
                params.push(q);
            } else {
                query += ' AND (razon_social LIKE ? OR nombre LIKE ?)';
                params.push(`%${q}%`, `%${q}%`);
            }
        }

        const [rows] = await pool.query(query, params);
        res.status(200).json(rows);
    } catch (error) {
        console.error('Error al obtener proveedores:', error);
        res.status(500).json({ success: false, message: 'Error interno del servidor', detalle: sanitizarErrorDetalle(error) });
    }
};

// Filtrar dinámicamente columnas existentes en la tabla proveedores
const filtrarCamposProveedor = async (body, esActualizacion = false) => {
    const [cols] = await pool.query('SHOW COLUMNS FROM proveedores');
    const validCols = new Set(cols.map(c => c.Field));

    const datos = {};
    for (const [key, val] of Object.entries(body)) {
        if (validCols.has(key)) {
            datos[key] = val;
        }
    }

    // Mapeos inteligentes para asegurar compatibilidad
    if (validCols.has('nombre') && !datos.nombre) {
        datos.nombre = body.nombre || body.razon_social || '';
    }
    if (validCols.has('razon_social') && !datos.razon_social) {
        datos.razon_social = body.razon_social || body.nombre || '';
    }
    if (validCols.has('telefono') && !datos.telefono) {
        datos.telefono = body.telefono || body.tel_negocio || body.celular || null;
    }
    if (!esActualizacion && validCols.has('activo') && datos.activo === undefined) {
        datos.activo = 1;
    }

    return datos;
};

// Crear nuevo proveedor
const crearProveedor = async (req, res) => {
    try {
        const datosProveedor = await filtrarCamposProveedor(req.body, false);
        if (!datosProveedor.nombre && !datosProveedor.razon_social) {
            return res.status(400).json({ success: false, message: 'El nombre o razón social es requerido.' });
        }

        const [result] = await pool.query('INSERT INTO proveedores SET ?', [datosProveedor]);
        res.status(201).json({
            success: true,
            message: 'Proveedor creado con éxito',
            id_proveedor: result.insertId
        });
    } catch (error) {
        console.error('Error al crear proveedor:', error);
        res.status(500).json({ success: false, message: 'Error interno del servidor', detalle: error.message });
    }
};

// Actualizar proveedor existente
const actualizarProveedor = async (req, res) => {
    const { id } = req.params;
    try {
        const datosProveedor = await filtrarCamposProveedor(req.body, true);
        if (Object.keys(datosProveedor).length === 0) {
            return res.status(400).json({ success: false, message: 'No hay datos válidos para actualizar.' });
        }

        const [result] = await pool.query('UPDATE proveedores SET ? WHERE id_proveedor = ?', [datosProveedor, id]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Proveedor no encontrado' });
        }

        res.status(200).json({ success: true, message: 'Proveedor actualizado correctamente' });
    } catch (error) {
        console.error('Error al actualizar proveedor:', error);
        res.status(500).json({ success: false, message: 'Error interno del servidor', detalle: error.message });
    }
};

// Desactivar proveedor (borrado lógico)
const desactivarProveedor = async (req, res) => {
    const { idProveedor } = req.params;
    const { modificado_por } = req.body;

    try {
        const query = 'UPDATE proveedores SET activo = 0, modificado_por = ? WHERE id_proveedor = ?';
        const [result] = await pool.query(query, [modificado_por || req.user?.id_operador || 1, idProveedor]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Proveedor no encontrado' });
        }

        res.status(200).json({ success: true, message: 'Proveedor desactivado correctamente' });
    } catch (error) {
        console.error('Error al desactivar proveedor:', error);
        res.status(500).json({ success: false, message: 'Error interno del servidor', detalle: error.message });
    }
};

/**
 * Registra una orden de compra a proveedor, da de alta sus artículos asociados en catálogo
 * e incrementa el stock correspondiente en `inventario_sucursal` de la sucursal destino.
 *
 * @param {import('express').Request} req - Petición con cabecera `compra`, arreglo `items` e `id_sucursal`.
 * @param {import('express').Response} res - Confirmación con `id_compra` generado.
 * @returns {Promise<void>}
 */
const guardarCompra = async (req, res) => {
    const { compra, items } = req.body;
    const sucursalDestino = req.body.id_sucursal || 'HL01';

    try {
        // 1. Guardar la cabecera de la compra/pedido
        const datosCompra = {
            id_proveedor: compra.id_proveedor || null,
            num_factura: compra.num_factura || 'PEDIDO-' + Date.now(),
            fecha_factura: compra.fecha_factura || new Date().toISOString().slice(0, 10),
            tipo_compra: compra.tipo_compra || 'ARMAZON',
            subtotal: parseFloat(compra.subtotal) || 0,
            descuento: parseFloat(compra.descuento) || 0,
            otros_cargos: parseFloat(compra.otros_cargos) || 0,
            iva: parseFloat(compra.iva) || 0,
            total: parseFloat(compra.total) || 0,
            id_operador: req.usuario?.id_operador || req.user?.id_operador || 1
        };

        const [resCompra] = await pool.query('INSERT INTO compras SET ?', [datosCompra]);
        const idCompra = resCompra.insertId;

        // 2. Guardar cada artículo mapeado e impactar inventario
        if (items && items.length > 0) {
            for (let item of items) {
                const costoItem = parseFloat(item.costo) || 0;
                const cant = parseInt(item.cantidad) || 1;
                
                const articuloAGuardar = {
                    codigo: item.codigo || 'S/C',
                    nombre: item.descripcion || item.nombre || 'Sin nombre',
                    categoria: compra.tipo_compra || item.categoria || 'ARMAZON',
                    id_proveedor: compra.id_proveedor || null,
                    costo: costoItem,
                    precio_venta: parseFloat(item.precio_venta) || (costoItem * 1.5),
                    unidad: 'PZA',
                    id_compra: idCompra
                };

                const [resArt] = await pool.query('INSERT INTO articulos SET ?', [articuloAGuardar]);
                const idArticulo = resArt.insertId;

                // Guardar detalle si tiene marca, color, etc.
                if (item.marca || item.color || item.material) {
                    await pool.query(
                        `INSERT INTO articulo_detalle (id_articulo, marca, color, material, estilo)
                         VALUES (?, ?, ?, ?, ?)
                         ON DUPLICATE KEY UPDATE marca = VALUES(marca), color = VALUES(color)`,
                        [idArticulo, item.marca || 'Sin marca', item.color || '', item.material || '', item.estilo || '']
                    ).catch(() => {});
                }

                // Impactar stock en inventario_sucursal
                await pool.query(
                    `INSERT INTO inventario_sucursal (id_articulo, id_sucursal, stock_actual, stock_minimo)
                     VALUES (?, ?, ?, 5)
                     ON DUPLICATE KEY UPDATE stock_actual = stock_actual + ?`,
                    [idArticulo, sucursalDestino, cant, cant]
                );
            }
        }

        res.status(201).json({ 
            success: true, 
            id_compra: idCompra, 
            message: 'Pedido, artículos y stock en inventario guardados con éxito' 
        });

    } catch (error) {
        console.error('Error al guardar compra:', error);
        res.status(500).json({ 
            success: false, 
            message: 'Error al registrar la compra en la base de datos', 
            detalle: error.message 
        });
    }
};

// Guardar Vale de Entrada/Salida
const guardarVale = async (req, res) => {
    const { vale, detalles } = req.body;

    try {
        const [resVale] = await pool.query('INSERT INTO vales_inventario SET ?', [vale]);
        const idVale = resVale.insertId;

        if (detalles && detalles.length > 0) {
            for (let det of detalles) {
                det.id_vale = idVale;
                await pool.query('INSERT INTO detalle_vales SET ?', [det]);
            }
        }

        res.status(201).json({ success: true, id_vale: idVale, message: 'Vale registrado con éxito' });
    } catch (error) {
        console.error('Error al guardar vale:', error);
        res.status(500).json({ success: false, message: 'Error al registrar el vale', detalle: sanitizarErrorDetalle(error) });
    }
};

/**
 * Genera un lote de código ZPL para etiquetas térmicas Zebra validando el límite máximo
 * por lote y el nombre de la impresora contra inyección de comandos del sistema operativo,
 * e intenta enviarlo al spooler local devolviendo siempre el ZPL para fallback en Browser Print.
 *
 * @param {import('express').Request} req - Petición con arreglo `items` y `nombreImpresora` opcional.
 * @param {import('express').Response} res - Resultado del envío y cadena `zpl` generada.
 * @returns {Promise<void>}
 */
const imprimirEtiquetas = async (req, res) => {
    const { items, nombreImpresora } = req.body;

    try {
        if (!items || items.length === 0) {
            return res.status(400).json({ success: false, message: 'No hay artículos para imprimir' });
        }

        let zplCompleto = '';
        let totalEtiquetas = 0;
        const itemsEnriquecidos = [];
        for (const item of items) {
            const copias = Math.min(Math.max(parseInt(item.cantidad, 10) || 1, 1), MAX_ETIQUETAS_LOTE);
            if (totalEtiquetas + copias > MAX_ETIQUETAS_LOTE) {
                return res.status(400).json({
                    success: false,
                    message: `El lote excede el máximo permitido de ${MAX_ETIQUETAS_LOTE} etiquetas.`
                });
            }

            // Enriquecer datos del producto desde BD si faltan campos del Lado B (nombre, marca, color, precio)
            let itemCompleto = { ...item };
            const faltaInfo = !itemCompleto.nombre || itemCompleto.precio_venta === undefined || !itemCompleto.marca || !itemCompleto.color;
            const claveBusqueda = itemCompleto.codigo || itemCompleto.id_articulo;
            if (faltaInfo && claveBusqueda) {
                try {
                    const [rows] = await pool.query(
                        `SELECT a.codigo, a.nombre, a.precio_venta, det.marca, det.color
                         FROM articulos a
                         LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo
                         WHERE a.codigo = ? OR a.id_articulo = ?
                         LIMIT 1`,
                        [claveBusqueda, claveBusqueda]
                    );
                    if (rows && rows.length > 0) {
                        itemCompleto = {
                            ...rows[0],
                            ...itemCompleto,
                            codigo: itemCompleto.codigo || rows[0].codigo,
                            nombre: itemCompleto.nombre || rows[0].nombre,
                            marca: itemCompleto.marca || rows[0].marca,
                            color: itemCompleto.color || rows[0].color,
                            precio_venta: itemCompleto.precio_venta ?? itemCompleto.precio ?? rows[0].precio_venta
                        };
                    }
                } catch (lookupErr) {
                    console.warn('[Proveedor] No se pudo enriquecer artículo para etiqueta Zebra:', lookupErr.message);
                }
            }

            itemsEnriquecidos.push({ ...itemCompleto, cantidad: copias });
            totalEtiquetas += copias;
            for (let i = 0; i < copias; i++) {
                zplCompleto += generarZPLEtiquetaOptica(itemCompleto) + '\n';
            }
        }

        const printer = (nombreImpresora || 'ZebraDesigner').trim();
        if (!PRINTER_NAME_REGEX.test(printer)) {
            return res.status(400).json({
                success: false,
                message: 'Nombre de impresora inválido. Solo se permiten letras, números, espacios, guiones y puntos.'
            });
        }

        enviarZplAlSpooler(zplCompleto, printer, (error) => {
            // Incluso si el comando físico local de spooler falla (ej. si la impresora no está configurada con ese nombre de cola en Windows),
            // regresamos el ZPL generado para que el navegador o Zebra Browser Print pueda procesarlo directamente.
            if (error) {
                console.warn('Aviso impresora spooler:', error.message);
                return res.status(200).json({ 
                    success: true, 
                    message: 'Etiquetas ZPL generadas con éxito (Modo emulador/Browser Print)',
                    zpl: zplCompleto,
                    items: itemsEnriquecidos,
                    spoolerWarning: true
                });
            }

            res.status(200).json({ 
                success: true, 
                message: 'Etiquetas enviadas a la impresora Zebra con éxito',
                zpl: zplCompleto,
                items: itemsEnriquecidos
            });
        });

    } catch (error) {
        console.error('Error en el servicio de impresión:', error);
        res.status(500).json({ success: false, message: 'Error interno al procesar impresión', detalle: sanitizarErrorDetalle(error) });
    }
};

// Reimprimir Etiqueta Individual por Código o ID
const reimprimirEtiquetaIndividual = async (req, res) => {
    const { codigo, cantidad, nombreImpresora } = req.body;

    try {
        if (!codigo) {
            return res.status(400).json({ success: false, message: 'El código o ID del artículo es requerido' });
        }

        const [rows] = await pool.query(
            `SELECT a.*, det.marca, det.color 
             FROM articulos a 
             LEFT JOIN articulo_detalle det ON a.id_articulo = det.id_articulo 
             WHERE a.codigo = ? OR a.id_articulo = ?`,
            [codigo, codigo]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Artículo no encontrado en la base de datos' });
        }

        const articulo = rows[0];
        let zplCompleto = '';
        const numCopias = Math.min(Math.max(parseInt(cantidad, 10) || 1, 1), MAX_ETIQUETAS_LOTE);

        for (let i = 0; i < numCopias; i++) {
            zplCompleto += generarZPLEtiquetaOptica(articulo) + '\n';
        }

        const printer = (nombreImpresora || 'ZebraDesigner').trim();
        if (!PRINTER_NAME_REGEX.test(printer)) {
            return res.status(400).json({
                success: false,
                message: 'Nombre de impresora inválido. Solo se permiten letras, números, espacios, guiones y puntos.'
            });
        }

        enviarZplAlSpooler(zplCompleto, printer, (error) => {
            if (error) {
                console.warn('Aviso reimpresión spooler:', error.message);
                return res.status(200).json({
                    success: true,
                    message: `${numCopias} etiqueta(s) ZPL generada(s) con éxito`,
                    articulo,
                    zpl: zplCompleto,
                    spoolerWarning: true
                });
            }

            res.status(200).json({
                success: true,
                message: `${numCopias} etiqueta(s) enviada(s) a la impresora con éxito`,
                articulo,
                zpl: zplCompleto
            });
        });

    } catch (error) {
        console.error('Error al reimprimir etiqueta:', error);
        res.status(500).json({ success: false, message: 'Error al reimprimir etiqueta', detalle: sanitizarErrorDetalle(error) });
    }
};

module.exports = {
    obtenerProveedores,
    crearProveedor,
    actualizarProveedor,
    desactivarProveedor,
    guardarCompra,
    guardarVale,
    imprimirEtiquetas,
    reimprimirEtiquetaIndividual
};
