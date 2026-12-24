#!/usr/bin/env node
// ====================================================================
//  Correction d'encodage UTF-8 double (Ã© -> é, Ã¨ -> è, etc.)
//  Usage : node scripts/corriger_encodage.js [fichier1] [fichier2] ...
//  Sans argument : corrige themes.txt et vocabulaire.txt a la racine.
// ====================================================================

const fs = require('fs');
const path = require('path');

// Table de remplacement : sequence corrompue -> caractere correct
const REMPLACEMENTS = [
  ['Ã‰', 'É'],
  ['Ã©', 'é'],
  ['Ã¨', 'è'],
  ['Ãª', 'ê'],
  ['Ã«', 'ë'],
  ['Ã¢', 'â'],
  ['Ã®', 'î'],
  ['Ã´', 'ô'],
  ['Ã»', 'û'],
  ['Ã¶', 'ö'],
  ['Ã¼', 'ü'],
  ['Ã‡', 'Ç'],
  ['Ã§', 'ç'],
  ['Ã€', 'À'],
  ['Ãˆ', 'È'],
  ['Ã', 'Á'],
  ['Ã‚', 'Â'],
  ['Ã‡', 'Ç'],
  ['Ã‰', 'É'],
  ['ÃŠ', 'Ê'],
  ['Ã‹', 'Ë'],
  ['ÃŒ', 'Î'],
  ['Ã“', 'Ô'],
  ['Ãœ', 'Œ'],
  ['Ã—', 'Õ'],
  ['Ãž', 'Ÿ'],
  ['Ã¯', 'ï'],
  ['Ã±', 'ñ'],
  ['Ã°', '°'],
  ['Ã¾', '¾'],
  ['Â«', '«'],
  ['Â»', '»'],
  ['â€™', '’'],
  ['â€œ', '“'],
  ['â€', '”'],
  ['â€"', '–'],
  ['â€"', '—'],
  ['Â·', '·'],
  ['Â½', '½'],
  ['Â¼', '¼'],
  ['Â¿', '¿'],
  ['Â¡', '¡'],
];

function corrigerContenu(contenu) {
  let resultat = contenu;
  for (const [corrompu, correct] of REMPLACEMENTS) {
    const regex = new RegExp(corrompu.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
    resultat = resultat.replace(regex, correct);
  }
  return resultat;
}

function corrigerFichier(chemin) {
  try {
    const contenu = fs.readFileSync(chemin, 'utf8');
    const corrigé = corrigerContenu(contenu);
    if (corrigé !== contenu) {
      fs.writeFileSync(chemin, corrigé, 'utf8');
      console.log(`[OK] ${chemin} : encodage corrige`);
    } else {
      console.log(`[OK] ${chemin} : aucun changement necessaire`);
    }
  } catch (e) {
    console.error(`[ERREUR] ${chemin} : ${e.message}`);
  }
}

const fichiers = process.argv.slice(2);
if (fichiers.length === 0) {
  const racine = path.resolve(__dirname, '..');
  corrigerFichier(path.join(racine, 'themes.txt'));
  corrigerFichier(path.join(racine, 'vocabulaire.txt'));
} else {
  for (const f of fichiers) {
    corrigerFichier(f);
  }
}
