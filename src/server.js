const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const auditLogger = require('./middlewares/audit.middleware');
require('dotenv').config();

if (process.env.NODE_ENV !== 'test') {
  require('./services/recordatorio.service');
}

const authRoutes = require('./routes/auth.routes');
const proveedorRoutes = require('./routes/proveedor.routes');
const marcaRoutes = require('./routes/marca.routes');
const articuloRoutes = require('./routes/articulo.routes');
const inventarioRoutes = require('./routes/inventario.routes');
const clienteRoutes = require('./routes/cliente.routes');
const ordenRoutes = require('./routes/orden.routes');
const operadorRoutes = require('./routes/operador.routes');
const cajaRoutes = require('./routes/caja.routes');
const reporteRoutes = require('./routes/reporte.routes');
const facturacionRoutes = require('./routes/facturacion.routes');
const sucursalRoutes = require('./routes/sucursal.routes');
const descuentoRoutes = require('./routes/descuento.routes');
const ordenReparacionRoutes = require('./routes/ordenreparacion.routes');
const garantiaRoutes = require('./routes/garantia.routes');
const auditoriaRoutes = require('./routes/auditoria.routes');
const soporteRoutes = require('./routes/soporte.routes');
const convenioRoutes = require('./routes/convenio.routes');
const correoService = require('./services/correo.service');

const app = express();

// Confiar en el primer proxy inverso (Nginx / ALB) para obtener la IP real en rate-limit y audit_logs
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

const defaultOrigins = [
  'http://localhost:8100',
  'http://localhost:4200',
  'http://localhost:3000',
  'http://127.0.0.1:8100',
  'http://127.0.0.1:4200'
];

/**
 * Normaliza un origen URL eliminando barras finales y preservando esquema, host y puerto.
 *
 * @param {string} item - Cadena de origen configurada en variables de entorno.
 * @returns {string} Origen normalizado listo para comparación CORS.
 */
const normalizeOrigin = (item) => {
  try {
    if (!item.startsWith('http://') && !item.startsWith('https://')) {
      return item.replace(/\/+$/, '');
    }
    return new URL(item).origin;
  } catch {
    return item.replace(/\/+$/, '');
  }
};

const envOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => normalizeOrigin(o.trim())).filter(Boolean)
  : [];

const allowedOrigins = [...defaultOrigins, ...envOrigins];

/**
 * Verifica estrictamente si el hostname del origen corresponde a localhost o loopback.
 * Evita falsos positivos con dominios maliciosos que contengan la subcadena "localhost".
 *
 * @param {string} origin - Cabecera Origin recibida en la petición HTTP.
 * @returns {boolean} Verdadero si el hostname es exactamente localhost o 127.0.0.1.
 */
const isLocalhostOrigin = (origin) => {
  try {
    const parsed = new URL(origin);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
};

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);

    const esValido = allowedOrigins.includes(origin) ||
      origin.startsWith('capacitor://') ||
      origin.startsWith('ionic://') ||
      (process.env.NODE_ENV !== 'production' && isLocalhostOrigin(origin));

    if (esValido) {
      return callback(null, true);
    }
    return callback(new Error(`Acceso bloqueado por política CORS: El origen ${origin} no está autorizado.`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 800,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: 'Demasiadas solicitudes desde esta IP, por favor intente nuevamente en unos minutos.'
  }
});

app.use('/api', apiLimiter);
app.use(express.json({ limit: '5mb' }));
app.use(auditLogger);

app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', mensaje: 'API de Estadia Optica funcionando' });
});

app.use('/api/auth', authRoutes);
app.use('/api/proveedores', proveedorRoutes);
app.use('/api/marcas', marcaRoutes);
app.use('/api/articulos', articuloRoutes);
app.use('/api/inventario', inventarioRoutes);
app.use('/api/clientes', clienteRoutes);
// Montado antes de /api/ordenes para evitar solapamiento con el parámetro dinámico /:id
app.use('/api/ordenes/reparacion', ordenReparacionRoutes);
app.use('/api/reparaciones', ordenReparacionRoutes);
app.use('/api/ordenes', ordenRoutes);
app.use('/api/operadores', operadorRoutes);
app.use('/api/caja', cajaRoutes);
app.use('/api/reporte', reporteRoutes);
app.use('/api/facturacion', facturacionRoutes);
app.use('/api/sucursales', sucursalRoutes);
app.use('/api/descuento', descuentoRoutes);
app.use('/api/descuentos', descuentoRoutes);
app.use('/api/convenio', convenioRoutes);
app.use('/api/convenios', convenioRoutes);
app.use('/api/garantias', garantiaRoutes);
app.use('/api/auditoria', auditoriaRoutes);
app.use('/api/soporte', soporteRoutes);

/**
 * Redacta campos sensibles del cuerpo HTTP antes de registrar o notificar errores (OWASP A09).
 *
 * @param {Object} body - Cuerpo original de la petición Express.
 * @returns {Object} Copia sanitizada del cuerpo sin credenciales ni tokens.
 */
const sanitizarBody = (body) => {
  if (!body || typeof body !== 'object') return body;
  const limpio = { ...body };
  const camposSensibles = ['password', 'nueva_password', 'confirmar_password', 'password_hash', 'token'];
  for (const clave of camposSensibles) {
    if (clave in limpio) {
      limpio[clave] = '[REDACTED]';
    }
  }
  return limpio;
};

app.use((err, req, res, next) => {
  if (err.message && err.message.includes('política CORS')) {
    return res.status(403).json({
      ok: false,
      error: err.message
    });
  }

  console.error('[Server Error]:', err);

  correoService.notificarFallaSistema({
    error: err,
    metodo: req.method,
    ruta: req.originalUrl,
    operador: req.user || null,
    body: sanitizarBody(req.body)
  }).catch((emailErr) => {
    console.warn('[Server Warning] No se pudo enviar correo de alerta de falla:', emailErr.message);
  });

  res.status(500).json({
    ok: false,
    error: 'Ocurrió un error inesperado en el servidor. El equipo de soporte ha sido notificado.'
  });
});

if (process.env.NODE_ENV !== 'test') {
  process.on('unhandledRejection', (reason) => {
    console.error('[Unhandled Rejection]:', reason);
    correoService.notificarFallaSistema({
      error: reason instanceof Error ? reason : new Error(String(reason)),
      metodo: 'PROCESO',
      ruta: 'unhandledRejection',
      operador: null,
      body: null
    }).catch(() => {});
  });

  process.on('uncaughtException', (err) => {
    console.error('[Uncaught Exception]:', err);
    correoService.notificarFallaSistema({
      error: err,
      metodo: 'PROCESO',
      ruta: 'uncaughtException',
      operador: null,
      body: null
    }).catch(() => {});
  });
}

/**
 * Verifica y aplica migraciones idempotentes de esquema al arrancar el servidor
 * (tablas auxiliares, columnas de revocación JWT y registros catálogo base).
 *
 * @returns {Promise<void>}
 */
const runSchemaAutoMigration = async () => {
  try {
    const pool = require('./config/db');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS solicitudes_traslado (
        id_solicitud INT AUTO_INCREMENT PRIMARY KEY,
        folio VARCHAR(50) UNIQUE NOT NULL,
        id_articulo INT NOT NULL,
        id_sucursal_origen VARCHAR(50) NOT NULL,
        id_sucursal_destino VARCHAR(50) NOT NULL,
        cantidad INT NOT NULL DEFAULT 1,
        id_operador_solicita INT NULL,
        id_operador_autoriza INT NULL,
        estatus ENUM('PENDIENTE', 'ACEPTADA', 'RECHAZADA', 'RECIBIDA') DEFAULT 'PENDIENTE',
        motivo TEXT NULL,
        fecha_solicitud TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        fecha_autorizacion DATETIME NULL,
        fecha_recepcion DATETIME NULL,
        CONSTRAINT fk_traslado_art FOREIGN KEY (id_articulo) REFERENCES articulos(id_articulo),
        INDEX idx_traslado_orig (id_sucursal_origen),
        INDEX idx_traslado_dest (id_sucursal_destino)
      ) ENGINE=InnoDB;
    `).catch((e) => console.warn('[AutoMigration] Aviso solicitudes_traslado:', e.message));

    const [sucCols] = await pool.query("SHOW COLUMNS FROM sucursales LIKE 'telefono'").catch(() => [[]]);
    if (sucCols && sucCols.length === 0) {
      await pool.query('ALTER TABLE sucursales ADD COLUMN telefono VARCHAR(20) AFTER direccion').catch(() => {});
    }

    const [opCols] = await pool.query("SHOW COLUMNS FROM operadores LIKE 'token_version'").catch(() => [[]]);
    if (opCols && opCols.length === 0) {
      await pool.query('ALTER TABLE operadores ADD COLUMN token_version INT NOT NULL DEFAULT 1').catch(() => {});
    }

    const [opCedulaCols] = await pool.query("SHOW COLUMNS FROM operadores LIKE 'cedula_profesional'").catch(() => [[]]);
    if (opCedulaCols && opCedulaCols.length === 0) {
      await pool.query('ALTER TABLE operadores ADD COLUMN cedula_profesional VARCHAR(50) NULL').catch(() => {});
    }

    // Columnas de Prisma en graduacion_orden
    const [gradCols] = await pool.query('SHOW COLUMNS FROM graduacion_orden').catch(() => [[]]);
    const gradColNames = new Set((gradCols || []).map((c) => c.Field));
    if (gradColNames.size > 0) {
      if (!gradColNames.has('od_prisma')) {
        await pool.query('ALTER TABLE graduacion_orden ADD COLUMN od_prisma VARCHAR(30) NULL AFTER od_adicion').catch(() => {});
      }
      if (!gradColNames.has('oi_prisma')) {
        await pool.query('ALTER TABLE graduacion_orden ADD COLUMN oi_prisma VARCHAR(30) NULL AFTER oi_adicion').catch(() => {});
      }
    }

    // Columnas adicionales en orden para vinculación RX, notas y entrega aproximada
    const [ordenCols] = await pool.query('SHOW COLUMNS FROM orden').catch(() => [[]]);
    const ordenColNames = new Set((ordenCols || []).map((c) => c.Field));
    if (ordenColNames.size > 0) {
      if (!ordenColNames.has('folio_rx')) {
        await pool.query('ALTER TABLE orden ADD COLUMN folio_rx VARCHAR(60) NULL').catch(() => {});
      }
      if (!ordenColNames.has('notas')) {
        await pool.query('ALTER TABLE orden ADD COLUMN notas TEXT NULL').catch(() => {});
      }
      if (!ordenColNames.has('fecha_entrega_estimada')) {
        await pool.query('ALTER TABLE orden ADD COLUMN fecha_entrega_estimada VARCHAR(50) NULL').catch(() => {});
      }
    }

    // Columnas adicionales en ordenes_reparacion para sucursal, operador y entrega
    const [repCols] = await pool.query('SHOW COLUMNS FROM ordenes_reparacion').catch(() => [[]]);
    const repColNames = new Set((repCols || []).map((c) => c.Field));
    if (repColNames.size > 0) {
      if (!repColNames.has('id_sucursal')) {
        await pool.query('ALTER TABLE ordenes_reparacion ADD COLUMN id_sucursal VARCHAR(50) NULL').catch(() => {});
      }
      if (!repColNames.has('id_operador')) {
        await pool.query('ALTER TABLE ordenes_reparacion ADD COLUMN id_operador INT NULL').catch(() => {});
      }
      if (!repColNames.has('fecha_entrega_estimada')) {
        await pool.query('ALTER TABLE ordenes_reparacion ADD COLUMN fecha_entrega_estimada VARCHAR(50) NULL').catch(() => {});
      }
    }

    await pool.query(`
      INSERT INTO proveedores (id_proveedor, nombre, activo)
      VALUES (1, 'Proveedor General', 1)
      ON DUPLICATE KEY UPDATE activo = 1
    `).catch(() => {});

    const { asegurarTablaMarcas } = require('./controllers/marca.controller');
    await asegurarTablaMarcas().catch(() => {});

    const { asegurarTablasConvenios } = require('./utils/convenioHelper');
    await asegurarTablasConvenios().catch(() => {});
  } catch (e) {
    console.warn('[AutoMigration] Error en verificación de esquema:', e.message);
  }
};

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  app.listen(PORT, () => {
    console.info(`[OpticaHL API] Servidor activo en http://localhost:${PORT}`);
    runSchemaAutoMigration();
  });
}

module.exports = app;
