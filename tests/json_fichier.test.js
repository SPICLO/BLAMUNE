// =====================================================================
//  lib/json_fichier : lectures JSON tolerantes au BOM
// =====================================================================
//  Regression vecue : stats.json ecrit par `Set-Content -Encoding UTF8`
//  (PowerShell 5.1) commencait par EF BB BF et JSON.parse refusait le
//  fichier, donc les stats repartaient de zero et le journal se remplissait
//  a chaque demarrage. On verifie ici les deux sens : lecture tolerante,
//  ecriture sans BOM.
// =====================================================================
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { texteSansBom, lireJson, ecrireJson } = require('../lib/json_fichier');

function dossierTemporaire() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-json-'));
}

test('texteSansBom retire un seul BOM en tete', () => {
  assert.strictEqual(texteSansBom('\uFEFF{"a":1}'), '{"a":1}');
  assert.strictEqual(texteSansBom('{"a":1}'), '{"a":1}');
  assert.strictEqual(texteSansBom(''), '');
  assert.strictEqual(texteSansBom(null), null);
});

test('lireJson accepte un fichier ecrit avec BOM', () => {
  const d = dossierTemporaire();
  const f = path.join(d, 'stats.json');
  fs.writeFileSync(f, '\uFEFF' + JSON.stringify({ messagesTotal: 3 }), 'utf8');
  assert.deepStrictEqual(lireJson(f), { messagesTotal: 3 });
});

test('lireJson accepte un fichier UTF-8 avec BOM sur disque', () => {
  const d = dossierTemporaire();
  const f = path.join(d, 'comptes.json');
  const corps = Buffer.from(JSON.stringify({ u1: { mdp: 'x' } }), 'utf8');
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), corps]));
  assert.deepStrictEqual(lireJson(f), { u1: { mdp: 'x' } });
});

test('lireJson laisse remonter une vraie corruption', () => {
  const d = dossierTemporaire();
  const f = path.join(d, 'casse.json');
  fs.writeFileSync(f, '{ pas du json', 'utf8');
  assert.throws(() => lireJson(f));
});

test('ecrireJson ecrit sans BOM et relit a l\'identique', () => {
  const d = dossierTemporaire();
  const f = path.join(d, 'ecrit.json');
  ecrireJson(f, { a: 1, b: ['x'] });
  const brut = fs.readFileSync(f);
  assert.notDeepStrictEqual([...brut.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.deepStrictEqual(lireJson(f), { a: 1, b: ['x'] });
});
