// =====================================================================
//  Routes : comptes, invites et push du savoir
// =====================================================================
//  inscription, connexion, deconnexion, cycle de vie des invites et
//  reception des connaissances apprises par le bot C++ local.
//
//  Extrait de server.js.
//
//  comptes et stats sont exposes par des GETTERS (getComputes/getStats) et
//  non par reference : ces deux variables sont REAFFECTEES ailleurs
//  (chargement depuis le disque, restauration d'une sauvegarde, synchro
//  cloud). Une reference injectee a l'initialisation deviendrait obsolete
//  apres une restauration, et les verifications de mot de passe viseraient
//  l'ancien objet. Une reference reste correcte pour connexionsActives,
//  qui n'est jamais reassigne.
//
//  Tous les identifiants arrives par le header X-EGO, l'uid seul est
//  rejete : c'est extraireAuth() qui applique cette regle, ces routes
//  reutilisent ses resultats telles quelles.
// =====================================================================
'use strict';

const crypto = require('crypto');
// Comparaison de secrets (jeton invite) en temps constant : voir lib/timing.js.
const securite = require('../securite');
// Regles de pseudo et de mot de passe : une seule source (lib/validation.js).
// Elles etaient ecrites deux fois — une copie ici, une copie dans le module
// — et seule la copie locale etait appliquee.
const validation = require('../validation');
const { egaleTimingSafe } = require('../timing');
// Sessions persistantes (jeton long, stocke hache) : voir lib/session.js.
const sessions = require('../session');

// Plafond des ajouts au savoir par compte (phase 3, P3-5) : 10/min en
// production. Surchargeable pour les suites de tests, qui poussent
// volontairement plusieurs faits d'affilee sur le meme compte.
const RATE_SAVOIR_UID = parseInt(process.env.SAVOIR_RATE_UID || '', 10) || 10;
// Plafonds d'invitation (par IP et par minute) : 10 en production. Surchargeables
// pour les suites de tests, qui creent plusieurs invitations d'affilee (le
// correctif A en ajoute pour la re-inscription par nonce).
const RATE_INVITE_IP = parseInt(process.env.INVITE_RATE_IP || '', 10) || 10;
const RATE_INVITE_JETON_IP = parseInt(process.env.INVITE_RATE_JETON_IP || '', 10) || 10;

// NONCE de re-inscription d'une invitation (correctif A, audit phase 3).
// Une invitation dont le jeton a ete oublie (plus vieil enregistrement de
// 30 jours) n'avait plus de preuve a opposer. Pour lui en rendre un, il
// faut une recette creee par /invite et remise a
// cet appelant-la : elle vaut 10 min, une seule fois, et seulement pour un
// uid qui vient d'etre invite. Un uid devine (ou reprend apres oubli du
// jeton) n'en a pas. Voir SECURITY.md, point « Reenscription sans jeton ».
const NONCES_INVITE_MS = parseInt(process.env.INVITE_NONCE_MS || '', 10) || 600000;
const noncesInvite = new Map();

function creerNonceInvite(uid) {
  const nonce = crypto.randomBytes(24).toString('hex');
  noncesInvite.set(nonce, { uid, expire: Date.now() + NONCES_INVITE_MS });
  // Purge opportuniste : le passage d'une invitation ne doit pas laisser de
  // recette en memoire pour toujours.
  const maintenant = Date.now();
  for (const [n, e] of noncesInvite) if (e.expire <= maintenant) noncesInvite.delete(n);
  return nonce;
}

// Purge des recettes perimees : appelee par la ronde de purge des invites
// pour ne pas garder en memoire des entrees qui n'expireront jamais seules.
function purgerNonces() {
  const maintenant = Date.now();
  let n = 0;
  for (const [nonce, e] of noncesInvite) {
    if (e.expire <= maintenant) {
      noncesInvite.delete(nonce);
      n++;
    }
  }
  return n;
}

function nonceValide(nonce, uid) {
  const e = noncesInvite.get(nonce);
  if (!e || e.expire <= Date.now() || e.uid !== uid) return false;
  noncesInvite.delete(nonce); // usage unique
  return true;
}

function creerRoutesCompte(app, deps) {
  const {
    getIp,
    checkRateLimit,
    checkUserRateLimit,
    extraireAuth,
    extraireChamp,
    getComptes,
    getStats,
    sauvegarderComptes,
    hashMdpScrypt,
    verifierMdp,
    rehacherMdp,
    genererEgo,
    dossierUser,
    ecrireMemoire,
    enregistrerJetonInvite,
    lireJetonInvite,
    hashJeton,
    connexionsActives,
    apiHistoriqueParUser,
    savoirDb,
    sansAccentsDB,
    savoirEnregistrer,
    // Suppression du compte par son proprietaire (voir DELETE /compte).
    supprimerCompte,
    isAdminUid,
    storage
  } = deps;

  app.post('/register', (req, res) => {
    // PAS de compte de debit ici : le middleware global (server.js) applique
    // deja RATE_REGISTER_IP AVANT la route. Un second compteur sur le meme
    // seau, en dur a 5/min, ignorait la variable et gagnait le premier :
    // la configuration etait morte, l'utilisateur recevait le plafond code.
    // VALIDATION CENTRALISEE (lib/validation.js). Avant, /register appliquait
    // ses propres regles (2 caracteres, 6 caracteres de mot de passe) et
    // IGNORAIT validerPseudo / validerMotDePasse : deux contrats pour la
    // meme regle, l'un teste et jamais branche, l'autre en service. On nomme
    // ici les refus, un par un, pour que le client sache quoi corriger.
    const pseudo = String(req.body.pseudo || '').trim();
    const mdp = String(req.body.mdp || '');
    const email = String(req.body.email || '').trim();
    const pseudoValide = validation.validerPseudo(pseudo);
    if (!pseudoValide.ok)
      return res.status(400).json({ ok: false, message: pseudoValide.erreurs[0] });
    const mdpValide = validation.validerMotDePasse(mdp);
    if (!mdpValide.ok) return res.status(400).json({ ok: false, message: mdpValide.erreurs[0] });
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return res.status(400).json({ ok: false, message: 'Email invalide.' });
    const comptes = getComptes();
    const cle = pseudoValide.pseudo.toLowerCase();
    if (comptes[cle])
      return res.status(409).json({ ok: false, message: 'Ce pseudo est deja pris.' });
    const sel = crypto.randomBytes(16).toString('hex');
    const hash = hashMdpScrypt(mdp, sel);
    const uid = 'u' + crypto.randomBytes(6).toString('hex');
    const ego = genererEgo();
    comptes[cle] = {
      pseudo: pseudoValide.pseudo,
      email,
      hash,
      sel,
      uid,
      ego,
      tokenCree: new Date().toISOString(),
      cree: new Date().toISOString().split('T')[0]
    };
    // SESSION PERSISTANTE : le compte cree sur l'application installee ne
    // redemandera pas le mot de passe a la prochaine ouverture. Le jeton
    // n'est ecrit qu'HACHE dans comptes.json ; seul le client le detient.
    const session = sessions.creerSession(comptes[cle]);
    sauvegarderComptes();
    dossierUser(uid);
    ecrireMemoire(uid, 'nom', pseudoValide.pseudo);
    getStats().sessionsTotal++;
    res.json({
      ok: true,
      pseudo: pseudoValide.pseudo,
      uid,
      ego,
      session: session.jeton,
      sessionExpire: session.expire
    });
  });

  app.post('/login', (req, res) => {
    const ip = getIp(req);
    // Meme plafond que le middleware global (server.js) : RATE_LOGIN_IP
    // surcharge le defaut de lib/securite.js. Deux seaux distincts sur la
    // meme route sinon : la variable ne parlait qu'a l'un des deux.
    const plafondLogin =
      parseInt(process.env.RATE_LOGIN_IP || '', 10) || securite.limiterRoute('login').ip;
    if (!checkRateLimit(`login:${ip}`, plafondLogin))
      return res
        .status(429)
        .json({ ok: false, message: 'Trop de requetes. Attendez ' + plafondLogin + ' req/min.' });
    const pseudo = (req.body.pseudo || '').trim();
    const email = (req.body.email || '').trim();
    const mdp = req.body.mdp || '';
    const comptes = getComptes();
    let compte = null;
    if (email) {
      const emailLower = email.toLowerCase();
      for (const cle of Object.keys(comptes)) {
        if (comptes[cle].email?.toLowerCase() === emailLower) {
          compte = comptes[cle];
          break;
        }
      }
    } else if (pseudo) {
      compte = comptes[pseudo.toLowerCase()];
    }
    if (!compte)
      return res.status(401).json({ ok: false, message: 'Email ou mot de passe incorrect.' });
    if (compte.lockoutUntil && new Date(compte.lockoutUntil) > new Date()) {
      return res
        .status(423)
        .json({ ok: false, message: 'Compte verrouille. Reessayez plus tard.' });
    }
    if (!verifierMdp(mdp, compte)) {
      compte.erreursLogin = (compte.erreursLogin || 0) + 1;
      if (compte.erreursLogin >= 5)
        compte.lockoutUntil = new Date(Date.now() + 900000).toISOString();
      sauvegarderComptes();
      return res.status(401).json({ ok: false, message: 'Email ou mot de passe incorrect.' });
    }
    compte.erreursLogin = 0;
    compte.lockoutUntil = null;
    compte.tokenCree = new Date().toISOString();
    // Migration : un ancien hash sha256 est remplace par scrypt des que le
    // mot de passe est reconnu (une seule fois, puis c'est fini).
    if (String(compte.hash).indexOf('scrypt$') !== 0) rehacherMdp(compte, mdp);
    // SESSION PERSISTANTE : nouvel appareil (ou jeton precedemment expire)
    // = nouveau jeton. L'ancien reste valable sur les autres appareils.
    const session = sessions.creerSession(compte);
    sauvegarderComptes();
    ecrireMemoire(compte.uid, 'nom', compte.pseudo);
    getStats().sessionsTotal++;
    res.json({
      ok: true,
      pseudo: compte.pseudo,
      uid: compte.uid,
      ego: compte.ego,
      session: session.jeton,
      sessionExpire: session.expire
    });
  });

  // Mise a niveau d'un client deja connecte avec le seul ego (24 h).
  // Sans cette route, un compte cree AVANT cette version devrait se
  // reconnecter une derniere fois pour recevoir un jeton long. Appelee au
  // chargement avec l'ego encore valable, elle rend la session sans
  // redemander le mot de passe. Une invite (uid inv_) n'y a pas droit :
  // sa duree de vie est celle de son jeton, pas celle d'un compte.
  app.post('/session', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid) return res.status(401).json({ ok: false, message: 'Non autorise' });
    if (auth.uid.startsWith('inv_'))
      return res.status(401).json({ ok: false, message: 'Non autorise' });
    const comptes = getComptes();
    let compte = null;
    for (const cle of Object.keys(comptes)) {
      if (comptes[cle].uid === auth.uid) {
        compte = comptes[cle];
        break;
      }
    }
    if (!compte) return res.status(401).json({ ok: false, message: 'Non autorise' });
    // Deja muni d'une session valide : on ne cree pas un jeton de plus a
    // chaque chargement de page (le plafond par compte serait mange).
    if (auth.session)
      return res.json({ ok: true, uid: compte.uid, pseudo: compte.pseudo, deja: true });
    const session = sessions.creerSession(compte);
    sauvegarderComptes();
    res.json({
      ok: true,
      uid: compte.uid,
      pseudo: compte.pseudo,
      session: session.jeton,
      sessionExpire: session.expire
    });
  });

  // ==================== PREFERENCES DU COMPTE ====================
  // Une preference par COMPTE (pas par appareil) : elle suit le compte sur
  // telephone et ordinateur, et survit a la reconnexion. Aujourd'hui, une
  // seule : l'apprentissage automatique (extraction par le modele + captures
  // regex). Coupe, il laisse intactes les demandes EXPLICITES (« retiens
  // que… », « rappelle-moi… ») : le visiteur garde la main.
  // Une invite n'a pas de compte dans comptes.json : rien a enregistrer,
  // et la route le dit (403) plutot que de faire semblant.
  function compteDeUid(uid) {
    const comptes = getComptes();
    for (const cle of Object.keys(comptes)) {
      if (comptes[cle].uid === uid) return comptes[cle];
    }
    return null;
  }

  app.get('/preferences', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid) return res.status(401).json({ ok: false, message: 'Non autorise' });
    const compte = compteDeUid(auth.uid);
    res.json({
      ok: true,
      apprentissage: compte ? compte.apprentissage !== false : true,
      modifiable: !!compte
    });
  });

  app.post('/preferences', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid) return res.status(401).json({ ok: false, message: 'Non autorise' });
    if (auth.uid.startsWith('inv_'))
      return res.status(403).json({ ok: false, message: 'Invite : preference non enregistree.' });
    const brut = String(extraireChamp(req, 'apprentissage') || '').toLowerCase();
    if (!['0', '1', 'true', 'false', 'on', 'off'].includes(brut))
      return res.status(400).json({ ok: false, message: 'Valeur invalide.' });
    const compte = compteDeUid(auth.uid);
    if (!compte) return res.status(404).json({ ok: false, message: 'Compte introuvable.' });
    compte.apprentissage = !(brut === '0' || brut === 'false' || brut === 'off');
    sauvegarderComptes();
    res.json({ ok: true, apprentissage: compte.apprentissage });
  });

  app.post('/invite', (req, res) => {
    const ip = getIp(req);
    if (!checkRateLimit(`invite:${ip}`, RATE_INVITE_IP))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    // 12 octets (96 bits) pour l'identite, 32 octets (256 bits) pour le jeton
    // qui prouve qu'on est bien le proprietaire de ce uid.
    const uid = 'inv_' + crypto.randomBytes(12).toString('hex');
    const jeton = crypto.randomBytes(32).toString('hex');
    const pseudo = 'Invite_' + crypto.randomBytes(3).toString('hex');
    enregistrerJetonInvite(uid, jeton);
    // La recette revient a CELUI qui a demande l'invitation, au cas ou elle
    // perdrait son jeton (invalidite par sa base apres un mois, plus vieil
    // enregistrement oublie). Voir commentaire de NONCES_INVITE_MS.
    const nonce = creerNonceInvite(uid);
    connexionsActives[uid] = {
      uid,
      pseudo,
      ip,
      debut: new Date().toISOString(),
      derniereActivite: Date.now()
    };
    getStats().sessionsTotal++;
    res.json({ ok: true, uid, pseudo, jeton, nonce });
  });

  // Re-inscription d'une invite (correctif A). Une seule preuve possible :
  //   - le jeton actuel (renouvellement volontaire d'un invite valide) ;
  //   - ou le NONCE remis par /invite a celui qui l'a demandee, valable
  //     10 min, usage unique — le seul recours d'une invite perimee.
  // Avant ce correctif, un uid SANS enregistrement recevait un jeton des
  // qu'il venait de quelque part dans users/ ou offers/connexions :
  // offre invalidee par sa base apres un mois, dossier conserve, et le
  // chemin \"pas d'enregistrement\" lui rendait les pleins pouvoirs. Voir
  // SECURITY.md.
  app.post('/invite/jeton', (req, res) => {
    const ip = getIp(req);
    if (!checkRateLimit(`invite:${ip}`, RATE_INVITE_JETON_IP))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    const uid = String(req.headers['x-uid'] || req.body?.uid || req.query?.uid || '');
    const jetonClient = String(req.headers['x-jeton'] || req.body?.jeton || req.query?.jeton || '');
    const nonce = String(
      req.headers['x-invite-nonce'] || req.body?.nonce || req.query?.nonce || ''
    );
    if (!/^inv_[0-9a-f]{24}$/.test(uid))
      return res.status(401).json({ ok: false, message: 'Non autorise' });
    const enregistrement = lireJetonInvite(uid);
    // Pierre tombale : invite purgee, refusee pour toujours.
    if (enregistrement && enregistrement.s)
      return res.status(401).json({ ok: false, message: 'Non autorise' });
    const jetonValide =
      enregistrement && jetonClient && egaleTimingSafe(hashJeton(jetonClient), enregistrement.h);
    if (!jetonValide && !nonceValide(nonce, uid))
      return res.status(401).json({ ok: false, message: 'Non autorise' });
    const jeton = crypto.randomBytes(32).toString('hex');
    enregistrerJetonInvite(uid, jeton);
    res.json({ ok: true, jeton });
  });

  // Le bot local (bot.exe) pousse ses apprentissages ici : la connaissance
  // rejoint savoir.txt IMMEDIATEMENT (aucun commit ni deploy) et sert de
  // secours des le prochain message quand Gemini est en panne. Ecriture
  // protegee : authentification stricte (invite muni de son jeton ou compte
  // admin -- pas d'invite legacy sans enregistrement) + debit limite.
  //
  // VALIDATION (phase 3, P3-5) : un fait pousse par un INVITE est accepte
  // (201) mais mis EN ATTENTE — il ne repond a personne, n'entre ni dans
  // l'export savoir.txt ni dans l'index semantique avant la validation
  // admin (/admin/savoir/valider). Un compte reel ou admin ecrit direct :
  // c'est le proprietaire et ses proches, pas un inconnu.
  app.post('/savoir', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid) return res.status(401).json({ ok: false, message: 'Non autorise' });
    // Depuis le correctif A, extraireAuth refuse deja une invite sans jeton :
    // la seconde garde ci-dessous ne sert plus qu'aux appels qui passeraient
    // extraireAuth sans enregistrement (aucun dans le code actuel) et
    // documente l'intention. On la garde.
    if (auth.uid.startsWith('inv_') && !lireJetonInvite(auth.uid))
      return res.status(401).json({ ok: false, message: 'Non autorise' });
    if (!checkRateLimit('savoir:' + auth.uid, 20))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    // PLAFOND PAR COMPTE (phase 3, P3-5) : la limite ci-dessus est par IP ;
    // un bot local sur une seule machine poussait donc autant de faits
    // qu'il voulait. Un bot normal en pousse quelques-uns par conversation.
    if (checkUserRateLimit && !checkUserRateLimit(auth.uid, RATE_SAVOIR_UID))
      return res.status(429).json({ ok: false, message: 'Trop d ajouts au savoir. Patiente.' });
    let cle = String(extraireChamp(req, 'cle') || '');
    let reponse = String(extraireChamp(req, 'reponse') || '');
    // "|", retours ligne : structure de savoir.txt, jamais dans les donnees.
    cle = cle
      .replace(/[\r\n|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    reponse = reponse
      .replace(/[\r\n|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // CARACTERES DE CONTROLE (phase 3, P3-5) : invisibles a l'oeil, ils
    // cassent l'export savoir.txt relu par le bot C++ et rendent deux faits
    // faussement identiques (ou faussement differents). Refuses avant toute
    // ecriture, dans la cle comme dans la reponse.
    // (Pas de directive no-control-regex : règle non activee dans eslint.config.mjs.)
    if (
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/.test(
        cle + reponse
      )
    )
      return res.status(400).json({ ok: false, message: 'Caracteres interdits.' });
    // ARTEFACTS DE CITATION (correctif C) : `\"` et le backtick arrivent
    // quand un modele recopie du JSON dans un texte. Servis tels quels, ils
    // s'affichent au visiteur (« le sol est recouvert de \"sable\" ») : trois
    // faits de production en portaient. Le savoir de depot est garde par
    // tests/qualite_savoir.test.js ; ceci ferme la meme porte a l'ecriture.
    if (/\\"|`/.test(cle + reponse))
      return res.status(400).json({ ok: false, message: 'Artefact de citation interdit.' });
    if (!cle || !reponse) return res.status(400).json({ ok: false, message: 'Entree invalide.' });
    if (cle.length > 100 || reponse.length > 500)
      return res.status(400).json({ ok: false, message: 'Entree trop longue.' });
    // Un invite (inv_...) propose ; un compte ou l'admin apprend.
    const propose = auth.uid.startsWith('inv_');
    try {
      const dejaConnue = !!savoirDb.parCle(sansAccentsDB(cle));
      savoirEnregistrer(cle, reponse, null, 'bot-local', propose ? 0 : undefined);
      storage.declencherSauvegarde();
      // 201 : la poussee est acceptee, mais rien n'est encore servi.
      if (propose)
        return res.status(201).json({
          ok: true,
          enAttente: true,
          remplace: dejaConnue,
          message: 'En attente de validation.'
        });
      res.json({ ok: true, remplace: dejaConnue });
    } catch (e) {
      res.status(500).json({ ok: false, message: 'Ecriture impossible.' });
    }
  });

  // Suppression du compte par son proprietaire. Exigence Google Play et
  // App Store 5.1.1(v) : « Tout oublier » n'efface que le profil, pas le
  // compte. La confirmation textuelle evite un effacement accidentel ; le
  // compte admin est protege (plus personne ne pourrait administrer).
  app.delete('/compte', (req, res) => {
    const ip = getIp(req);
    if (!checkRateLimit(`compte-suppression:${ip}`, 10))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    const auth = extraireAuth(req);
    if (!auth.uid) return res.status(401).json({ ok: false, message: 'Connexion requise.' });
    if (auth.uid.startsWith('inv_'))
      return res.status(400).json({
        ok: false,
        message: 'Une invitation ne cree pas de compte : utilise « Tout oublier ».'
      });
    if (isAdminUid && isAdminUid(auth.uid))
      return res
        .status(403)
        .json({ ok: false, message: 'Le compte administrateur ne peut pas etre supprime ici.' });
    const confirmation = String((req.body && req.body.confirmation) || '').trim();
    if (confirmation !== 'SUPPRIMER')
      return res.status(400).json({ ok: false, message: 'Confirmation requise.' });
    const pseudo = supprimerCompte(auth.uid);
    if (!pseudo) return res.status(404).json({ ok: false, message: 'Compte introuvable' });
    res.json({ ok: true, message: 'Compte ' + pseudo + ' supprime' });
  });

  app.post('/logout', (req, res) => {
    const auth = extraireAuth(req);
    if (auth.uid && connexionsActives[auth.uid]) delete connexionsActives[auth.uid];
    if (auth.uid) {
      delete apiHistoriqueParUser[auth.uid + '_1'];
      delete apiHistoriqueParUser[auth.uid + '_2'];
    }
    // SESSION PERSISTANTE : la deconnexion doit vraiment deconnecter cet
    // appareil. On revoque le jeton presente (et lui seul : les autres
    // appareils gardent le leur). Sans cela, le jeton stocke dans le
    // navigateur rouvrirait l'application au prochain lancement.
    if (auth.session && auth.sid) {
      const comptes = getComptes();
      for (const cle of Object.keys(comptes)) {
        if (comptes[cle].uid === auth.uid && sessions.revoquerSession(comptes[cle], auth.sid)) {
          sauvegarderComptes();
          break;
        }
      }
    }
    res.json({ ok: true });
  });
}

module.exports = { creerRoutesCompte, purgerNonces, nonceValide, creerNonceInvite };
