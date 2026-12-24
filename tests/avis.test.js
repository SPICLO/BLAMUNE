'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { creerRouteAvis } = require('../lib/routes/avis');

function preparer(t, { authOk = true, rateOk = true, stats = {}, storage = null } = {}) {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-avis-'));
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  const routes = {};
  const limites = [];
  const journal = [];
  creerRouteAvis(
    {
      post: (chemin, handler) => {
        routes[chemin] = handler;
      }
    },
    {
      racine,
      extraireAuth: () => ({ uid: authOk ? 'u_abc123' : '' }),
      getIp: () => '127.0.0.1',
      checkRateLimit: (cle) => {
        limites.push(cle);
        return rateOk;
      },
      getStats: () => stats,
      loggerErreur: (serie, msg) => journal.push(serie + ':' + msg),
      storage: storage || { declencherSauvegarde() {} }
    }
  );
  const fichier = path.join(racine, 'avis.json');
  return {
    handler: routes['/avis'],
    fichier,
    limites,
    journal,
    stats,
    lire: () => JSON.parse(fs.readFileSync(fichier, 'utf8'))
  };
}

async function envoyer(handler, body) {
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
  await handler({ body }, res);
  return res;
}

test('avis : refuse sans identite, quota depasse et vote invalide', async (t) => {
  const sansAuth = preparer(t, { authOk: false });
  let r = await envoyer(sansAuth.handler, { avis: 'up' });
  assert.equal(r.statusCode, 401);
  assert.equal(r.corps.ok, false);
  assert.deepEqual(sansAuth.limites, [], 'le quota ne doit pas etre consomme sans identite');

  const bloque = preparer(t, { rateOk: false });
  r = await envoyer(bloque.handler, { avis: 'up' });
  assert.equal(r.statusCode, 429);
  assert.deepEqual(bloque.limites, ['avis:127.0.0.1']);

  const invalide = preparer(t);
  r = await envoyer(invalide.handler, { avis: 'peut-etre' });
  assert.equal(r.statusCode, 400);
  assert.deepEqual(invalide.stats, {});
  assert.equal(fs.existsSync(invalide.fichier), false);
});

test('avis : un vote valide est archive, compte et sauvegarde', async (t) => {
  const stats = {};
  let sauvegardes = 0;
  const ctx = preparer(t, {
    stats,
    storage: {
      declencherSauvegarde() {
        sauvegardes++;
      }
    }
  });
  const r = await envoyer(ctx.handler, {
    avis: 'up',
    msg: 'bonjour',
    reponse: 'salut',
    mode: '2'
  });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.corps, { ok: true, ignore: false });
  assert.equal(stats.avisHaute, 1);
  assert.equal(sauvegardes, 1);
  const liste = ctx.lire();
  assert.equal(liste.length, 1);
  assert.equal(liste[0].uid, 'u_abc123');
  assert.equal(liste[0].msg, 'bonjour');
  assert.equal(liste[0].reponse, 'salut');
  assert.equal(liste[0].avis, 'up');
  assert.equal(liste[0].mode, '2');
  assert.equal(typeof liste[0].t, 'number');
});

test('avis : un doublon dans la fenetre est ignore sans gonfler les stats', async (t) => {
  const stats = {};
  let sauvegardes = 0;
  const ctx = preparer(t, {
    stats,
    storage: {
      declencherSauvegarde() {
        sauvegardes++;
      }
    }
  });
  const corps = { avis: 'up', msg: 'bonjour', reponse: 'salut' };
  await envoyer(ctx.handler, corps);
  const r = await envoyer(ctx.handler, corps);
  assert.deepEqual(r.corps, { ok: true, ignore: true });
  assert.equal(stats.avisHaute, 1, 'un doublon ignore ne doit pas compter');
  assert.equal(ctx.lire().length, 1);
  assert.equal(sauvegardes, 1, 'pas de sauvegarde sur un doublon ignore');

  const autreGeste = await envoyer(ctx.handler, { ...corps, avis: 'down' });
  assert.deepEqual(autreGeste.corps, { ok: true, ignore: false });
  assert.equal(stats.avisBasse, 1);
  assert.equal(ctx.lire().length, 2);
});

test('avis : signalement a motif ferme et purge des votes anciens', async (t) => {
  const ctx = preparer(t);
  const vieux = Date.now() - 181 * 86400000;
  fs.writeFileSync(
    ctx.fichier,
    JSON.stringify([
      { t: vieux, uid: 'u_ancien', reponse: 'vieille', avis: 'up' },
      { t: Date.now(), uid: 'u_recent', reponse: 'recente', avis: 'up' }
    ]),
    'utf8'
  );
  let r = await envoyer(ctx.handler, {
    avis: 'report',
    msg: 'message',
    reponse: 'reponse',
    motif: 'dangereux'
  });
  assert.equal(r.statusCode, 200);
  let liste = ctx.lire();
  assert.equal(
    liste.some((a) => a.uid === 'u_ancien'),
    false,
    'vote de plus de 180 jours purge'
  );
  assert.equal(
    liste.some((a) => a.uid === 'u_recent'),
    true
  );
  assert.equal(liste[liste.length - 1].motif, 'dangereux');
  assert.equal(ctx.stats.avisSignalements, 1);

  r = await envoyer(ctx.handler, {
    avis: 'report',
    msg: 'message',
    reponse: 'reponse 2',
    motif: 'texte libre refuse'
  });
  liste = ctx.lire();
  assert.equal(liste[liste.length - 1].motif, 'autre', 'un motif hors liste retombe sur autre');
});
