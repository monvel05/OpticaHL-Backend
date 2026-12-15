// src/utils/zplGenerator.js
// Re-exportación unificada desde el servicio de impresión Zebra (6.3 cm × 2.2 cm doblable)
const {
  ETIQUETA_ZEBRA_CONFIG,
  generarZPLEtiquetaOptica,
  sanitizarCodigoZpl,
  sanitizarTextoZpl
} = require('../services/impresion/etiquetaZebra.service');

module.exports = {
  ETIQUETA_ZEBRA_CONFIG,
  generarZPLEtiquetaOptica,
  sanitizarCodigoZpl,
  sanitizarTextoZpl
};
