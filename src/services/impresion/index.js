// src/services/impresion/index.js
const constantes = require('./constantes');
const ticketTermico = require('./ticketTermico.service');
const ordenTalon = require('./ordenTalon.service');
const recetaMedica = require('./recetaMedica.service');
const etiquetaZebra = require('./etiquetaZebra.service');

module.exports = {
  ...constantes,
  ...ticketTermico,
  ...ordenTalon,
  ...recetaMedica,
  ...etiquetaZebra
};
