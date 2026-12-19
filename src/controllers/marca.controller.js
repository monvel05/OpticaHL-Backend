const pool = require('../config/db');

/**
 * Asegura que la tabla marcas exista con la codificación utf8mb4_unicode_ci
 * y tenga marcas iniciales migradas
 */
const normalizarPrefijo = (prefijo, nombreFallback = '') => {
  const limpio = String(prefijo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (limpio.length === 3) return limpio;
  if (limpio.length > 3) return limpio.slice(0, 3);
  const base = String(nombreFallback || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const combinado = (limpio + base + 'XXX').slice(0, 3);
  return combinado;
};

const obtenerMenorIdDisponible = async (db, tabla, columnaId) => {
  const [rows] = await db.query(`SELECT ${columnaId} AS id FROM ${tabla} ORDER BY ${columnaId} ASC`).catch(() => [[]]);
  let esperado = 1;
  for (const r of (rows || [])) {
    const id = Number(r.id);
    if (id === esperado) {
      esperado++;
    } else if (id > esperado) {
      break;
    }
  }
  return esperado;
};

let tablaMarcasInicializada = false;

const asegurarTablaMarcas = async () => {
  if (tablaMarcasInicializada) return;

  const ddl = `
    CREATE TABLE IF NOT EXISTS marcas (
      id_marca INT AUTO_INCREMENT PRIMARY KEY,
      nombre VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      prefijo_codigo VARCHAR(3) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
      id_proveedor INT NULL,
      descripcion VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
      activo TINYINT(1) DEFAULT 1,
      fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_marca_nombre (nombre),
      INDEX idx_marca_prov (id_proveedor)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `;
  await pool.query(ddl).catch(err => console.warn('Aviso crear tabla marcas:', err.message));

  // Agregar columna prefijo_codigo si no existe en tablas previas
  const [colsPrefijo] = await pool.query("SHOW COLUMNS FROM marcas LIKE 'prefijo_codigo'").catch(() => [[]]);
  if (!colsPrefijo || colsPrefijo.length === 0) {
    await pool.query(
      'ALTER TABLE marcas ADD COLUMN prefijo_codigo VARCHAR(3) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL AFTER nombre'
    ).catch(() => {});
  }

  // Convertir tabla marcas a utf8mb4_unicode_ci para evitar error 1267 (Illegal mix of collations)
  await pool.query(`
    ALTER TABLE marcas CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
  `).catch(err => console.warn('Aviso convertir collation marcas:', err.message));

  // Desactivar marca anterior obsoleta
  await pool.query(`
    UPDATE marcas SET activo = 0 WHERE nombre = 'Genérica / Económica'
  `).catch(() => {});

  // Insertar marcas por defecto solo si no existen (evita quemar AUTO_INCREMENT con INSERT IGNORE)
  const marcasBase = [
    ['Ray-Ban', 'RAY', 1, 'Armazones oftálmicos y sol'],
    ['Oakley', 'OAK', 1, 'Armazones deportivos y sol'],
    ['Vogue', 'VOG', 1, 'Armazones de moda'],
    ['Prada', 'PRA', 1, 'Armazones premium'],
    ['Carrera', 'CAR', 1, 'Armazones clásicos'],
    ['Varias Marcas', 'VAR', 1, 'Marcas diversas y líneas generales']
  ];
  for (const [nom, pref, idProv, desc] of marcasBase) {
    const [ex] = await pool.query('SELECT id_marca FROM marcas WHERE LOWER(nombre) = LOWER(?) LIMIT 1', [nom]).catch(() => [[]]);
    if (!ex || ex.length === 0) {
      const idDisponible = await obtenerMenorIdDisponible(pool, 'marcas', 'id_marca');
      await pool.query(
        'INSERT INTO marcas (id_marca, nombre, prefijo_codigo, id_proveedor, descripcion, activo) VALUES (?, ?, ?, ?, ?, 1)',
        [idDisponible, nom, pref, idProv, desc]
      ).catch(() => {});
    }
  }

  // Rellenar prefijo_codigo faltante en marcas existentes
  const [sinPrefijo] = await pool.query("SELECT id_marca, nombre FROM marcas WHERE prefijo_codigo IS NULL OR TRIM(prefijo_codigo) = ''").catch(() => [[]]);
  for (const m of (sinPrefijo || [])) {
    await pool.query('UPDATE marcas SET prefijo_codigo = ? WHERE id_marca = ?', [normalizarPrefijo('', m.nombre), m.id_marca]).catch(() => {});
  }

  // Migrar marcas existentes de articulo_detalle solo si no existen en marcas
  const [marcasDetalle] = await pool.query(`
    SELECT DISTINCT TRIM(ad.marca) AS marca
    FROM articulo_detalle ad
    WHERE ad.marca IS NOT NULL
      AND TRIM(ad.marca) != ''
      AND LOWER(TRIM(ad.marca)) NOT IN ('sin marca', 'mano de obra', 'genérica / económica')
      AND NOT EXISTS (
        SELECT 1 FROM marcas m WHERE LOWER(m.nombre) = LOWER(TRIM(ad.marca) COLLATE utf8mb4_unicode_ci)
      )
  `).catch(() => [[]]);
  for (const row of (marcasDetalle || [])) {
    const idDisponible = await obtenerMenorIdDisponible(pool, 'marcas', 'id_marca');
    await pool.query(
      'INSERT INTO marcas (id_marca, nombre, prefijo_codigo, id_proveedor, activo) VALUES (?, ?, ?, 1, 1)',
      [idDisponible, row.marca, normalizarPrefijo('', row.marca)]
    ).catch(() => {});
  }

  tablaMarcasInicializada = true;
};

// ==========================================
// 1. Obtener todas las marcas
// ==========================================
const obtenerMarcas = async (req, res) => {
  const { activo, id_proveedor, busqueda } = req.query;

  try {
    await asegurarTablaMarcas();

    let sql = `
      SELECT 
        m.id_marca,
        m.nombre,
        m.prefijo_codigo,
        m.id_proveedor,
        COALESCE(p.nombre, p.razon_social, '') AS proveedor_nombre,
        m.descripcion,
        m.activo,
        m.fecha_creacion,
        (SELECT COUNT(*) FROM articulo_detalle ad WHERE ad.marca COLLATE utf8mb4_unicode_ci = m.nombre COLLATE utf8mb4_unicode_ci) AS total_articulos
      FROM marcas m
      LEFT JOIN proveedores p ON m.id_proveedor = p.id_proveedor
      WHERE 1=1
    `;
    const params = [];

    if (activo !== undefined && activo !== null && activo !== 'all') {
      if (activo === 'true' || activo === '1' || activo === 1) {
        sql += ' AND m.activo = 1';
      } else if (activo === 'false' || activo === '0' || activo === 0) {
        sql += ' AND m.activo = 0';
      }
    }

    if (id_proveedor && id_proveedor !== '0' && id_proveedor !== 'all') {
      sql += ' AND m.id_proveedor = ?';
      params.push(Number(id_proveedor));
    }

    if (busqueda && busqueda.trim() !== '') {
      sql += ' AND (m.nombre LIKE ? OR m.descripcion LIKE ? OR p.nombre LIKE ? OR p.razon_social LIKE ?)';
      const term = `%${busqueda.trim()}%`;
      params.push(term, term, term, term);
    }

    sql += ' ORDER BY m.nombre ASC';

    const [rows] = await pool.query(sql, params);
    return res.status(200).json({ success: true, datos: rows });
  } catch (error) {
    console.error('Error al obtener marcas:', error);
    return res.status(500).json({ success: false, message: 'Error interno al consultar marcas.', detalle: error.message });
  }
};

// ==========================================
// 2. Crear nueva marca
// ==========================================
const crearMarca = async (req, res) => {
  const { nombre, prefijo_codigo, id_proveedor, descripcion } = req.body;

  if (!nombre || !nombre.trim()) {
    return res.status(400).json({ success: false, message: 'El nombre de la marca es obligatorio.' });
  }

  const nombreLimpio = nombre.trim();
  const prefijoLimpio = normalizarPrefijo(prefijo_codigo, nombreLimpio);
  const idProv = id_proveedor ? Number(id_proveedor) : null;
  const desc = descripcion ? descripcion.trim() : null;

  try {
    await asegurarTablaMarcas();

    // Verificar si ya existe por nombre
    const [existentes] = await pool.query(
      'SELECT id_marca, nombre, prefijo_codigo, id_proveedor, activo FROM marcas WHERE LOWER(nombre) = LOWER(?)',
      [nombreLimpio]
    );

    if (existentes.length > 0) {
      const encontrada = existentes[0];
      if (encontrada.activo === 0) {
        // Reactivar
        await pool.query(
          'UPDATE marcas SET activo = 1, prefijo_codigo = COALESCE(?, prefijo_codigo), id_proveedor = COALESCE(?, id_proveedor), descripcion = COALESCE(?, descripcion) WHERE id_marca = ?',
          [prefijo_codigo ? prefijoLimpio : null, idProv, desc, encontrada.id_marca]
        );
        return res.status(200).json({
          success: true,
          message: 'Marca reactivada con éxito.',
          datos: { id_marca: encontrada.id_marca, nombre: encontrada.nombre, prefijo_codigo: prefijo_codigo ? prefijoLimpio : encontrada.prefijo_codigo, id_proveedor: idProv || encontrada.id_proveedor }
        });
      }
      return res.status(200).json({
        success: true,
        message: 'La marca ya existe.',
        datos: encontrada
      });
    }

    const idDisponible = await obtenerMenorIdDisponible(pool, 'marcas', 'id_marca');
    await pool.query(
      'INSERT INTO marcas (id_marca, nombre, prefijo_codigo, id_proveedor, descripcion, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [idDisponible, nombreLimpio, prefijoLimpio, idProv, desc]
    );

    return res.status(201).json({
      success: true,
      message: 'Marca creada exitosamente.',
      datos: {
        id_marca: idDisponible,
        nombre: nombreLimpio,
        prefijo_codigo: prefijoLimpio,
        id_proveedor: idProv,
        descripcion: desc,
        activo: 1
      }
    });
  } catch (error) {
    console.error('Error al crear marca:', error);
    return res.status(500).json({ success: false, message: 'Error interno al registrar marca.', detalle: error.message });
  }
};

// ==========================================
// 3. Actualizar marca
// ==========================================
const actualizarMarca = async (req, res) => {
  const { id } = req.params;
  const { nombre, prefijo_codigo, id_proveedor, descripcion, activo } = req.body;

  if (!id) {
    return res.status(400).json({ success: false, message: 'ID de marca no proporcionado.' });
  }

  try {
    const campos = [];
    const params = [];

    if (nombre !== undefined && nombre.trim() !== '') {
      campos.push('nombre = ?');
      params.push(nombre.trim());
    }

    if (prefijo_codigo !== undefined && String(prefijo_codigo).trim() !== '') {
      campos.push('prefijo_codigo = ?');
      params.push(normalizarPrefijo(prefijo_codigo, nombre || ''));
    }

    if (id_proveedor !== undefined) {
      campos.push('id_proveedor = ?');
      params.push(id_proveedor ? Number(id_proveedor) : null);
    }

    if (descripcion !== undefined) {
      campos.push('descripcion = ?');
      params.push(descripcion ? descripcion.trim() : null);
    }

    if (activo !== undefined) {
      campos.push('activo = ?');
      params.push(activo ? 1 : 0);
    }

    if (campos.length === 0) {
      return res.status(400).json({ success: false, message: 'No se enviaron datos para actualizar.' });
    }

    params.push(Number(id));
    await pool.query(`UPDATE marcas SET ${campos.join(', ')} WHERE id_marca = ?`, params);

    return res.status(200).json({ success: true, message: 'Marca actualizada exitosamente.' });
  } catch (error) {
    console.error('Error al actualizar marca:', error);
    return res.status(500).json({ success: false, message: 'Error al actualizar marca.', detalle: error.message });
  }
};

// ==========================================
// 4. Desactivar / Eliminar marca
// ==========================================
const eliminarMarca = async (req, res) => {
  const { id } = req.params;

  if (!id) {
    return res.status(400).json({ success: false, message: 'ID de marca no proporcionado.' });
  }

  try {
    await pool.query('UPDATE marcas SET activo = 0 WHERE id_marca = ?', [Number(id)]);
    return res.status(200).json({ success: true, message: 'Marca desactivada exitosamente.' });
  } catch (error) {
    console.error('Error al desactivar marca:', error);
    return res.status(500).json({ success: false, message: 'Error al desactivar marca.', detalle: error.message });
  }
};

module.exports = {
  asegurarTablaMarcas,
  obtenerMarcas,
  crearMarca,
  actualizarMarca,
  eliminarMarca
};
