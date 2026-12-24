'use strict';

const fs = require('fs');
const path = require('path');

function creerJournalErreurs({
  dossier,
  maxLignes = 500,
  maxOctets = 256 * 1024,
  ecrireConsole = console.error
}) {
  const fichier = path.join(dossier, 'erreurs.log');

  function roter() {
    try {
      if (!fs.existsSync(fichier)) return;
      const lignes = fs.readFileSync(fichier, 'utf8').split('\n').filter(Boolean);
      if (lignes.length <= maxLignes) return;
      fs.writeFileSync(fichier, lignes.slice(-maxLignes).join('\n') + '\n', 'utf8');
    } catch (e) {}
  }

  function ecrire(serie, message) {
    const ligne =
      new Date().toISOString() +
      ' [' +
      serie +
      '] ' +
      String(message == null ? '' : message)
        .replace(/\s+/g, ' ')
        .trim();
    ecrireConsole(ligne);
    try {
      if (!fs.existsSync(dossier)) fs.mkdirSync(dossier, { recursive: true });
      fs.appendFileSync(fichier, ligne + '\n', 'utf8');
      if (fs.statSync(fichier).size > maxOctets) roter();
    } catch (e) {}
  }

  return { ecrire, roter, fichier };
}

module.exports = { creerJournalErreurs };
