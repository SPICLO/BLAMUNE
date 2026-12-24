// Tests unitaires : plans d'abonnement (lib/plans.js) et emails (lib/email.js).
const test = require('node:test');
const assert = require('node:assert');
const plans = require('../lib/plans');
const { creerServiceEmail, adresseValide } = require('../lib/email');

test('plans : normalisation et expiration', () => {
  assert.strictEqual(plans.normaliserPlan('PRO'), 'pro');
  assert.strictEqual(plans.normaliserPlan('free'), 'free');
  assert.strictEqual(plans.normaliserPlan('gold'), null);
  assert.strictEqual(plans.normaliserExpiration(''), null);
  assert.strictEqual(plans.normaliserExpiration(null), null);
  assert.strictEqual(plans.normaliserExpiration('pas-une-date'), undefined);
  assert.strictEqual(plans.normaliserExpiration('2027-01-01'), '2027-01-01T00:00:00.000Z');
});

test('plans : un pro expire retombe sur free, un pro sans date reste pro', () => {
  const maintenant = Date.parse('2026-12-23T12:00:00Z');
  assert.strictEqual(plans.planEffectif({ plan: 'pro' }, maintenant), 'pro');
  assert.strictEqual(
    plans.planEffectif({ plan: 'pro', planExpire: '2026-12-24T00:00:00Z' }, maintenant),
    'pro'
  );
  assert.strictEqual(
    plans.planEffectif({ plan: 'pro', planExpire: '2026-12-22T00:00:00Z' }, maintenant),
    'free'
  );
  assert.strictEqual(plans.planEffectif({}, maintenant), 'free');
  assert.strictEqual(plans.planEffectif(null, maintenant), 'free');
});

test('plans : plafonds journaliers surcharges par env', (t) => {
  const ancienFree = process.env.FREE_CAP_JOUR;
  const ancienPro = process.env.PRO_CAP_JOUR;
  t.after(() => {
    if (ancienFree === undefined) delete process.env.FREE_CAP_JOUR;
    else process.env.FREE_CAP_JOUR = ancienFree;
    if (ancienPro === undefined) delete process.env.PRO_CAP_JOUR;
    else process.env.PRO_CAP_JOUR = ancienPro;
  });
  process.env.FREE_CAP_JOUR = '7';
  process.env.PRO_CAP_JOUR = '42';
  assert.strictEqual(plans.plafondJournalier('free'), 7);
  assert.strictEqual(plans.plafondJournalier('pro'), 42);
  delete process.env.FREE_CAP_JOUR;
  delete process.env.PRO_CAP_JOUR;
  assert.strictEqual(plans.plafondJournalier('free'), plans.DEFAUT_FREE_CAP_JOUR);
  const infos = plans.infosPlan({ plan: 'pro', planExpire: '2000-01-01T00:00:00Z' });
  assert.strictEqual(infos.plan, 'free');
  assert.strictEqual(infos.planDeclare, 'pro');
});

test('plans : plafonds de tokens journaliers (ratio 10x, surcharge env)', (t) => {
  const ancienFree = process.env.FREE_TOKENS_JOUR;
  const ancienPro = process.env.PRO_TOKENS_JOUR;
  t.after(() => {
    if (ancienFree === undefined) delete process.env.FREE_TOKENS_JOUR;
    else process.env.FREE_TOKENS_JOUR = ancienFree;
    if (ancienPro === undefined) delete process.env.PRO_TOKENS_JOUR;
    else process.env.PRO_TOKENS_JOUR = ancienPro;
  });
  delete process.env.FREE_TOKENS_JOUR;
  delete process.env.PRO_TOKENS_JOUR;
  assert.strictEqual(plans.plafondTokensJournalier('free'), plans.DEFAUT_FREE_TOKENS_JOUR);
  assert.strictEqual(plans.plafondTokensJournalier('pro'), plans.DEFAUT_PRO_TOKENS_JOUR);
  assert.strictEqual(
    plans.DEFAUT_PRO_TOKENS_JOUR,
    plans.DEFAUT_FREE_TOKENS_JOUR * 10,
    'le plan Plus offre 10x plus de tokens'
  );
  assert.strictEqual(plans.plafondTokensJournalier('inconnu'), plans.DEFAUT_FREE_TOKENS_JOUR);
  assert.strictEqual(
    plans.infosPlan({ plan: 'free' }).capTokensJour,
    plans.DEFAUT_FREE_TOKENS_JOUR
  );
  process.env.FREE_TOKENS_JOUR = '12';
  process.env.PRO_TOKENS_JOUR = '120';
  assert.strictEqual(plans.plafondTokensJournalier('free'), 12);
  assert.strictEqual(plans.plafondTokensJournalier('pro'), 120);
  assert.strictEqual(plans.infosPlan({ plan: 'pro' }).capTokensJour, 120);
  // Un pro expire retombe sur le plafond gratuit.
  assert.strictEqual(
    plans.infosPlan({ plan: 'pro', planExpire: '2000-01-01T00:00:00Z' }).capTokensJour,
    12
  );
});

test('email : adresse valide et service inactif sans cle', async () => {
  assert.strictEqual(adresseValide('a@b.fr'), true);
  assert.strictEqual(adresseValide('pas-un-email'), false);
  assert.strictEqual(adresseValide('a@b'), false);
  const journal = [];
  const svc = creerServiceEmail({
    env: { EMAIL_API_KEY: '', EMAIL_PROVIDER: 'brevo' },
    logger: (s, m) => journal.push(s + ':' + m)
  });
  assert.strictEqual(svc.config().actif, false);
  const r = await svc.envoyer({ destinataire: 'a@b.fr', sujet: 'Test', texte: 'Salut' });
  assert.strictEqual(r.nonConfigure, true);
  assert.ok(journal.some((l) => l.includes('inactif')));
});

test('email : requete Brevo et Resend correctement formatees', async (t) => {
  const appels = [];
  const fauxFetch = async (url, opts) => {
    appels.push({ url, opts, corps: JSON.parse(opts.body) });
    return { ok: true, status: 200, text: async () => '' };
  };
  const brevo = creerServiceEmail({
    env: {
      EMAIL_API_KEY: 'cle-test',
      EMAIL_PROVIDER: 'brevo',
      EMAIL_FROM: 'contact@blamune.fr',
      PUBLIC_URL: 'https://blamune.example/'
    },
    fetchImpl: fauxFetch
  });
  assert.strictEqual(brevo.basePublique(), 'https://blamune.example');
  const r1 = await brevo.envoyer({
    destinataire: 'user@example.com',
    sujet: 'Reset\ninjection',
    texte: 'Bonjour'
  });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(appels[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.strictEqual(appels[0].opts.headers['api-key'], 'cle-test');
  assert.strictEqual(appels[0].corps.to[0].email, 'user@example.com');
  assert.ok(appels[0].corps.subject.indexOf('\n') < 0, 'retour ligne retire du sujet');

  const resend = creerServiceEmail({
    env: {
      EMAIL_API_KEY: 'cle-test',
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: 'contact@blamune.fr'
    },
    fetchImpl: fauxFetch
  });
  const r2 = await resend.envoyer({ destinataire: 'user@example.com', sujet: 'Test', texte: 'Hi' });
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(appels[1].url, 'https://api.resend.com/emails');
  assert.strictEqual(appels[1].opts.headers.Authorization, 'Bearer cle-test');
});

test('email : echec HTTP et erreur reseau ne levent pas', async () => {
  const journal = [];
  const svcHttp = creerServiceEmail({
    env: { EMAIL_API_KEY: 'x', EMAIL_PROVIDER: 'brevo', EMAIL_FROM: 'a@b.fr' },
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'boom' }),
    logger: (s, m) => journal.push(s + ':' + m)
  });
  const r1 = await svcHttp.envoyer({ destinataire: 'u@example.com', sujet: 'S', texte: 'T' });
  assert.strictEqual(r1.ok, false);
  const svcReseau = creerServiceEmail({
    env: { EMAIL_API_KEY: 'x', EMAIL_PROVIDER: 'brevo', EMAIL_FROM: 'a@b.fr' },
    fetchImpl: async () => {
      throw new Error('offline');
    },
    logger: (s, m) => journal.push(s + ':' + m)
  });
  const r2 = await svcReseau.envoyer({ destinataire: 'u@example.com', sujet: 'S', texte: 'T' });
  assert.strictEqual(r2.ok, false);
  assert.ok(journal.some((l) => l.includes('HTTP 500')));
  assert.ok(journal.some((l) => l.includes('offline')));
});
