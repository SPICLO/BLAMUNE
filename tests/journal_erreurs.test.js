'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { creerJournalErreurs } = require('../lib/journal_erreurs');

test('journal erreurs : ecrit en ajout sans reecrire les lignes existantes', () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'));
  const journal = creerJournalErreurs({ dossier, ecrireConsole: () => {} });
  journal.ecrire('test', 'premiere');
  journal.ecrire('test', 'deuxieme');
  const lignes = fs.readFileSync(journal.fichier, 'utf8').trim().split('\n');
  assert.equal(lignes.length, 2);
  assert.match(lignes[0], /\[test\] premiere$/);
  assert.match(lignes[1], /\[test\] deuxieme$/);
  fs.rmSync(dossier, { recursive: true, force: true });
});

test('journal erreurs : rotation garde les dernieres lignes et borne le fichier', () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'));
  const journal = creerJournalErreurs({
    dossier,
    maxLignes: 3,
    maxOctets: 1024 * 1024,
    ecrireConsole: () => {}
  });
  for (let i = 0; i < 5; i++) journal.ecrire('test', 'ligne ' + i);
  journal.roter();
  const lignes = fs.readFileSync(journal.fichier, 'utf8').trim().split('\n');
  assert.equal(lignes.length, 3);
  assert.match(lignes[0], /ligne 2$/);
  assert.match(lignes[2], /ligne 4$/);
  fs.rmSync(dossier, { recursive: true, force: true });
});

test('journal erreurs : depasse maxOctets declenche la rotation', () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'));
  const journal = creerJournalErreurs({
    dossier,
    maxLignes: 2,
    maxOctets: 80,
    ecrireConsole: () => {}
  });
  for (let i = 0; i < 4; i++) journal.ecrire('test', 'ligne ' + i);
  const lignes = fs.readFileSync(journal.fichier, 'utf8').trim().split('\n');
  assert.ok(lignes.length <= 2);
  assert.match(lignes[lignes.length - 1], /ligne 3$/);
  fs.rmSync(dossier, { recursive: true, force: true });
});
