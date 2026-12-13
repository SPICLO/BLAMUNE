// =====================================================================
//  Lecture JSON tolerante au BOM
// =====================================================================
//  Pourquoi : les fichiers globaux (stats.json, comptes.json, invites.json)
//  sont aussi lus et ecrits par les scripts PowerShell du poste local. Or
//  `Set-Content -Encoding UTF8` en Windows PowerShell 5.1 ecrit un BOM
//  (EF BB BF) ; `JSON.parse` refuse alors le fichier ("Unexpected token
//  ' '"). Le meme BOM a deja casse l'entree standard de bot.exe : ici on
//  l'ignore a la lecture plutot que de dependre de l'outil qui a ecrit.
//
//  On n'ecrit JAMAIS de BOM : `fs.writeFileSync(..., 'utf8')` n'en met pas,
//  c'est deja la regle partout ailleurs.
// =====================================================================
'use strict';

const fs = require('fs');

/** Retire un eventuel BOM en tete de texte. */
function texteSansBom(texte) {
  if (typeof texte !== 'string' || texte.length === 0) return texte;
  return texte.charCodeAt(0) === 0xfeff ? texte.slice(1) : texte;
}

/** Lit et parse un fichier JSON, BOM ignore. Leve si absent ou invalide. */
function lireJson(chemin) {
  return JSON.parse(texteSansBom(fs.readFileSync(chemin, 'utf8')));
}

/** Ecrit un JSON lisible, sans BOM. */
function ecrireJson(chemin, valeur, espaces) {
  const n = espaces === undefined ? 2 : espaces;
  fs.writeFileSync(chemin, JSON.stringify(valeur, null, n), 'utf8');
}

module.exports = { texteSansBom, lireJson, ecrireJson };
