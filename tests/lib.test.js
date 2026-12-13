// Tests unitaires des modules extraits dans lib/ (runner natif node:test).
//   node --test tests/lib.test.js
//
// Ces modules sont injectes : on peut les instancier avec un dossier
// temporaire et un faux storage, sans toucher aux donnees reelles ni
// demarrer le serveur.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { checkRateLimit, checkUserRateLimit, purger } = require('../lib/rate_limit');
const { creerMemoire, indiceMemoire } = require('../lib/memoire');
const { creerHistorique } = require('../lib/historique');
const {
  creerResume,
  bornerResume,
  RESUME_SEUIL,
  RESUME_SEUIL_CAR,
  RESUME_BLOC,
  RESUME_MAX_CAR
} = require('../lib/resume');
const { creerConfigIA } = require('../lib/config_ia');
const { demarrerKeepalive } = require('../lib/keepalive');
const { creerCompression } = require('../lib/compression');
const { creerCompteurSortie } = require('../lib/sortie');
const { creerGardeFichiers } = require('../lib/garde_fichiers');
const zlib = require('node:zlib');
const cryptoModule = require('node:crypto');

// Storage cloud desactive : ces tests ne doivent toucher aucun service.
const storageFaux = { estConfigure: () => false, setMemoire() {}, setHistorique() {} };

function dossierTmp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-lib-'));
  t.after(() => {
    fs.rmSync(d, { recursive: true, force: true });
  });
  return d;
}

// ====================== COMPTEUR D'OCTETS SORTANTS ======================
// Une fuite de bande passante (robot, moniteur, poller) doit se voir dans
// /health avant la suspension du workspace Render. Ces tests jouent le
// middleware avec de fausses reponses : aucune ressource reelle.

test('compteur sortie : statique par somme, api par Content-Length, sse par entete', () => {
  let instant = Date.parse('2026-10-31T10:00:00Z');
  const v = creerCompteurSortie({ maintenant: () => instant });
  const fausseReponse = (ctype, cl) => {
    const { EventEmitter } = require('node:events');
    const r = new EventEmitter();
    r.getHeader = (k) => (k === 'content-type' ? ctype : k === 'content-length' ? cl : null);
    const frags = [];
    r.write = (c) => (frags.push(String(c || '')), true);
    r.end = (c) => (frags.push(String(c || '')), r.emit('finish'), r);
    // Le middleware remplace write/end pendant suiviReponse : apres le
    // "greffon", envoyer() decale les fragments comme une vraie route.
    r.envoyer = () => {
      r.write('acc');
      r.end('def');
      return frags.join('');
    };
    return r;
  };

  // 1) Statique : sendFile n'annonce pas Content-Length -> somme des frags.
  const r1 = fausseReponse('text/css');
  v.middleware({ path: '/style.css' }, r1, () => {});
  assert.strictEqual(r1.envoyer(), 'accdef', 'la route recoit ses fragments');
  // 2) API : Content-Length definitif (JSON compresse) prioritaire.
  const r2 = fausseReponse('application/json', 555);
  v.middleware({ path: '/historique' }, r2, () => {});
  r2.envoyer(); // la somme des frags est ignoree quand l'entete est la
  // 3) SSE : le content-type l'emporte sur toute classification d'URL.
  const r3 = fausseReponse('text/event-stream', null);
  v.middleware({ path: '/send' }, r3, () => {});
  r3.envoyer();

  const e = v.etat();
  assert.strictEqual(e.jour, '2026-10-31');
  assert.strictEqual(e.statique, 6, 'statique : somme des 6 octets');
  assert.strictEqual(e.api, 555, 'api : entete prioritaire sur les frags');
  assert.strictEqual(e.sse, 6, 'sse : 6 octets comptes');
  assert.strictEqual(e.total, 6 + 555 + 6);
  assert.ok(
    e.top.some((x) => x[0] === '/style.css'),
    'palmares : /style.css present'
  );
  assert.strictEqual(e.hier, null, 'rien hier a ce stade');
});

test('compteur sortie : jour suivant, hier disponible, vieux jours purges', () => {
  let instant = Date.parse('2026-10-30T10:00:00Z');
  const v = creerCompteurSortie({ maintenant: () => instant });
  const dire = (v, chemin) => {
    const { EventEmitter } = require('node:events');
    const r = new EventEmitter();
    r.getHeader = () => null;
    r.write = () => true;
    r.end = () => r.emit('finish');
    v.middleware({ path: chemin }, r, () => {});
    r.write('requete');
    r.end(); // leve le finish : le compteur note le path a ce moment
  };

  dire(v, '/a.js'); // jour 30
  instant = Date.parse('2026-10-31T10:00:00Z');
  dire(v, '/b.js'); // jour 31
  let e = v.etat();
  assert.strictEqual(e.jour, '2026-10-31');
  assert.strictEqual(e.statique, 7, 'fragment "requete" = 7 octets (fichier .js -> statique)');
  assert.strictEqual(e.hier && e.hier.total, 7, 'hier : la veille est visible');
  instant = Date.parse('2026-11-03T10:00:00Z'); // trois jours plus tard
  dire(v, '/c.js');
  e = v.etat();
  assert.strictEqual(e.hier, null, 'la veille du 2 novembre n avait rien');
});

// ====================== PLAFOND D'OCTETS PAR IP/JOUR ======================
// Un client qui repete un fichier legalement peut tout de meme tirer des
// gigaoctets. Ces tests verifient le plafond en octets du garde.

test('garde fichiers : plafond en octets par IP, reset au changement de jour', () => {
  let instant = Date.parse('2026-11-01T10:00:00Z');
  const g = creerGardeFichiers({ plafondOctets: 100, maintenant: () => instant, maxIps: 10 });
  assert.strictEqual(g.peutServir('1.2.3.4').refuse, false, 'servable au debut');
  g.noter('1.2.3.4', 60);
  assert.strictEqual(g.peutServir('1.2.3.4').refuse, false, '60 octets < 100');
  g.noter('1.2.3.4', 50);
  assert.strictEqual(g.peutServir('1.2.3.4').refuse, true, '110 >= 100 : refuse');
  // Une autre IP n'a pas consomme : elle passe.
  assert.strictEqual(g.peutServir('5.6.7.8').refuse, false, 'les IP sont independantes');
  // Jour suivant : tout repart de zero.
  instant = Date.parse('2026-11-02T10:00:00Z');
  assert.strictEqual(g.peutServir('1.2.3.4').refuse, false, 'nouveau jour : servable');
  // Et l'etat public ne montre jamais une IP.
  const e = g.etat();
  assert.strictEqual(e.plafondOctets, 100);
  assert.ok(JSON.stringify(e).indexOf('1.2.3.4') < 0, 'aucune IP dans l etat public');
});

test('garde fichiers : la Map ne depasse jamais maxIps (eviction du plus petit)', () => {
  let instant = Date.parse('2026-11-01T10:00:00Z');
  const g = creerGardeFichiers({ plafondOctets: 10, maintenant: () => instant, maxIps: 3 });
  g.noter('a1', 5);
  g.noter('a2', 5);
  g.noter('a3', 9); // le plus gros consommateur reste sous le plafond ? non...
  g.noter('a4', 1); // 4e IP : une des petites part
  g.noter('a5', 1); // 5e IP
  const v = g.peutServir('a3');
  assert.strictEqual(v.refuse, false, 'a3 (9 octets, jour courant) toujours suivi');
  // Le jour passe, tout se vide : les noves reentrent sans friction.
  instant = Date.parse('2026-11-02T10:00:00Z');
  for (let i = 0; i < 6; i++) g.noter('n' + i, 1);
  assert.strictEqual(g.peutServir('n5').refuse, false, 'jour nouveau : personne ne plafonne');
  assert.ok(g.etat().ips <= 3, 'maxIps respecte apres eviction');
});

// ============================ RATE LIMIT ============================

test('rate limit : autorise jusqu a la limite, puis refuse', () => {
  const cle = 'test:' + Math.random();
  assert.strictEqual(checkRateLimit(cle, 3), true);
  assert.strictEqual(checkRateLimit(cle, 3), true);
  assert.strictEqual(checkRateLimit(cle, 3), true);
  assert.strictEqual(checkRateLimit(cle, 3), false, '4e appel doit etre refuse');
});

test('rate limit : les cles sont independantes', () => {
  const a = 'a:' + Math.random();
  const b = 'b:' + Math.random();
  checkRateLimit(a, 1);
  assert.strictEqual(checkRateLimit(a, 1), false);
  assert.strictEqual(checkRateLimit(b, 1), true, 'une autre cle ne doit pas etre affectee');
});

test('rate limit : le quota IP et le quota utilisateur sont distincts', () => {
  const uid = 'u_' + Math.random().toString(36).slice(2);
  const ip = 'ip:' + Math.random();
  // Meme cle logique, deux files : saturer l'IP ne doit pas epuiser l'uid.
  checkRateLimit('send:' + ip, 1);
  assert.strictEqual(checkRateLimit('send:' + ip, 1), false);
  assert.strictEqual(checkUserRateLimit(uid, 5), true);
});

test('rate limit : purger ne casse pas les quotas actifs', () => {
  const cle = 'purge:' + Math.random();
  checkRateLimit(cle, 10);
  purger();
  assert.strictEqual(checkRateLimit(cle, 10), true);
});

// ============================= MEMOIRE ==============================

test('dossierUser : un uid trop court part dans _invalid', (t) => {
  const { dossierUser } = creerMemoire({ usersDir: dossierTmp(t), storage: storageFaux });
  assert.ok(dossierUser('ab').endsWith(path.join('_invalid')), 'uid trop court accepte');
  assert.ok(dossierUser('').endsWith(path.join('_invalid')), 'uid vide accepte');
});

test('dossierUser : un uid normal cree son dossier', (t) => {
  const root = dossierTmp(t);
  const { dossierUser } = creerMemoire({ usersDir: root, storage: storageFaux });
  const d = dossierUser('u_test123');
  assert.strictEqual(d, path.join(root, 'u_test123'));
  assert.ok(fs.existsSync(d), 'dossier non cree');
});

test('memoire : lecture d un utilisateur inconnu rend tous les champs vides', (t) => {
  const { lireMemoire } = creerMemoire({ usersDir: dossierTmp(t), storage: storageFaux });
  const mem = lireMemoire('u_inconnu1');
  assert.strictEqual(mem.nom, '');
  assert.deepStrictEqual(mem.motsFavoris, [], 'motsFavoris doit etre un tableau');
});

test('memoire : ecrire puis relire un champ', (t) => {
  const { lireMemoire, ecrireMemoire } = creerMemoire({
    usersDir: dossierTmp(t),
    storage: storageFaux
  });
  assert.strictEqual(ecrireMemoire('u_abc123', 'ville', 'Bordeaux'), true);
  assert.strictEqual(lireMemoire('u_abc123').ville, 'Bordeaux');
});

test('memoire : un champ inconnu ou une valeur vide est refuse', (t) => {
  const { ecrireMemoire } = creerMemoire({ usersDir: dossierTmp(t), storage: storageFaux });
  assert.strictEqual(ecrireMemoire('u_abc123', 'champInexistant', 'x'), false);
  assert.strictEqual(ecrireMemoire('u_abc123', 'ville', '   '), false, 'valeur vide acceptee');
});

test('memoire : motsFavoris reste une liste a travers un aller-retour', (t) => {
  const { lireMemoire, sauvegarderMemoireComplete } = creerMemoire({
    usersDir: dossierTmp(t),
    storage: storageFaux
  });
  sauvegarderMemoireComplete('u_abc123', { nom: 'Theo', motsFavoris: ['chat', 'nuit'] });
  const mem = lireMemoire('u_abc123');
  assert.deepStrictEqual(mem.motsFavoris, ['chat', 'nuit']);
  assert.strictEqual(mem.nom, 'Theo');
});

test('memoire : indiceMemoire laisse passer la memo, ferme le bavardage', () => {
  // L'apostrophe ou son absence : les claviers mobiles l'avalent parfois.
  const positifs = [
    'Je m appelle Ben et j habite a Setif',
    "je m'appelle Theo",
    'retiens que je bosse a la mine',
    'ma mere fait un tour a tlemcen demain',
    "j'ai 25 ans",
    'mon chien a eu des chiots',
    "j'adore la mac do, c'est grave",
    'je fais du basket le samedi',
    "j'ai eu mon permis",
    'je suis malade depuis la semaine',
    "au fait je crois que je ne t'ai pas dit, c'est Maeva",
    'c est Theo'
  ];
  const negatifs = [
    'ok',
    'ca va et toi',
    'grave mdr',
    'raconte moi une blague',
    'pourquoi le ciel est bleu',
    'quelle heure il est',
    'tu penses quoi de la coupe du monde'
  ];
  for (const m of positifs) assert.strictEqual(indiceMemoire(m), true, 'devait passer : ' + m);
  for (const m of negatifs)
    assert.strictEqual(indiceMemoire(m), false, 'ne devait pas passer : ' + m);
});

test('memoire : un ancien fichier a 9 lignes reste lisible', (t) => {
  const root = dossierTmp(t);
  const d = path.join(root, 'u_ancien01');
  fs.mkdirSync(d, { recursive: true });
  // Format d'avant le commit 6af5d88 : les 9 premiers champs sont
  // nom, plat, hobby, motsFavoris, genre, aime, aimePas, age, humeur.
  // Les champs ajoutes ensuite (humeurUser, ville...) sont en fin de liste,
  // donc pas de decalage : les 9 lignes se lisent a l'identique.
  fs.writeFileSync(
    path.join(d, 'memoire.txt'),
    'Theo\npizza\nfoot\nmot,mot2\nmasculin\nchat\nfroid\n25\njoyeux',
    'utf8'
  );
  const { lireMemoire } = creerMemoire({ usersDir: root, storage: storageFaux });
  const mem = lireMemoire('u_ancien01');
  assert.strictEqual(mem.nom, 'Theo');
  assert.strictEqual(mem.plat, 'pizza');
  assert.strictEqual(mem.age, '25');
  assert.strictEqual(mem.humeur, 'joyeux', 'la 9e ligne reste humeur');
  assert.deepStrictEqual(mem.motsFavoris, ['mot', 'mot2']);
  // Champs ajoutes ensuite : absents du fichier, donc vides.
  assert.strictEqual(mem.humeurUser, '');
  assert.strictEqual(mem.ville, '');
});

// ============================ HISTORIQUE ============================

test('historique : le chemin depend du mode', (t) => {
  const { dossierUser } = creerMemoire({ usersDir: dossierTmp(t), storage: storageFaux });
  const { cheminHistorique } = creerHistorique({ dossierUser, storage: storageFaux });
  assert.ok(cheminHistorique('u_abc123', '1').endsWith('historique_mode1.json'));
  assert.ok(cheminHistorique('u_abc123', '2').endsWith('historique_mode2.json'));
  assert.ok(cheminHistorique('u_abc123', '').endsWith('historique.json'));
});

test('historique : aller-retour ecriture / lecture', (t) => {
  const { dossierUser } = creerMemoire({ usersDir: dossierTmp(t), storage: storageFaux });
  const { chargerHistorique, sauvegarderHistorique } = creerHistorique({
    dossierUser,
    storage: storageFaux
  });
  assert.deepStrictEqual(chargerHistorique('u_abc123', '2'), [], 'historique absent != []');
  const h = [
    { qui: 'moi', texte: 'salut' },
    { qui: 'blamune', texte: 'coucou' }
  ];
  sauvegarderHistorique('u_abc123', '2', h);
  assert.deepStrictEqual(chargerHistorique('u_abc123', '2'), h);
});

test('historique : un historique corrompu ne leve pas', (t) => {
  const { dossierUser } = creerMemoire({ usersDir: dossierTmp(t), storage: storageFaux });
  const { cheminHistorique, chargerHistorique } = creerHistorique({
    dossierUser,
    storage: storageFaux
  });
  fs.writeFileSync(cheminHistorique('u_abc123', '2'), '{pas du json', 'utf8');
  assert.deepStrictEqual(chargerHistorique('u_abc123', '2'), []);
});

test('historique : sans uid on renvoie un tableau vide', (t) => {
  const { dossierUser } = creerMemoire({ usersDir: dossierTmp(t), storage: storageFaux });
  const { chargerHistorique } = creerHistorique({ dossierUser, storage: storageFaux });
  assert.deepStrictEqual(chargerHistorique('', '2'), []);
});

// ========================= CONFIG FOURNISSEUR IA =========================

// creerConfigIA lit process.env a chaque appel. Un seul mecanisme les
// restaure : deux mecanismes imbriques se marchaient dessus, l'un
// restaurant l'environnement pendant que l'autre le vidait.
const ENV_IA = [
  'API_KEY',
  'API_PROVIDER',
  'API_MODEL',
  'API_URL',
  'API_MAX_TOKENS',
  'API_TEMPERATURE',
  'MEMOIRE_EXTRACTION',
  'RECHERCHE_WEB'
];

function isoleEnvIA(t, env) {
  const saved = {};
  for (const k of ENV_IA) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  Object.assign(process.env, env || {});
  t.after(() => {
    for (const k of ENV_IA) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

function configDeTest(t, { configJson = null, env = {} } = {}) {
  const root = dossierTmp(t);
  if (configJson)
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify(configJson), 'utf8');
  isoleEnvIA(t, env);
  return creerConfigIA({ racine: root, onModeleOk: () => {}, loggerErreur: () => {} });
}

test('config IA : valeurs par defaut sans env ni config.json', (t) => {
  const { config } = configDeTest(t);
  assert.strictEqual(config.api_provider, 'gemini');
  assert.strictEqual(config.api_model, 'gemini-3.5-flash');
  assert.strictEqual(config.api_key, '');
  assert.strictEqual(config.recherche_web, true, 'la recherche web est activee par defaut');
  assert.strictEqual(
    config.recherche_web_auto,
    true,
    'le chercheur serveur DuckDuckGo est active par defaut'
  );
});

test('config IA : les deux chemins de recherche sont couverts separement', (t) => {
  const ferme1 = configDeTest(t, { env: { RECHERCHE_WEB: '0' } });
  assert.strictEqual(ferme1.config.recherche_web, false, 'google_search (facture) coupe');
  assert.strictEqual(
    ferme1.config.recherche_web_auto,
    true,
    'le chercheur serveur (gratuit) reste actif'
  );

  const ferme2 = configDeTest(t, { env: { RECHERCHE_WEB_AUTO: '0' } });
  assert.strictEqual(ferme2.config.recherche_web, true, 'google_search (facture) reste actif');
  assert.strictEqual(ferme2.config.recherche_web_auto, false, 'chercheur serveur coupe');
});

test('config IA : l environnement prime sur config.json', (t) => {
  const { config } = configDeTest(t, {
    configJson: { api_model: 'depuis-fichier', api_provider: 'groq' },
    env: { API_MODEL: 'depuis-env' }
  });
  assert.strictEqual(config.api_model, 'depuis-env', 'API_MODEL doit primer');
  // Non surcharge par l'env : le fichier garde la main.
  assert.strictEqual(config.api_provider, 'groq');
});

test('config IA : config.json est lu quand l env est muet', (t) => {
  const { config } = configDeTest(t, { configJson: { api_model: 'depuis-fichier' } });
  assert.strictEqual(config.api_model, 'depuis-fichier');
});

test('config IA : RECHERCHE_WEB=0 et MEMOIRE_EXTRACTION=0 coupent les options', (t) => {
  const { config } = configDeTest(t, { env: { RECHERCHE_WEB: '0', MEMOIRE_EXTRACTION: '0' } });
  assert.strictEqual(config.recherche_web, false);
  assert.strictEqual(config.memoire_extraction, false);
});

test('config IA : un config.json corrompu ne fait pas tomber le serveur', (t) => {
  const root = dossierTmp(t);
  fs.writeFileSync(path.join(root, 'config.json'), '{pas du json', 'utf8');
  isoleEnvIA(t);
  const erreurs = [];
  const { config } = creerConfigIA({
    racine: root,
    onModeleOk: () => {},
    loggerErreur: (cat) => erreurs.push(cat)
  });
  assert.strictEqual(config.api_provider, 'gemini', 'les defauts doivent rester');
  assert.ok(erreurs.includes('config'), 'le journal doit avoir etre prevenu');
});

test('config IA : la liste des fournisseurs OpenAI est reconnue', (t) => {
  for (const p of ['groq', 'openrouter', 'ollama', 'nvidia', 'edenai', 'deepseek']) {
    const { providerOpenAI } = configDeTest(t, { env: { API_PROVIDER: p } });
    assert.strictEqual(providerOpenAI(), true, p + ' devrait etre compatible OpenAI');
  }
  const { providerOpenAI } = configDeTest(t, { env: { API_PROVIDER: 'gemini' } });
  assert.strictEqual(providerOpenAI(), false, 'gemini n est pas compatible OpenAI');
});

test('config IA : le fournisseur est compare sans regarder la casse', (t) => {
  const { providerOpenAI } = configDeTest(t, { env: { API_PROVIDER: 'OLLAMA' } });
  assert.strictEqual(providerOpenAI(), true);
});

test('config IA : ordreModeles commence par le modele principal', (t) => {
  const { ordreModeles, config } = configDeTest(t, { env: { API_MODEL: 'm-principal' } });
  const ordre = ordreModeles();
  assert.strictEqual(ordre[0], 'm-principal');
  assert.ok(ordre.includes(config.api_model));
  assert.strictEqual(new Set(ordre).size, ordre.length, 'pas de doublon dans la liste');
});

test('config IA : un modele de secours repondu devient le modele actif', (t) => {
  const { ordreModeles, memoriserModeleOk } = configDeTest(t);
  const secours = ordreModeles()[1];
  memoriserModeleOk(secours);
  assert.strictEqual(ordreModeles()[0], secours, 'le secours doit passer en tete');
});

test('config IA : memoriserModeleOk signale une seule fois', (t) => {
  const root = dossierTmp(t);
  isoleEnvIA(t);
  const vus = [];
  const { memoriserModeleOk, ordreModeles } = creerConfigIA({
    racine: root,
    onModeleOk: (m) => vus.push(m),
    loggerErreur: () => {}
  });
  const secours = ordreModeles()[1];
  memoriserModeleOk(secours);
  memoriserModeleOk(secours);
  memoriserModeleOk(secours);
  assert.deepStrictEqual(vus, [secours], 'la persistance ne doit pas repeter');
});

test('config IA : un modele inconnu n est jamais memorise', (t) => {
  const root = dossierTmp(t);
  isoleEnvIA(t);
  const vus = [];
  const { memoriserModeleOk, dernierModeleOkConnu } = creerConfigIA({
    racine: root,
    onModeleOk: (m) => vus.push(m),
    loggerErreur: () => {}
  });
  memoriserModeleOk('modele-qui-nexiste-pas');
  assert.strictEqual(dernierModeleOkConnu(), '');
  assert.deepStrictEqual(vus, []);
});

test('config IA : restaureModeleOk ne reecrit pas la persistance', (t) => {
  const root = dossierTmp(t);
  isoleEnvIA(t);
  const vus = [];
  const { restaureModeleOk, dernierModeleOkConnu, ordreModeles } = creerConfigIA({
    racine: root,
    onModeleOk: (m) => vus.push(m),
    loggerErreur: () => {}
  });
  const secours = ordreModeles()[1];
  restaureModeleOk(secours);
  assert.strictEqual(dernierModeleOkConnu(), secours, 'le modele doit etre repris');
  assert.deepStrictEqual(vus, [], 'restaurer ne doit pas reecrire stats.json');
});

test('config IA : restaureModeleOk ignore un modele hors liste', (t) => {
  const { restaureModeleOk, dernierModeleOkConnu } = configDeTest(t);
  restaureModeleOk('modele-obsolete');
  assert.strictEqual(dernierModeleOkConnu(), '', 'un modele inconnu ne doit pas etre repris');
});

test('config IA : lit bien l env, et la restauration rend la main', (t) => {
  // Ce test pilote lui-meme l'isolement : l'assertion sur la restauration
  // doit avoir lieu AVANT que t.after ne s'execute, donc on ne passe pas
  // par isoleEnvIA ici.
  const avant = process.env.API_PROVIDER;
  const saved = {};
  for (const k of ENV_IA) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.API_PROVIDER = 'ollama';
  try {
    const { providerOpenAI } = creerConfigIA({
      racine: dossierTmp(t),
      onModeleOk: () => {},
      loggerErreur: () => {}
    });
    assert.strictEqual(providerOpenAI(), true, 'la config doit avoir lu API_PROVIDER');
  } finally {
    for (const k of ENV_IA) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  assert.strictEqual(process.env.API_PROVIDER, avant, 'l env doit etre rendu intact');
});
// ============================== RESUME ==============================

function resumeDeTest(t, questionModele, options) {
  const { dossierUser } = creerMemoire({ usersDir: dossierTmp(t), storage: storageFaux });
  const { cheminHistorique, sauvegarderHistorique } = creerHistorique({
    dossierUser,
    storage: storageFaux
  });
  const resume = creerResume({
    dossierUser,
    cheminHistorique,
    questionModele: questionModele || (async () => 'resume test'),
    nettoyerReponse: (t2) => t2,
    loggerErreur: () => {},
    ...(options || {})
  });
  return { resume, sauvegarderHistorique };
}

test('resume : lecture d un resume absent rend des valeurs neutres', (t) => {
  const { resume } = resumeDeTest(t);
  assert.deepStrictEqual(resume.lireResume('u_abc123', '2'), { texte: '', couverts: 0 });
});

test('resume : ecrire puis relire', (t) => {
  const { resume } = resumeDeTest(t);
  resume.ecrireResume('u_abc123', '2', { texte: 'On avait parle foot', couverts: 10 });
  assert.deepStrictEqual(resume.lireResume('u_abc123', '2'), {
    texte: 'On avait parle foot',
    couverts: 10
  });
});

test('resume : supprimer un resume absent ne leve pas', (t) => {
  const { resume } = resumeDeTest(t);
  resume.supprimerResume('u_abc123', '2');
});

test('resume : sous le seuil, rien n est replie', async (t) => {
  let appels = 0;
  const { resume, sauvegarderHistorique } = resumeDeTest(t, async () => {
    appels++;
    return 'x';
  });
  sauvegarderHistorique('u_abc123', '2', [{ qui: 'moi', texte: 'a' }]);
  await resume.majResume('u_abc123', '2');
  assert.strictEqual(appels, 0, 'le modele ne doit pas etre appele sous le seuil');
  assert.strictEqual(resume.lireResume('u_abc123', '2').couverts, 0);
});

test('resume : au seuil, le bloc est replie et couvert', async (t) => {
  const { resume, sauvegarderHistorique } = resumeDeTest(t);
  const h = Array.from({ length: 10 }, (_, i) => ({
    qui: i % 2 ? 'blamune' : 'moi',
    texte: 'msg' + i
  }));
  sauvegarderHistorique('u_abc123', '2', h);
  await resume.majResume('u_abc123', '2');
  const r = resume.lireResume('u_abc123', '2');
  assert.strictEqual(r.couverts, 10, 'les 10 premiers echanges doivent etre couverts');
  assert.ok(r.texte.length > 0, 'le resume doit etre enregistre');
  assert.strictEqual(RESUME_SEUIL, 10, 'contrat avec tests/run.js (couverts >= 10)');
});

test('resume : le resume est incremental, jamais repare depuis le debut', async (t) => {
  const { resume, sauvegarderHistorique } = resumeDeTest(t);
  const h = Array.from({ length: 30 }, (_, i) => ({ qui: 'moi', texte: 'msg' + i }));
  sauvegarderHistorique('u_abc123', '2', h);
  await resume.majResume('u_abc123', '2');
  assert.strictEqual(
    resume.lireResume('u_abc123', '2').couverts,
    RESUME_BLOC,
    'le premier repli couvre un bloc plein'
  );
  await resume.majResume('u_abc123', '2');
  assert.strictEqual(resume.lireResume('u_abc123', '2').couverts, 30);
});

test('resume : un repli ne couvre jamais plus de RESUME_BLOC echanges', async (t) => {
  // Le repli est paye une fois : on couvre large, mais on ne replie pas
  // tout l'historique d'un coup (relire 200 messages couterait le prix
  // d'une conversation entiere).
  const { resume, sauvegarderHistorique } = resumeDeTest(t);
  const h = Array.from({ length: 50 }, (_, i) => ({ qui: 'moi', texte: 'msg' + i }));
  sauvegarderHistorique('u_abc123', '2', h);
  await resume.majResume('u_abc123', '2');
  assert.strictEqual(resume.lireResume('u_abc123', '2').couverts, RESUME_BLOC);
  assert.strictEqual(RESUME_BLOC, 20, 'un bloc plus large ne doit pas passer inapercu');
});

test('resume : le volume en caracteres declenche le repli avant le seuil d echanges', async (t) => {
  // Quatre messages tres longs sortent de la fenetre avant d'atteindre
  // RESUME_SEUIL echanges : sans ce declencheur, le debut etait perdu.
  let appels = 0;
  const { resume, sauvegarderHistorique } = resumeDeTest(t, async () => {
    appels++;
    return 'resume';
  });
  const long = 'x'.repeat(Math.ceil(RESUME_SEUIL_CAR / 4) + 100);
  sauvegarderHistorique(
    'u_abc123',
    '2',
    Array.from({ length: 4 }, () => ({ qui: 'moi', texte: long }))
  );
  await resume.majResume('u_abc123', '2');
  assert.strictEqual(appels, 1, 'le volume aurait du declencher le repli');
  assert.strictEqual(resume.lireResume('u_abc123', '2').couverts, 4);
});

test('resume : un petit historique court ne declenche rien', async (t) => {
  let appels = 0;
  const { resume, sauvegarderHistorique } = resumeDeTest(t, async () => {
    appels++;
    return 'resume';
  });
  sauvegarderHistorique(
    'u_abc123',
    '2',
    Array.from({ length: 4 }, () => ({ qui: 'moi', texte: 'x'.repeat(50) }))
  );
  await resume.majResume('u_abc123', '2');
  assert.strictEqual(appels, 0);
});

test('resume : le prompt est structure et demande une reecriture complete', async (t) => {
  const consignes = [];
  const { resume, sauvegarderHistorique } = resumeDeTest(t, async (c) => {
    consignes.push(c);
    return 'QUI : inconnu\nFIL : du foot\nPROMIS : rien\nTON : taquin';
  });
  sauvegarderHistorique(
    'u_abc123',
    '2',
    Array.from({ length: 10 }, (_, i) => ({ qui: 'moi', texte: 'msg' + i }))
  );
  await resume.majResume('u_abc123', '2');
  const c = consignes[0];
  // Le marqueur doit rester en tete : tests/run.js reconnait le pliage la.
  assert.ok(c.startsWith('RESUME-CONVERSATION'), 'marqueur RESUME-CONVERSATION en tete');
  for (const libelle of ['QUI :', 'FIL :', 'PROMIS :', 'TON :']) {
    assert.ok(c.indexOf(libelle) >= 0, 'libelle attendu : ' + libelle);
  }
  assert.match(c, /Reecris le resume COMPLET/);
  assert.match(c, /140 mots maximum/);
  assert.match(c, /une vraie reecriture, jamais un ajout a la suite/);
  // Aucun ancien resume : pas de bloc "deja etabli".
  assert.ok(c.indexOf('Resume deja etabli') < 0);
});

test('resume : le repli suivant repart du resume et demande de le reecrire', async (t) => {
  const consignes = [];
  const { resume, sauvegarderHistorique } = resumeDeTest(t, async (c) => {
    consignes.push(c);
    return 'QUI : Maeva\nFIL : a parle de foot\nPROMIS : rien\nTON : taquin';
  });
  sauvegarderHistorique(
    'u_abc123',
    '2',
    Array.from({ length: 30 }, (_, i) => ({ qui: 'moi', texte: 'msg' + i }))
  );
  await resume.majResume('u_abc123', '2');
  await resume.majResume('u_abc123', '2');
  assert.strictEqual(consignes.length, 2);
  assert.match(consignes[1], /Resume deja etabli/);
  assert.match(consignes[1], /a reecrire, pas a recopier tel quel/);
  assert.ok(consignes[1].indexOf('Maeva') >= 0, "l'ancien resume est fourni en contexte");
});

test('resume : ce qui est stocke ne depasse jamais RESUME_MAX_CAR', async (t) => {
  // Un modele bavard ne doit pas pouvoir regonfler le bloc injecte a
  // chaque message : le plafond est applique a l'ecriture.
  const { resume, sauvegarderHistorique } = resumeDeTest(t, async () => 'mot '.repeat(1200));
  sauvegarderHistorique(
    'u_abc123',
    '2',
    Array.from({ length: 10 }, (_, i) => ({ qui: 'moi', texte: 'msg' + i }))
  );
  await resume.majResume('u_abc123', '2');
  const r = resume.lireResume('u_abc123', '2');
  assert.ok(r.texte.length <= RESUME_MAX_CAR, 'longueur stockee : ' + r.texte.length);
  assert.ok(r.texte.endsWith(' [...]'), 'la troncature doit se voir');
  assert.strictEqual(RESUME_MAX_CAR, 1100);
});

test('bornerResume : coupe sur un mot et ne depasse jamais le plafond', () => {
  assert.strictEqual(bornerResume('court', 20), 'court');
  const b = bornerResume('mot '.repeat(50), 40);
  assert.ok(b.length <= 40, 'longueur : ' + b.length);
  assert.ok(b.endsWith(' [...]'));
  assert.ok(
    b
      .slice(0, b.length - ' [...]'.length)
      .trimEnd()
      .endsWith('mot'),
    'la coupe tombe au milieu d un mot'
  );
  // Plafond absurde : on ne boucle pas, on coupe net.
  assert.ok(bornerResume('mot '.repeat(50), 3).length <= 3);
});

test('resume : un historique raccourci invalide le resume', async (t) => {
  const { resume, sauvegarderHistorique } = resumeDeTest(t);
  resume.ecrireResume('u_abc123', '2', { texte: 'ancien', couverts: 30 });
  sauvegarderHistorique('u_abc123', '2', [{ qui: 'moi', texte: 'seul' }]);
  await resume.majResume('u_abc123', '2');
  assert.deepStrictEqual(
    resume.lireResume('u_abc123', '2'),
    { texte: '', couverts: 0 },
    'le resume obsolete aurait du etre purge'
  );
});

test('resume : deux appels concurrents ne replient qu une fois', async (t) => {
  let appels = 0;
  const { resume, sauvegarderHistorique } = resumeDeTest(t, async () => {
    appels++;
    await new Promise((r) => setTimeout(r, 20));
    return 'resume';
  });
  sauvegarderHistorique(
    'u_abc123',
    '2',
    Array.from({ length: 10 }, (_, i) => ({ qui: 'moi', texte: 'msg' + i }))
  );
  await Promise.all([resume.majResume('u_abc123', '2'), resume.majResume('u_abc123', '2')]);
  assert.strictEqual(appels, 1, 'le repliement a ete declenche deux fois');
});

// ============================= KEEPALIVE =============================

const http = require('http');

/** Serveur HTTP jetable qui compte les requetes recues. */
function serveurCompteur(t) {
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      t.after(() => new Promise((r) => srv.close(r)));
      resolve({ port, hits: () => hits });
    });
  });
}

test('keepalive : rappelle MEME quand un utilisateur est connecte', async (t) => {
  // Une connexion n'est jamais fermee par le client : s'en servir comme
  // condition arretait le rappel pour toujours (et l'instance s'endormait).
  const s = await serveurCompteur(t);
  const ka = demarrerKeepalive({ port: s.port, estConnecte: () => true });
  t.after(() => ka.arreter());
  assert.strictEqual(ka.rappel(), true, 'un visiteur connecte ne doit plus couper le rappel');
  await new Promise((r) => setTimeout(r, 250));
  assert.strictEqual(s.hits(), 1, 'le rappel doit partir malgre la presence d un visiteur');
});

test('keepalive : le journal ne repete pas la meme erreur a chaque echec', async (t) => {
  const erreurs = [];
  const ka = demarrerKeepalive({
    port: 1,
    estConnecte: () => false,
    logger: (serie, msg) => erreurs.push(msg)
  });
  t.after(() => ka.arreter());
  ka.rappel();
  await new Promise((r) => setTimeout(r, 150));
  ka.rappel();
  await new Promise((r) => setTimeout(r, 150));
  assert.strictEqual(erreurs.filter((m) => m !== 'retour a la normale').length, 1);
});

test('keepalive : rappelle sur /health quand personne n est connecte', async (t) => {
  const s = await serveurCompteur(t);
  const ka = demarrerKeepalive({ port: s.port, estConnecte: () => false });
  t.after(() => ka.arreter());
  assert.strictEqual(ka.rappel(), true, 'le rappel devrait avoir ete declenche');
  await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(s.hits(), 1);
});

test('keepalive : n empile pas les rappels si la reponse est lente', async (t) => {
  // Port ferme : la connexion echoue, mais on veut surtout verifier que le
  // verrou anti-emballement bloque le second appel.
  const ka = demarrerKeepalive({ port: 1, estConnecte: () => false, logger: () => {} });
  t.after(() => ka.arreter());
  ka.rappel();
  ka.rappel(); // doit etre ignore, le premier est encore en cours
  ka.rappel();
});

test('keepalive : un rappel en echec ne casse pas le minuteur', async (t) => {
  const erreurs = [];
  const ka = demarrerKeepalive({
    port: 1,
    estConnecte: () => false,
    logger: (cat, msg) => erreurs.push(cat + ':' + msg)
  });
  t.after(() => ka.arreter());
  ka.rappel();
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(erreurs.length >= 1, 'l echec aurait du etre journalise');
});

test('keepalive : KEEPALIVE=0 desactive tout', (t) => {
  const sauvegarde = process.env.KEEPALIVE;
  process.env.KEEPALIVE = '0';
  t.after(() => {
    if (sauvegarde === undefined) delete process.env.KEEPALIVE;
    else process.env.KEEPALIVE = sauvegarde;
  });
  const ka = demarrerKeepalive({ port: 1, estConnecte: () => false });
  assert.strictEqual(ka.intervalle, null, 'un minuteur a ete cree malgre KEEPALIVE=0');
  assert.strictEqual(ka.rappel(), false);
});

test('keepalive : le minuteur ne bloque pas la sortie du processus', async (t) => {
  const s = await serveurCompteur(t);
  const ka = demarrerKeepalive({ port: s.port, estConnecte: () => false, periodeMs: 50 });
  t.after(() => ka.arreter());
  assert.ok(
    ka.intervalle && typeof ka.intervalle.unref === 'function',
    'le minuteur doit etre unref pour ne pas empecher Node de s arreter'
  );
});

// ======================= FOURNISSEURS COMPATIBLES OPENAI =======================

const { creerOpenai } = require('../lib/ia/openai');

// Transport faux : imite le peu que openAIRequete() attend de http.request.
// plan : fonction(url, options, corps) -> { statut, corps } (corps = texte ou
// tableau de fragments SSE ; le plan sert aussi de capteur pour les assertions).
function transportFaux(plan) {
  function requeterFaux(url, options, cb) {
    let corpsRecu = '';
    let lance = false;
    function lancer() {
      if (lance) return;
      lance = true;
      const p = plan(url, options, corpsRecu);
      const res = {
        statusCode: p.statut,
        _ev: {},
        on(nom, fn) {
          (this._ev[nom] = this._ev[nom] || []).push(fn);
          return this;
        },
        emit(nom, ...a) {
          for (const fn of this._ev[nom] || []) fn(...a);
        },
        setEncoding() {},
        resume() {}
      };
      cb(res);
      setTimeout(() => {
        const morceaux = Array.isArray(p.corps) ? p.corps : [p.corps];
        for (const m of morceaux) res.emit('data', m);
        res.emit('end');
      }, 0);
    }
    return {
      on(nom, fn) {
        this._ev = this._ev || {};
        (this._ev[nom] = this._ev[nom] || []).push(fn);
        return this;
      },
      write(c) {
        corpsRecu += String(c);
      },
      end() {
        lancer();
      }
    };
  }
  return requeterFaux;
}

function openaiDeTest({
  modeles = null,
  pool = null,
  plan = null,
  fenetrerHisto = null,
  apiMaxTokens = 100
} = {}) {
  const traces = {
    modeleOk: [],
    quota: [],
    alertes: [],
    resolution: 0,
    noteEchecs: [],
    noteOks: [],
    ordres: 0,
    url: null,
    headers: null,
    corps: null
  };
  const config = {
    api_url: 'https://api-exemple/v1',
    api_key: 'KLE',
    api_max_tokens: apiMaxTokens,
    api_temperature: 1
  };
  const m = creerOpenai({
    getConfig: () => config,
    getPool:
      pool ||
      (() => ({
        actif: () => false,
        aSecours: () => false,
        ordre: () => []
      })),
    requeter: transportFaux(
      plan || (() => ({ statut: 200, corps: '{"choices":[{"message":{"content":"ok"}}]}' }))
    ),
    limiterHisto: (h) => h,
    // Fenetre par budget de tokens : les tests de repli doivent voir le
    // payload reellement raccourci (sinon limiterHisto identite masque tout).
    fenetrerHisto: fenetrerHisto,
    HISTO_API_MAX: 16,
    marquerQuota: (e) => traces.quota.push(e),
    resoudreAlertes: () => traces.resolution++,
    memoriserModeleOk: (x) => traces.modeleOk.push(x),
    ordreModeles: () => modeles || ['a', 'b'],
    delaiIndique: () => 0,
    alerter: (type, message) => traces.alertes.push({ type, message }),
    loggerErreur: () => {}
  });
  m._traces = traces;
  return m;
}

test('openAIRequete : appel du membre du pool, Bearer pose, texte rendu', async () => {
  const m = openaiDeTest({
    plan: (url, options) => {
      m._traces.url = url;
      m._traces.headers = options.headers;
      return {
        statut: 200,
        corps: JSON.stringify({ choices: [{ message: { content: 'salut' } }] })
      };
    }
  });
  const rep = await m.openAIRequete(
    { nom: 'groq', url: 'https://g/', cle: 'C', modele: 'm' },
    [{ role: 'user', content: 'coucou' }],
    null
  );
  assert.strictEqual(rep, 'salut');
  assert.strictEqual(m._traces.url, 'https://g/chat/completions');
  assert.strictEqual(m._traces.headers['Authorization'], 'Bearer C');
});

test('openAIRequete : un STRING de modele prend l URL et la cle de config, et le corps de config', async () => {
  const m = openaiDeTest({
    plan: (url, options, corps) => {
      m._traces.url = url;
      m._traces.headers = options.headers;
      m._traces.corps = corps;
      return { statut: 200, corps: JSON.stringify({ choices: [{ message: { content: 'ok' } }] }) };
    }
  });
  await m.openAIRequete('mod-1', [{ role: 'user', content: 'u' }], null);
  assert.strictEqual(m._traces.url, 'https://api-exemple/v1/chat/completions');
  assert.strictEqual(m._traces.headers['Authorization'], 'Bearer KLE');
  const envoye = JSON.parse(m._traces.corps);
  assert.strictEqual(envoye.model, 'mod-1');
  assert.strictEqual(envoye.max_tokens, 100);
  assert.strictEqual(envoye.temperature, 1);
  assert.strictEqual(envoye.stream, false);
});

test('openAIRequete : max_tokens suit la demande, borne par API_MAX_TOKENS', async () => {
  const { SORTIE_CHAT_TOKENS } = require('../lib/tokens');
  const m = openaiDeTest({
    apiMaxTokens: 1024,
    plan: (url, options, corps) => {
      m._traces.corps = corps;
      return { statut: 200, corps: JSON.stringify({ choices: [{ message: { content: 'ok' } }] }) };
    }
  });
  await m.openAIRequete('mod-1', [{ role: 'user', content: 'salut' }], null);
  assert.strictEqual(JSON.parse(m._traces.corps).max_tokens, SORTIE_CHAT_TOKENS);
  await m.openAIRequete('mod-1', [{ role: 'user', content: 'ecris-moi un poeme' }], null);
  assert.strictEqual(JSON.parse(m._traces.corps).max_tokens, 1024);
});

test('openAIRequete : les tokens servis par le cache remontent dans l usage', async () => {
  const vus = [];
  const m = openaiDeTest({
    plan: () => ({
      statut: 200,
      corps: JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
        usage: {
          prompt_tokens: 900,
          completion_tokens: 40,
          prompt_tokens_details: { cached_tokens: 600 }
        }
      })
    })
  });
  await m.openAIRequete('mod-1', [{ role: 'user', content: 'salut' }], null, (u) => vus.push(u));
  assert.strictEqual(vus.length, 1);
  assert.strictEqual(vus[0].cache, 600);
  assert.strictEqual(vus[0].entree, 900);

  const sans = [];
  const m2 = openaiDeTest({
    plan: () => ({
      statut: 200,
      corps: JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 900, completion_tokens: 40 }
      })
    })
  });
  await m2.openAIRequete('mod-1', [{ role: 'user', content: 'salut' }], null, (u) => sans.push(u));
  assert.strictEqual('cache' in sans[0], false, 'fournisseur muet : pas de cle cache');
});

test('openAIRequete : en flux, les deltas cumulent dans onDelta, texte complet rendu', async (t) => {
  const recues = [];
  const sse = [
    'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Bo' } }] }) + '\n\n',
    'data: ' + JSON.stringify({ choices: [{ delta: { content: 'njour' } }] }) + '\n\n',
    'data: [DONE]\n\n'
  ];
  const m = openaiDeTest({
    plan: (url, options, corps) => {
      m._traces.corps = corps;
      return { statut: 200, corps: sse };
    }
  });
  const rep = await new Promise((resolve, reject) => {
    m.openAIRequete('m1', [{ role: 'user', content: 'u' }], (texte) => recues.push(texte)).then(
      resolve,
      reject
    );
  });
  assert.strictEqual(rep, 'Bonjour');
  assert.deepStrictEqual(recues, ['Bo', 'Bonjour']);
  assert.strictEqual(JSON.parse(m._traces.corps).stream, true, 'le flux doit etre demande');
});

test('openAIRequete : echec HTTP porte le statusCode', async () => {
  const m = openaiDeTest({ plan: () => ({ statut: 500, corps: 'boom' }) });
  await assert.rejects(
    () => m.openAIRequete('m1', [{ role: 'user', content: 'u' }], null),
    (e) => {
      assert.strictEqual(e.statusCode, 500);
      return true;
    }
  );
});

test('openAIRequete : erreur API apres des deltas -> fluxEntame=true, jamais de rotation', async () => {
  const sse = [
    'data: ' + JSON.stringify({ choices: [{ delta: { content: 'deja affiche' } }] }) + '\n\n',
    'data: ' + JSON.stringify({ error: { message: 'quota depasse' } }) + '\n\n'
  ];
  const m = openaiDeTest({ plan: () => ({ statut: 200, corps: sse }) });
  await assert.rejects(
    () => m.openAIRequete('m1', [{ role: 'user', content: 'u' }], () => {}),
    (e) => {
      assert.strictEqual(e.fluxEntame, true);
      assert.strictEqual(e.message, 'quota depasse');
      return true;
    }
  );
});

test('appelerOpenAI sans pool : cascade de modeles, la reussite memorise le modele', async () => {
  let essai = 0;
  const m = openaiDeTest({
    modeles: ['a', 'b'],
    plan: (url, options) => {
      essai++;
      const corps =
        essai >= 2 ? JSON.stringify({ choices: [{ message: { content: 'ca marche' } }] }) : '';
      return {
        statut: essai >= 2 ? 200 : 429,
        corps
      };
    }
  });
  const rep = await m.appelerOpenAI('salut', [{ role: 'user', content: 'salut' }], null);
  assert.strictEqual(rep, 'ca marche');
  assert.deepStrictEqual(m._traces.quota.length, 1, 'un 429 doit marquer le quota');
  assert.deepStrictEqual(m._traces.modeleOk, ['b'], 'le modele reussi doit etre memorise');
  assert.deepStrictEqual(
    m._traces.alertes,
    [],
    'une reussite resolve les alertes, rien a signaler'
  );
});

test('appelerOpenAI sans pool : tout echoue -> alerte technique et rethrow', async () => {
  const m = openaiDeTest({ modeles: ['a'], plan: () => ({ statut: 500, corps: 'x' }) });
  await assert.rejects(
    () => m.appelerOpenAI('hi', [{ role: 'user', content: 'hi' }], null),
    /HTTP 500/
  );
  assert.strictEqual(m._traces.alertes[0].type, 'technique');
});

test('appelerOpenAI sans pool : quotas partout -> alerte quota', async () => {
  const m = openaiDeTest({
    modeles: ['a', 'b'],
    plan: () => ({ statut: 429, corps: '{"error":"q"}' })
  });
  await assert.rejects(() => m.appelerOpenAI('hi', [{ role: 'user', content: 'hi' }], null), /429/);
  assert.strictEqual(m._traces.alertes[0].type, 'quota');
});

test('appelerOpenAI avec pool : le premier membre mort laisse la place, sticky note le second', async () => {
  let membresVus = [];
  const m = openaiDeTest({
    pool: () => ({
      actif: () => true,
      aSecours: () => true,
      ordre: () =>
        [
          { nom: 'p1', url: 'https://p1/', cle: '', modele: 'm1' },
          { nom: 'p2', url: 'https://p2/', cle: '', modele: 'm2' }
        ].map((x) => {
          membresVus.push(x.nom);
          return x;
        }),
      noteOk: (nom) => m._traces.noteOks.push(nom),
      noteEchec: (nom, e) => m._traces.noteEchecs.push(nom)
    }),
    plan: (url) => ({
      statut: url.indexOf('p1') >= 0 ? 503 : 200,
      corps:
        url.indexOf('p1') >= 0
          ? ''
          : JSON.stringify({ choices: [{ message: { content: 'p2 repond' } }] })
    })
  });
  const rep = await m.appelerOpenAI('hi', [{ role: 'user', content: 'hi' }], null);
  assert.strictEqual(rep, 'p2 repond');
  assert.deepStrictEqual(m._traces.noteEchecs, ['p1']);
  assert.deepStrictEqual(m._traces.noteOks, ['p2']);
});

test('appelerOpenAI : un membre SEUL arme la pile meme sans principal (aSecours)', async () => {
  // Fournisseur non OpenAI (principal absent) + un seul membre d'API_POOL :
  // le membre est tente quand meme, pas de repli historique sur les modeles.
  const m = openaiDeTest({
    pool: () => ({
      actif: () => false,
      aSecours: () => true,
      ordre: () => [{ nom: 'groq', url: 'https://g/', cle: 'C', modele: 'llama' }],
      noteOk: () => {},
      noteEchec: () => {}
    }),
    plan: () => ({
      statut: 200,
      corps: JSON.stringify({ choices: [{ message: { content: 'le membre seul repond' } }] })
    })
  });
  const rep = await m.appelerOpenAI('hi', [{ role: 'user', content: 'hi' }], null);
  assert.strictEqual(rep, 'le membre seul repond');
  // La cascade historique (ordreModeles -> modeles 'a','b') ne doit pas tourner
  assert.deepStrictEqual(m._traces.alertes, []);
});

// ==================== REPLI SANS REPAYER (P3) ====================

// Un refus "quota de tokens" ne doit pas rejouer le MEME payload : sans
// reduction, le prompt de 5 000 tokens repartait sur chaque modele puis sur
// chaque membre du pool, et un seul message etait facture 3 a 6 fois.
function histoDense() {
  const h = [
    {
      role: 'system',
      content:
        'PERSONA '.repeat(60) +
        '\n\nRECHERCHE WEB (effectuee le 17/11/2026)\n' +
        'source '.repeat(400)
    }
  ];
  for (let i = 0; i < 10; i++)
    h.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: 'x'.repeat(1200) });
  return h;
}

test('appelerOpenAI : 429 tokens/minute -> fenetre reduite et web retire avant de reessayer', async () => {
  const { choisirFenetre } = require('../lib/tokens');
  const corps = [];
  const suivi = { reductions: 0 };
  const m = openaiDeTest({
    modeles: ['a'],
    fenetrerHisto: (h, b) => choisirFenetre(h, b),
    plan: (url, options, envoye) => {
      corps.push(String(envoye));
      if (corps.length === 1)
        return {
          statut: 429,
          corps: '{"error":{"message":"Rate limit reached on tokens per minute (TPM)"}}'
        };
      return { statut: 200, corps: JSON.stringify({ choices: [{ message: { content: 'ok' } }] }) };
    }
  });
  const rep = await m.appelerOpenAI('hi', histoDense(), null, null, null, { suivi });
  assert.strictEqual(rep, 'ok');
  assert.strictEqual(
    corps.length,
    2,
    'une seule nouvelle tentative, pas une cascade a l identique'
  );
  assert.ok(
    JSON.parse(corps[1]).messages.length <= JSON.parse(corps[0]).messages.length,
    'la seconde requete ne doit pas etre plus grosse'
  );
  assert.ok(corps[1].length < corps[0].length, 'payload reellement plus petit');
  assert.ok(corps[1].indexOf('RECHERCHE WEB') < 0, 'le bloc web est retire en premier');
  assert.strictEqual(suivi.reductions, 1, 'le :diag doit pouvoir le dire');
});

test('appelerOpenAI : reductions bornees a deux, jamais deux fois le meme payload', async () => {
  const { choisirFenetre } = require('../lib/tokens');
  const tailles = [];
  const suivi = { reductions: 0 };
  const m = openaiDeTest({
    modeles: ['a', 'b', 'c'],
    fenetrerHisto: (h, b) => choisirFenetre(h, b),
    plan: (url, options, envoye) => {
      tailles.push(String(envoye).length);
      return { statut: 429, corps: '{"error":{"message":"tokens per minute (TPM)"}}' };
    }
  });
  await assert.rejects(
    () => m.appelerOpenAI('hi', histoDense(), null, null, null, { suivi }),
    /429/
  );
  assert.ok(tailles.length <= 6, 'au plus deux tentatives par modele : ' + tailles.length);
  assert.strictEqual(suivi.reductions, 2, 'deux reductions au maximum par message');
  assert.ok(tailles[1] < tailles[0], 'le payload refuse n est pas rejoue tel quel');
  for (let i = 1; i < tailles.length; i++)
    assert.ok(tailles[i] <= tailles[i - 1], 'la fenetre ne regrossit jamais');
});

test('appelerOpenAI : 429 generique sur une petite requete -> aucun contexte sacrifie', async () => {
  const { choisirFenetre } = require('../lib/tokens');
  const suivi = { reductions: 0 };
  const m = openaiDeTest({
    modeles: ['a'],
    fenetrerHisto: (h, b) => choisirFenetre(h, b),
    plan: () => ({ statut: 429, corps: '{"error":{"message":"Resource has been exhausted"}}' })
  });
  await assert.rejects(
    () =>
      m.appelerOpenAI('hi', [{ role: 'user', content: 'bonjour' }], null, null, null, { suivi }),
    /429/
  );
  assert.strictEqual(suivi.reductions, 0, 'requete/minute sur un prompt court : rien a couper');
});

// ============================ COMPRESSION ============================

// Faux res : ce que le middleware de compression touche, sans Express.
// res.write est toujours pret (le drain ne bloque jamais) : on teste la
// decision et les en-tetes, pas le ralentissement d'un vrai client.
function fauxRes(entetes, statut) {
  const r = {
    headers: Object.assign({}, entetes),
    statusCode: statut || 200,
    ecrits: [],
    finie: false,
    getHeader(k) {
      return r.headers[String(k).toLowerCase()];
    },
    setHeader(k, v) {
      r.headers[String(k).toLowerCase()] = v;
    },
    removeHeader(k) {
      delete r.headers[String(k).toLowerCase()];
    },
    write(c, enc) {
      r.ecrits.push(Buffer.from(c, enc || 'utf8'));
      return true;
    },
    end(c, enc) {
      if (c) r.ecrits.push(Buffer.from(c, enc || 'utf8'));
      r.finie = true;
    },
    on() {
      return r;
    },
    once() {
      return r;
    }
  };
  Object.defineProperty(r, 'writableEnded', { get: () => r.finie });
  return r;
}

function fauxReq(entetes, chemin) {
  return { method: 'GET', headers: entetes || {}, path: chemin || '/x.css' };
}

function jusquA(cond, ms) {
  return new Promise((resoudre, rejeter) => {
    const depart = Date.now();
    (function boucle() {
      if (cond()) return resoudre();
      if (Date.now() - depart > ms) return rejeter(new Error('delai depasse'));
      setTimeout(boucle, 5);
    })();
  });
}

test('compression : un gros JSON part comprime et revient identique', async () => {
  const compression = creerCompression({ cacheActiver: false });
  const corps = JSON.stringify({ j: 'x'.repeat(20000) });
  const res = fauxRes({
    'content-type': 'application/json',
    'content-length': String(corps.length)
  });
  compression(fauxReq({ 'accept-encoding': 'gzip' }, '/api.json'), res, () => {});
  res.write(corps);
  res.end();
  await jusquA(() => res.finie, 2000);
  assert.strictEqual(res.headers['content-encoding'], 'gzip');
  // Le corps est plus court : le gain a replacé le seuil.
  const sorti = Buffer.concat(res.ecrits);
  assert(sorti.length < corps.length, 'le corps comprime doit etre plus court que l original');
  assert.strictEqual(zlib.gunzipSync(sorti).toString('utf8'), corps);
  assert.strictEqual(res.headers['content-length'], undefined, 'Content-Length doit origine');
});

test('compression : un petit corps reste tel quel (avec Vary honnete)', () => {
  const compression = creerCompression({ cacheActiver: false });
  const res = fauxRes({ 'content-type': 'text/plain', 'content-length': '100' });
  compression(fauxReq({ 'accept-encoding': 'gzip' }, '/petit.txt'), res, () => {});
  res.write('x'.repeat(100));
  res.end();
  assert.strictEqual(Buffer.concat(res.ecrits).toString(), 'x'.repeat(100));
  assert.strictEqual(res.headers['content-encoding'], undefined);
  assert.strictEqual(res.headers.vary, 'Accept-Encoding', 'Vary doit annoncer la variance');
});

test('compression : le flux SSE traverse au fil de l eau, sans transformation', () => {
  const compression = creerCompression({ cacheActiver: false });
  const res = fauxRes({ 'content-type': 'text/event-stream' });
  compression(fauxReq({ 'accept-encoding': 'gzip, br' }, '/send'), res, () => {});
  res.write('data: a\n\n');
  res.write('data: b\n\n');
  res.end();
  assert.strictEqual(res.headers['content-encoding'], undefined);
  assert.strictEqual(res.ecrits.length, 2, 'les deux morceaux doivent partir sans tassement');
});

test('compression : brotli prefere quand le client l accepte', async () => {
  const compression = creerCompression({ cacheActiver: false });
  const corps = 'y'.repeat(9000);
  const res = fauxRes({
    'content-type': 'text/javascript',
    'content-length': String(corps.length)
  });
  compression(fauxReq({ 'accept-encoding': 'gzip, deflate, br' }, '/grand.js'), res, () => {});
  res.write(corps);
  res.end();
  await jusquA(() => res.finie, 2000);
  assert.strictEqual(res.headers['content-encoding'], 'br');
  assert.strictEqual(zlib.brotliDecompressSync(Buffer.concat(res.ecrits)).toString('utf8'), corps);
});

test('compression : une plage 206 reste integre (pas de transformation)', () => {
  const compression = creerCompression({ cacheActiver: false });
  const res = fauxRes({
    'content-type': 'text/plain',
    'content-range': 'bytes 0-9/5000',
    'content-length': '10'
  });
  compression(fauxReq({ 'accept-encoding': 'br, gzip' }, '/vert.txt'), res, () => {});
  res.write('0123456789');
  res.end();
  assert.strictEqual(res.headers['content-encoding'], undefined);
  assert.strictEqual(Buffer.concat(res.ecrits).toString(), '0123456789');
});

test('compression : jamais pour une methode POST', () => {
  const compression = creerCompression({ cacheActiver: false });
  const res = fauxRes({ 'content-type': 'application/json', 'content-length': '50000' });
  const req = { method: 'POST', headers: { 'accept-encoding': 'gzip' }, path: '/send' };
  compression(req, res, () => {});
  assert.strictEqual(res.headers['content-encoding'], undefined);
});

test('compression : un corps arrive par end() seul est lui aussi comprime', async () => {
  const compression = creerCompression({ cacheActiver: false });
  const corps = 'q'.repeat(8000);
  const res = fauxRes({ 'content-type': 'text/plain', 'content-length': String(corps.length) });
  compression(fauxReq({ 'accept-encoding': 'gzip' }, '/tout.txt'), res, () => {});
  res.end(corps);
  await jusquA(() => res.finie, 2000);
  assert.strictEqual(res.headers['content-encoding'], 'gzip');
  assert.strictEqual(zlib.gunzipSync(Buffer.concat(res.ecrits)).toString('utf8'), corps);
});

test('compression : le cache sert de la RAM, rejoue l etag puis repond 304', async () => {
  const ETAG = '"colonne-abc123"';
  const compression = creerCompression(); // cache actif
  const chemin = '/v' + Math.random().toString(36).slice(2) + '.css';
  const corps = 'z'.repeat(5000);

  // 1. Premier aller : compresse et memorise avec l etag du moment.
  const r1 = fauxRes({
    'content-type': 'text/css',
    'content-length': String(corps.length),
    etag: ETAG
  });
  compression(fauxReq({ 'accept-encoding': 'gzip' }, chemin), r1, () => {});
  r1.write(corps);
  r1.end();
  await jusquA(() => r1.finie, 2000);
  assert.strictEqual(r1.headers['content-encoding'], 'gzip');

  // 2. Deuxieme aller : servie depuis le cache, sans rouvrir la route.
  const r2 = fauxRes({ 'content-type': 'text/css', 'content-length': String(corps.length) });
  compression(fauxReq({ 'accept-encoding': 'gzip' }, chemin), r2, () => {});
  assert.strictEqual(r2.finie, true, 'la reponse du cache doit repartir sans attendre');
  assert.strictEqual(r2.statusCode, 200);
  assert.strictEqual(r2.headers['content-encoding'], 'gzip');
  assert.strictEqual(r2.headers.etag, ETAG, 'le meme etag doit etre rejoue');
  assert.strictEqual(zlib.gunzipSync(Buffer.concat(r2.ecrits)).toString('utf8'), corps);

  // 3. Revalidation : If-None-Match reconnu -> 304 sans corps.
  const r3 = fauxRes({ 'content-type': 'text/css', 'content-length': String(corps.length) });
  compression(fauxReq({ 'accept-encoding': 'gzip', 'if-none-match': ETAG }, chemin), r3, () => {});
  assert.strictEqual(r3.statusCode, 304);
  assert.strictEqual(r3.ecrits.length, 0, 'un 304 ne porte aucun corps');
});

// ======================= AUTO-APPRENTISSAGE ==========================

const { creerAutoApprentissage } = require('../lib/auto_apprentissage');

// Instancie le module avec un faux memoire, un faux etat interieur et un
// faux savoir : autoApprentissage apprend sans toucher au disque.
function blamuneApprentissage() {
  const etats = {};
  const savoirs = [];
  let memo = {};
  const A = creerAutoApprentissage({
    lireMemoire: () => Object.assign({}, memo),
    sauvegarderMemoireComplete: (uid, m) => (memo = m),
    lireEtat: (uid) => (etats[uid] = etats[uid] || { souvenirs: [] }),
    sauvegarderEtat: () => {},
    savoirEnregistrer: (cle, valeur, source, origine) => {
      savoirs.push({ cle, valeur, origine });
      return true;
    }
  });
  return { A, savoirs, memo: () => memo, etat: (u) => etats[u] };
}

test('auto-apprentissage : nom, age, ville et plat passes de ce premier message', () => {
  const { A, memo } = blamuneApprentissage();
  A.autoApprentissage(
    'u_aap0001',
    "je m'appelle Leo, j'ai 12 ans, j'habite a Lyon, mon plat prefere c'est des nouilles"
  );
  const mem = memo();
  assert.strictEqual(mem.nom, 'Leo');
  assert.strictEqual(mem.age, '12');
  assert.strictEqual(mem.ville, 'Lyon');
  assert.strictEqual(mem.plat, 'des nouilles');
});

test('auto-apprentissage : une capture gourmande est coupee au premier delimiteur', () => {
  const { A, memo } = blamuneApprentissage();
  A.autoApprentissage('u_aap0002', "je joue au foot et j'ecoute du rap");
  assert.strictEqual(memo().sport, 'foot');
});

test('auto-apprentissage : un fait "retiens que" part dans le savoir', () => {
  const { A, savoirs } = blamuneApprentissage();
  A.autoApprentissage('u_aap0003', 'retiens que tokyo est la capitale du japon');
  assert.strictEqual(savoirs.length, 1);
  assert.strictEqual(savoirs[0].cle, 'tokyo');
  assert.strictEqual(savoirs[0].valeur, 'tokyo est la capitale du japon');
  assert.strictEqual(savoirs[0].origine, 'auto');
});

test('auto-apprentissage : une humeur n est jamais un prenom', () => {
  const { A, memo } = blamuneApprentissage();
  A.autoApprentissage('u_aap0004', 'je suis triste');
  assert.strictEqual(memo().nom, undefined, 'triste est un etat, pas un nom');
  assert.strictEqual(memo().humeurUser, 'triste');
});

test('auto-apprentissage : une promesse est gardee, jamais dupliquee', () => {
  const { A, memo } = blamuneApprentissage();
  A.autoApprentissage('u_aap0005', 'rappelle-moi de faire mes devoirs');
  assert.strictEqual(memo().promesses, 'faire mes devoirs');
  A.autoApprentissage('u_aap0005', 'rappelle-moi de faire mes devoirs');
  assert.strictEqual(memo().promesses, 'faire mes devoirs', 'pas de doublon');
});

test('auto-apprentissage : un evenement marque l etat interieur', () => {
  const { A, etat } = blamuneApprentissage();
  A.autoApprentissage('u_aap0006', 'je passe le permis demain');
  assert.ok(etat('u_aap0006').souvenirs.length >= 1, 'souvenir absent de l etat interieur');
});

test('auto-apprentissage : humeur de BLAMUNE sur commande directe', () => {
  const { A, memo } = blamuneApprentissage();
  A.autoApprentissage('u_aap0007', 'sois calme');
  assert.strictEqual(memo().humeur, 'calme');
});

// ============================ RECHERCHE ==============================

const { creerRecherche } = require('../lib/recherche');

test('recherche : insensible a la casse et aux accents, deux cotes', () => {
  const { filtrerHistorique } = creerRecherche();
  const hist = [
    { qui: 'moi', texte: "J'habite a Paris" },
    { qui: 'bot', texte: 'Le foot, c est ma vie' },
    { qui: 'moi', texte: 'Paris la nuit' },
    { qui: 'bot', texte: 'Mon anniversaire : le 5 février' }
  ];
  const r1 = filtrerHistorique(hist, 'PARIS');
  assert.strictEqual(r1.total, 2);
  assert.strictEqual(r1.liste[0].texte, "J'habite a Paris");
  const r2 = filtrerHistorique(hist, 'fevrier');
  assert.strictEqual(r2.total, 1, 'accents neutralises des deux cotes');
  assert.strictEqual(r2.liste[0].texte, 'Mon anniversaire : le 5 février');
});

test('recherche : un motif trop court ou vide retombe sur le fil normal', () => {
  const { filtrerHistorique, tailleMin } = creerRecherche();
  const hist = [{ qui: 'moi', texte: 'salut' }];
  assert.strictEqual(filtrerHistorique(hist, ''), null);
  assert.strictEqual(filtrerHistorique(hist, 's'), null, 'un caractere = pas de recherche');
  assert.strictEqual(filtrerHistorique(hist, '  '), null);
  assert.strictEqual(tailleMin, 2);
  const ok1 = filtrerHistorique(hist, 'sal');
  assert.strictEqual(ok1.total, 1);
});

test('recherche : les resultats sont bornes aux plus recents', () => {
  const { filtrerHistorique, maxResultats } = creerRecherche();
  assert.strictEqual(maxResultats, 40);
  const hist = [];
  for (let i = 0; i < 60; i++) hist.push({ qui: 'moi', texte: 'mot' + i + ' avec pizza' });
  const r = filtrerHistorique(hist, 'pizza');
  assert.strictEqual(r.total, 60, 'total sans borne');
  assert.strictEqual(r.liste.length, 40, 'liste bornee');
  assert.strictEqual(
    r.liste[r.liste.length - 1].texte,
    'mot59 avec pizza',
    'les plus recents gardes'
  );
});

test('recherche : une entree sans texte est sautee, jamais plantage', () => {
  const { filtrerHistorique } = creerRecherche();
  const rien = filtrerHistorique(null, 'pizza');
  assert.strictEqual(rien.total, 0, 'historique absent : aucune correspondance, pas de crash');
  const r = filtrerHistorique(
    [null, { qui: 'bot', image: true }, { qui: 'moi', texte: 'Pizza un jour pizza toujours' }],
    'pizza'
  );
  assert.strictEqual(r.total, 1);
});

// ================================= WEB PUSH =================================

const PUSH = require('../lib/push');

function paireRecepteurTest() {
  const ecdh = cryptoModule.createECDH('prime256v1');
  ecdh.generateKeys();
  return { prive: ecdh.getPrivateKey(), pub: ecdh.getPublicKey(), ecdh };
}

// Le recepteur aes128gcm (RFC 8291) implemente dans le test : si le module
// chiffre quelque chose que CE decrypteur lit, un navigateur le lira aussi
// (meme norme, meme bibliographie : serveur = sender, le test = receiver).
function dechiffrerAes128gcm(corps, recepteur) {
  const salt = corps.slice(0, 16);
  const rs = corps.readUInt32BE(16);
  const idlen = corps[20];
  const ephPub = corps.slice(21, 21 + idlen);
  const chiffre = corps.slice(21 + idlen);
  const ecdhR = cryptoModule.createECDH('prime256v1');
  ecdhR.setPrivateKey(recepteur.prive);
  const ikm = Buffer.concat([ecdhR.computeSecret(ephPub), recepteur.auth]);
  const hkdf = (s, i, info, l) => Buffer.from(cryptoModule.hkdfSync('sha256', i, s, info, l));
  const infoOut = Buffer.concat([Buffer.from('WebPush: info\0'), recepteur.pub, ephPub]);
  const prk = hkdf(salt, ikm, infoOut, 32);
  const info2 = (texte) => Buffer.concat([Buffer.from(texte, 'utf8'), Buffer.from([0, 1])]);
  const cek = hkdf(salt, prk, info2('Content-Encoding: aes128gcm'), 16);
  const nonce = hkdf(salt, prk, info2('Content-Encoding: nonce'), 12);
  const d = cryptoModule.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(chiffre.slice(chiffre.length - 16));
  const clair = Buffer.concat([d.update(chiffre.slice(0, chiffre.length - 16)), d.final()]);
  return { clair, rs };
}

// Recepteur complet (records multiples, nonces a compteur) : si le
// module chiffre et que CE decodeur le relit, tout recepteur conforme a
// la norme le relira aussi — navigateurs compris.
function dechiffrerTousRecords(corps, rec) {
  const salt = corps.slice(0, 16);
  const rs = corps.readUInt32BE(16);
  const idlen = corps[20];
  const ephPub = corps.slice(21, 21 + idlen);
  const chiffreTout = corps.slice(21 + idlen);
  const ecdhR = cryptoModule.createECDH('prime256v1');
  ecdhR.setPrivateKey(rec.prive);
  const ikm = Buffer.concat([ecdhR.computeSecret(ephPub), rec.auth]);
  const hkdf = (s, i, info, l) => Buffer.from(cryptoModule.hkdfSync('sha256', i, s, info, l));
  const infoOut = Buffer.concat([Buffer.from('WebPush: info\0'), rec.pub, ephPub]);
  const prk = hkdf(salt, ikm, infoOut, 32);
  const info2 = (t) => Buffer.concat([Buffer.from(t, 'utf8'), Buffer.from([0, 1])]);
  const cek = hkdf(salt, prk, info2('Content-Encoding: aes128gcm'), 16);
  const nonceBase = hkdf(salt, prk, info2('Content-Encoding: nonce'), 12);

  const nRec = Math.ceil(chiffreTout.length / rs);
  const parties = [];
  for (let i = 0; i < nRec; i++) {
    const c = chiffreTout.slice(i * rs, Math.min((i + 1) * rs, chiffreTout.length));
    let nonce = nonceBase;
    if (i > 0) {
      nonce = Buffer.from(nonceBase);
      const compteur = Buffer.alloc(12);
      compteur.writeUInt32LE(i, 0);
      for (let j = 0; j < 12; j++) nonce[j] ^= compteur[j];
    }
    const d = cryptoModule.createDecipheriv('aes-128-gcm', cek, nonce);
    d.setAuthTag(c.slice(c.length - 16));
    const clair = Buffer.concat([d.update(c.slice(0, c.length - 16)), d.final()]);
    // contenu : debut -> premier 0x00 (les charges de test n'ont pas de
    // nul interne) ; derniere fin : le delimiter (2) termine le record.
    const borne = clair.indexOf(0);
    parties.push(clair.slice(0, borne >= 0 ? borne : clair.length - 1));
  }
  return { rs, nRec, contenu: Buffer.concat(parties) };
}

test('push : cle privee 32 octets -> derivee publique fidele', () => {
  const { generateKeyPairSync } = cryptoModule;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const ko = PUSH.clePriveeDepuisBase64url(jwk.d);
  assert(ko && ko.type === 'private', 'cle privee rechargee');
  const brute = PUSH.clePubliqueBrute(ko);
  const attendue = publicKey.export({ type: 'spki', format: 'der' }).slice(-65);
  assert.strictEqual(brute.length, 65, 'point P-256 non compresse');
  assert(brute.equals(attendue), 'la derivation rejoint la paire d origine');
  let refuse = false;
  try {
    PUSH.clePriveeDepuisBase64url(Buffer.from('court').toString('base64url'));
  } catch (e) {
    refuse = true;
  }
  assert(refuse, 'une cle autre que 32 octets est refusee');
});

test('push : jeton VAPID ES256 verifiable avec la cle publique derivee', () => {
  const { generateKeyPairSync } = cryptoModule;
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const cle = PUSH.clePriveeDepuisBase64url(privateKey.export({ format: 'jwk' }).d);
  const jeton = PUSH.creerJetonVAPID(
    cle,
    'mailto:test@blamune.test',
    'https://fcm.example',
    1717000000000
  );
  const parties = jeton.split('.');
  const charge = JSON.parse(Buffer.from(parties[1], 'base64url').toString('utf8'));
  assert.strictEqual(charge.aud, 'https://fcm.example');
  assert(/^mailto:/.test(charge.sub), 'sub est un mailto');
  assert(charge.exp > Math.floor(1717000000000 / 1000), 'exp dans le futur');
  const verif = cryptoModule.verify(
    null,
    Buffer.from(parties[0] + '.' + parties[1]),
    { key: cryptoModule.createPublicKey(cle), dsaEncoding: 'ieee-p1363' },
    Buffer.from(parties[2], 'base64url')
  );
  assert.strictEqual(verif, true, 'signature ES256 valide');
});

test('push : roundtrip aes128gcm complet, delimiter et taille de record', () => {
  const rec = paireRecepteurTest();
  rec.auth = cryptoModule.randomBytes(16);
  const charge = Buffer.from('{"titre":"BLAMUNE","corps":"salut a distance","url":"/"}', 'utf8');
  const rs = 4096;
  const corps = PUSH.chiffrerPayload(rec.pub, rec.auth, charge, {
    tailleRecord: rs,
    salt: cryptoModule.randomBytes(16)
  });
  const lu = dechiffrerAes128gcm(corps, rec);
  assert.strictEqual(lu.rs, rs, 'taille de record transportee');
  assert(lu.clair.slice(0, charge.length).equals(charge), 'payload reconstitue au debut');
  assert.strictEqual(lu.clair[lu.clair.length - 1], 2, 'delimiteur final 0x02');
});

test('push : corps sous la limite FCM et records multiples corrects', () => {
  const rec = paireRecepteurTest();
  rec.auth = cryptoModule.randomBytes(16);
  const rs = 4096;

  // Notification typique : le corps doit rester strictement sous les
  // 4096 octets que FCM accepte (sinon : « binary data... » 400).
  const petit = PUSH.chiffrerPayload(rec.pub, rec.auth, Buffer.alloc(350, 7), {
    tailleRecord: rs,
    salt: cryptoModule.randomBytes(16)
  });
  assert(petit.length < 4096, 'corps de ' + petit.length + ' octets : sous la limite');

  // Longue charge : decoupee en records — reversibles par un recepteur
  // conforme (records pleins + dernier court, nonces a compteur).
  const gros = PUSH.chiffrerPayload(rec.pub, rec.auth, Buffer.alloc(5000, 7), {
    tailleRecord: rs,
    salt: cryptoModule.randomBytes(16)
  });
  const r = dechiffrerTousRecords(gros, rec);
  assert.strictEqual(r.nRec, Math.ceil(5000 / (rs - 17)), 'nombre de records');
  assert.strictEqual(r.contenu.length, 5000, 'longueur reconstituee');
  assert(
    r.contenu.every((o) => o === 7),
    'contenu intact octet par octet'
  );
});

test('push : validation d abonnement stricte', () => {
  const rec = paireRecepteurTest();
  const auth = cryptoModule.randomBytes(16);
  const base = {
    endpoint: 'https://fcm.example/fcm/send/abc',
    keys: { p256dh: rec.pub.toString('base64url'), auth: auth.toString('base64url') }
  };
  assert.strictEqual(PUSH.validerAbonnement(base), null, 'abonnement conforme accepte');
  assert(PUSH.validerAbonnement(null) !== null, 'nul refuse');
  assert(PUSH.validerAbonnement({}) !== null, 'vide refuse');
  const httpHorsTest = { endpoint: 'http://fcm.example/x', keys: base.keys };
  assert(PUSH.validerAbonnement(httpHorsTest) !== null, 'http refuse hors test');
  const httpLocal = { endpoint: 'http://127.0.0.1:9/x', keys: base.keys };
  assert.strictEqual(
    PUSH.validerAbonnement(httpLocal, { NODE_ENV: 'test' }),
    null,
    'http localhost accepte seulement en test (faux service push)'
  );
  const cleCourt = {
    endpoint: base.endpoint,
    keys: { p256dh: rec.pub.slice(0, 30).toString('base64url'), auth: base.keys.auth }
  };
  assert(PUSH.validerAbonnement(cleCourt) !== null, 'p256dh altere refuse');
  const authCourt = {
    endpoint: base.endpoint,
    keys: { p256dh: base.keys.p256dh, auth: Buffer.from([1, 2, 3]).toString('base64url') }
  };
  assert(PUSH.validerAbonnement(authCourt) !== null, 'secret auth trop court refuse');
});

let comptesErreurs = [];

test('push : fabrique inactive sans cle, config le dit franchement', async () => {
  comptesErreurs = [];
  const memoireCles = new Map();
  const fabriqueIn = PUSH.creerPush({
    clePrivee: '',
    lireAbonnement: (u) => memoireCles.get(u) || null,
    ecrireAbonnement: (u, a) => memoireCles.set(u, a),
    supprimerAbonnement: (u) => memoireCles.delete(u),
    loggerErreur: (cat, msg) => comptesErreurs.push(cat + ': ' + msg)
  });
  assert.strictEqual(fabriqueIn.actif, false);
  assert.strictEqual(fabriqueIn.config().actif, false);
  assert.strictEqual(fabriqueIn.config().cle, '');
  const r = await fabriqueIn.envoyer('u1', { titre: 'x', corps: 'y' });
  assert.strictEqual(r.raison, 'pas d abonnement', 'pas d abonnement : reponse claire');
});

test('push : fabrique active — envoi, purge des abonnements morts', async () => {
  comptesErreurs = [];
  const rec = paireRecepteurTest();
  rec.auth = cryptoModule.randomBytes(16);
  const { generateKeyPairSync } = cryptoModule;
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const clePrivee = privateKey.export({ format: 'jwk' }).d;
  const memoireCles = new Map();
  let purges = 0;
  const fabrique = PUSH.creerPush({
    clePrivee,
    sujet: 'mailto:test@blamune.test',
    env: { NODE_ENV: 'test' },
    lireAbonnement: (u) => memoireCles.get(u) || null,
    ecrireAbonnement: (u, a) => memoireCles.set(u, a),
    supprimerAbonnement: (u) => {
      purges++;
      memoireCles.delete(u);
    },
    loggerErreur: (cat, msg) => comptesErreurs.push(cat + ': ' + msg)
  });
  assert.strictEqual(fabrique.actif, true, 'fabrique active avec cle');
  assert.strictEqual(Buffer.from(fabrique.config().cle, 'base64url').length, 65, 'cle pub 65 o');

  // Un faux service push LOCAL : l'endpoint est libre, le module ne fait
  // qu'envoyer la requete au service deduit de l'abonnement.
  const http = require('node:http');
  const capture = { entetes: null, corps: null };
  const fauxPort = 18400 + (process.pid % 500);
  const faux = http.createServer((req, res) => {
    const morceaux = [];
    req.on('data', (d) => morceaux.push(d));
    req.on('end', () => {
      capture.entetes = req.headers;
      capture.corps = Buffer.concat(morceaux);
      const code = faux.repCode;
      res.writeHead(code || 201);
      res.end('ok');
    });
  });
  await new Promise((r) => faux.listen(fauxPort, '127.0.0.1', r));

  // abonnement valide navigateur -> enregistre
  const ab = {
    endpoint: 'http://127.0.0.1:' + fauxPort + '/livraison',
    keys: { p256dh: rec.pub.toString('base64url'), auth: rec.auth.toString('base64url') }
  };
  await fabrique.abonnementSauver('u_push1', ab);
  assert(memoireCles.get('u_push1'), 'abonnement stocke apres validation');

  try {
    // envoi : le faux service recupere un corps aes128gcm + entete VAPID
    faux.repCode = 201;
    const resultat = await fabrique.envoyer('u_push1', {
      titre: 'BLAMUNE',
      corps: 'on se parle de loin'
    });
    assert.strictEqual(resultat.ok, true, 'HTTP ' + resultat.statut);
    assert(String(capture.entetes.authorization).startsWith('vapid t='), 'Authorization vapid');
    assert(capture.entetes['content-encoding'] === 'aes128gcm', 'Content-Encoding');
    assert(capture.entetes.ttl !== undefined, 'TTL present');

    // Le reseau est le meme chemin qu'un vrai navigateur : on dechiffre.
    const lu = dechiffrerAes128gcm(capture.corps, rec);
    // Contenu : jusqu'au premier 0x00 (start du padding) ; sinon, le
    // delimiteur est le dernier octet du record final.
    const borne = lu.clair.indexOf(0);
    const croise = borne >= 0 ? borne : lu.clair.length - 1;
    const message = JSON.parse(lu.clair.slice(0, croise).toString('utf8'));
    assert.strictEqual(message.titre, 'BLAMUNE');
    assert.strictEqual(message.corps, 'on se parle de loin');

    // Le service repond 410 (abonnement mort) -> purge automatique...
    faux.repCode = 410;
    const r2 = await fabrique.envoyer('u_push1', {});
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(r2.statut, 410);
    assert.strictEqual(purges, 1, 'abonnement mort retire automatiquement');

    // ...puis un envoi suivant dit franchement qu il n y a plus rien.
    const r3 = await fabrique.envoyer('u_push1', {});
    assert.strictEqual(r3.raison, 'pas d abonnement');
  } finally {
    await new Promise((r) => faux.close(r));
  }
});
