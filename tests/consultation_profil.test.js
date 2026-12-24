'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { creerMemoire } = require('../lib/memoire');
const { creerRoutesConsultation } = require('../lib/routes/consultation');

const UID = 'u_profil01';

function preparer(t) {
  const usersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-profil-'));
  t.after(() => fs.rmSync(usersDir, { recursive: true, force: true }));
  const memoire = creerMemoire({
    usersDir,
    storage: { estConfigure: () => false, setMemoire() {}, setHistorique() {} }
  });
  const routes = {};
  const app = {
    get: (chemin, handler) => {
      routes['GET ' + chemin] = handler;
    },
    post: (chemin, handler) => {
      routes['POST ' + chemin] = handler;
    },
    delete: (chemin, handler) => {
      routes['DELETE ' + chemin] = handler;
    }
  };
  creerRoutesConsultation(app, {
    extraireAuth: () => ({ uid: UID }),
    extraireChamp: (req, champ) =>
      (req.body && req.body[champ]) || (req.query && req.query[champ]) || '',
    lireMemoire: memoire.lireMemoire,
    ecrireMemoire: memoire.ecrireMemoire,
    effacerMemoire: memoire.effacerMemoire,
    sauvegarderMemoireComplete: memoire.sauvegarderMemoireComplete,
    loggerErreur: () => {},
    checkRateLimit: () => true,
    getIp: () => '127.0.0.1',
    getEtat: () => ({}),
    getStats: () => ({}),
    getConfig: () => ({}),
    modeParUser: {},
    apiHistoriqueParUser: {},
    joursAvantAnniversaire: () => -1,
    histoAffichageMax: 10
  });
  memoire.sauvegarderMemoireComplete(UID, {
    nom: 'Alice',
    ville: 'Paris',
    humeur: 'joyeux',
    humeurUser: 'triste',
    promesses: 'faire les courses'
  });
  return { routes, memoire };
}

async function appeler(handler, { body, params } = {}) {
  const res = {
    statusCode: 200,
    corps: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(corps) {
      this.corps = corps;
      return this;
    }
  };
  await handler({ body: body || {}, params: params || {}, query: {} }, res);
  return res;
}

test('/profil : les champs internes ne sont ni visibles ni modifiables', async (t) => {
  const { routes, memoire } = preparer(t);

  const lecture = await appeler(routes['GET /profil']);
  assert.equal(lecture.statusCode, 200);
  assert.equal(lecture.corps.profil.nom, 'Alice');
  for (const cle of ['humeur', 'humeurUser', 'promesses']) {
    assert.equal(cle in lecture.corps.profil, false, cle + ' ne doit pas sortir dans GET /profil');
  }

  for (const champ of ['humeur', 'humeurUser', 'promesses']) {
    const r = await appeler(routes['POST /profil'], {
      body: { champ, valeur: 'valeur hostile' }
    });
    assert.equal(r.statusCode, 400, champ + ' doit etre refuse par POST /profil');
    assert.equal(r.corps.ok, false);
    const rDel = await appeler(routes['DELETE /profil/:champ'], { params: { champ } });
    assert.equal(rDel.statusCode, 400, champ + ' doit etre refuse par DELETE /profil/:champ');
  }
  const apres = memoire.lireMemoire(UID);
  assert.equal(apres.humeur, 'joyeux');
  assert.equal(apres.humeurUser, 'triste');
  assert.equal(apres.promesses, 'faire les courses');
});

test('/profil : les champs visibles restent modifiables et oubliables', async (t) => {
  const { routes, memoire } = preparer(t);
  const ecriture = await appeler(routes['POST /profil'], {
    body: { champ: 'ville', valeur: 'Lyon' }
  });
  assert.equal(ecriture.statusCode, 200);
  assert.equal(ecriture.corps.ok, true);
  assert.equal(memoire.lireMemoire(UID).ville, 'Lyon');

  const oubli = await appeler(routes['DELETE /profil/:champ'], { params: { champ: 'ville' } });
  assert.equal(oubli.statusCode, 200);
  assert.equal(oubli.corps.ok, true);
  assert.equal(memoire.lireMemoire(UID).ville, '');
});
