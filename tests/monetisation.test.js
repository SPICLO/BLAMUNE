// Tests unitaires : monétisation (plans BLAMUNE Plus, dons, webhook Stripe,
// priorité de file, plafond d'historique par plan).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const plans = require('../lib/plans');
const { creerHistorique } = require('../lib/historique');
const concurrence = require('../lib/concurrence');
const {
  creerRoutesPaiement,
  verifierSignatureStripe,
  appliquerEvenementStripe,
  lireReference,
  urlPublique
} = require('../lib/routes/paiement');
const { creerRouteSend } = require('../lib/routes/send');
const { creerCompteurTokens } = require('../lib/compteur_tokens');

const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

test('plans : nom public, plafonds d historique et surcharge env', (t) => {
  assert.strictEqual(plans.NOM_PUBLIC, 'BLAMUNE Plus');
  assert.strictEqual(plans.plafondHistorique('free'), plans.DEFAUT_FREE_HISTORIQUE_MAX);
  assert.strictEqual(plans.plafondHistorique('pro'), plans.DEFAUT_PRO_HISTORIQUE_MAX);
  const ancienFree = process.env.FREE_HISTORIQUE_MAX;
  const ancienPro = process.env.PRO_HISTORIQUE_MAX;
  t.after(() => {
    if (ancienFree === undefined) delete process.env.FREE_HISTORIQUE_MAX;
    else process.env.FREE_HISTORIQUE_MAX = ancienFree;
    if (ancienPro === undefined) delete process.env.PRO_HISTORIQUE_MAX;
    else process.env.PRO_HISTORIQUE_MAX = ancienPro;
  });
  process.env.FREE_HISTORIQUE_MAX = '12';
  process.env.PRO_HISTORIQUE_MAX = '99';
  assert.strictEqual(plans.plafondHistorique('free'), 12);
  assert.strictEqual(plans.plafondHistorique('pro'), 99);
});

test('historique : plafond par compte via plafondPour', () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-hist-'));
  try {
    fs.mkdirSync(path.join(dossier, 'plus'));
    fs.mkdirSync(path.join(dossier, 'gratuit'));
    const h = creerHistorique({
      dossierUser: (uid) => path.join(dossier, uid),
      storage: { estConfigure: () => false, setHistorique() {} },
      plafondPour: (uid) => (uid === 'plus' ? 5 : 2)
    });
    h.sauvegarderHistorique('plus', '2', [1, 2, 3, 4, 5, 6, 7]);
    assert.deepStrictEqual(h.chargerHistorique('plus', '2'), [3, 4, 5, 6, 7]);
    h.sauvegarderHistorique('gratuit', '2', [1, 2, 3]);
    assert.deepStrictEqual(h.chargerHistorique('gratuit', '2'), [2, 3]);
  } finally {
    fs.rmSync(dossier, { recursive: true, force: true });
  }
});

test('concurrence : BLAMUNE Plus passe avant les gratuits, FIFO par groupe', async () => {
  concurrence.reinitialiser();
  concurrence.configurer({ max: 1, attenteMs: 5000, maxFile: 10 });
  const p1 = await concurrence.demanderPlace();
  let servi = [];
  const g1 = concurrence.demanderPlace().then((p) => (servi.push('g1'), p));
  const g2 = concurrence.demanderPlace().then((p) => (servi.push('g2'), p));
  const p2 = concurrence.demanderPlace(Date.now(), true).then((p) => (servi.push('p2'), p));
  const p3 = concurrence.demanderPlace(Date.now(), true).then((p) => (servi.push('p3'), p));
  await attendre(20);
  assert.deepStrictEqual(servi, [], 'rien ne passe tant que la place est occupee');
  p1.liberrer();
  const a = await p2;
  assert.deepStrictEqual(servi, ['p2'], 'le premier Plus passe avant les gratuits');
  a.liberrer();
  const b = await p3;
  assert.deepStrictEqual(servi, ['p2', 'p3'], 'les Plus gardent leur ordre d arrivee');
  b.liberrer();
  const c = await g1;
  assert.deepStrictEqual(servi, ['p2', 'p3', 'g1'], 'les gratuits gardent leur ordre');
  c.liberrer();
  const d = await g2;
  assert.deepStrictEqual(servi, ['p2', 'p3', 'g1', 'g2']);
  d.liberrer();
  concurrence.reinitialiser();
});

test('concurrence : filePleine laisse une marge au prioritaire', async () => {
  concurrence.reinitialiser();
  concurrence.configurer({ max: 1, attenteMs: 5000, maxFile: 2 });
  const p1 = await concurrence.demanderPlace();
  const g1 = concurrence.demanderPlace();
  const g2 = concurrence.demanderPlace();
  await attendre(20);
  assert.strictEqual(concurrence.filePleine(false), true, 'gratuit refuse a 2 en file');
  assert.strictEqual(concurrence.filePleine(true), false, 'Plus accepte jusqu a 4 en file');
  const p2 = concurrence.demanderPlace(Date.now(), true);
  const p3 = concurrence.demanderPlace(Date.now(), true);
  await attendre(20);
  assert.strictEqual(concurrence.etat().file, 4);
  assert.strictEqual(concurrence.filePleine(true), true, 'Plus refuse a 4 en file');
  // Purge : on libere ce qui a ete servi dans l ordre (p2, p3, g1, g2).
  p1.liberrer();
  for (let i = 0; i < 4; i++) {
    const place = await [p2, p3, g1, g2][i];
    place.liberrer();
  }
  concurrence.reinitialiser();
});

test('paiement : lecture des references et validation des URL', () => {
  assert.deepStrictEqual(lireReference('u1-mo'), { uid: 'u1', jours: 31 });
  assert.deepStrictEqual(lireReference('u-123-an'), { uid: 'u-123', jours: 366 });
  assert.deepStrictEqual(lireReference('u1'), { uid: 'u1', jours: 31 });
  assert.strictEqual(lireReference(''), null);
  assert.strictEqual(lireReference(null), null);
  assert.strictEqual(urlPublique(' https://buy.stripe.com/abc '), 'https://buy.stripe.com/abc');
  assert.strictEqual(urlPublique('http://exemple.fr'), 'http://exemple.fr');
  assert.strictEqual(urlPublique('javascript:alert(1)'), '');
  assert.strictEqual(urlPublique('ftp://exemple.fr'), '');
  assert.strictEqual(urlPublique(''), '');
});

test('stripe : signature HMAC valide, expiree, falsifiee ou multiple', () => {
  const secret = 'whsec_essai';
  const corps = Buffer.from('{"type":"checkout.session.completed"}', 'utf8');
  const t = 1798000000;
  const signer = (ts, brut, sec = secret) =>
    crypto
      .createHmac('sha256', sec)
      .update(`${ts}.${brut.toString('utf8')}`)
      .digest('hex');
  const maintenant = t * 1000;
  assert.strictEqual(
    verifierSignatureStripe(corps, `t=${t},v1=${signer(t, corps)}`, secret, maintenant),
    true
  );
  assert.strictEqual(
    verifierSignatureStripe(corps, `t=${t},v1=deadbeef,v1=${signer(t, corps)}`, secret, maintenant),
    true,
    'une v1 valide parmi plusieurs suffit'
  );
  assert.strictEqual(
    verifierSignatureStripe(corps, `t=${t},v1=${signer(t, corps)}`, secret, maintenant + 301000),
    false,
    'horodatage au-dela de la tolerance'
  );
  assert.strictEqual(
    verifierSignatureStripe(corps, `t=${t},v1=${signer(t, Buffer.from('{}'))}`, secret, maintenant),
    false,
    'corps modifie'
  );
  assert.strictEqual(
    verifierSignatureStripe(corps, `t=${t},v1=${signer(t, corps, 'autre')}`, secret, maintenant),
    false
  );
  assert.strictEqual(verifierSignatureStripe(corps, '', secret, maintenant), false);
  assert.strictEqual(
    verifierSignatureStripe(corps, `t=${t},v1=${signer(t, corps)}`, '', maintenant),
    false
  );
  assert.strictEqual(verifierSignatureStripe(corps, 'v1=abc', secret, maintenant), false);
});

test('stripe : checkout mensuel, annuel, metadata et compte inconnu', () => {
  const maintenant = Date.parse('2026-12-23T12:00:00Z');
  const sec = Math.floor(maintenant / 1000);
  const comptes = {
    u1: { uid: 'u1', plan: 'free' },
    u2: { uid: 'u2', plan: 'free' },
    u3: { uid: 'u3', plan: 'free' }
  };
  const r1 = appliquerEvenementStripe(
    {
      id: 'evt_1',
      type: 'checkout.session.completed',
      created: sec,
      data: {
        object: {
          client_reference_id: 'u1-mo',
          created: sec,
          customer: 'cus_1',
          subscription: 'sub_1',
          payment_status: 'paid'
        }
      }
    },
    comptes,
    maintenant
  );
  assert.deepStrictEqual(r1, { action: 'active', uid: 'u1' });
  assert.strictEqual(comptes.u1.plan, 'pro');
  assert.strictEqual(comptes.u1.planExpire, new Date((sec + 31 * 86400) * 1000).toISOString());
  assert.strictEqual(comptes.u1.stripeClientId, 'cus_1');
  assert.strictEqual(comptes.u1.stripeSubscriptionId, 'sub_1');
  assert.strictEqual(comptes.u1.stripeDernierEvent, sec);
  assert.strictEqual(comptes.u2.plan, 'free');

  const r2 = appliquerEvenementStripe(
    {
      id: 'evt_2',
      type: 'checkout.session.completed',
      created: sec,
      data: {
        object: { client_reference_id: 'u2-an', created: sec, payment_status: 'paid' }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r2.action, 'active');
  assert.strictEqual(comptes.u2.planExpire, new Date((sec + 366 * 86400) * 1000).toISOString());

  const r3 = appliquerEvenementStripe(
    {
      id: 'evt_3',
      type: 'checkout.session.completed',
      created: sec,
      data: {
        object: {
          metadata: { uid: 'u3', duree: 'an' },
          created: sec,
          payment_status: 'no_payment_required'
        }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r3.action, 'active');
  assert.strictEqual(comptes.u3.planExpire, new Date((sec + 366 * 86400) * 1000).toISOString());

  const r4 = appliquerEvenementStripe(
    {
      id: 'evt_4',
      type: 'checkout.session.completed',
      created: sec,
      data: {
        object: { client_reference_id: 'inconnu-mo', created: sec, payment_status: 'paid' }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r4.action, 'ignore');
  assert.strictEqual(
    appliquerEvenementStripe({ type: 'autre.chose' }, comptes, maintenant).action,
    'ignore'
  );
  assert.strictEqual(appliquerEvenementStripe(null, comptes, maintenant).action, 'ignore');
});

test('stripe : paiement non encaisse ignore, encaissement asynchrone active', () => {
  const maintenant = Date.parse('2026-12-23T12:00:00Z');
  const sec = Math.floor(maintenant / 1000);
  const comptes = {
    u1: { uid: 'u1', plan: 'free' },
    u2: { uid: 'u2', plan: 'free' },
    u3: { uid: 'u3', plan: 'free' }
  };

  const nonPaye = appliquerEvenementStripe(
    {
      type: 'checkout.session.completed',
      created: sec,
      data: {
        object: {
          client_reference_id: 'u1-mo',
          created: sec,
          payment_status: 'unpaid'
        }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(nonPaye.action, 'ignore', 'session non payee ne doit rien activer');
  assert.strictEqual(comptes.u1.plan, 'free');
  assert.strictEqual(comptes.u1.planExpire, undefined);

  const statutAbsent = appliquerEvenementStripe(
    {
      type: 'checkout.session.completed',
      created: sec,
      data: { object: { client_reference_id: 'u2-mo', created: sec } }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(statutAbsent.action, 'ignore', 'statut de paiement absent = refuse');
  assert.strictEqual(comptes.u2.plan, 'free');

  const echec = appliquerEvenementStripe(
    {
      type: 'checkout.session.async_payment_failed',
      created: sec,
      data: { object: { client_reference_id: 'u1-mo', created: sec } }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(echec.action, 'ignore');
  assert.strictEqual(comptes.u1.plan, 'free');

  const succes = appliquerEvenementStripe(
    {
      type: 'checkout.session.async_payment_succeeded',
      created: sec,
      data: {
        object: {
          client_reference_id: 'u3-an',
          created: sec,
          customer: 'cus_3',
          subscription: 'sub_3'
        }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(succes.action, 'active');
  assert.strictEqual(comptes.u3.plan, 'pro');
  assert.strictEqual(comptes.u3.planExpire, new Date((sec + 366 * 86400) * 1000).toISOString());
  assert.strictEqual(comptes.u3.stripeSubscriptionId, 'sub_3');
});

test('stripe : rejeu et evenement ancien ignores', () => {
  const maintenant = Date.parse('2026-12-23T12:00:00Z');
  const sec = Math.floor(maintenant / 1000);
  const fin = new Date((sec + 31 * 86400) * 1000).toISOString();
  const comptes = {
    u1: {
      uid: 'u1',
      plan: 'pro',
      planExpire: fin,
      stripeDernierEvent: sec,
      stripeSubscriptionId: 'sub_1'
    }
  };
  const avant = appliquerEvenementStripe(
    {
      type: 'checkout.session.completed',
      created: sec - 1,
      data: {
        object: { client_reference_id: 'u1-mo', created: sec + 9999, payment_status: 'paid' }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(avant.action, 'ignore-ancien');
  assert.strictEqual(comptes.u1.planExpire, fin, 'un ancien evenement ne prolonge pas');

  const ancien = appliquerEvenementStripe(
    {
      type: 'customer.subscription.updated',
      created: sec - 10,
      data: {
        object: { id: 'sub_1', status: 'active', current_period_end: sec + 9999 }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(ancien.action, 'ignore-ancien');
  assert.strictEqual(comptes.u1.planExpire, fin);

  const rejeu = appliquerEvenementStripe(
    {
      type: 'customer.subscription.deleted',
      created: sec,
      data: { object: { id: 'sub_1', status: 'canceled', current_period_end: sec - 50 } }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(rejeu.action, 'resilie');
  assert.strictEqual(comptes.u1.planExpire, new Date(maintenant).toISOString());
});

test('stripe : abonnement updated/deleted, periodes directes ou items, statuts', () => {
  const maintenant = Date.parse('2026-12-23T12:00:00Z');
  const sec = Math.floor(maintenant / 1000);
  const dans10j = sec + 10 * 86400;
  const passe = sec - 100;
  const comptes = {
    a: {
      uid: 'a',
      plan: 'pro',
      planExpire: new Date(passe * 1000).toISOString(),
      stripeSubscriptionId: 'sub_a',
      stripeClientId: 'cus_a',
      stripeDernierEvent: sec - 1000
    },
    b: {
      uid: 'b',
      plan: 'free',
      stripeClientId: 'cus_b',
      stripeDernierEvent: sec - 1000
    },
    c: { uid: 'c', plan: 'free' }
  };
  let r = appliquerEvenementStripe(
    {
      type: 'customer.subscription.updated',
      created: sec - 900,
      data: {
        object: { id: 'sub_a', customer: 'cus_a', status: 'active', current_period_end: dans10j }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r.action, 'mise-a-jour');
  assert.strictEqual(comptes.a.plan, 'pro');
  assert.strictEqual(comptes.a.planExpire, new Date(dans10j * 1000).toISOString());

  r = appliquerEvenementStripe(
    {
      type: 'customer.subscription.deleted',
      created: sec - 800,
      data: {
        object: { id: 'sub_a', status: 'canceled', current_period_end: dans10j }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r.action, 'resilie');
  assert.strictEqual(comptes.a.planExpire, new Date(dans10j * 1000).toISOString());
  assert.strictEqual(
    plans.planEffectif(comptes.a, maintenant),
    'pro',
    'acces garde jusqu a la fin payee'
  );
  assert.strictEqual(plans.planEffectif(comptes.a, dans10j * 1000 + 1), 'free');

  const dans5j = sec + 5 * 86400;
  r = appliquerEvenementStripe(
    {
      type: 'customer.subscription.updated',
      created: sec - 700,
      data: {
        object: {
          id: 'sub_a',
          status: 'past_due',
          items: { data: [{ current_period_end: dans5j }] }
        }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r.action, 'mise-a-jour');
  assert.strictEqual(comptes.a.planExpire, new Date(dans5j * 1000).toISOString(), 'items.data[0]');

  r = appliquerEvenementStripe(
    {
      type: 'customer.subscription.updated',
      created: sec - 600,
      data: {
        object: {
          id: 'sub_b',
          customer: 'cus_b',
          status: 'unpaid',
          current_period_end: dans10j
        }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r.action, 'mise-a-jour');
  assert.strictEqual(comptes.b.planExpire, new Date(dans10j * 1000).toISOString());

  r = appliquerEvenementStripe(
    {
      type: 'customer.subscription.updated',
      created: sec - 500,
      data: {
        object: {
          id: 'sub_c',
          metadata: { uid: 'c' },
          status: 'active',
          current_period_end: dans10j
        }
      }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r.action, 'mise-a-jour');
  assert.strictEqual(comptes.c.plan, 'pro', 'retrouve par metadata.uid');

  r = appliquerEvenementStripe(
    {
      type: 'customer.subscription.updated',
      created: sec - 400,
      data: { object: { id: 'sub_c', status: 'incomplete_expired', current_period_end: passe } }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r.action, 'mise-a-jour');
  assert.strictEqual(comptes.c.planExpire, new Date(maintenant).toISOString());

  const avant = comptes.c.planExpire;
  r = appliquerEvenementStripe(
    {
      type: 'customer.subscription.updated',
      created: sec - 300,
      data: { object: { id: 'sub_c', status: 'inconnu' } }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r.action, 'ignore');
  assert.strictEqual(comptes.c.planExpire, avant);

  r = appliquerEvenementStripe(
    {
      type: 'customer.subscription.deleted',
      created: sec - 200,
      data: { object: { id: 'sub_absent', status: 'canceled' } }
    },
    comptes,
    maintenant
  );
  assert.strictEqual(r.action, 'ignore');
});

function demarrer(app) {
  return new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

function requete(port, methode, chemin, entetes, corps) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: chemin, method: methode, headers: entetes || {} },
      (res) => {
        const morceaux = [];
        res.on('data', (c) => morceaux.push(c));
        res.on('end', () =>
          resolve({
            code: res.statusCode,
            entetes: res.headers,
            corps: Buffer.concat(morceaux).toString('utf8')
          })
        );
      }
    );
    req.on('error', reject);
    if (corps !== undefined) req.write(corps);
    req.end();
  });
}

test('routes paiement : config publique, soutenir et webhook signe', async () => {
  const comptes = { u1: { uid: 'u1', plan: 'free' } };
  let sauvegardes = 0;
  const journal = [];
  const env = {
    DON_URL: 'https://don.example/soutenir',
    STRIPE_PLUS_MENSUEL_URL: 'https://buy.stripe.com/mensuel',
    STRIPE_PLUS_ANNUEL_URL: 'ftp://url-refusee',
    STRIPE_WEBHOOK_SECRET: 'whsec_routes'
  };
  const app = express();
  creerRoutesPaiement(app, {
    getComptes: () => comptes,
    sauvegarderComptes: () => sauvegardes++,
    loggerErreur: (s, m) => journal.push(s + ':' + m),
    env,
    siteDir: path.join(__dirname, '..', 'site'),
    checkRateLimit: () => true,
    getIp: () => '127.0.0.1'
  });
  const srv = await demarrer(app);
  const port = srv.address().port;
  try {
    const conf = await requete(port, 'GET', '/config-public');
    assert.strictEqual(conf.code, 200);
    assert.deepStrictEqual(JSON.parse(conf.corps), {
      ok: true,
      donUrl: 'https://don.example/soutenir',
      plusMensuelUrl: 'https://buy.stripe.com/mensuel',
      plusAnnuelUrl: ''
    });

    const redir = await requete(port, 'GET', '/soutenir');
    assert.strictEqual(redir.code, 302);
    assert.strictEqual(redir.entetes.location, 'https://don.example/soutenir');

    env.DON_URL = '';
    const page = await requete(port, 'GET', '/soutenir');
    assert.strictEqual(page.code, 200);
    assert.ok(page.entetes['content-type'].includes('text/html'));
    assert.ok(page.corps.includes('Soutenir BLAMUNE'));

    const evt = {
      id: 'evt_route',
      type: 'checkout.session.completed',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          client_reference_id: 'u1-an',
          created: Math.floor(Date.now() / 1000),
          customer: 'cus_route',
          subscription: 'sub_route',
          payment_status: 'paid'
        }
      }
    };
    const corps = JSON.stringify(evt);
    const t = Math.floor(Date.now() / 1000);
    const signer = (sec) => crypto.createHmac('sha256', sec).update(`${t}.${corps}`).digest('hex');

    let rep = await requete(
      port,
      'POST',
      '/stripe/webhook',
      { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=deadbeef` },
      corps
    );
    assert.strictEqual(rep.code, 400);
    assert.strictEqual(sauvegardes, 0);
    assert.strictEqual(comptes.u1.plan, 'free');

    rep = await requete(
      port,
      'POST',
      '/stripe/webhook',
      {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${t},v1=${signer('whsec_routes')}`
      },
      corps
    );
    assert.strictEqual(rep.code, 200);
    assert.strictEqual(JSON.parse(rep.corps).action, 'active');
    assert.strictEqual(sauvegardes, 1);
    assert.strictEqual(comptes.u1.plan, 'pro');
    assert.strictEqual(comptes.u1.stripeSubscriptionId, 'sub_route');

    env.STRIPE_WEBHOOK_SECRET = '';
    rep = await requete(
      port,
      'POST',
      '/stripe/webhook',
      { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=x` },
      corps
    );
    assert.strictEqual(rep.code, 503);
    assert.strictEqual(sauvegardes, 1);

    env.STRIPE_WEBHOOK_SECRET = 'whsec_routes';
    rep = await requete(
      port,
      'POST',
      '/stripe/webhook',
      {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${t},v1=${signer('whsec_routes')}`
      },
      '{}'
    );
    assert.strictEqual(rep.code, 400, 'signature sur un autre corps');
    assert.strictEqual(sauvegardes, 1);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

// ---- /send : plafond de tokens par plan et EGO personnalise Plus ----
function depsSend(extra) {
  const base = {
    getComptes: () => ({}),
    getStats: () => ({ messagesTotal: 0, messagesMode1: 0, messagesMode2: 0, tempsMoyen: 0 }),
    getConfig: () => ({ recherche_web_auto: false, memoire_extraction: false }),
    getEtat: () => ({}),
    getReflexionRefusee: () => false,
    extraireAuth: (req) => ({ uid: req.headers['x-uid'] || '' }),
    extraireChamp: (req, nom) => (req.body && req.body[nom] != null ? req.body[nom] : null),
    getIp: () => '127.0.0.1',
    checkRateLimit: () => true,
    checkUserRateLimit: () => true,
    modeParUser: {},
    connexionsActives: {},
    apiHistoriqueParUser: {},
    egoSystemPrompt: 'MODE EGO — PROMPT',
    contexteHeureEGO: () => '\nHEURE',
    chargerHistorique: () => [],
    avecHistorique: async () => {},
    autoApprentissage: () => false,
    apprentissageActif: () => true,
    indiceMemoire: () => false,
    lireMemoire: () => null,
    lireEtat: () => ({}),
    sauvegarderEtat: () => {},
    lireResume: () => ({ texte: '', couverts: 0 }),
    majResume: async () => {},
    extraireAvecModele: async () => {},
    reporterTache: () => {},
    texteContinuite: () => '',
    blocSysteme: () => '',
    intentionDeMessage: () => '',
    appelerGemini: async () => 'Reponse test',
    cacheReponses: { cle: () => null, repondre: () => null, retenir: () => {} },
    nettoyerReponse: (t) => t,
    reponseSecours: async () => 'secours',
    contexteSavoir: async () => '',
    dernierModeleOkConnu: () => 'modele-test',
    getPoolModeleOk: () => 'modele-test',
    loggerErreur: () => {}
  };
  return Object.assign(base, extra);
}

function posterSend(port, headers, champs) {
  const corps = Object.keys(champs)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(champs[k]))
    .join('&');
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/send',
        method: 'POST',
        headers: Object.assign(
          {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(corps),
            Connection: 'close'
          },
          headers || {}
        )
      },
      (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(d);
          } catch (e) {}
          resolve({ status: res.statusCode, json, texte: d });
        });
      }
    );
    req.on('error', reject);
    req.end(corps);
  });
}

async function serveurSend(extra) {
  const app = express();
  creerRouteSend(app, depsSend(extra));
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = srv.address().port;
  return {
    envoyer: (headers, champs) => posterSend(port, headers, champs),
    fermer: () =>
      new Promise((resolve) => {
        if (srv.closeAllConnections) srv.closeAllConnections();
        srv.close(() => resolve());
      })
  };
}

test('/send : plafond de tokens du jour par plan (free, pro expire, invite)', async (t) => {
  const sauve = {};
  for (const k of ['FREE_TOKENS_JOUR', 'PRO_TOKENS_JOUR']) {
    sauve[k] = process.env[k];
    delete process.env[k];
  }
  t.after(() => {
    for (const k of Object.keys(sauve)) {
      if (sauve[k] === undefined) delete process.env[k];
      else process.env[k] = sauve[k];
    }
  });
  process.env.FREE_TOKENS_JOUR = '1000';
  process.env.PRO_TOKENS_JOUR = '10000';

  const compteur = creerCompteurTokens();
  const futur = new Date(Date.now() + 86400000).toISOString();
  const expire = new Date(Date.now() - 86400000).toISOString();
  const comptes = {
    u_free: { uid: 'u_free', plan: 'free' },
    u_pro: { uid: 'u_pro', plan: 'pro', planExpire: futur },
    u_exp: { uid: 'u_exp', plan: 'pro', planExpire: expire }
  };
  let usages = 0;
  const srv = await serveurSend({
    getComptes: () => comptes,
    compteurTokens: compteur,
    appelerGemini: async (msgHisto, histo, surDelta, imageParts, surUsage) => {
      usages++;
      if (surUsage) surUsage({ entree: 1, sortie: 0 });
      return 'Reponse test';
    }
  });
  t.after(() => srv.fermer());

  compteur.noter('u_free', { entree: 600, sortie: 399 }); // 999 : sous le plafond
  compteur.noter('u_exp', { entree: 1000, sortie: 0 }); // pro expire -> plafond free
  compteur.noter('u_pro', { entree: 1000, sortie: 0 }); // sous le plafond Plus
  compteur.noter('inv_000', { entree: 1000, sortie: 0 }); // invite -> plafond free

  const rExp = await srv.envoyer({ 'X-UID': 'u_exp' }, { msg: 'bonjour', mode: '1' });
  assert.strictEqual(rExp.status, 429, 'pro expire refuse au plafond gratuit');
  assert.strictEqual(rExp.json.plan, 'free');
  assert.strictEqual(rExp.json.limiteTokensJour, 1000);
  assert.strictEqual(rExp.json.tokensJour, 1000);

  const rInv = await srv.envoyer({ 'X-UID': 'inv_000' }, { msg: 'bonjour', mode: '1' });
  assert.strictEqual(rInv.status, 429, 'invite refuse au plafond gratuit');
  assert.strictEqual(rInv.json.plan, 'invite');
  assert.strictEqual(rInv.json.limiteTokensJour, 1000);

  const rFreeOk = await srv.envoyer({ 'X-UID': 'u_free' }, { msg: 'bonjour', mode: '1' });
  assert.strictEqual(rFreeOk.status, 200, 'free sous le plafond passe: ' + rFreeOk.texte);
  assert.strictEqual(usages, 1);
  // Le message a note 1 token : u_free atteint exactement 1000 -> refuse ensuite.
  const rFreeBloque = await srv.envoyer({ 'X-UID': 'u_free' }, { msg: 'encore', mode: '1' });
  assert.strictEqual(rFreeBloque.status, 429, 'free bloque au plafond exact');
  assert.strictEqual(rFreeBloque.json.plan, 'free');
  assert.strictEqual(rFreeBloque.json.limiteTokensJour, 1000);
  assert.strictEqual(rFreeBloque.json.tokensJour, 1000);
  assert.ok(rFreeBloque.json.message.includes('Limite de tokens du jour atteinte'));
  assert.strictEqual(usages, 1, 'aucun appel modele quand le plafond refuse');

  const rPro = await srv.envoyer({ 'X-UID': 'u_pro' }, { msg: 'bonjour', mode: '1' });
  assert.strictEqual(rPro.status, 200, 'pro sous son plafond passe');
  assert.strictEqual(usages, 2);
});

test('/send : mode EGO personnalise reserve a BLAMUNE Plus', async (t) => {
  const compteur = creerCompteurTokens();
  const futur = new Date(Date.now() + 86400000).toISOString();
  const expire = new Date(Date.now() - 86400000).toISOString();
  const comptes = {
    u_free: { uid: 'u_free', plan: 'free' },
    u_pro: { uid: 'u_pro', plan: 'pro', planExpire: futur },
    u_exp: { uid: 'u_exp', plan: 'pro', planExpire: expire }
  };
  const memoires = {
    u_free: { nom: 'Alice', ville: 'Lyon' },
    u_pro: { nom: 'Theo', ville: 'Bordeaux' },
    u_exp: { nom: 'Bob', ville: 'Nice' }
  };
  const prompts = [];
  const srv = await serveurSend({
    getComptes: () => comptes,
    compteurTokens: compteur,
    lireMemoire: (uid) => memoires[uid] || null,
    lireResume: (uid) => ({ texte: 'Souvenir ancien ' + uid, couverts: 2 }),
    appelerGemini: async (msgHisto, histo) => {
      prompts.push(histo[0].content);
      return 'Reponse test';
    }
  });
  t.after(() => srv.fermer());

  const rFree = await srv.envoyer({ 'X-UID': 'u_free' }, { msg: 'salut', mode: '1' });
  assert.strictEqual(rFree.status, 200);
  const pFree = prompts.pop();
  assert.ok(pFree.includes('MODE EGO'), 'prompt EGO de base present');
  assert.ok(!pFree.includes("INFOS SUR L'UTILISATEUR"), 'profil absent du mode EGO gratuit');
  assert.ok(!pFree.includes('Alice') && !pFree.includes('Lyon'), 'ni nom ni ville en gratuit');
  assert.ok(!pFree.includes('Souvenir ancien'), 'resume absent du mode EGO gratuit');

  const rExp = await srv.envoyer({ 'X-UID': 'u_exp' }, { msg: 'salut', mode: '1' });
  assert.strictEqual(rExp.status, 200);
  const pExp = prompts.pop();
  assert.ok(
    !pExp.includes('Bob') && !pExp.includes('Souvenir ancien'),
    'pro expire non personnalise'
  );

  const rPro = await srv.envoyer({ 'X-UID': 'u_pro' }, { msg: 'salut', mode: '1' });
  assert.strictEqual(rPro.status, 200);
  const pPro = prompts.pop();
  assert.ok(pPro.includes('MODE EGO'), 'prompt EGO de base present en Plus');
  assert.ok(pPro.includes("INFOS SUR L'UTILISATEUR"), 'profil injecte en Plus');
  assert.ok(pPro.includes("Il s'appelle Theo."), 'nom injecte');
  assert.ok(pPro.includes('Il habite Bordeaux.'), 'ville injectee');
  assert.ok(pPro.includes('CE QUE VOUS AVIEZ DIT AVANT'), 'resume ancien injecte en Plus');
  assert.ok(pPro.includes('Souvenir ancien u_pro'), 'texte du resume injecte');
  assert.ok(
    pPro.indexOf('MODE EGO') < pPro.indexOf("INFOS SUR L'UTILISATEUR"),
    'le profil enrichit le prompt EGO existant, sans le remplacer'
  );
});
