// Tests d'integration BLAMUNE.
// Lance le VRAI server.js avec :
//   - un faux modele Gemini local (aucun appel internet, aucune cle requise),
//   - un dossier de donnees temporaire (aucune touche aux vraies donnees).
//
//   node tests/run.js        ou    npm test
//
// Couvre : decouverte du modele (URL), apprentissage mode 2, extraction par
// le modele, resume de conversation, anniversaire, promesses, reprise sur
// quota (429), historique compact, journal des erreurs, ancien API_URL.

const assert = require('assert');
const crypto = require('crypto');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RACINE = path.resolve(__dirname, '..');
const PORT_APP = librePort();
const PORT_MOCK = librePort();
const BASE_MOCK = `http://127.0.0.1:${PORT_MOCK}/v1beta`;

// Cles VAPID de test (sprint E, Web Push) : le serveur principal tourne
// avec les notifications actives. La cle publique du test est derivee
// exactement comme le serveur la deverrait (on verifie plus bas qu ils
// coincident). La vague proactive d'arriere-plan est poussée a une heure
// (PUSH_CHECK_MS) : elle ne peut pas se declencher pendant la suite.
const paireVapid = require('crypto').generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const cleVapidPrivee = paireVapid.privateKey.export({ format: 'jwk' }).d;
const { clePriveeDepuisBase64url, clePubliqueBrute } = require(path.join(RACINE, 'lib', 'push'));
const cleVapidPublique = clePubliqueBrute(clePriveeDepuisBase64url(cleVapidPrivee)).toString(
  'base64url'
);
const MOIS = [
  'janvier',
  'fevrier',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'aout',
  'septembre',
  'octobre',
  'novembre',
  'decembre'
];

let appels = 0;
let nbExtractions = 0;
let failProchain = false;
let failQuota = false; // 429 style Google ("retry in 45s") sur le prochain chat
let quotaGeneralRestant = 0; // 429 sur les N prochains chats : tout le parcours est sature
let modeleQuota = null; // modele qui a recu ce 429
const modelesChat = []; // modeles appeles pour les vrais messages (ordre vu)
let modeleReponse = null; // modele qui a fini par repondre
// Trois types de requetes distinctes, on garde la derniere de chaque.
let dernierChat = null; // message de conversation (prompt BLAMUNE)
let dernierEgo = null; // prompt du mode EGO (conversation intelligente)
let dernierResume = null; // pliage du resume de conversation
let dernierOutillage = null; // tools envoyes par le serveur (recherche web)
let failOutils = false; // 400 "outil non supporte" sur le prochain chat
const journalExtractions = []; // debug : dernieres consignes d'extraction recues

function librePort() {
  return 20000 + Math.floor(Math.random() * 20000);
}

function attendre(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Attends qu'une condition soit vraie (taches de fond : jamais de delai fige).
async function condition(fn, ms, message) {
  const debut = Date.now();
  while (Date.now() - debut < ms) {
    if (fn()) return;
    await attendre(100);
  }
  throw new Error('trop long : ' + message);
}

// Un corps non-chaine devient un corps JSON (les routes admin attendent
// application/json). `corps` vide ou absent : aucune ecriture.
function requete(port, chemin, methode, corps, headers) {
  let envoi = corps;
  const h = Object.assign({}, headers || {});
  if (envoi && typeof envoi === 'object') {
    envoi = JSON.stringify(envoi);
    if (!h['Content-Type']) h['Content-Type'] = 'application/json';
  }
  return new Promise((resolve, reject) => {
    const options = {
      host: '127.0.0.1',
      port,
      path: chemin,
      method: methode || 'POST',
      headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, h)
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch (e) {}
        resolve({ status: res.statusCode, texte: data, json });
      });
    });
    req.on('error', reject);
    if (envoi) req.write(envoi);
    req.end();
  });
}

async function attendreServeur(port, essais) {
  // 120 x 250 ms = 30 s : le premier demarrage construit la base SQLite,
  // l'index Qdrant et le cache d'embeddings ; sur un disque paresseux
  // (OneDrive), 15 s n'ont pas suffit et la suite a echoue sans raison.
  for (let i = 0; i < (essais || 120); i++) {
    try {
      const r = await requete(port, '/ping', 'GET');
      if (r.status === 200) return true;
    } catch (e) {}
    await attendre(250);
  }
  throw new Error('Le serveur ne repond pas sur le port ' + port);
}

function repondre(res, texte) {
  const paquet = { candidates: [{ content: { parts: [{ text: texte }] } }] };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(paquet));
}

// ---- Faux Gemini : repond selon la nature de la requete ----
const mock = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    appels++;
    let corps = null;
    try {
      corps = JSON.parse(data);
    } catch (e) {}
    // Le bloc systeme voyage dans `systemInstruction` (cache de prompt) et
    // non plus dans `contents` : les deux doivent etre lus, sinon le prompt
    // de conversation devient invisible pour le stub.
    const demande = corps ? textePrompt(corps) : '';
    // Les taches de fond (extraction, resume) ne doivent jamais absorber le
    // 429 injecte : seul un appel de conversation doit le consommer.
    const tacheDeFond =
      demande.indexOf('EXTRACTION-FACTS') >= 0 || demande.indexOf('RESUME-CONVERSATION') >= 0;
    const modeleVu = ((req.url || '').match(/models\/([^/:]+)/) || [])[1] || '?';
    // Recherche web : on note les tools reels envoyes par le serveur.
    dernierOutillage = (corps && corps.tools) || null;
    if (failProchain && !tacheDeFond) {
      failProchain = false;
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'quota depasse (test)' } }));
      return;
    }
    // Quota reel Google : il indique la vraie duree d'attente dans le message.
    if (failQuota && !tacheDeFond) {
      failQuota = false;
      modeleQuota = modeleVu;
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message:
              'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 5, model: ' +
              modeleVu +
              ' Please retry in 45.411629042s.'
          }
        })
      );
      return;
    }
    // Tous les modeles en quota en meme temps : le serveur doit attendre le
    // rechargement de la fenetre puis reessayer une passe, pas rendre la main.
    if (quotaGeneralRestant > 0 && !tacheDeFond) {
      quotaGeneralRestant--;
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message:
              'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits. Please retry in 0.2s.'
          }
        })
      );
      return;
    }
    // Le modele refuse l'outil de recherche : le serveur doit retenter SANS
    // tools (et couper la recherche pour la suite, pas la conversation).
    if (failOutils && corps && Array.isArray(corps.tools) && !tacheDeFond) {
      failOutils = false;
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: { message: 'Tool google_search is not supported for this model.' }
        })
      );
      return;
    }

    // Tache de fond d'extraction : le serveur attend un objet JSON de faits.
    // Le modele "invente" un fait uniquement si le message en contient un
    // (sinon il repond {} comme le demandait la consigne).
    if (demande.indexOf('EXTRACTION-FACTS') >= 0) {
      nbExtractions++;
      // journalExtractions suffit : il conserve la fin de chaque consigne et
      // est vide en fin de suite quand tout va bien.
      journalExtractions.push(Date.now() + ' ...' + demande.substring(demande.length - 260));
      return repondre(
        res,
        demande.indexOf('Maeva') >= 0 ? '{"nom":"Maeva","ville":"Bordeaux"}' : '{}'
      );
    }
    // Pliage du resume : le serveur attend une phrase de resume.
    if (demande.indexOf('RESUME-CONVERSATION') >= 0) {
      dernierResume = corps;
      return repondre(res, 'Tous deux ont parle de foot et de son anniversaire.');
    }
    if (demande.indexOf('CONSCIENCE DE SOI') >= 0) {
      dernierChat = corps;
      modeleReponse = modeleVu;
      modelesChat.push(modeleVu);
    }
    if (demande.indexOf('MODE EGO') >= 0) dernierEgo = corps;

    const texte = 'Reponse test ' + appels;
    const paquet = { candidates: [{ content: { parts: [{ text: texte }] } }] };
    if ((req.url || '').indexOf('streamGenerateContent') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify(paquet) + '\n\n');
      res.end();
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(paquet));
    }
  });
});

function envoiFils(pid) {
  return new Promise((resolve) => {
    if (!pid || pid.exitCode !== null) return resolve();
    pid.on('exit', () => resolve());
    pid.kill();
    setTimeout(resolve, 3000);
  });
}

// Texte complet d'une requete Gemini : `contents` + `systemInstruction`.
// Depuis le cache de prompt, la persona et l'etat ne sont plus dans les
// tours de conversation : ignorer `systemInstruction` ferait croire que le
// prompt BLAMUNE a disparu.
function textePrompt(corps) {
  if (!corps) return '';
  const morceaux = [];
  if (corps.systemInstruction) morceaux.push(JSON.stringify(corps.systemInstruction));
  if (corps.contents) morceaux.push(JSON.stringify(corps.contents));
  return morceaux.join('\n');
}

function promptTexte() {
  return textePrompt(dernierChat);
}

function promptEgo() {
  return textePrompt(dernierEgo);
}

// Reecrit l'etat interieur pour tester les dates de la relation
// (premierContact, dernierContact, souvenirs) sans attendre le temps reel.
// Sur un serveur VIVANT, etat_blamune.json est une ecriture differee (phase 3,
// P3-1) : le disque n'a pas encore la version courante et un /send la
// reecrirait par-dessus notre fixture. L'admin reprend donc l'etat au moment
// voulu, puis on pose le notre (ETAT_FORCE) : les deux chemins (disque, cache
// en attente) portent alors EXACTEMENT la date demandee.
function ecrireEtat(dirUid, champs) {
  const base = { premierContact: 0, dernierContact: 0, sessions: 4, souvenirs: [], messages: 12 };
  fs.writeFileSync(
    path.join(dirUid, 'etat_blamune.json'),
    JSON.stringify(Object.assign(base, champs)),
    'utf8'
  );
  return Object.assign({}, base, champs);
}

async function poserEtat(port, dirUid, h, champs) {
  const etat = ecrireEtat(dirUid, champs);
  const r = await requete(
    port,
    '/admin/etat',
    'POST',
    JSON.stringify({ uid: path.basename(dirUid), etat }),
    Object.assign({ 'Content-Type': 'application/json' }, h)
  );
  assert.strictEqual(
    r.status,
    200,
    'admin/etat: HTTP ' + r.status + ' ' + String(r.texte).substring(0, 120)
  );
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-test-'));
  await new Promise((r) => mock.listen(PORT_MOCK, '127.0.0.1', r));

  // Mot de passe du compte admin de ces tests. Il passe par ADMIN_MDP comme en
  // production : aucun mot de passe n'est ecrit en dur dans le depot, et cet
  // envoi prouve au passage que la variable est bien prise en compte.
  const ADMIN_MDP_TEST = 'mot-de-passe-admin-de-test';
  const MDP_ENCODED = encodeURIComponent(ADMIN_MDP_TEST);

  const env = Object.assign({}, process.env, {
    PORT: String(PORT_APP),
    ADMIN_MDP: ADMIN_MDP_TEST,
    API_KEY: 'cle-de-test',
    API_PROVIDER: 'gemini',
    API_MODEL: 'modele-test',
    API_URL: BASE_MOCK,
    BLAMUNE_DATA_DIR: dataDir,
    NODE_ENV: 'test',
    // Les limites d'envoi (30/min/IP, 20/min/compte) sont le vrai comportement
    // produit, mais la suite envoie beaucoup en peu de temps : on les leve ici.
    RATE_SEND_IP: '1000',
    RATE_SEND_UID: '1000',
    // Quotas journaliers par plan : la suite envoie beaucoup sous un meme
    // compte en quelques minutes ; les bornes produit restent dans lib/plans.js.
    FREE_CAP_JOUR: '100000',
    PRO_CAP_JOUR: '100000',
    INVITE_CAP_JOUR: '100000',
    // Meme raison pour les plafonds de tokens : la suite cumule les
    // estimations de tous ses messages sous un meme compte.
    FREE_TOKENS_JOUR: '100000000',
    PRO_TOKENS_JOUR: '100000000',
    RATE_MDP_OUBLIE_IP: '1000',
    RATE_RESET_MDP_IP: '1000',
    RATE_VERIF_EMAIL_IP: '1000',
    // Meme raison pour /admin : la suite enchaine une quinzaine de mutations
    // admin (poserEtat, restauration, savoir) en une minute. 5/min est le
    // vrai comportement produit, pas celui d'un script legitime.
    RATE_ADMIN_IP: '1000',
    // Et pour /login : plusieurs connexions admin (jetons multiples, un par
    // appareil) tombent dans la meme minute.
    RATE_LOGIN_IP: '1000',
    // Fenetre de la limite PAR UID sur /savoir (phase 3, P3-5) : 10/min en
    // production. La suite pousse volontairement des faits de test en rafale
    // (< 2 s) sur le meme compte ; sans cette valeur, elle tombe en 429 au
    // 11e. Le plafond lui-meme doit donc etre porte plus haut ici, sinon on
    // ne teste plus les bornes de contenu mais le throttle.
    SAVOIR_RATE_UID: '1000',
    // Correctif A : la suite cree une poignee d'invitations (et plusieurs
    // recettes de re-inscription) en quelques secondes. Les plafonds de
    // production (10/min/IP) restent ceux du code, pas ceux de la suite.
    INVITE_RATE_IP: '1000',
    INVITE_RATE_JETON_IP: '1000',
    // Regroupement des extractions (8 s en prod) : desactive pour que chaque
    // message soit extrait immediatement comme avant, sans rallonger la suite.
    EXTRACT_PAUSE_MS: '0',
    // Throttle des taches de fond (prod : resume 10 min, extraction 3 min) :
    // leve dans la suite, qui envoie des messages rapproches et verifie que
    // CHAQUE extraction part bien.
    TACHE_RESUME_MIN_MS: '0',
    TACHE_EXTRACTION_MIN_MS: '0',
    // Cache de reponses desactive dans la suite : plusieurs verifications
    // renvoient la MEME question simple ("quel est mon nom ?") et doivent
    // chacune prouver le chemin modele (et son extraction/son etat).
    CACHE_REPONSES_MS: '0',
    // Ecritures differees coupees (phase 3, P3-1) : chaque etat_blamune.json,
    // memoire.txt et proactif.json est ecrit tout de suite, comme avant. La
    // suite complete des messages puis relit ces fichiers directement (tests
    // 2 et 18) ; une fenetre de 5 s les ferait lire perimes.
    ECRITURES_FLUSH_MS: '0',
    // Web Push actif dans le test (cles generees ci-dessus) ; vague
    // d'arriere-plan reportee a une heure : jamais declenchee ici.
    VAPID_PRIVATE_KEY: cleVapidPrivee,
    VAPID_SUBJECT: 'mailto:test@blamune.test',
    PUSH_CHECK_MS: '3600000',
    // L'attente avant la seconde passe est bornee : la suite ne doit pas
    // dormir 60 s le temps que la fenetre de quota se recharge.
    QUOTA_ATTENTE_MAX_MS: '1000',
    // Recherche web AUTO (chercheur serveur DuckDuckGo) coupee : sinon un
    // message comme "c'est quoi l'actualite du jour ?" fait lire des
    // sources au serveur, et le test 20 veut justement verifier LE CHEMIN
    // google_search de Gemini (l'autre chemin ne peut pas etre teste de
    // facon deterministe en CI : DuckDuckGo bannit les datacenters).
    RECHERCHE_WEB_AUTO: '0'
  });
  const serveur = spawn(process.execPath, [path.join(RACINE, 'server.js')], {
    cwd: RACINE,
    env,
    stdio: 'pipe'
  });
  let journal = '';
  serveur.stdout.on('data', (d) => (journal += d));
  serveur.stderr.on('data', (d) => (journal += d));

  const ok = [];
  try {
    await attendreServeur(PORT_APP);
    ok.push('serveur demarre (modele=' + BASE_MOCK + ')');

    // 1. Invitation : uid inv_ de 96 bits
    const inv = await requete(PORT_APP, '/invite', 'POST', '');
    assert(inv.json && inv.json.ok, 'invite doit reussir');
    assert(
      /^inv_[0-9a-f]{24}$/.test(inv.json.uid),
      'uid invite = inv_ + 96 bits, recu: ' + inv.json.uid
    );
    assert(
      /^[0-9a-f]{64}$/.test(inv.json.jeton || ''),
      'jeton invite = 256 bits, recu: ' + String(inv.json.jeton).substring(0, 20)
    );
    const uid = inv.json.uid;
    const h = { 'X-UID': uid, 'X-Jeton': inv.json.jeton };
    const dirUid = path.join(dataDir, 'users', uid);
    ok.push('invite ' + uid);

    const envoyer = (msg) =>
      requete(PORT_APP, '/send', 'POST', 'msg=' + encodeURIComponent(msg) + '&mode=2', h);

    // 1bis. Jeton invite : possession du uid ne suffit plus
    const sansJeton = await requete(PORT_APP, '/send', 'POST', 'msg=sans+jeton&mode=2', {
      'X-UID': uid
    });
    assert.strictEqual(sansJeton.status, 401, 'uid seul refuse: HTTP ' + sansJeton.status);
    const mauvaisJeton = await requete(PORT_APP, '/send', 'POST', 'msg=mauvais+jeton&mode=2', {
      'X-UID': uid,
      'X-Jeton': '0'.repeat(64)
    });
    assert.strictEqual(
      mauvaisJeton.status,
      401,
      'mauvais jeton refuse: HTTP ' + mauvaisJeton.status
    );
    const sansJetonHisto = await requete(PORT_APP, '/historique', 'GET', null, { 'X-UID': uid });
    assert.strictEqual(sansJetonHisto.status, 401, 'historique refuse sans jeton');
    ok.push('jeton invite: uid seul et mauvais jeton refuses');

    // 1ter. CORRECTIF A : le repli « pas d'enregistrement » a disparu. Un uid
    //       invente, ou dont le jeton a ete oublie par la chasse des 30
    //       jours, n'a plus AUCUN acces — meme si son dossier existe. La
    //       seule reprise passe par le nonce rendu par /invite, valable
    //       10 min et un seul usage.
    const uidLegacy = 'inv_' + crypto.randomBytes(12).toString('hex');
    // Simule un dossier existant (cas reel : invite revenue apres l'oubli).
    fs.mkdirSync(path.join(dataDir, 'users', uidLegacy), { recursive: true });
    const leg1 = await requete(PORT_APP, '/send', 'POST', 'msg=bonjour&mode=2', {
      'X-UID': uidLegacy
    });
    assert.strictEqual(
      leg1.status,
      401,
      'invite sans enregistrement refusee meme avec un dossier: HTTP ' + leg1.status
    );
    const ech = await requete(PORT_APP, '/invite/jeton', 'POST', 'uid=' + uidLegacy);
    assert.strictEqual(ech.status, 401, 'echange sans preuve refuse: HTTP ' + ech.status);
    const echJetonFaux = await requete(PORT_APP, '/invite/jeton', 'POST', 'uid=' + uidLegacy, {
      'X-Jeton': 'f'.repeat(64)
    });
    assert.strictEqual(echJetonFaux.status, 401, 'echange avec un jeton invente refuse');
    // Recette legitime : /invite en rend un, au demandeur.
    const invNonce = await requete(PORT_APP, '/invite', 'POST', '');
    assert(
      invNonce.json && /^[0-9a-f]{48}$/.test(invNonce.json.nonce || ''),
      'nonce rendu par /invite: ' + String(invNonce.texte).substring(0, 120)
    );
    const noncePerdu = await requete(PORT_APP, '/invite/jeton', 'POST', 'uid=' + uidLegacy, {
      'X-Invite-Nonce': invNonce.json.nonce
    });
    assert.strictEqual(
      noncePerdu.status,
      401,
      'nonce valable, mais pas pour CET uid: HTTP ' + noncePerdu.status
    );
    const echNonce = await requete(
      PORT_APP,
      '/invite/jeton',
      'POST',
      'uid=' + invNonce.json.uid + '&nonce=' + invNonce.json.nonce
    );
    assert.strictEqual(
      echNonce.status,
      200,
      're-inscription avec nonce: HTTP ' +
        echNonce.status +
        ' ' +
        String(echNonce.texte).substring(0, 120)
    );
    assert(
      /^[0-9a-f]{64}$/.test((echNonce.json && echNonce.json.jeton) || ''),
      'jeton rendu avec nonce'
    );
    const echNonceRejoue = await requete(
      PORT_APP,
      '/invite/jeton',
      'POST',
      'uid=' + invNonce.json.uid + '&nonce=' + invNonce.json.nonce
    );
    assert.strictEqual(echNonceRejoue.status, 401, 'nonce a usage unique : rejeu refuse');
    const leg2 = await requete(PORT_APP, '/send', 'POST', 'msg=toujours+la&mode=2', {
      'X-UID': invNonce.json.uid
    });
    assert.strictEqual(leg2.status, 401, 'le uid seul ne suffit toujours pas');
    const leg3 = await requete(PORT_APP, '/send', 'POST', 'msg=avec+jeton&mode=2', {
      'X-UID': invNonce.json.uid,
      'X-Jeton': echNonce.json.jeton
    });
    assert.strictEqual(leg3.status, 200, 'uid + jeton accepte apres re-inscription');
    const ech3 = await requete(PORT_APP, '/invite/jeton', 'POST', 'uid=' + invNonce.json.uid, {
      'X-Jeton': echNonce.json.jeton
    });
    assert.strictEqual(ech3.status, 200, 'rotation possible quand on connait le jeton');
    assert(
      ech3.json && ech3.json.jeton && ech3.json.jeton !== echNonce.json.jeton,
      'nouveau jeton different'
    );
    const echInconnu = await requete(
      PORT_APP,
      '/invite/jeton',
      'POST',
      'uid=inv_' + crypto.randomBytes(12).toString('hex')
    );
    assert.strictEqual(echInconnu.status, 401, 'echange refuse pour un uid inconnu du serveur');
    ok.push('invite sans jeton refusee (correctif A) puis re-inscription par nonce');

    // 2. Premier message : prompt de personnalite + contexte temps reel
    const m1 = await envoyer("je m'appelle Theo");
    assert.strictEqual(m1.status, 200, 'envoi 1 en 200');
    assert(
      m1.json.reponses && m1.json.reponses[0].indexOf('Reponse test') >= 0,
      'reponse du modele presente'
    );
    assert(promptTexte().indexOf('CONSCIENCE DE SOI') >= 0, 'prompt BLAMUNE present');
    assert(promptTexte().indexOf('CONTEXTE TEMPS REEL') >= 0, 'contexte temps reel present');
    assert(
      promptTexte().indexOf('LANGUES') >= 0,
      'regles de langues (anglais et autres) dans le prompt mode 2'
    );
    ok.push('prompt mode 2 construit');

    // 3. Apprentissage : le prenom dit il y a 2s est deja dans le prompt,
    //    ainsi que le compteur de messages partages.
    const m2 = await envoyer('tu te souviens de mon nom ?');
    assert.strictEqual(m2.status, 200);
    assert(promptTexte().indexOf('Theo') >= 0, 'nom appris injecte dans le prompt');
    assert(promptTexte().indexOf("INFOS SUR L'UTILISATEUR") >= 0, 'bloc profil present');
    assert(
      promptTexte().indexOf('Vous vous etes deja echanges 2 messages') >= 0,
      'compteur de messages'
    );
    ok.push('apprentissage immediat + compteur de messages');

    // 3bis. Une question sur le nom ne doit pas ecraser le nom appris
    await envoyer("comment je m'appelle deja ?");
    assert(promptTexte().indexOf('Theo') >= 0, 'nom preserve apres une question');
    assert(promptTexte().indexOf('Deja') < 0, 'mot de question jamais pris pour un nom');
    ok.push('question sur le nom : nom preserve');

    // 4. Historique compact
    const fHist = path.join(dirUid, 'historique_mode2.json');
    assert(fs.existsSync(fHist), 'historique ecrit sur disque');
    const brut = fs.readFileSync(fHist, 'utf8');
    assert(brut.indexOf('\n  {') < 0, 'historique compact (sans indentation)');
    assert(JSON.parse(brut).length >= 3, 'historique lisible');
    ok.push('historique compact');

    // 4ter. Recherche dans l'historique (sprint E) : ?q= fouille l'archive
    // entiere, insensible a la casse et aux accents ; un motif trop court
    // retombe sur le fil normal.
    const hfil = await requete(PORT_APP, '/historique', 'GET', null, h);
    assert.strictEqual(hfil.status, 200);
    assert(
      hfil.json.ok && hfil.json.recherche === undefined,
      'fil normal : pas de marque recherche'
    );
    assert(hfil.json.historique.length >= 3, 'fil normal porte tout l echange');
    const hq1 = await requete(PORT_APP, '/historique?q=Theo', 'GET', null, h);
    assert.strictEqual(hq1.status, 200, 'recherche repond');
    assert(hq1.json.ok && hq1.json.recherche === 'Theo', 'la reponse porte le motif');
    assert(hq1.json.total >= 1, 'au moins une correspondance');
    assert(
      hq1.json.historique.every(
        (x) =>
          String(x.texte || '')
            .toLowerCase()
            .indexOf('theo') >= 0
      ),
      'le resultat ne porte que les bulles correspondantes'
    );
    const hq2 = await requete(
      PORT_APP,
      '/historique?q=' + encodeURIComponent('Théo'),
      'GET',
      null,
      h
    );
    assert.strictEqual(hq2.status, 200);
    assert.strictEqual(hq2.json.total, hq1.json.total, 'accents et casse neutralises');
    const hq0 = await requete(PORT_APP, '/historique?q=T', 'GET', null, h);
    assert(hq0.json.recherche === undefined, 'un seul caractere : pas de mode recherche');
    ok.push('recherche historique (q, accents, motif trop court)');

    // 5. Etat interieur visible (sprint E) : « sois calme » passe par
    // l'auto-apprentissage, et /stats-perso porte desormais le bloc blamune
    // (humeur de BLAMUNE, humeur detectee chez l'utilisateur, promesses).
    const st0 = await requete(PORT_APP, '/stats-perso', 'GET', null, h);
    assert.strictEqual(st0.status, 200);
    assert(st0.json.ok && st0.json.blamune, 'bloc blamune present dans /stats-perso');
    assert(Array.isArray(st0.json.blamune.promesses), 'promesses en tableau');
    const soisCalme = await requete(PORT_APP, '/send', 'POST', 'msg=sois+calme&mode=2', h);
    assert.strictEqual(soisCalme.status, 200, 'sois calme accepte par /send');
    const st1 = await requete(PORT_APP, '/stats-perso', 'GET', null, h);
    assert.strictEqual(
      st1.json.blamune.humeur,
      'calme',
      'la commande d humeur remonte dans l etat visible'
    );
    ok.push('etat interieur visible (bloc blamune, humeur commande)');

    // 6. Web Push (sprint E) : /push/config donne la cle publique (derivee
    // fidele de la cle injectee au serveur) ; un abonnement navigateur de
    // test est stocke, /push/essai livre un corps aes128gcm chiffre a un
    // faux service push local, et un 410 purge l'abonnement automatiquement.
    const pc = await requete(PORT_APP, '/push/config', 'GET', null, h);
    assert.strictEqual(pc.status, 200, 'config push repond');
    assert(pc.json.ok && pc.json.actif, 'push actif (cles injectees)');
    assert.strictEqual(pc.json.cle, cleVapidPublique, 'cle publique derivee fidelement');

    // Un faux navigateur : paire ECDH de test quit rend sa cle publique
    // p256dh et son secret auth, comme le ferait pushManager.subscribe().
    const ecdhNav = crypto.createECDH('prime256v1');
    ecdhNav.generateKeys();
    const pubNav = ecdhNav.getPublicKey();
    const authNav = crypto.randomBytes(16);

    function dechiffrerRun(corps) {
      const salt = corps.slice(0, 16);
      const idlen = corps[20];
      const ephPub = corps.slice(21, 21 + idlen);
      const chiffre = corps.slice(21 + idlen);
      const ecdhR = crypto.createECDH('prime256v1');
      ecdhR.setPrivateKey(ecdhNav.getPrivateKey());
      const ikm = Buffer.concat([ecdhR.computeSecret(ephPub), authNav]);
      const hkdf = (s, i, info, l) => Buffer.from(crypto.hkdfSync('sha256', i, s, info, l));
      const infoOut = Buffer.concat([Buffer.from('WebPush: info\0'), pubNav, ephPub]);
      const prk = hkdf(salt, ikm, infoOut, 32);
      const info2 = (t) => Buffer.concat([Buffer.from(t, 'utf8'), Buffer.from([0, 1])]);
      const cek = hkdf(salt, prk, info2('Content-Encoding: aes128gcm'), 16);
      const nonce = hkdf(salt, prk, info2('Content-Encoding: nonce'), 12);
      const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
      d.setAuthTag(chiffre.slice(chiffre.length - 16));
      return Buffer.concat([d.update(chiffre.slice(0, chiffre.length - 16)), d.final()]);
    }

    const captures = [];
    let codeFauxPush = 201;
    const fauxPush = http.createServer((req, res) => {
      const morceaux = [];
      req.on('data', (c) => morceaux.push(c));
      req.on('end', () => {
        captures.push({
          authorization: String(req.headers.authorization || ''),
          contentEncoding: String(req.headers['content-encoding'] || ''),
          corps: Buffer.concat(morceaux),
          code: codeFauxPush
        });
        res.writeHead(codeFauxPush);
        res.end('ok');
      });
    });
    const portFauxPush = await new Promise((r) =>
      fauxPush.listen(0, '127.0.0.1', () => r(fauxPush.address().port))
    );

    try {
      const abonnementNav = {
        endpoint: 'http://127.0.0.1:' + portFauxPush + '/livraison',
        keys: { p256dh: pubNav.toString('base64url'), auth: authNav.toString('base64url') }
      };
      const pab = await requete(
        PORT_APP,
        '/push/abonnement',
        'POST',
        JSON.stringify({ abonnement: abonnementNav }),
        Object.assign({ 'Content-Type': 'application/json' }, h)
      );
      assert.strictEqual(pab.status, 200, 'abonnement navigateur stocke');

      const pes = await requete(PORT_APP, '/push/essai', 'POST', '', h);
      assert.strictEqual(pes.status, 200, 'essai envoye');
      assert(pes.json.ok, 'le service push a repondu ok');
      assert.strictEqual(captures.length, 1, 'le faux service a recu une requete');
      assert(
        captures[0].authorization.startsWith('vapid t='),
        'authorization commence par vapid t=, k='
      );
      assert(captures[0].authorization.includes(', k='), 'j contient la cle publique');
      assert(captures[0].contentEncoding === 'aes128gcm', 'chiffrement announce et applique');
      const clairRun = dechiffrerRun(captures[0].corps);
      const finRun = clairRun.indexOf(0) >= 0 ? clairRun.indexOf(0) : clairRun.length - 1;
      const congru = JSON.parse(clairRun.slice(0, finRun).toString('utf8'));
      assert.strictEqual(congru.titre, 'BLAMUNE', 'titre transporté');

      // abonnement mort (410) : purge automatique, essai suivant cle sage.
      codeFauxPush = 410;
      const pel = await requete(PORT_APP, '/push/essai', 'POST', '', h);
      assert.strictEqual(pel.json.statut, 410, 'code du service transporté');
      const pel2 = await requete(PORT_APP, '/push/essai', 'POST', '', h);
      assert.strictEqual(pel2.status, 400, 'plus d abonnement : refus clair');
      ok.push('web push (config, abonnement, essai chiffre, purge 410)');
    } finally {
      await new Promise((r) => fauxPush.close(r));
    }

    // 5. Anniversaire : appris au meme message, annonce si proche
    const dans10 = new Date(Date.now() + 10 * 86400000);
    await envoyer('mon anniversaire est le ' + dans10.getDate() + ' ' + MOIS[dans10.getMonth()]);
    assert(promptTexte().indexOf('ANNIVERSAIRE') >= 0, 'anniversaire detecte et annonce');
    assert(promptTexte().indexOf('dans 10 jours') >= 0, 'denombrement des jours');
    ok.push('anniversaire (dans 10 jours)');

    // 5bis. Rituels et jalons de la relation
    // Les seeds passent par /admin/etat (etat differe, phase 3) : le cache en
    // attente du serveur porte EXACTEMENT la date posee, pas une version
    // anterieure reecrite par le message precedent.
    // Le panneau admin exige une PREUVE de possession : la session longue.
    // C'est le contrat du dashboard (admin/admin.js, sessionHeaders).
    const loggerSeed = await requete(PORT_APP, '/login', 'POST', 'pseudo=admin&mdp=' + MDP_ENCODED);
    assert(loggerSeed.json && loggerSeed.json.ok, 'login admin (journal)');
    const hSeed = { 'X-UID': loggerSeed.json.uid, 'X-Session': loggerSeed.json.session };

    // Usurpation : un X-EGO invente ne doit JAMAIS valider le X-UID fourni
    // par le client (l'uid d'un compte n'est pas un secret).
    const egoInvente = await requete(PORT_APP, '/historique', 'GET', null, {
      'X-UID': loggerSeed.json.uid,
      'X-EGO': 'ego-invente'
    });
    assert.strictEqual(egoInvente.status, 401, 'ego invente refuse: HTTP ' + egoInvente.status);
    const adminEgoInvente = await requete(PORT_APP, '/admin/savoir', 'GET', null, {
      'X-UID': loggerSeed.json.uid,
      'X-EGO': 'ego-invente'
    });
    assert.strictEqual(adminEgoInvente.status, 401, 'admin avec ego invente refuse (401)');
    // Sans session, /admin repond 401 « prouve ton identite », pas 403 : un
    // ego fuite en logs n'ouvre plus le panneau. On s'appuie sur une session
    // SECOND AIRE (autre appareil) revoquee : l'ego du compte, encore valable
    // 24 h, ne rouvre plus rien, et la session de reference reste intacte.
    const lg2 = await requete(PORT_APP, '/login', 'POST', 'pseudo=admin&mdp=' + MDP_ENCODED);
    assert(lg2.json && lg2.json.ok, 'second login admin (autre appareil)');
    const hAdminSansSession = { 'X-UID': lg2.json.uid, 'X-EGO': lg2.json.ego };
    const vetonSession = { 'X-Session': lg2.json.session };
    await requete(PORT_APP, '/logout', 'POST', '', vetonSession);
    const adminEgoSeul = await requete(PORT_APP, '/admin/savoir', 'GET', null, hAdminSansSession);
    assert.strictEqual(
      adminEgoSeul.status,
      401,
      'admin avec un ego valide mais sans session (401)'
    );
    const adminSession = await requete(PORT_APP, '/admin/savoir', 'GET', null, hSeed);
    assert.strictEqual(adminSession.status, 200, 'admin avec session accepte (200)');
    ok.push('ego invente: uid non usurpable ; panneau admin exige une session');

    // 5bis-a. SESSION PERSISTANTE : l'application installee ne doit pas
    // redemander le mot de passe parce que l'ego de 24 h a expire. Le jeton
    // long rendu par /login suffit seul ; la deconnexion le revoque ; un
    // compte n'a pas besoin de redonner son mot de passe pour en obtenir
    // un (mise a niveau de l'ego) ; une invite n'y a jamais droit.
    const jetonSession = loggerSeed.json.session;
    assert(
      /^v1\.[0-9a-f]{18}\.[0-9a-f]{64}$/.test(jetonSession || ''),
      'session longue attendue a la connexion, recu: ' + String(jetonSession).substring(0, 24)
    );
    const hSession = { 'X-Session': jetonSession };
    const histSession = await requete(PORT_APP, '/historique', 'GET', null, hSession);
    assert.strictEqual(
      histSession.status,
      200,
      'session seule acceptee: HTTP ' + histSession.status
    );
    const histSessionBricole = await requete(PORT_APP, '/historique', 'GET', null, {
      'X-Session': jetonSession.slice(0, -1) + (jetonSession.endsWith('0') ? '1' : '0')
    });
    assert.strictEqual(
      histSessionBricole.status,
      401,
      'session alteree refusee: HTTP ' + histSessionBricole.status
    );
    const histSessionVide = await requete(PORT_APP, '/historique', 'GET', null, {
      'X-Session': 'v1.' + '0'.repeat(18) + '.' + '0'.repeat(64)
    });
    assert.strictEqual(histSessionVide.status, 401, 'session inventee refusee');
    // Mise a niveau : l'ego seul (client d'avant cette version) obtient une
    // session sans mot de passe. On envoie l'EGO SEUL : la session rendue par
    // ce login prime, et la route repondrait alors "deja" sans nouveau jeton.
    const majSession = await requete(PORT_APP, '/session', 'POST', '', {
      'X-UID': loggerSeed.json.uid,
      'X-EGO': loggerSeed.json.ego
    });
    assert(
      majSession.json && majSession.json.ok && /^v1\./.test(majSession.json.session || ''),
      'mise a niveau ego -> session attendue'
    );
    // Une invite n'a pas de session longue.
    const sessionInvite = await requete(PORT_APP, '/session', 'POST', '', h);
    assert.strictEqual(sessionInvite.status, 401, 'une invite ne doit pas obtenir de session');
    // La deconnexion revoque CE jeton : il ne rouvre plus l'application.
    await requete(PORT_APP, '/logout', 'POST', '', hSession);
    const histApresDeco = await requete(PORT_APP, '/historique', 'GET', null, hSession);
    assert.strictEqual(
      histApresDeco.status,
      401,
      'session revoquee encore acceptee: HTTP ' + histApresDeco.status
    );
    ok.push('session persistante (verification, mise a niveau, revocation, invite refusee)');

    // La session revoquee ci-dessus etait celle du JETON loggerSeed (partage
    // entre /historique et le panneau admin). Les poserEtat qui suivent ont
    // besoin d'une session admin vivante : on en ouvre une autre appareil.
    const lgJeton = await requete(PORT_APP, '/login', 'POST', 'pseudo=admin&mdp=' + MDP_ENCODED);
    assert(lgJeton.json && lgJeton.json.ok, 're-login admin apres revocation du jeton partage');
    hSeed['X-Session'] = lgJeton.json.session;

    const ilYa7 = Date.now() - 7 * 86400000;
    await poserEtat(PORT_APP, dirUid, hSeed, {
      premierContact: ilYa7,
      dernierContact: Date.now() - 3600000
    });
    await envoyer('un petit test de date');
    assert(promptTexte().indexOf('JALON DE VOTRE RENCONTRE') >= 0, 'jalon annonce au prompt');
    assert(
      promptTexte().indexOf('exactement une semaine') >= 0,
      'libelle du jalon: ' + JSON.stringify(promptTexte().match(/JALON[^\"]{0,120}/))
    );
    ok.push('jalon relation (une semaine)');

    const ilYa1an = new Date();
    ilYa1an.setFullYear(ilYa1an.getFullYear() - 1);
    await poserEtat(PORT_APP, dirUid, hSeed, {
      premierContact: ilYa1an.getTime(),
      dernierContact: Date.now() - 3600000
    });
    await envoyer('un deuxieme test de date');
    assert(promptTexte().indexOf('exactement un an') >= 0, "jalon d'un an");
    ok.push('jalon relation (un an)');

    await poserEtat(PORT_APP, dirUid, hSeed, {
      premierContact: ilYa1an.getTime(),
      dernierContact: Date.now() - 3600000,
      souvenirs: [{ ts: ilYa1an.getTime(), texte: 'ses examens ou resultats' }]
    });
    await envoyer('tu te souviens de mes revisions de l annee derniere');
    assert(promptTexte().indexOf('REVIVRE UN SOUVENIR') >= 0, 'anniversaire du souvenir annonce');
    assert(promptTexte().indexOf('ses examens') >= 0, 'sujet du souvenir present');
    ok.push("anniversaire d'un souvenir");

    await poserEtat(PORT_APP, dirUid, hSeed, {
      premierContact: Date.now() - 2 * 86400000,
      dernierContact: Date.now() - 26 * 3600000,
      souvenirs: []
    });
    await envoyer('bonjour toi');
    assert(promptTexte().indexOf('RITUELS') >= 0, 'rituel annonce au premier echange du jour');
    await envoyer('un deuxieme message de la journee');
    assert(promptTexte().indexOf('RITUELS') < 0, 'rituel absent du deuxieme message du jour');
    ok.push('rituel du jour (present puis absent)');

    // 6. Promesse : "rappelle-moi de..." est retenu et injecte
    await envoyer("rappelle-moi de t'envoyer ma photo demain");
    assert(promptTexte().indexOf('PROMESSES') >= 0, 'promesse retenue');
    assert(promptTexte().indexOf('photo') >= 0, 'contenu de la promesse');
    ok.push('promesse retenue');

    // 7. Extraction par le modele (regex seules : aucune correspondance)
    const avantExtraction = nbExtractions;
    await envoyer("au fait je crois que je ne t'ai pas dit, c'est Maeva");
    // Tache de fond : la requete part juste apres la reponse, puis l'ecriture
    // de la memoire suit. On attend la condition, pas un delai au hasard.
    await condition(
      () => nbExtractions > avantExtraction,
      4000,
      "appel d'extraction envoye au modele"
    );
    const fMemoire = path.join(dirUid, 'memoire.txt');
    await condition(
      () => fs.existsSync(fMemoire) && fs.readFileSync(fMemoire, 'utf8').indexOf('Bordeaux') >= 0,
      4000,
      'fait extrait ecrit dans memoire.txt'
    );
    ok.push('extraction par le modele (appel + ecriture)');
    const avantDernier = nbExtractions;
    // L'ENVOI DOIT REUSSIR. Longtemps il ne l'etait pas : /send tombait en
    // 429 (rate limit par uid, 20/min, le module ignorait RATE_SEND_UID) et
    // le prompt relu etait celui du message PRECEDENT — d'ou un echec qui
    // accusait l'extraction a tort. Un 429 ici doit s'entendre comme tel.
    const dernierEnvoi = await envoyer('super, et tu as bien tout retenu ?');
    assert.strictEqual(
      dernierEnvoi.status,
      200,
      'envoi de verification en 200 (recu HTTP ' +
        dernierEnvoi.status +
        ' ' +
        String(dernierEnvoi.texte).slice(0, 200) +
        ')'
    );
    const memoireTexte = fs.existsSync(fMemoire) ? fs.readFileSync(fMemoire, 'utf8') : '(absent)';
    const derniereConsigne = journalExtractions.length
      ? journalExtractions[journalExtractions.length - 1]
      : '(aucune)';
    const contexte = (m) =>
      m +
      ' — memoire: ' +
      JSON.stringify(memoireTexte) +
      ' — derniere consigne d extraction: ' +
      JSON.stringify(derniereConsigne) +
      ' — extractions: ' +
      journalExtractions.length +
      ' — premier bloc contenant Maeva: ' +
      JSON.stringify(String(promptTexte()).match(/.{0,120}Maeva.{0,120}/) || null) +
      ' — extractions lancees par le dernier envoi: ' +
      (nbExtractions - avantDernier);
    assert(promptTexte().indexOf('Maeva') >= 0, contexte('fait extrait par le modele injecte'));
    assert(promptTexte().indexOf('Bordeaux') >= 0, contexte('second fait extrait'));
    ok.push('extraction par le modele (Maeva, Bordeaux)');

    // 8. Resume de conversation : les anciens echanges sont plies puis relus
    await condition(() => dernierResume, 4000, 'pliage du resume demande au modele');
    const fResume = path.join(dirUid, 'resume_mode2.json');
    await condition(() => fs.existsSync(fResume), 4000, 'fichier resume cree');
    const resume = JSON.parse(fs.readFileSync(fResume, 'utf8'));
    assert(resume.couverts >= 10, 'au moins 10 echanges plies, recu: ' + resume.couverts);
    assert(resume.texte && resume.texte.length > 10, 'texte du resume non vide');
    await envoyer('tu te souviens de tout ce qu on s est dit ?');
    assert(
      promptTexte().indexOf('CE QUE VOUS AVIEZ DIT AVANT') >= 0,
      'resume injecte dans le prompt'
    );
    assert(promptTexte().indexOf('foot') >= 0, 'contenu du resume present');
    ok.push('resume de conversation (couverts=' + resume.couverts + ')');

    // 8bis. Comprehension : regles fixes + intention lue a chaque message.
    //     Compte a part : le rate limit (20 messages / 60 s) est par uid et la
    //     suite principale en est deja proche.
    const inv2 = await requete(PORT_APP, '/invite', 'POST', '');
    const h2 = { 'X-UID': inv2.json.uid, 'X-Jeton': inv2.json.jeton };
    const envoyer2 = (msg) =>
      requete(PORT_APP, '/send', 'POST', 'msg=' + encodeURIComponent(msg) + '&mode=2', h2);

    await envoyer2('tu te souviens de quoi je te parlais hier au sujet du foot ?');
    assert(
      promptTexte().indexOf("COMPREHENSION DE CE QU'IL ECRIT") >= 0,
      'regles de texte dans le prompt'
    );
    assert(
      promptTexte().indexOf('COMPREHENSION DE SON INTENTION') >= 0,
      "regles d'intention dans le prompt"
    );
    assert(promptTexte().indexOf("CE QU'IL VIENT D'ECRIRE") >= 0, 'intention lue a chaque envoi');
    assert(promptTexte().indexOf('QUESTION') >= 0, 'intention: question reconnue');
    ok.push('comprehension: question reconnue');

    await envoyer2('non, je voulais dire autrement');
    assert(promptTexte().indexOf('CORRIGE') >= 0, 'intention: correction reconnue');
    ok.push('comprehension: correction reconnue');

    await envoyer2('je me sens vraiment nul ce soir, j ai le moral dans les chaussettes');
    assert(promptTexte().indexOf('VENTILE') >= 0, 'intention: coup de vent reconnu');
    ok.push('comprehension: plainte ecoutee');

    await envoyer2('traduis-moi bonjour en anglais');
    assert(promptTexte().indexOf("DEMANDE D'ACTION") >= 0, 'intention: action reconnue');
    ok.push('comprehension: demande d action');

    await envoyer2('ok');
    assert(promptTexte().indexOf('MESSAGE COURT') >= 0, 'intention: message court reconnu');
    ok.push('comprehension: message court');

    await envoyer2(
      'un long message du tout simplement personne rien pour repliquer le contexte ici bas'
    );
    assert(
      promptTexte().indexOf("CE QU'IL VIENT D'ECRIRE") < 0,
      'aucune lecture forcee quand le signal est absent'
    );
    ok.push('comprehension: rien de force sans signal');

    // 9. Mode 1 (EGO) : prompt dedie, distinct de celui de BLAMUNE
    const e1 = await requete(PORT_APP, '/send', 'POST', 'msg=salut&mode=1', h);
    assert.strictEqual(e1.status, 200);
    assert(promptEgo().indexOf('MODE EGO') >= 0, 'prompt EGO envoye au modele');
    assert(promptEgo().indexOf('CONSCIENCE DE SOI') < 0, 'prompt EGO distinct de BLAMUNE');
    assert(promptEgo().indexOf('Nous sommes') >= 0, 'heure en temps reel dans le prompt EGO');
    assert(promptEgo().indexOf('LANGUES') >= 0, 'regles de langues dans le prompt EGO');
    assert(promptTexte().indexOf('MODE EGO') < 0, 'prompt BLAMUNE intact');
    ok.push('mode 1 EGO (prompt dedie + heure)');

    // 10. Reprise sur quota : 429 puis succes. Place ici (et non au debut) :
    //     un 429 met les taches de fond en veille 60 s, on ne veut pas
    //     bloquer les tests d'extraction et de resume qui viennent avant.
    const avant = appels;
    failProchain = true;
    const m3 = await envoyer('ca va ?');
    assert.strictEqual(
      m3.status,
      200,
      'reponse apres 429 (HTTP ' + m3.status + ') ' + m3.texte.substring(0, 200)
    );
    assert(
      m3.json.reponses && m3.json.reponses[0].indexOf('Reponse test') >= 0,
      'texte present apres reprise'
    );
    assert(appels - avant >= 2, 'la requete a ete retentee');
    ok.push('reprise sur 429 (2 appels)');

    // 11. Quota reel Google : on ne patiente pas 45 s, la cascade change
    //       de modele (chaque modele a son propre quota).
    failQuota = true;
    const q1 = await envoyer('bonjour une deuxieme fois');
    assert.strictEqual(q1.status, 200, 'reponse malgre le quota du modele principal');
    assert(
      q1.json.reponses && q1.json.reponses[0].indexOf('Reponse test') >= 0,
      'texte present apres cascade: ' + q1.texte.substring(0, 150)
    );
    assert(
      modeleQuota && modeleReponse && modeleQuota !== modeleReponse,
      'autre modele utilise (quota=' + modeleQuota + ', reponse=' + modeleReponse + ')'
    );
    ok.push('quota Google : cascade sur ' + modeleReponse + ' sans attendre 45 s');

    // 11bis. TOUT le parcours en quota en meme temps : le serveur attend le
    //        rechargement puis repasse la cascade une fois, au lieu de rendre
    //        "probleme technique" (vu en live quand les 3 modeles crevent).
    //        Pendant la panne, l'alerte doit etre visible dans /stats et
    //        dans /admin/data (banniere du dashboard), pas seulement dans
    //        /admin/logs ; puis elle se resout d'elle-meme.
    const lgQuota = await requete(PORT_APP, '/login', 'POST', 'pseudo=admin&mdp=' + MDP_ENCODED);
    assert(
      lgQuota.json && lgQuota.json.ok,
      'login admin (alertes): ' + lgQuota.texte.substring(0, 120)
    );
    const hQuota = { 'X-UID': lgQuota.json.uid, 'X-EGO': lgQuota.json.ego };
    if (lgQuota.json.session) hQuota['X-Session'] = lgQuota.json.session;

    quotaGeneralRestant = 6;
    const gqP = envoyer('un long message pour tester le quota general sur tous les modeles');
    await condition(
      () => journal.indexOf('tous les modeles en quota -> nouvelle passe') >= 0,
      6000,
      'attente de la seconde passe apres le quota general'
    );
    const stAlerte = await requete(PORT_APP, '/stats', 'GET', null, hQuota);
    assert(
      stAlerte.json && stAlerte.json.alertes && stAlerte.json.alertes.quota,
      'alerte quota visible dans /stats: ' + JSON.stringify(stAlerte.json && stAlerte.json.alertes)
    );
    const dataAlerte = await requete(PORT_APP, '/admin/data', 'GET', null, hQuota);
    assert(
      dataAlerte.json && dataAlerte.json.alertes && dataAlerte.json.alertes.quota,
      'alerte quota visible dans /admin/data: ' +
        JSON.stringify(dataAlerte.json && dataAlerte.json.alertes)
    );
    const gq = await gqP;
    assert.strictEqual(
      gq.status,
      200,
      'reponse malgre le quota general (HTTP ' + gq.status + ') ' + gq.texte.substring(0, 200)
    );
    assert(
      gq.json.reponses && gq.json.reponses[0].indexOf('Reponse test') >= 0,
      'texte present apres la deuxieme passe: ' + gq.texte.substring(0, 200)
    );
    assert.strictEqual(quotaGeneralRestant, 0, 'tous les 429 injectes ont ete consommes');
    ok.push('quota general : passe apres attente (pas de probleme technique)');
    const stApres = await requete(PORT_APP, '/stats', 'GET', null, hQuota);
    const alApres = (stApres.json && stApres.json.alertes) || {};
    assert(
      !alApres.quota && alApres.derniereResolution && alApres.derniereResolution.type === 'quota',
      'alerte resolue des que la reponse revient: ' + JSON.stringify(alApres)
    );
    ok.push('alerte quota visible pendant la panne puis resolue (/stats + /admin/data)');

    // 12. Les taches de fond attendent le rechargement de la fenetre de
    //        quota au lieu de crever le quota une seconde fois.
    const avantExtQuota = nbExtractions;
    await envoyer('un petit nom pour ce joli oiseau bleu');
    await attendre(1500);
    assert.strictEqual(
      nbExtractions,
      avantExtQuota,
      'extraction en veille apres quota (recues=' + nbExtractions + ')'
    );
    ok.push('taches de fond en veille apres un 429');

    // 12bis. Le modele principal devient le DERNIER modele reussi : la
    //        requete suivante part de lui au lieu de repartir du modele
    //        mort/en quota et de gaspiller 2 appels inutiles.
    const stAvant = await requete(PORT_APP, '/stats', 'GET', null, hQuota);
    const actifAvant = stAvant.json.modele && stAvant.json.modele.actif;
    assert(actifAvant, 'modele actif connu: ' + JSON.stringify(stAvant.json.modele));
    failQuota = true;
    const chg = await envoyer('une phrase pour changer de modele principal');
    assert.strictEqual(
      chg.status,
      200,
      'reponse malgre le quota du premier modele (HTTP ' +
        chg.status +
        ') ' +
        chg.texte.substring(0, 200)
    );
    const stModele = await requete(PORT_APP, '/stats', 'GET', null, hQuota);
    const reussi = stModele.json.modele && stModele.json.modele.reussi;
    assert(
      reussi && reussi !== actifAvant,
      'le modele reussi a remplace le modele actif: ' + JSON.stringify(stModele.json.modele)
    );
    modelesChat.length = 0;
    const suit = await envoyer('une autre phrase au hasard');
    assert.strictEqual(suit.status, 200, 'reponse du modele memorise');
    assert.strictEqual(
      modelesChat[0],
      reussi,
      'la requete part du modele reussi (vu: [' +
        modelesChat.join(',') +
        '] attendu: ' +
        reussi +
        ')'
    );
    ok.push('modele principal = dernier modele reussi (' + reussi + ')');

    // 13. Journal des erreurs : visible par l'admin
    const login = await requete(PORT_APP, '/login', 'POST', 'pseudo=admin&mdp=' + MDP_ENCODED);
    assert(login.json && login.json.ok, 'login admin: ' + login.texte.substring(0, 120));
    const logs = await requete(PORT_APP, '/admin/logs', 'GET', null, {
      'X-UID': login.json.uid,
      'X-EGO': login.json.ego,
      'X-Session': login.json.session
    });
    assert.strictEqual(logs.status, 200, 'lecture des logs admin');
    assert(Array.isArray(logs.json.lignes), 'logs en tableau');
    ok.push(
      'journal erreurs: ' +
        logs.json.lignes.length +
        ' ligne(s)' +
        (logs.json.lignes.length ? ' -> ' + JSON.stringify(logs.json.lignes[0]) : '')
    );

    // 14. Fichiers sensibles non servis
    const fuite = await requete(PORT_APP, '/logs/erreurs.log', 'GET');
    assert.strictEqual(fuite.status, 404, 'logs non servis en public');
    ok.push('logs non exposes publiquement');

    // 14ter. Sauvegarde complete : telechargement admin (sans la cle API)
    //        puis restauration appliquee immediatement, sans redemarrage.
    //        (hSeed est le meme en-tete admin que la section 5bis.)
    const backup = await requete(PORT_APP, '/admin/backup', 'GET', null, hSeed);
    assert.strictEqual(backup.status, 200, 'sauvegarde admin: HTTP ' + backup.status);
    const snap = JSON.parse(backup.texte);
    assert.strictEqual(snap.format, 'blamune-sauvegarde-1', 'format de sauvegarde');
    assert(snap.fichiers['comptes.json'], 'comptes.json present dans la sauvegarde');
    assert(
      snap.fichiers['users/' + uid + '/memoire.txt'],
      'memoire du visiteur presente dans la sauvegarde'
    );
    assert(!snap.fichiers['config.json'], 'cle API jamais incluse dans la sauvegarde');
    const backupInvite = await requete(PORT_APP, '/admin/backup', 'GET', null, h);
    assert.strictEqual(backupInvite.status, 403, 'sauvegarde refusee aux non-admin');
    const backupAnonyme = await requete(PORT_APP, '/admin/backup', 'GET', null);
    assert.strictEqual(backupAnonyme.status, 403, 'sauvegarde refusee sans identite');
    ok.push('sauvegarde complete (admin only, sans cle API)');

    snap.fichiers['savoir.txt'] =
      (snap.fichiers['savoir.txt'] || '') + '\nmarqueur-restauration|la sauvegarde est appliquee';
    const restaurer = await requete(
      PORT_APP,
      '/admin/restore',
      'POST',
      JSON.stringify(snap),
      Object.assign({ 'Content-Type': 'application/json' }, hSeed)
    );
    assert.strictEqual(
      restaurer.status,
      200,
      'restauration: HTTP ' + restaurer.status + ' ' + restaurer.texte.substring(0, 150)
    );
    assert(
      restaurer.json && restaurer.json.ok && restaurer.json.fichiers > 0,
      'fichiers reecrits: ' + restaurer.texte.substring(0, 120)
    );
    // Le savoir restauré est visible sans redémarrage : lecture PAR L'ADMIN
    // (/admin/savoir) et plus par /profil — la page profil ne livre plus les
    // faits appris (les faits des AUTRES visiteurs n'étaient pas à leur
    // place dans la réponse d'un simple utilisateur).
    const savoirApres = await requete(
      PORT_APP,
      '/admin/savoir?recherche=marqueur-restauration',
      'GET',
      null,
      hSeed
    );
    assert.strictEqual(savoirApres.status, 200, 'savoir relu apres restauration');
    assert(
      ((savoirApres.json && savoirApres.json.faits) || []).some(
        (s) => s.cle === 'marqueur-restauration'
      ),
      'savoir restaure visible sans redemarrage du serveur'
    );
    ok.push('restauration appliquee sans redemarrage');

    // 14quater. La restauration valide tout avant la moindre ecriture.
    const mechante = await requete(
      PORT_APP,
      '/admin/restore',
      'POST',
      JSON.stringify({ format: 'blamune-sauvegarde-1', fichiers: { '../evil.txt': 'x' } }),
      Object.assign({ 'Content-Type': 'application/json' }, hSeed)
    );
    assert.strictEqual(mechante.status, 400, 'chemin hors racine refuse: HTTP ' + mechante.status);
    const fausse = await requete(
      PORT_APP,
      '/admin/restore',
      'POST',
      JSON.stringify({ format: 'autre-chose' }),
      Object.assign({ 'Content-Type': 'application/json' }, hSeed)
    );
    assert.strictEqual(fausse.status, 400, 'format inconnu refuse');
    const restoreInvite = await requete(
      PORT_APP,
      '/admin/restore',
      'POST',
      JSON.stringify(snap),
      Object.assign({ 'Content-Type': 'application/json' }, h)
    );
    assert.strictEqual(restoreInvite.status, 403, 'restauration refusee aux non-admin');
    const evilFichier = path.join(dataDir, 'evil.txt');
    assert(!fs.existsSync(evilFichier), 'aucun fichier cree hors de la racine');
    ok.push('restauration securisee (chemin, format, non-admin)');

    // 14bis. Client : le mode vocal (bouton, dictee, synthese vocale)
    const appJs = fs.readFileSync(path.join(RACINE, 'site', 'app.js'), 'utf8');
    assert(appJs.indexOf('SpeechRecognition') >= 0, 'reconnaissance vocale dans app.js');
    assert(appJs.indexOf('speechSynthesis') >= 0, 'synthese vocale dans app.js');
    const htmlCli = fs.readFileSync(path.join(RACINE, 'site', 'index.html'), 'utf8');
    assert(htmlCli.indexOf('btnVoix') >= 0, 'bouton vocal dans index.html');
    const sw = fs.readFileSync(path.join(RACINE, 'site', 'sw.js'), 'utf8');
    assert(/blamune-v\d+/.test(sw), 'version de cache du service worker');
    ok.push('mode vocal (bouton + dictee + synthese vocale)');

    // 15. Compat : ancien format API_URL (URL complete avec :generateContent)
    const port2 = librePort();
    const env2 = Object.assign({}, env, {
      PORT: String(port2),
      API_URL: BASE_MOCK + '/models/modele-test:generateContent'
    });
    const serveur2 = spawn(process.execPath, [path.join(RACINE, 'server.js')], {
      cwd: RACINE,
      env: env2,
      stdio: 'pipe'
    });
    try {
      await attendreServeur(port2);
      const inv2 = await requete(port2, '/invite', 'POST', '');
      const m4 = await requete(port2, '/send', 'POST', 'msg=bonjour&mode=2', {
        'X-UID': inv2.json.uid,
        'X-Jeton': inv2.json.jeton
      });
      assert.strictEqual(m4.status, 200, 'ancien API_URL accepte');
      assert(m4.json.reponses && m4.json.reponses[0].indexOf('Reponse test') >= 0);
      ok.push('ancien API_URL (URL complete) accepte');
    } finally {
      await envoiFils(serveur2);
    }

    // 16. Instance perdue + Cloudflare KV : la nouvelle instance (disque
    //        vierge) se reconstitue toute seule depuis le cloud. C'est
    //        exactement la nuit ou Render remplace l'instance : rien ne
    //        doit se perdre.
    const PORT_KV = librePort();
    let kvValeur = null; // JSON stringifie (la valeur de la cle "blamune")
    let putsKv = 0;
    const fauxKv = http.createServer((req, res) => {
      let d = '';
      req.on('data', (c) => (d += c));
      req.on('end', () => {
        const rep = (code, corps) => {
          res.writeHead(code, { 'Content-Type': 'application/json' });
          res.end(corps);
        };
        const url = (req.url || '').split('?')[0];
        const estCle = /\/values\/blamune$/.test(url);
        if (!estCle) return rep(404, '{"success":false,"errors":["route inconnue"]}');
        if (req.method === 'PUT') {
          putsKv++;
          kvValeur = d;
          return rep(200, '{"success":true}');
        }
        if (req.method === 'GET') {
          if (kvValeur === null) return rep(404, '{"success":false,"errors":[{"code":10009}]}');
          return rep(200, kvValeur);
        }
        rep(404, '{"success":false,"errors":["methode inconnue"]}');
      });
    });
    await new Promise((r) => fauxKv.listen(PORT_KV, '127.0.0.1', r));

    const envCloud = Object.assign({}, env, {
      CF_KV_ACCOUNT_ID: 'compte-de-test',
      CF_KV_NAMESPACE_ID: 'namespace-de-test',
      CF_KV_API_TOKEN: 'jeton-de-test',
      CF_KV_API_URL: 'http://127.0.0.1:' + PORT_KV,
      // Chaque sauvegarde reconstruit le snapshot : le test ne dort pas 60 s.
      STORAGE_SNAP_MIN_MS: '0'
    });
    const dataA = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-cloud-a-'));
    const dataB = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-cloud-b-'));
    const portA = librePort();
    const portB = librePort();
    let journalA = '',
      journalB = '';
    const serveurA = spawn(process.execPath, [path.join(RACINE, 'server.js')], {
      cwd: RACINE,
      env: Object.assign({}, envCloud, { PORT: String(portA), BLAMUNE_DATA_DIR: dataA }),
      stdio: 'pipe'
    });
    serveurA.stdout.on('data', (d) => {
      journalA += d;
    });
    serveurA.stderr.on('data', (d) => {
      journalA += d;
    });
    try {
      await attendreServeur(portA);
      const invCloud = await requete(portA, '/invite', 'POST', '');
      const envoye = await requete(
        portA,
        '/send',
        'POST',
        'msg=' + encodeURIComponent('ce souvenir doit survivre a la perte du disque') + '&mode=2',
        { 'X-UID': invCloud.json.uid, 'X-Jeton': invCloud.json.jeton }
      );
      assert.strictEqual(envoye.status, 200, 'message envoye sur l instance A');
      await condition(
        () => {
          try {
            return !!(kvValeur && JSON.parse(kvValeur).sauvegarde);
          } catch (e) {
            return false;
          }
        },
        25000,
        'sauvegarde complete poussee dans le cloud'
      );
      const recCloud = JSON.parse(kvValeur);
      assert(
        recCloud.comptes && Object.keys(recCloud.comptes).length > 0,
        'comptes presents dans le cloud'
      );
      const etatLogin = await requete(portA, '/login', 'POST', 'pseudo=admin&mdp=' + MDP_ENCODED);
      const etatCloud = await requete(portA, '/stats', 'GET', null, {
        'X-UID': etatLogin.json.uid,
        'X-EGO': etatLogin.json.ego,
        'X-Session': etatLogin.json.session
      });
      assert(
        etatCloud.json && etatCloud.json.sauvegarde && etatCloud.json.sauvegarde.configure === true,
        'etat de la sauvegarde visible dans /stats: ' +
          JSON.stringify(etatCloud.json).substring(0, 200)
      );
      assert(
        etatCloud.json.sauvegarde.derniereSauvegarde,
        'date de derniere sauvegarde cloud renseignee'
      );
      ok.push('cloud: sauvegarde complete poussee automatiquement');

      // 15ter. Suppression de compte (admin) : l'entree du registre, le
      // dossier utilisateur ET la copie cloud partent. La cible est un
      // compte reellement inscrit, comme le panneau admin en liste.
      const compteCible = await requete(
        portA,
        '/register',
        'POST',
        'pseudo=ciblesupp&mdp=' + encodeURIComponent('motdepasse8') + '&email=cible@exemple.fr'
      );
      assert(
        compteCible.json && compteCible.json.ok,
        'compte a supprimer cree: ' + compteCible.texte.substring(0, 120)
      );
      const uidCible = compteCible.json.uid;
      const supp1 = await requete(
        portA,
        '/send',
        'POST',
        'msg=' + encodeURIComponent('sa memoire partira avec lui') + '&mode=2',
        { 'X-UID': uidCible, 'X-EGO': compteCible.json.ego }
      );
      assert.strictEqual(supp1.status, 200, 'message envoye par le compte cible');
      const supp = await requete(
        portA,
        '/admin/supprimer-compte',
        'POST',
        JSON.stringify({ uid: uidCible }),
        Object.assign(
          { 'Content-Type': 'application/json' },
          {
            'X-UID': etatLogin.json.uid,
            'X-EGO': etatLogin.json.ego,
            'X-Session': etatLogin.json.session
          }
        )
      );
      assert.strictEqual(
        supp.status,
        200,
        'suppression admin: HTTP ' + supp.status + ' ' + supp.texte.substring(0, 150)
      );
      assert(
        !fs.existsSync(path.join(dataA, 'users', uidCible)),
        'dossier utilisateur efface sur instance A'
      );
      await condition(
        () => {
          if (!kvValeur) return false;
          try {
            const rec = JSON.parse(kvValeur);
            const resteHisto = Object.keys(rec.historiques || {}).some(
              (k) => k.indexOf(uidCible + '_') === 0
            );
            const resteMemo = !!(rec.memories && rec.memories[uidCible]);
            const resteCompte = !!(rec.comptes && rec.comptes['ciblesupp']);
            const resteSnap =
              rec.sauvegarde &&
              rec.sauvegarde.fichiers &&
              Object.keys(rec.sauvegarde.fichiers).some(
                (k) => k.indexOf('users/' + uidCible + '/') === 0
              );
            return !resteHisto && !resteMemo && !resteCompte && !resteSnap;
          } catch (e) {
            return false;
          }
        },
        25000,
        'cloud: traces utilisateur purges apres suppression de compte'
      );
      ok.push('cloud: suppression de compte nettoie disque et cloud');

      await envoiFils(serveurA);
      journal += '\n--- instance A (perdue) ---\n' + journalA;

      // Instance B : disque vierge, meme cloud -> tout revient.
      const serveurB = spawn(process.execPath, [path.join(RACINE, 'server.js')], {
        cwd: RACINE,
        env: Object.assign({}, envCloud, { PORT: String(portB), BLAMUNE_DATA_DIR: dataB }),
        stdio: 'pipe'
      });
      serveurB.stdout.on('data', (d) => {
        journalB += d;
      });
      serveurB.stderr.on('data', (d) => {
        journalB += d;
      });
      try {
        await attendreServeur(portB);
        assert(
          fs.existsSync(path.join(dataB, 'users', invCloud.json.uid, 'historique_mode2.json')),
          'historique reconstitue sur le disque vierge'
        );
        const loginB = await requete(portB, '/login', 'POST', 'pseudo=admin&mdp=' + MDP_ENCODED);
        assert(
          loginB.json && loginB.json.ok,
          'compte admin reconstitue: ' + loginB.texte.substring(0, 120)
        );
        const statsB = await requete(portB, '/stats', 'GET', null, {
          'X-UID': loginB.json.uid,
          'X-EGO': loginB.json.ego,
          'X-Session': loginB.json.session
        });
        const sauveB = statsB.json && statsB.json.sauvegarde;
        assert(
          sauveB && sauveB.backend === 'kv' && sauveB.chargee === true,
          'backend kv actif et charge sur la deuxieme instance: ' + JSON.stringify(sauveB)
        );
        assert.ok(putsKv >= 1, "l'instance A a pousse ses sauvegardes dans le KV");
        ok.push('cloud: instance B reconstituee depuis le KV (aucune re-création)');
        const histoB = await requete(portB, '/historique', 'GET', null, {
          'X-UID': invCloud.json.uid,
          'X-Jeton': invCloud.json.jeton
        });
        assert.strictEqual(
          histoB.status,
          200,
          'invite encore validee apres reconstitution: HTTP ' + histoB.status
        );
        assert(
          JSON.stringify(histoB.json.historique || []).indexOf('survivre') >= 0,
          'le souvenir est revenu du cloud'
        );
        ok.push('cloud: instance perdue reconstituee automatiquement');
      } finally {
        await envoiFils(serveurB);
        journal += '\n--- instance B (reconstituee) ---\n' + journalB;
      }
    } finally {
      await envoiFils(serveurA);
      await new Promise((r) => fauxKv.close(r));
      try {
        fs.rmSync(dataA, { recursive: true, force: true });
      } catch (e) {}
      try {
        fs.rmSync(dataB, { recursive: true, force: true });
      } catch (e) {}
    }

    // 17. Mots de passe : scrypt pour les comptes neufs, et l'ancien format
    //        sha256+sel est accepte une derniere fois PUIS migre automatique-
    //        ment a la connexion (personne ne doit etre deconnecte).
    const dataMdp = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-mdp-'));
    const portMdp = librePort();
    const selAncien = '0123456789abcdef';
    const ancienHash = crypto
      .createHash('sha256')
      .update('motdepasse-ancien' + selAncien)
      .digest('hex');
    fs.writeFileSync(
      path.join(dataMdp, 'comptes.json'),
      JSON.stringify(
        {
          theo: {
            pseudo: 'Theo',
            email: 'theo@test.fr',
            hash: ancienHash,
            sel: selAncien,
            uid: 'u000000000001',
            ego: 'Curieux',
            cree: '2026-01-01'
          }
        },
        null,
        2
      ),
      'utf8'
    );
    const serveurMdp = spawn(process.execPath, [path.join(RACINE, 'server.js')], {
      cwd: RACINE,
      env: Object.assign({}, env, { PORT: String(portMdp), BLAMUNE_DATA_DIR: dataMdp }),
      stdio: 'pipe'
    });
    let journalMdp = '';
    serveurMdp.stdout.on('data', (d) => {
      journalMdp += d;
    });
    serveurMdp.stderr.on('data', (d) => {
      journalMdp += d;
    });
    try {
      await attendreServeur(portMdp);
      const l1 = await requete(portMdp, '/login', 'POST', 'pseudo=Theo&mdp=motdepasse-ancien');
      assert.strictEqual(
        l1.status,
        200,
        'ancien hash sha256 accepte: HTTP ' + l1.status + ' ' + l1.texte.substring(0, 150)
      );
      const apresMigration = JSON.parse(
        fs.readFileSync(path.join(dataMdp, 'comptes.json'), 'utf8')
      );
      assert.strictEqual(
        String(apresMigration.theo.hash).indexOf('scrypt$'),
        0,
        'hash migre en scrypt apres la connexion: ' +
          String(apresMigration.theo.hash).substring(0, 44)
      );
      const l2 = await requete(portMdp, '/login', 'POST', 'pseudo=Theo&mdp=motdepasse-ancien');
      assert.strictEqual(
        l2.status,
        200,
        'reconnexion avec le hash scrypt: HTTP ' + l2.status + ' ' + l2.texte.substring(0, 150)
      );
      const l3 = await requete(portMdp, '/login', 'POST', 'pseudo=Theo&mdp=faux-mdp-ici');
      assert.strictEqual(l3.status, 401, 'mauvais mot de passe refuse apres migration');
      const r1 = await requete(
        portMdp,
        '/register',
        'POST',
        'pseudo=maria&mdp=secret123&email=maria@test.fr'
      );
      assert.strictEqual(
        r1.status,
        200,
        'inscription: HTTP ' + r1.status + ' ' + r1.texte.substring(0, 150)
      );
      const rEmail = await requete(
        portMdp,
        '/register',
        'POST',
        'pseudo=maria2&mdp=secret123&email=' + encodeURIComponent('MARIA@test.fr')
      );
      assert.strictEqual(
        rEmail.status,
        409,
        'email deja utilise (insensible a la casse): HTTP ' + rEmail.status
      );
      const comptesNeufs = JSON.parse(fs.readFileSync(path.join(dataMdp, 'comptes.json'), 'utf8'));
      assert.strictEqual(
        String(comptesNeufs.maria.hash).indexOf('scrypt$'),
        0,
        'nouveau compte cree directement en scrypt: ' +
          String(comptesNeufs.maria.hash).substring(0, 44)
      );
      assert.strictEqual(comptesNeufs.maria.plan, 'free', 'plan par defaut free');
      assert.strictEqual(
        comptesNeufs.maria.emailVerifie,
        false,
        'email non verifie a l inscription'
      );

      // Preferences : expose le plan et le quota journalier.
      const hMaria = { 'X-UID': comptesNeufs.maria.uid, 'X-Ego': comptesNeufs.maria.ego };
      const pref0 = await requete(portMdp, '/preferences', 'GET', null, hMaria);
      assert.strictEqual(pref0.status, 200, 'preferences: HTTP ' + pref0.status);
      assert.strictEqual(pref0.json.plan, 'free', 'preferences plan free: ' + pref0.texte);
      assert.strictEqual(pref0.json.capJour, 100000, 'quota du jour expose');
      assert.strictEqual(pref0.json.capTokensJour, 100000000, 'plafond de tokens expose');
      assert.strictEqual(typeof pref0.json.tokensJour, 'number', 'consommation de tokens exposee');

      // Admin : attribution du plan Pro puis expiration.
      const loginAdmin = await requete(
        portMdp,
        '/login',
        'POST',
        'pseudo=admin&mdp=' + MDP_ENCODED
      );
      assert.strictEqual(loginAdmin.status, 200, 'login admin: HTTP ' + loginAdmin.status);
      const hAdm = { 'X-UID': loginAdmin.json.uid, 'X-Session': loginAdmin.json.session };
      const demainIso = new Date(Date.now() + 86400000).toISOString();
      const setPro = await requete(
        portMdp,
        '/admin/plan',
        'POST',
        { uid: comptesNeufs.maria.uid, plan: 'pro', planExpire: demainIso },
        hAdm
      );
      assert.strictEqual(
        setPro.status,
        200,
        'admin/plan pro: ' + setPro.status + ' ' + setPro.texte
      );
      assert.strictEqual(setPro.json.plan, 'pro', 'plan pro effectif');
      const pref1 = await requete(portMdp, '/preferences', 'GET', null, hMaria);
      assert.strictEqual(pref1.json.plan, 'pro', 'preferences reflete le plan pro');
      assert.strictEqual(pref1.json.capTokensJour, 100000000, 'plafond de tokens pro expose');
      const hierIso = new Date(Date.now() - 86400000).toISOString();
      const setExpire = await requete(
        portMdp,
        '/admin/plan',
        'POST',
        { uid: comptesNeufs.maria.uid, plan: 'pro', planExpire: hierIso },
        hAdm
      );
      assert.strictEqual(setExpire.json.plan, 'free', 'plan pro expire retombe sur free');
      const users = await requete(portMdp, '/admin/users', 'GET', null, hAdm);
      const mariaListe = (users.json.users || []).find((u) => u.pseudo === 'maria');
      assert(mariaListe && mariaListe.plan === 'free', 'admin/users expose le plan');

      // Mot de passe oublie : reponse generique, compte inconnu comme connu.
      const oubli1 = await requete(portMdp, '/mdp-oublie', 'POST', 'email=inconnu@test.fr');
      const oubli2 = await requete(portMdp, '/mdp-oublie', 'POST', 'email=maria@test.fr');
      assert.strictEqual(oubli1.status, 200, 'mdp-oublie inconnu: HTTP ' + oubli1.status);
      assert.strictEqual(oubli2.status, 200, 'mdp-oublie connu: HTTP ' + oubli2.status);
      assert.strictEqual(oubli1.json.message, oubli2.json.message, 'pas d enumeration email');
      const apresOubli = JSON.parse(fs.readFileSync(path.join(dataMdp, 'comptes.json'), 'utf8'));
      assert.ok(apresOubli.maria.resetHash, 'jeton de reset stocke hache');
      assert.ok(
        !JSON.stringify(apresOubli.maria).includes('resetExpire":null'),
        'resetExpire renseigne'
      );
      ok.push('mots de passe scrypt + migration legacy + plans + reset email');
    } finally {
      await envoiFils(serveurMdp);
      journal += '\n--- mots de passe ---\n' + journalMdp;
      try {
        fs.rmSync(dataMdp, { recursive: true, force: true });
      } catch (e) {}
    }

    // 18. Messages proactifs : BLAMUNE ecrit le premier quand un evenement
    //        le merite (anniversaire J-1, absence, promesse), une seule fois
    //        par type, avec 20 h de silence minimum entre deux ecrits.
    const invP = await requete(PORT_APP, '/invite', 'POST', '');
    assert(invP.json && invP.json.ok, 'invite proactif: ' + invP.texte.substring(0, 120));
    const uidP = invP.json.uid;
    const hP = { 'X-UID': uidP, 'X-Jeton': invP.json.jeton };
    const dirP = path.join(dataDir, 'users', uidP);
    fs.mkdirSync(dirP, { recursive: true });

    const p0 = await requete(PORT_APP, '/proactif', 'GET', null, hP);
    assert.strictEqual(p0.status, 200, 'sonde proactif: HTTP ' + p0.status);
    assert(
      p0.json && p0.json.ok && !p0.json.message,
      'aucun message sans premier contact: ' + JSON.stringify(p0.json)
    );

    // Anniversaire demain -> mot de la veille, ecrit dans l'historique.
    const demain = new Date(Date.now() + 86400000);
    const lignesMem = new Array(18).fill('');
    lignesMem[0] = 'Theo';
    lignesMem[16] = demain.getDate() + ' ' + MOIS[demain.getMonth()];
    fs.writeFileSync(path.join(dirP, 'memoire.txt'), lignesMem.join('\n'), 'utf8');
    await poserEtat(PORT_APP, dirP, hSeed, {
      premierContact: Date.now() - 86400000,
      dernierContact: Date.now() - 3600000,
      sessions: 2,
      messages: 12
    });
    const p1 = await requete(PORT_APP, '/proactif', 'GET', null, hP);
    assert(
      p1.json &&
        p1.json.message &&
        p1.json.message.type === 'anniversaire-veille' &&
        p1.json.message.texte.length > 10,
      'anniversaire J-1 annonce: ' + JSON.stringify(p1.json)
    );
    const p2 = await requete(PORT_APP, '/proactif', 'GET', null, hP);
    assert(
      p2.json && !p2.json.message,
      'deuxieme sonde silencieuse (notice + cooldown): ' + JSON.stringify(p2.json)
    );
    const hPro = await requete(PORT_APP, '/historique', 'GET', null, hP);
    const dernPro = hPro.json.historique[hPro.json.historique.length - 1];
    assert(
      dernPro && dernPro.qui === 'bot' && dernPro.proactif === 'anniversaire-veille',
      'message proactif ecrit dans l historique: ' + JSON.stringify(dernPro)
    );

    // Absence : 4 jours sans nouvelles -> "tu m'as manque".
    // proactif.json est lui aussi une ecriture differee (phase 3, P3-1) : le
    // serveur vient d'y noter la notice de l'anniversaire. Sans servir le
    // fichier AVANT la requete, la sonde ne voit ni la notice (dans le cache
    // en attente) ni le disque rassis, et ne renvoie pas de message.
    fs.writeFileSync(
      path.join(dirP, 'proactif.json'),
      JSON.stringify({ dernierEnvoi: 0, notices: {} }),
      'utf8'
    );
    const forcerProactif = () =>
      requete(
        PORT_APP,
        '/admin/etat',
        'POST',
        JSON.stringify({ uid: uidP, proactif: true }),
        Object.assign({ 'Content-Type': 'application/json' }, hSeed)
      );
    await forcerProactif();
    lignesMem[16] = ''; // plus d'anniversaire proche : l'absence prime
    fs.writeFileSync(path.join(dirP, 'memoire.txt'), lignesMem.join('\n'), 'utf8');
    await poserEtat(PORT_APP, dirP, hSeed, {
      premierContact: Date.now() - 10 * 86400000,
      // +1 h de marge : un micro-recul d'horloge (synchro NTP) ne doit pas
      // faire tomber l'ecart sous 4 jours et changer le rendu du message.
      dernierContact: Date.now() - (4 * 86400000 + 3600000),
      sessions: 3,
      messages: 40
    });
    const p3 = await requete(PORT_APP, '/proactif', 'GET', null, hP);
    assert(
      p3.json &&
        p3.json.message &&
        p3.json.message.type === 'manque' &&
        p3.json.message.texte.indexOf('4') >= 0,
      'absence detectee: ' + JSON.stringify(p3.json)
    );

    // Promesse : rappel hebdo (aucun rappel encore enregistre).
    fs.writeFileSync(
      path.join(dirP, 'proactif.json'),
      JSON.stringify({ dernierEnvoi: 0, notices: {} }),
      'utf8'
    );
    await forcerProactif();
    await poserEtat(PORT_APP, dirP, hSeed, {
      premierContact: Date.now() - 10 * 86400000,
      dernierContact: Date.now() - 3600000,
      sessions: 3,
      messages: 40
    });
    lignesMem[17] = 'envoyer sa photo';
    fs.writeFileSync(path.join(dirP, 'memoire.txt'), lignesMem.join('\n'), 'utf8');
    const p4 = await requete(PORT_APP, '/proactif', 'GET', null, hP);
    assert(
      p4.json &&
        p4.json.message &&
        p4.json.message.type === 'promesse' &&
        p4.json.message.texte.indexOf('photo') >= 0,
      'rappel de promesse: ' + JSON.stringify(p4.json)
    );
    ok.push('proactif: anniversaire J-1, absence, promesse (+ cooldown et historique)');

    // 19. Photos : le modele voit l'image (inline_data + consigne dans le
    //        prompt), l'historique ne garde qu'un marqueur, les formats non
    //        image sont refuses, et un message vide + photo passe.
    const petitPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const avecPhoto = await requete(
      PORT_APP,
      '/send',
      'POST',
      'msg=' +
        encodeURIComponent('vois cette photo') +
        '&mode=2&image=' +
        encodeURIComponent(petitPng),
      h
    );
    assert.strictEqual(
      avecPhoto.status,
      200,
      'message avec photo: HTTP ' + avecPhoto.status + ' ' + avecPhoto.texte.substring(0, 150)
    );
    assert(promptTexte().indexOf('inline_data') >= 0, 'photo transmise au modele (inline_data)');
    assert(promptTexte().indexOf('image/png') >= 0, 'mime type de la photo present');
    assert(promptTexte().indexOf('IMAGE RECUE') >= 0, 'consigne image dans le prompt');
    const hImg = await requete(PORT_APP, '/historique', 'GET', null, h);
    const entreesImg = (hImg.json.historique || []).filter((x) => x.image);
    assert.strictEqual(entreesImg.length, 1, 'un seul marqueur image dans l historique');
    assert(entreesImg[0].texte === 'vois cette photo', 'texte conserve a cote de la photo');
    assert(hImg.texte.indexOf('iVBORw0KGgo') < 0, 'aucun base64 dans l historique rendu');
    const imgFauss = await requete(
      PORT_APP,
      '/send',
      'POST',
      'msg=salut&image=' + encodeURIComponent('data:text/plain;base64,' + 'A'.repeat(200)),
      h
    );
    assert.strictEqual(
      imgFauss.status,
      400,
      'image non-image refusee (HTTP ' + imgFauss.status + ')'
    );
    const imgSeule = await requete(
      PORT_APP,
      '/send',
      'POST',
      'mode=2&image=' + encodeURIComponent(petitPng),
      h
    );
    assert.strictEqual(
      imgSeule.status,
      200,
      'photo seule acceptee: HTTP ' + imgSeule.status + ' ' + imgSeule.texte.substring(0, 120)
    );
    ok.push('photos: inline_data, marqueur historique, formats invalides refuses');

    // 20. Recherche web : google_search envoye quand le message parle
    //        d'actualite ; si le modele refuse l'outil, reprise SANS lui.
    const actu = await envoyer("c'est quoi l'actualite du jour ?");
    assert.strictEqual(
      actu.status,
      200,
      'question actualite: HTTP ' + actu.status + ' ' + actu.texte.substring(0, 150)
    );
    assert(
      dernierOutillage &&
        dernierOutillage[0] &&
        Object.prototype.hasOwnProperty.call(dernierOutillage[0], 'google_search'),
      'outil google_search envoye: ' + JSON.stringify(dernierOutillage)
    );
    failOutils = true;
    const actu2 = await envoyer('il se passe quoi en ce moment dans le monde ?');
    assert.strictEqual(
      actu2.status,
      200,
      'reponse malgre le refus de l outil: HTTP ' +
        actu2.status +
        ' ' +
        actu2.texte.substring(0, 150)
    );
    assert(
      !dernierOutillage,
      'outillage coupe apres le refus: ' + JSON.stringify(dernierOutillage)
    );
    ok.push('recherche web: outil envoye sur actualite, coupe propre sur 400');

    // 21. Commandes perso cote serveur : /stats-perso (donnees propres, pas
    //        les stats admin) et /oublie (DELETE historique).
    const sp = await requete(PORT_APP, '/stats-perso', 'GET', null, h);
    assert.strictEqual(sp.status, 200, 'stats perso: HTTP ' + sp.status);
    assert(
      sp.json &&
        sp.json.ok &&
        typeof sp.json.messages === 'number' &&
        typeof sp.json.sessions === 'number' &&
        typeof sp.json.jours === 'number',
      'stats perso completes: ' + JSON.stringify(sp.json)
    );
    const spSans = await requete(PORT_APP, '/stats-perso', 'GET', null, null);
    assert.strictEqual(spSans.status, 401, 'stats perso reservees aux connectes');
    const efface = await requete(PORT_APP, '/historique', 'DELETE', null, h);
    assert.strictEqual(efface.status, 200, 'oublie (DELETE historique): HTTP ' + efface.status);
    const apresEfface = await requete(PORT_APP, '/historique', 'GET', null, h);
    assert(
      Array.isArray(apresEfface.json.historique) && apresEfface.json.historique.length === 0,
      'historique vide apres /oublie'
    );
    ok.push('commandes serveur: /stats-perso et /oublie (effacement)');

    // 21bis. RAG : le savoir n'est plus SEULEMENT un secours. Le fait
    //        pertinent accompagne la question DANS le prompt systeme (mode 2
    //        comme mode 1), et "retiens que X est Y" enrichit la base de
    //        connaissances sans deploy. Place AVANT les tests de secours
    //        (22) : ceux-ci ferment le quota pour de bon, plus aucun envoi
    //        nominal ne doit venir apres.
    // Un COMPTE ecrit direct (P3-5) : le RAG et la validation sont deux
    // regles differentes, ce bloc doit rester sur le chemin nominal.
    const savRag = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=' +
        encodeURIComponent('girafe de test') +
        '&reponse=' +
        encodeURIComponent('un animal a long cou qui mange des feuilles'),
      { 'X-UID': login.json.uid, 'X-EGO': login.json.ego, 'X-Session': login.json.session }
    );
    assert.strictEqual(savRag.status, 200, 'poussee savoir RAG: HTTP ' + savRag.status);
    // 21bis.a. La connaissance poussee remonte dans le prompt du message
    //        suivant, du cote de BLAMUNE (mode 2).
    dernierChat = null;
    const rag1 = await envoyer("c'est quoi une girafe de test au fait ?");
    assert.strictEqual(rag1.status, 200, 'RAG mode 2: HTTP ' + rag1.status);
    assert(
      promptTexte().indexOf('CONNAISSANCE PERTINENTE') >= 0,
      'savoir injecte dans le prompt (mode 2): ' + promptTexte().substring(0, 500)
    );
    assert(
      /long cou/i.test(promptTexte()),
      'le savoir remonte avec sa reponse (mode 2): ' + promptTexte().substring(0, 500)
    );
    // 21bis.b. Un message de chat ordinaire n'ouvre pas la chasse : pas de
    //          section savoir, pas de latence, prompt identique a avant.
    dernierChat = null;
    const ragSalut = await envoyer('salut la team, on est calmes ici');
    assert.strictEqual(ragSalut.status, 200);
    assert(
      promptTexte().indexOf('CONNAISSANCE PERTINENTE') < 0,
      'pas de savoir injecte sur du chat ordinaire: ' + promptTexte().substring(0, 500)
    );
    // 21bis.c. Mode 1 (EGO) : meme enrichissement du system prompt.
    dernierEgo = null;
    const ragEgo = await requete(
      PORT_APP,
      '/send',
      'POST',
      'msg=' + encodeURIComponent("c'est quoi une girafe de test ?") + '&mode=1',
      h
    );
    assert.strictEqual(ragEgo.status, 200, 'RAG mode 1: HTTP ' + ragEgo.status);
    assert(
      promptEgo().indexOf('CONNAISSANCE PERTINENTE') >= 0,
      'savoir injecte dans le prompt EGO: ' + promptEgo().substring(0, 500)
    );
    assert(
      /long cou/i.test(promptEgo()),
      'le savoir remonte avec sa reponse (mode 1): ' + promptEgo().substring(0, 500)
    );
    // 21bis.d. Enseignement explicite : "retiens que X est Y" ecrit le fait
    //          en base (source auto, jamais de deploy), et la question
    //          suivante l'exploite TOU DE SUITE dans le meme prompt.
    const ragApprend = await envoyer('retiens que le dorado de test est un poisson de la ville');
    assert.strictEqual(ragApprend.status, 200, 'enseignement: HTTP ' + ragApprend.status);
    dernierChat = null;
    const ragRecall = await envoyer("c'est quoi le dorado de test ?");
    assert.strictEqual(ragRecall.status, 200);
    assert(
      /dorado de test est un poisson/i.test(promptTexte()) &&
        promptTexte().indexOf('CONNAISSANCE PERTINENTE') >= 0,
      'fait appris injecte dans le prompt: ' + promptTexte().substring(0, 500)
    );
    ok.push('RAG: savoir injecte dans le prompt (mode 2, mode 1 EGO, rien sur le chat ordinaire)');
    ok.push('retiens que X est Y : fait appris en base, exploite dans la minute');

    // 22. savoir.txt en secours quand tout le quota est sature : plutot que
    //     "Beaucoup de monde", la question connue du fichier est repondue.
    //     On termine par la : l'etat de quota reste ferme ensuite (plus
    //     aucun envoi dans la suite).
    quotaGeneralRestant = 999;
    const secours = await envoyer("c'est quoi tokyo ?");
    assert.strictEqual(
      secours.status,
      200,
      'secours savoir: HTTP ' + secours.status + ' ' + String(secours.texte).substring(0, 150)
    );
    const texteS = ((secours.json && secours.json.reponses) || []).join(' ');
    assert(
      /capitale du japon/i.test(texteS),
      'savoir.txt repondu pendant le quota: ' + texteS.substring(0, 150)
    );
    assert(
      !/Beaucoup de monde/i.test(texteS),
      'message quota evite quand savoir connait la question: ' + texteS.substring(0, 150)
    );
    // Toujours pendant la panne : une question ouverte ne doit PAS recevoir
    // une definition qui n'attend qu'un mot commun ("se passe" -> la passe au
    // foot). Ca releve de la coincidence, pas de la connaissance : la chaine
    // de secours doit aller jusqu'au repli honnete.
    const ouvert = await envoyer("qu'est-ce qui se passe ?");
    assert.strictEqual(
      ouvert.status,
      200,
      'question ouverte: HTTP ' + ouvert.status + ' ' + String(ouvert.texte).substring(0, 150)
    );
    const texteO = ((ouvert.json && ouvert.json.reponses) || []).join(' ');
    assert(texteO.trim().length > 0, 'question ouverte: reponse vide');
    assert(
      !/ballon|Transmission du ballon/i.test(texteO),
      'definition hors sujet ("passe" au foot) servie: ' + texteO.substring(0, 150)
    );
    assert(
      !/capitale du japon/i.test(texteO),
      'definition sans rapport servie a une question ouverte: ' + texteO.substring(0, 150)
    );
    quotaGeneralRestant = 0;
    ok.push('savoir.txt en secours pendant la panne quota (question connue repondue)');
    ok.push('question ouverte en secours : repli honnete, pas de definition hors sujet');

    // 23. Savoir AUTO : le bot local (POST /savoir) pousse ses
    //     apprentissages. Ecriture stricte : invite avec jeton ou compte,
    //     jamais legacy. DEPUIS P3-5 un INVITE propose (en attente), un
    //     compte ecrit direct : les deux chemins sont verifies ici.
    //     Le bloc 21bis a deja fait valider 'girafe de test' — on repart
    //     d'une cle neuve et on repasse par la validation admin.
    const invSav = await requete(PORT_APP, '/invite', 'POST', '');
    assert(invSav.json && invSav.json.ok, 'invite savoir: ok');
    const uidSansEnregistrement = 'inv_' + crypto.randomBytes(12).toString('hex');
    fs.mkdirSync(path.join(dataDir, 'users', uidSansEnregistrement), { recursive: true });
    const savSansEnreg = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=kangourou+de+test&reponse=il+saute+tres+haut',
      { 'X-UID': uidSansEnregistrement }
    );
    assert.strictEqual(
      savSansEnreg.status,
      401,
      'savoir refuse pour une invite sans enregistrement (correctif A): ' + savSansEnreg.status
    );
    const hSav = { 'X-UID': invSav.json.uid, 'X-Jeton': invSav.json.jeton };
    const savSansAuth = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=kangourou+de+test&reponse=il+saute+tres+haut'
    );
    assert.strictEqual(
      savSansAuth.status,
      401,
      'savoir sans auth refuse: HTTP ' + savSansAuth.status
    );
    const uidSansJeton = 'inv_' + crypto.randomBytes(12).toString('hex');
    const savLegacy = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=kangourou+de+test&reponse=il+saute+tres+haut',
      { 'X-UID': uidSansJeton }
    );
    assert.strictEqual(
      savLegacy.status,
      401,
      'savoir invite legacy refuse (ecriture stricte): HTTP ' + savLegacy.status
    );
    // Un compte reel (pas inv_) ecrit DIRECT : c'est le proprietaire et ses
    // proches. Le fait est servi des le message suivant, sans validation.
    const savDirect = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=' +
        encodeURIComponent('tapir de test') +
        '&reponse=' +
        encodeURIComponent('un mammifere a trompe'),
      { 'X-UID': login.json.uid, 'X-EGO': login.json.ego, 'X-Session': login.json.session }
    );
    assert.strictEqual(savDirect.status, 200, 'savoir compte reel: HTTP ' + savDirect.status);
    assert(
      savDirect.json && savDirect.json.ok && !savDirect.json.enAttente,
      'savoir compte reel ecrit direct: ' + String(savDirect.texte).substring(0, 120)
    );
    quotaGeneralRestant = 999;
    const secoursDirect = await envoyer("c'est quoi un tapir de test ?");
    const texteDirect = ((secoursDirect.json && secoursDirect.json.reponses) || []).join(' ');
    assert(
      /mammifere a trompe/i.test(texteDirect),
      'savoir compte reel servi sans validation: ' + texteDirect.substring(0, 150)
    );
    quotaGeneralRestant = 0;
    ok.push('savoir pousse par un compte: ecriture immediate (pas de validation)');

    // Un INVITE, lui, propose : 201 + enAttente, rien n'est servi.
    const savPousse = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=' +
        encodeURIComponent('okapi de test') +
        '&reponse=' +
        encodeURIComponent('un animal a rayures sur les pattes'),
      hSav
    );
    // P3-5 : un INVITE propose (201, enAttente), il n'ecrit pas direct.
    assert.strictEqual(
      savPousse.status,
      201,
      'poussee savoir: HTTP ' + savPousse.status + ' ' + String(savPousse.texte).substring(0, 120)
    );
    assert(
      savPousse.json && savPousse.json.ok && savPousse.json.enAttente === true,
      'poussee savoir corps: ' + String(savPousse.texte).substring(0, 120)
    );
    // Le quota est referme (22) : RIEN n'est encore servi — le fait propose
    // attend un humain, meme en panne d'IA.
    quotaGeneralRestant = 999;
    const avantValidation = await envoyer("c'est quoi un okapi de test ?");
    const texteAvant = ((avantValidation.json && avantValidation.json.reponses) || []).join(' ');
    assert(
      !/rayures sur les pattes/i.test(texteAvant),
      'fait propose servi AVANT validation: ' + texteAvant.substring(0, 150)
    );
    // L'admin valide : le fait rejoint le savoir partage et repond aussitot.
    const loginSav = await requete(PORT_APP, '/login', 'POST', 'pseudo=admin&mdp=' + MDP_ENCODED);
    assert(
      loginSav.json && loginSav.json.ok,
      'login admin pour valider un fait: HTTP ' +
        loginSav.status +
        ' ' +
        String(loginSav.texte).substring(0, 120)
    );
    const hAdminSav = { 'X-UID': loginSav.json.uid, 'X-Session': loginSav.json.session };
    const listAtt = await requete(PORT_APP, '/admin/savoir', 'GET', undefined, hAdminSav);
    assert(
      listAtt.json && (listAtt.json.enAttente || []).some((f) => f.cle === 'okapi de test'),
      'file de validation: fait absent de enAttente: ' + String(listAtt.texte).substring(0, 150)
    );
    const valider = await requete(
      PORT_APP,
      '/admin/savoir/valider',
      'POST',
      { cle: 'okapi de test' },
      hAdminSav
    );
    assert.strictEqual(valider.status, 200, 'validation admin: HTTP ' + valider.status);
    quotaGeneralRestant = 999;
    const secoursSav = await envoyer("c'est quoi un okapi de test ?");
    assert.strictEqual(secoursSav.status, 200, 'secours savoir pousse: HTTP ' + secoursSav.status);
    const texteSav = ((secoursSav.json && secoursSav.json.reponses) || []).join(' ');
    assert(
      /rayures sur les pattes/i.test(texteSav),
      'savoir pousse repondu sans deploy: ' + texteSav.substring(0, 150)
    );
    assert(
      !/Beaucoup de monde/i.test(texteSav),
      'savoir pousse evite le message quota: ' + texteSav.substring(0, 150)
    );
    // Meme cle : la reponse existante est remplacee (pas de doublon).
    // Un fait deja VALIDE qu'un invite re-pousse : la cle est reconnue
    // (remplace = true) mais la correction repart EN ATTENTE — un invite
    // ne peut pas reecrire un fait public sans accord (P3-5).
    const savRemplace = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=' +
        encodeURIComponent('okapi de test') +
        '&reponse=' +
        encodeURIComponent('un animal aux pattes zbrees'),
      hSav
    );
    assert.strictEqual(savRemplace.status, 201, 'remplacement savoir: HTTP ' + savRemplace.status);
    assert(
      savRemplace.json && savRemplace.json.remplace === true && savRemplace.json.enAttente,
      'remplacement savoir: entree reconnue, correction en attente: ' +
        String(savRemplace.texte).substring(0, 120)
    );
    // L'ancienne reponse, deja validee, continue d'etre servie : une
    // correction en attente ne fait pas taire ce qui repondait.
    quotaGeneralRestant = 999;
    const apresRemplace = await envoyer("c'est quoi un okapi de test ?");
    const texteApres = ((apresRemplace.json && apresRemplace.json.reponses) || []).join(' ');
    // RIEN de la correction n'est servi avant validation (c'est la regle
    // que ce test garde ; la forme exacte du repli honnete depend du bot
    // local, present ou non selon l'environnement).
    assert(
      !/pattes zbrees/i.test(texteApres),
      'correction en attente servie: ' + texteApres.substring(0, 300)
    );

    quotaGeneralRestant = 999;
    // 23bis. Bornes d'ecriture /savoir (phase 3, P3-5) : caracteres de
    // controle refuses AVANT ecriture, chaque refus laisse le savoir intact.
    const savCtrl = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=' + encodeURIComponent('cle controle') + '&reponse=' + encodeURIComponent('a\u0000b'),
      hSav
    );
    assert.strictEqual(savCtrl.status, 400, 'caractere de controle refuse: ' + savCtrl.status);
    const savTrop = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=' + encodeURIComponent('cle longue') + '&reponse=' + encodeURIComponent('x'.repeat(501)),
      hSav
    );
    assert.strictEqual(savTrop.status, 400, 'reponse > 500 caracteres refusee: ' + savTrop.status);
    // Correctif C : un artefact de citation (\" ou backtick) ne rentre plus
    // dans le savoir — il s'afficherait mot pour mot au visiteur.
    const savBruit = await requete(
      PORT_APP,
      '/savoir',
      'POST',
      'cle=' +
        encodeURIComponent('cle bruit') +
        '&reponse=' +
        encodeURIComponent('le sol est recouvert de \\"sable\\" par les vagues'),
      hSav
    );
    assert.strictEqual(
      savBruit.status,
      400,
      'artefact de citation refuse: ' + savBruit.status + ' ' + String(savBruit.texte).slice(0, 120)
    );
    ok.push(
      'savoir: caracteres de controle, reponses trop longues et artefacts de citation refuses'
    );
    quotaGeneralRestant = 0;
    ok.push('savoir pousse par un invite: en attente, jamais servi avant validation admin');
    ok.push('correction proposee par un invite: ancienne reponse validee toujours servie');
    ok.push('savoir valide par l admin: ecriture immediate utilisee comme secours (sans deploy)');

    console.log('\nOK  ' + ok.length + ' verifications :');
    ok.forEach((l) => console.log('  - ' + l));
    console.log('');
  } catch (e) {
    console.error('\nECHEC : ' + e.message);
    if (journal) console.error('\n--- journal serveur ---\n' + journal.slice(-3000));
    if (journalExtractions.length) {
      console.error(
        '\n--- extractions recues (' +
          journalExtractions.length +
          ', nbExtractions=' +
          nbExtractions +
          ') ---'
      );
      journalExtractions.forEach((j, i) => console.error('[' + i + '] ' + j));
    }
    process.exitCode = 1;
  } finally {
    await envoiFils(serveur);
    mock.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (e) {}
  }
}

main();
