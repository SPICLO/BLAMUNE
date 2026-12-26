'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { servirFichier } = require('../lib/routes/statique');

function reponseFactice() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    fichiers: [],
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    sendFile(fichier) {
      this.fichiers.push(fichier);
      this.body = '<fichier>';
      return this;
    },
    setHeader(nom, valeur) {
      this.headers[nom.toLowerCase()] = valeur;
    }
  };
}

function dossierTemporaire(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-statique-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('servirFichier : bloque les extensions et noms sensibles de la liste centrale', (t) => {
  const dir = dossierTemporaire(t);
  const fichiers = ['secret.sql', 'backup.bak', 'key.pem', 'deploy.sh', 'app.config', '.env'];
  for (const nom of fichiers) {
    fs.writeFileSync(path.join(dir, nom), 'secret');
    const res = reponseFactice();
    const traite = servirFichier(res, { path: '/' + nom }, dir, nom);
    assert.equal(traite, true);
    assert.equal(res.statusCode, 404, nom + ' doit etre refuse');
    assert.equal(res.fichiers.length, 0, nom + ' ne doit pas etre envoye');
  }
  fs.writeFileSync(path.join(dir, 'comptes.json'), '{}');
  const res = reponseFactice();
  servirFichier(res, { path: '/comptes.json' }, dir, 'comptes.json');
  assert.equal(res.statusCode, 404);
  assert.equal(res.fichiers.length, 0);
});

test('servirFichier : sert un fichier ordinaire du dossier', (t) => {
  const dir = dossierTemporaire(t);
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html>');
  const res = reponseFactice();
  const traite = servirFichier(res, { path: '/index.html' }, dir, 'index.html');
  assert.equal(traite, true);
  assert.equal(res.fichiers.length, 1);
  assert.ok(res.fichiers[0].endsWith(path.join(path.basename(dir), 'index.html')));
  assert.equal(res.headers['content-type'], 'text/html');
});

test('servirFichier : refuse un lien symbolique qui sort de la racine', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-statique-'));
  const externe = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-hors-racine-'));
  fs.writeFileSync(path.join(externe, 'secret.txt'), 'secret');
  const lien = path.join(dir, 'lien');
  t.after(() => {
    try {
      fs.unlinkSync(lien);
    } catch (e) {
      // deja retire ou jamais cree
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(externe, { recursive: true, force: true });
  });
  try {
    fs.symlinkSync(externe, lien, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (e) {
    t.skip('lien symbolique indisponible : ' + (e.code || e.message));
    return;
  }
  const res = reponseFactice();
  const traite = servirFichier(res, { path: '/lien/secret.txt' }, dir, 'lien/secret.txt');
  assert.equal(traite, true);
  assert.equal(res.statusCode, 403, 'un lien hors racine doit etre refuse');
  assert.equal(res.fichiers.length, 0);
});

test('servirFichier : refuse un lien interne dont la cible reelle est sensible', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-statique-'));
  const cible = path.join(dir, 'cible.bak');
  fs.mkdirSync(cible);
  fs.writeFileSync(path.join(cible, 'index.html'), '<p>secret</p>');
  const lien = path.join(dir, 'lien.txt');
  t.after(() => {
    try {
      fs.unlinkSync(lien);
    } catch (e) {
      // deja retire ou jamais cree
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  try {
    fs.symlinkSync(cible, lien, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (e) {
    t.skip('lien symbolique indisponible : ' + (e.code || e.message));
    return;
  }
  const res = reponseFactice();
  const traite = servirFichier(res, { path: '/lien.txt' }, dir, 'lien.txt');
  assert.equal(traite, true);
  assert.equal(res.statusCode, 404);
  assert.equal(res.fichiers.length, 0);
});
