// Verification comportementale du refactor des routes.
// Demarre le VRAI server.js puis interroge chaque route : le test cherche a
// detecter une routeCapturee par un wildcard (le catcher app.get('/*splat')
// doit rester le dernier). Un registre qui renvoie du HTML ou "Page
// introuvable" la ou on attend du JSON signale une route ombriquee.
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const RACINE = path.resolve(__dirname, '..');

function librePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
    s.on('error', rej);
  });
}

function requete(port, chemin, methode, entetes) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: chemin,
        method: methode || 'GET',
        headers: entetes || {}
      },
      (res) => {
        let corps = '';
        res.on('data', (d) => (corps += d));
        res.on('end', () =>
          resolve({ code: res.statusCode, type: res.headers['content-type'] || '', corps })
        );
      }
    );
    req.on('error', (e) => resolve({ code: 0, type: '', corps: String(e) }));
    req.end();
  });
}

// Comme requete, mais octets bruts : la compression binaire (gzip, brotli)
// doit arriver delai par delai sans passer par une conversion texte.
function requeteBrute(port, chemin, entetes) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: chemin,
        method: 'GET',
        headers: entetes || {}
      },
      (res) => {
        const morceaux = [];
        res.on('data', (d) => morceaux.push(Buffer.from(d)));
        res.on('end', () => {
          resolve({
            code: res.statusCode,
            entetes: res.headers,
            corps: Buffer.concat(morceaux)
          });
        });
      }
    );
    req.on('error', (e) => resolve({ code: 0, entetes: {}, corps: Buffer.alloc(0) }));
    req.end();
  });
}

(async () => {
  const port = await librePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-smoke-'));
  // Les fichiers statiques sont servis depuis RACINE (= BLAMUNE_DATA_DIR).
  // Sans cette recopie, site/ et admin/ seraient absents du dossier de test
  // et les assertions sur les assets tomberaient a tort.
  fs.cpSync(path.join(RACINE, 'site'), path.join(dataDir, 'site'), { recursive: true });
  fs.cpSync(path.join(RACINE, 'admin'), path.join(dataDir, 'admin'), { recursive: true });
  const env = Object.assign({}, process.env, {
    NODE_ENV: 'test',
    PORT: String(port),
    BLAMUNE_DATA_DIR: dataDir,
    // Meme convention que tests/run.js : le mot de passe admin vient de
    // l'environnement, jamais du depot. Le panneau s'authentifie par une
    // SESSION (X-Session), il faut donc pouvoir se connecter pour l'obtenir.
    ADMIN_MDP: 'mot-de-passe-admin-de-test',
    // Ce smoke enchaine une dizaine de mutations /admin (suppressions de
    // compte) en quelques secondes : sans ce plafond, il tombe en 429 au
    // 6e appel et les controles suivants passent pour des echecs.
    // Meme convention que tests/run.js.
    RATE_ADMIN_IP: '1000',
    // Sans URL configuree, /soutenir sert la page honnete d'attente.
    DON_URL: ''
  });
  const srv = spawn(process.execPath, [path.join(RACINE, 'server.js')], {
    cwd: RACINE,
    env,
    stdio: 'pipe'
  });
  let journal = '';
  srv.stdout.on('data', (d) => (journal += d));
  srv.stderr.on('data', (d) => (journal += d));

  // Attente du serveur
  let pret = false;
  for (let i = 0; i < 60 && !pret; i++) {
    const r = await requete(port, '/ping', 'GET');
    pret = r.code === 200;
    if (!pret) await new Promise((r) => setTimeout(r, 250));
  }
  if (!pret) {
    console.log('ECHEC : le serveur ne demarre pas.\n' + journal);
    srv.kill();
    process.exit(1);
  }

  // Chaque cas : chemin, methode, ce qu on attend du corps.
  // "json"  -> la route a bien ete atteinte (reponse JSON)
  // "html"  -> la route statique a bien ete atteinte
  // "404"   -> le catcher a repondu
  // "bloque"-> extension sensible refusee
  const CAS = [
    ['/ping', 'GET', 'json', 'health check'],
    ['/health', 'GET', 'json', 'keep-alive'],
    ['/connexions', 'GET', 'json', 'connexions (admin, refuse sans auth)'],
    ['/admin/data', 'GET', 'json', 'admin data (refuse sans auth)'],
    ['/admin/users', 'GET', 'json', 'admin users'],
    ['/admin/logs', 'GET', 'json', 'admin logs'],
    ['/admin/savoir', 'GET', 'json', 'admin savoir (+ file de validation P3-5)'],
    ['/admin/savoir/valider', 'POST', 'json', 'admin validation d un fait propose'],
    ['/admin/backup', 'GET', 'json', 'admin backup'],
    ['/tous-les-messages', 'GET', 'json', 'tous les messages'],
    ['/register', 'POST', 'json', 'register'],
    ['/login', 'POST', 'json', 'login'],
    ['/invite', 'POST', 'json', 'invite'],
    ['/invite/jeton', 'POST', 'json', 'migration jeton invite'],
    ['/savoir', 'POST', 'json', 'push savoir (invite = en attente, P3-5)'],
    ['/logout', 'POST', 'json', 'logout'],
    ['/send', 'POST', 'json', 'envoi de message'],
    ['/historique', 'GET', 'json', 'lecture historique'],
    ['/proactif', 'GET', 'json', 'message proactif'],
    ['/stats-perso', 'GET', 'json', 'stats perso'],
    ['/mode', 'POST', 'json', 'changement de mode'],
    ['/profil', 'GET', 'json', 'profil GET'],
    ['/profil', 'POST', 'json', 'profil POST'],
    ['/stats', 'GET', 'json', 'stats admin'],
    ['/config-api', 'POST', 'json', 'config API'],
    ['/admin/restore', 'POST', 'json', 'restauration'],
    ['/admin/change-mdp', 'POST', 'json', 'changement de mdp admin'],
    ['/admin', 'GET', 'html', 'panneau admin'],
    ['/admin/admin.js', 'GET', 'js', 'asset du panneau admin'],
    ['/', 'GET', 'html', 'vitrine publique du site'],
    ['/app', 'GET', 'html', 'application'],
    ['/soutenir', 'GET', 'html', 'page dons (sans URL configuree)'],
    ['/config-public', 'GET', 'json', 'configuration publique des offres'],
    ['/cgv', 'GET', 'html', 'conditions generales de vente'],
    ['/mentions-legales', 'GET', 'html', 'mentions legales'],
    ['/confidentialite', 'GET', 'html', 'politique de confidentialite (URL propre)'],
    ['/conditions', 'GET', 'html', 'conditions d utilisation (URL propre)'],
    ['/cookies', 'GET', 'html', 'politique cookies (URL propre)'],
    ['/supprimer-compte', 'GET', 'html', 'suppression de compte (URL publique)'],
    ['/app.js', 'GET', 'js', 'asset du site'],
    ['/manifest.json', 'GET', 'manifest', 'manifeste PWA (type installabilite)'],
    ['/nexiste_pas', 'GET', '404', 'catcher : page inconnue'],
    ['/protection.ps1', 'GET', 'bloque', 'extension sensible refusee'],
    ['/savoir.db', 'GET', 'bloque', 'base refusee']
  ];

  let ok = 0,
    ko = [];
  for (const [chemin, methode, attendu, libelle] of CAS) {
    const r = await requete(port, chemin, methode);
    let bon = false;
    if (attendu === 'json') bon = r.type.includes('application/json');
    else if (attendu === 'html') bon = r.type.includes('text/html');
    else if (attendu === 'js') bon = r.type.includes('javascript');
    else if (attendu === 'manifest') bon = r.type.includes('application/manifest+json');
    else if (attendu === '404') bon = r.code === 404 && /introuvable/i.test(r.corps);
    else if (attendu === 'bloque') bon = r.code === 404 && /Non autorise/i.test(r.corps);
    if (bon) {
      ok++;
      console.log('  [OK ] ' + libelle.padEnd(36) + chemin);
    } else {
      ko.push(libelle + ' (' + chemin + ')');
      console.log(
        '  [KO ] ' +
          libelle.padEnd(36) +
          chemin +
          ' -> ' +
          r.code +
          ' ' +
          r.type +
          ' | ' +
          r.corps.slice(0, 70).replace(/\s+/g, ' ')
      );
    }
  }

  // ------------------------------------------------------------------
  // 2e partie : ACCES AUTHENTIFIE.
  //
  // La premiere partie prouve que chaque chemin atteint le bon handler, mais
  // en sans identite : elle ne traverse que les branches "refuse". Une route
  // dont le corps aurait ete casse derriere l'authentification passerait
  // inapercue. On cree donc un vrai compte, puis un vrai compte admin, et on
  // exige que la route s'execute reellement (statut different de 401/403).
  // ------------------------------------------------------------------
  async function poster(chemin, corps, entetes) {
    const h = Object.assign({}, entetes || {}, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(JSON.stringify(corps))
    });
    return new Promise((resolve) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: chemin, method: 'POST', headers: h },
        (res) => {
          let t = '';
          res.on('data', (d) => (t += d));
          res.on('end', () =>
            resolve({ code: res.statusCode, type: res.headers['content-type'] || '', corps: t })
          );
        }
      );
      req.on('error', (e) => resolve({ code: 0, type: '', corps: String(e) }));
      req.write(JSON.stringify(corps));
      req.end();
    });
  }

  // DELETE sans corps : l'oubli d'un champ de profil passe par la.
  function supprimer(chemin, entetes) {
    return new Promise((resolve) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: chemin, method: 'DELETE', headers: entetes || {} },
        (res) => {
          let t = '';
          res.on('data', (d) => (t += d));
          res.on('end', () =>
            resolve({ code: res.statusCode, type: res.headers['content-type'] || '', corps: t })
          );
        }
      );
      req.on('error', (e) => resolve({ code: 0, type: '', corps: String(e) }));
      req.end();
    });
  }

  // DELETE avec corps JSON : DELETE /compte exige { confirmation: 'SUPPRIMER' }.
  function supprimerAvecCorps(chemin, corps, entetes) {
    const h = Object.assign({}, entetes || {}, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(JSON.stringify(corps))
    });
    return new Promise((resolve) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: chemin, method: 'DELETE', headers: h },
        (res) => {
          let t = '';
          res.on('data', (d) => (t += d));
          res.on('end', () =>
            resolve({ code: res.statusCode, type: res.headers['content-type'] || '', corps: t })
          );
        }
      );
      req.on('error', (e) => resolve({ code: 0, type: '', corps: String(e) }));
      req.write(JSON.stringify(corps));
      req.end();
    });
  }

  const enTete = (ego, uid) => ({ 'X-EGO': ego || '', 'X-UID': uid || '' });
  const session = (corps) => {
    try {
      const d = JSON.parse(corps);
      return { ego: d.ego, uid: d.uid, session: d.session };
    } catch (e) {
      return {};
    }
  };

  // POST de formulaire (x-www-form-urlencoded), comme le client.
  function posterForm(chemin, corps) {
    return new Promise((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: chemin,
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(corps)
          }
        },
        (res) => {
          let t = '';
          res.on('data', (d) => (t += d));
          res.on('end', () => resolve({ code: res.statusCode, corps: t, json: session(t) }));
        }
      );
      req.on('error', (e) => resolve({ code: 0, corps: String(e), json: {} }));
      req.write(corps);
      req.end();
    });
  }

  const compte = await poster(
    '/register',
    { pseudo: 'testeur', mdp: 'motdepasse1', email: 'testeur@exemple.fr' },
    {}
  );
  const u = session(compte.corps);
  const hUtilisateur = enTete(u.ego, u.uid);

  // Le serveur cree lui-meme un compte "admin" au premier demarrage
  // (server.js, serverListen). On recupere donc ses identifiants depuis
  // comptes.json plutot que d inscrire un second compte admin, qui serait
  // refuse avec 409, et plutot que de recopier le mot de passe par defaut
  // dans un autre fichier.
  function compteAdmin() {
    try {
      const c = JSON.parse(fs.readFileSync(path.join(dataDir, 'comptes.json'), 'utf8'));
      const pseudoAdmin = String(process.env.ADMIN_PSEUDO || 'admin').toLowerCase();
      for (const cle of Object.keys(c)) {
        if (String(c[cle].pseudo || '').toLowerCase() === pseudoAdmin) return c[cle];
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  const adminCompte = compteAdmin();
  // Comportement normal d'un client : le compte admin se connecte et parle
  // a /admin avec son EGO (le controle d'acces passe avant la restriction
  // de preuve, qui ne vise que l'identite). La SESSION (X-Session) est le
  // second jeu, exige par le panneau dashboard.
  const hAdmin = enTete(adminCompte && adminCompte.ego, adminCompte && adminCompte.uid);
  const loginAdmin = await posterForm(
    '/login',
    'pseudo=' + encodeURIComponent('admin') + '&mdp=' + encodeURIComponent(env.ADMIN_MDP)
  );
  if (loginAdmin.json && loginAdmin.json.session) {
    hAdmin['X-Session'] = loginAdmin.json.session;
  }
  const hAdminSession = { 'X-Session': String((loginAdmin.json && loginAdmin.json.session) || '') };
  // Reouverture d'une session admin apres changement de mdp (voir 3e
  // partie : le changement revoque toutes les sessions du compte).
  async function nouvelleSessionAdmin() {
    const lg = await posterForm('/login', 'pseudo=admin&mdp=' + encodeURIComponent('nouveaumdp1'));
    hAdminSession['X-Session'] = String((lg.json && lg.json.session) || '');
    hAdmin['X-Session'] = hAdminSession['X-Session'];
    return lg.code === 200 && !!lg.json.session;
  }

  // Toute route /admin doit refuser l'ego seul : c'est le coeur du
  // durcissement (un ego fuite en logs ne doit pas administrer).
  console.log('');
  console.log('  -- panneau admin : ego seul refuse --');
  let extraE = 0;
  const verifE = (bon, libelle, detail) => {
    extraE++;
    if (bon) {
      ok++;
      console.log('  [OK ] ' + libelle.padEnd(36) + (detail || ''));
    } else {
      ko.push('admin ego seul : ' + libelle);
      console.log('  [KO ] ' + libelle.padEnd(36) + (detail || ''));
    }
  };
  if (u.ego && adminCompte) {
    // Controle d'acces d'abord : un uid de compte non admin est refuse,
    // que l'ego soit present ou non (le panneau est ferme).
    const rEgo = await requete(port, '/admin/data', 'GET', hUtilisateur);
    verifE(rEgo.code === 403, 'admin/data refuse un compte non admin', '-> HTTP ' + rEgo.code);
    const rAnonyme = await requete(port, '/admin/users', 'GET', {});
    verifE(rAnonyme.code === 403, 'admin/users refuse sans identite', '-> HTTP ' + rAnonyme.code);
    // Restriction de preuve : un EGO seul ne suffit plus (il fuit dans les
    // logs). Seules une session, ou un compte non admin, ne passent pas.
    const rEgoInvente = await requete(port, '/admin/users', 'GET', {
      'X-UID': adminCompte.uid,
      'X-EGO': 'ego-invente'
    });
    verifE(
      rEgoInvente.code === 403,
      'admin/users refuse un ego invente',
      '-> HTTP ' + rEgoInvente.code
    );
    const rSess = await requete(port, '/admin/data', 'GET', hAdminSession);
    verifE(rSess.code === 200, 'admin/data accepte avec la session', '-> HTTP ' + rSess.code);
  } else {
    verifE(false, 'conditions admin reunies');
  }

  // chemin, methode, entetes, corps, libelle
  const AUTH = [
    ['/mode', 'POST', hUtilisateur, { m: '1' }, 'mode : passage en EGO'],
    ['/mode', 'POST', hUtilisateur, { m: '2' }, 'mode : retour en BLAMUNE'],
    ['/profil', 'POST', hUtilisateur, { champ: 'ville', valeur: 'Bordeaux' }, 'profil : ecriture'],
    ['/profil', 'POST', hUtilisateur, { champ: 'ville', valeur: 'Lyon' }, 'profil : reecriture'],
    [
      '/profil',
      'POST',
      hUtilisateur,
      { champ: 'ville', valeur: '' },
      'profil : valeur vide refusee'
    ],
    [
      '/profil',
      'POST',
      hUtilisateur,
      { champ: 'inexistant', valeur: 'x' },
      'profil : champ inconnu'
    ],
    ['/profil', 'GET', hUtilisateur, null, 'profil : lecture'],
    ['/preferences', 'GET', hUtilisateur, null, 'preferences : lecture'],
    ['/preferences', 'POST', hUtilisateur, { apprentissage: '1' }, 'preferences : ecriture'],
    ['/historique', 'GET', hUtilisateur, null, 'historique (session reelle)'],
    ['/stats-perso', 'GET', hUtilisateur, null, 'stats perso (session reelle)'],
    // Un ego invente ne resout plus aucune identite : c'est le correctif
    // d'usurpation (server.js, extraireAuth).
    [
      '/tous-les-messages',
      'GET',
      { 'X-UID': u.uid, 'X-EGO': 'ego-invente' },
      null,
      'ego invente refuse'
    ],
    ['/connexions', 'GET', hAdmin, null, 'connexions (admin)'],
    ['/admin/users', 'GET', hAdmin, null, 'liste utilisateurs (admin)'],
    ['/admin/data', 'GET', hAdmin, null, 'donnees admin'],
    ['/admin/logs', 'GET', hAdmin, null, 'journal (admin)'],
    ['/admin/backup', 'GET', hAdmin, null, 'sauvegarde (admin)'],
    ['/stats', 'GET', hAdmin, null, 'stats (admin)'],
    ['/config-api', 'POST', hAdmin, { api_model: 'modele-test' }, 'config API (admin)'],
    ['/admin/restore', 'POST', hAdmin, {}, 'restauration refusee : corps vide'],
    // Le changement de mdp ferme les sessions : il passe en dernier chez
    // l'admin, avant les controles qui en rouvrent une.
    [
      '/admin/change-mdp',
      'POST',
      hAdmin,
      { nouveau_mdp: 'nouveaumdp1' },
      'changement de mdp (admin)'
    ],
    ['/logout', 'POST', hUtilisateur, {}, 'deconnexion'],
    ['/logout', 'POST', hUtilisateur, {}, 'deconnexion repetee']
  ];

  // Refus ATTENDUS (la route doit fonctionner, pas seulement exister).
  const AUTH_REFUS = [['/tous-les-messages', 'GET']];

  console.log('');
  console.log('  -- acces authentifie --');
  if (!u.ego) {
    console.log('  [KO ] inscription utilisateur impossible : ' + compte.corps.slice(0, 90));
    ko.push('inscription');
  } else if (!adminCompte) {
    console.log('  [KO ] compte admin absent de comptes.json');
    ko.push('compte admin');
  } else {
    for (const [chemin, methode, entetes, corps, libelle] of AUTH) {
      const r =
        methode === 'GET'
          ? await requete(port, chemin, 'GET', entetes)
          : await poster(chemin, corps, entetes);
      // La route doit s'executer : ni refus d'authentification, ni erreur
      // serveur. Un 400 metier reste acceptable (corps volontairement vide).
      const attenduRefus = AUTH_REFUS.some(([c]) => c === chemin);
      const executee = attenduRefus
        ? r.code === 401 || r.code === 403
        : r.code !== 401 && r.code !== 403 && r.code !== 500;
      if (executee && r.type.includes('application/json')) {
        ok++;
        console.log('  [OK ] ' + libelle.padEnd(36) + methode + ' ' + chemin + ' -> ' + r.code);
      } else {
        ko.push(libelle + ' (' + methode + ' ' + chemin + ')');
        console.log(
          '  [KO ] ' +
            libelle.padEnd(36) +
            methode +
            ' ' +
            chemin +
            ' -> ' +
            r.code +
            ' ' +
            r.type +
            ' | ' +
            r.corps.slice(0, 70).replace(/\s+/g, ' ')
        );
      }
    }
  }

  // ------------------------------------------------------------------
  // 2e partie bis : PERSONNALISATION.
  //
  // Deux contrats verifies ici, pas seulement l'existence des routes :
  //  - DELETE /profil/:champ oublie UN champ et laisse les autres ;
  //  - /preferences enregistre la coupure de l'apprentissage, refuse une
  //    valeur invalide, et reste en lecture seule pour une invite.
  // Ces tests passent AVANT la suppression de compte (3e partie) : le
  // compte de test existe encore.
  // ------------------------------------------------------------------
  console.log('');
  console.log('  -- personnalisation : oubli cible et preferences --');
  let extraP = 0;
  const verifP = (bon, libelle, detail) => {
    extraP++;
    if (bon) {
      ok++;
      console.log('  [OK ] ' + libelle.padEnd(36) + (detail || ''));
    } else {
      ko.push('personnalisation : ' + libelle);
      console.log('  [KO ] ' + libelle.padEnd(36) + (detail || ''));
    }
  };
  if (u.ego) {
    await poster('/profil', { champ: 'nom', valeur: 'Alice' }, hUtilisateur);
    // ville vaut « Lyon » a ce stade (ecrite par la 2e partie).
    const rDel = await supprimer('/profil/ville', hUtilisateur);
    verifP(rDel.code === 200, 'oubli de la ville (200)', '-> HTTP ' + rDel.code);
    const rApres = await requete(port, '/profil', 'GET', hUtilisateur);
    let profil = {};
    try {
      profil = JSON.parse(rApres.corps).profil || {};
    } catch (e) {}
    verifP(!profil.ville, 'la ville oubliee disparait du profil');
    verifP(
      profil.nom === 'Alice',
      "le nom survit a l'oubli de la ville",
      '-> nom = ' + String(profil.nom)
    );

    const rPrive = await supprimer('/profil/humeur', hUtilisateur);
    verifP(rPrive.code === 400, 'champ prive refuse (400)', '-> HTTP ' + rPrive.code);
    const rInconnu = await supprimer('/profil/inexistant', hUtilisateur);
    verifP(rInconnu.code === 400, 'champ inconnu refuse (400)', '-> HTTP ' + rInconnu.code);

    const rGet0 = await requete(port, '/preferences', 'GET', hUtilisateur);
    let p0 = {};
    try {
      p0 = JSON.parse(rGet0.corps);
    } catch (e) {}
    verifP(
      p0.apprentissage === true && p0.modifiable === true,
      'preferences : defaut actif et modifiable'
    );
    verifP(
      typeof p0.capTokensJour === 'number' &&
        p0.capTokensJour > 0 &&
        typeof p0.tokensJour === 'number',
      'preferences : plafond et consommation de tokens exposes'
    );

    const rOff = await poster('/preferences', { apprentissage: '0' }, hUtilisateur);
    verifP(rOff.code === 200, 'preferences : coupure acceptee', '-> HTTP ' + rOff.code);
    const rGet1 = await requete(port, '/preferences', 'GET', hUtilisateur);
    let p1 = {};
    try {
      p1 = JSON.parse(rGet1.corps);
    } catch (e) {}
    verifP(p1.apprentissage === false, 'preferences : la coupure est persistee');

    const rInvalide = await poster('/preferences', { apprentissage: 'peut-etre' }, hUtilisateur);
    verifP(rInvalide.code === 400, 'preferences : valeur invalide refusee (400)');
    // Remettre l'apprentissage actif : la suite du test ne doit pas
    // dependre de l'ordre des sections.
    await poster('/preferences', { apprentissage: '1' }, hUtilisateur);
  } else {
    verifP(false, 'compte de test disponible');
  }

  // Une invite n'a pas d'enregistrement dans comptes.json : la lecture dit
  // « non modifiable », l'ecriture est refusee en 403 (jamais 500).
  {
    const rInv = await poster('/invite', {}, {});
    let inv = {};
    try {
      inv = JSON.parse(rInv.corps);
    } catch (e) {}
    if (inv.uid && inv.jeton) {
      const hInv = { 'X-UID': inv.uid, 'X-JETON': inv.jeton };
      const rGetInv = await requete(port, '/preferences', 'GET', hInv);
      let pInv = {};
      try {
        pInv = JSON.parse(rGetInv.corps);
      } catch (e) {}
      verifP(pInv.modifiable === false, 'invite : preferences en lecture seule');
      const rPostInv = await poster('/preferences', { apprentissage: '0' }, hInv);
      verifP(rPostInv.code === 403, 'invite : ecriture refusee (403)', '-> HTTP ' + rPostInv.code);
    } else {
      verifP(false, 'invitation creee pour le test');
    }
  }

  // ------------------------------------------------------------------
  // 3e partie : SUPPRESSION DE COMPTE (route destructive).
  //
  // C'est la route la plus puissante du serveur : registre, dossier
  // utilisateur, copie cloud et RAM partent d'un seul appel. En l'absence
  // de test, une regression supprimerait plus (ou moins) en silence.
  // Decorde fourni : d'abord les trois refus, puis le vrai effacement,
  // verifie AU SYSTEME DE FICHIERS, puis l'obsolence de la cible.
  // ------------------------------------------------------------------
  console.log('');
  console.log('  -- suppression de compte (route destructive) --');
  let extra = 0;
  const verif = (bon, libelle, detail) => {
    extra++;
    if (bon) {
      ok++;
      console.log('  [OK ] ' + libelle.padEnd(36) + (detail || ''));
    } else {
      ko.push('suppression compte : ' + libelle);
      console.log('  [KO ] ' + libelle.padEnd(36) + (detail || ''));
    }
  };
  if (u.ego && adminCompte) {
    // Le changement de mdp (fin de la liste AUTH) revoque les sessions : la
    // premiere suffit a prouver la route. On verifie ici que l'ancienne
    // session est bien morte, puis qu'avec une session neuve un mdp trop
    // court est refuse SUR LE FOND (400, pas 403).
    const ancienne = await requete(port, '/stats', 'GET', hAdminSession);
    verifE(
      ancienne.code === 401 || ancienne.code === 403,
      'ancienne session revoquee apres changement de mdp',
      '-> HTTP ' + ancienne.code
    );
    if (await nouvelleSessionAdmin()) {
      const court = await poster('/admin/change-mdp', { nouveau_mdp: 'court' }, hAdminSession);
      verifE(court.code === 400, 'mdp admin trop court refuse (400)', '-> HTTP ' + court.code);
    } else {
      verifE(false, 'session rouverte apres changement de mdp');
    }
    const rHorsAdmin = await poster('/admin/supprimer-compte', { uid: u.uid }, hUtilisateur);
    verif(rHorsAdmin.code === 403, 'refusee hors admin (403)', '-> HTTP ' + rHorsAdmin.code);
    const rCibleAdmin = await poster(
      '/admin/supprimer-compte',
      { uid: adminCompte.uid },
      hAdminSession
    );
    verif(
      rCibleAdmin.code === 400,
      'compte admin non supprimable (400)',
      '-> HTTP ' + rCibleAdmin.code
    );
    const rUidInvalide = await poster(
      '/admin/supprimer-compte',
      { uid: '../fuyard' },
      hAdminSession
    );
    verif(
      rUidInvalide.code === 400,
      'uid hors format refuse (400)',
      '-> HTTP ' + rUidInvalide.code
    );
    const dossierCible = path.join(dataDir, 'users', u.uid);
    const rSupprime = await poster('/admin/supprimer-compte', { uid: u.uid }, hAdminSession);
    verif(rSupprime.code === 200, 'suppression reussie (200)', '-> HTTP ' + rSupprime.code);
    verif(!fs.existsSync(dossierCible), 'dossier utilisateur efface du disque');
    const rIntrouvable = await poster('/admin/supprimer-compte', { uid: u.uid }, hAdminSession);
    verif(
      rIntrouvable.code === 404,
      'compte deja partie -> introuvable (404)',
      '-> HTTP ' + rIntrouvable.code
    );
  } else {
    verif(false, 'conditions du test réunies (compte + admin)');
  }

  // ------------------------------------------------------------------
  // 3e partie bis : SUPPRESSION PAR LE PROPRIETAIRE (DELETE /compte).
  //
  // Exigence Google Play et App Store 5.1.1(v) : l'utilisateur doit pouvoir
  // effacer SON compte depuis l'application. Ce bloc verifie le contrat
  // complet : refus sans confirmation, refus d'une invite, protection de
  // l'admin, puis le vrai effacement verifie AU SYSTEME DE FICHIERS, et
  // l'obsolescence de la cible.
  // ------------------------------------------------------------------
  console.log('');
  console.log('  -- suppression par le proprietaire (DELETE /compte) --');
  let extraS = 0;
  const verifS = (bon, libelle, detail) => {
    extraS++;
    if (bon) {
      ok++;
      console.log('  [OK ] ' + libelle.padEnd(36) + (detail || ''));
    } else {
      ko.push('suppression proprietaire : ' + libelle);
      console.log('  [KO ] ' + libelle.padEnd(36) + (detail || ''));
    }
  };
  // Le compte principal a ete efface par l'admin ci-dessus : on en cree un
  // neuf pour ne dependre d'aucun etat anterieur.
  const compteEph = await poster(
    '/register',
    { pseudo: 'testeur2', mdp: 'motdepasse2', email: 'testeur2@exemple.fr' },
    {}
  );
  const eph = session(compteEph.corps);
  const hEph = enTete(eph.ego, eph.uid);
  const hEphSession = { 'X-Session': eph.session || '' };
  if (eph.ego && eph.uid) {
    // Un ego (ou une session) fuite ne suffit pas : la suppression d'un
    // compte exige la session deja ouverte (ou le mot de passe a /login).
    const egoSeul = await supprimerAvecCorps('/compte', { confirmation: 'SUPPRIMER' }, hEph);
    verifS(egoSeul.code === 401, 'ego seul refuse (401)', '-> HTTP ' + egoSeul.code);
    const sansConf = await supprimer('/compte', hEphSession);
    verifS(sansConf.code === 400, 'sans confirmation refusee (400)', '-> HTTP ' + sansConf.code);

    // Une invitation n'a pas de compte : rien a effacer, et la route le dit
    // (400) au lieu de faire semblant.
    const rInv = await poster('/invite', {}, {});
    let inv = {};
    try {
      inv = JSON.parse(rInv.corps);
    } catch (e) {}
    const invite = await supprimerAvecCorps(
      '/compte',
      { confirmation: 'SUPPRIMER' },
      { 'X-UID': inv.uid, 'X-JETON': inv.jeton }
    );
    verifS(invite.code === 400, 'invite : rien a supprimer (400)', '-> HTTP ' + invite.code);

    // Le compte administrateur ne peut pas disparaitre par cette porte.
    const admin = await supprimerAvecCorps('/compte', { confirmation: 'SUPPRIMER' }, hAdminSession);
    verifS(admin.code === 403, 'compte admin protege (403)', '-> HTTP ' + admin.code);

    const dossierEph = path.join(dataDir, 'users', eph.uid);
    const rSuppr = await supprimerAvecCorps('/compte', { confirmation: 'SUPPRIMER' }, hEphSession);
    verifS(rSuppr.code === 200, 'auto-suppression reussie (200)', '-> HTTP ' + rSuppr.code);
    verifS(!fs.existsSync(dossierEph), 'dossier efface du disque');
    // Le compte supprime disparait AVEC ses sessions : le meme jeton ne
    // s'authentifie plus (401), plutot qu'un 404 « compte introuvable » qui
    // laisserait croire a une identite encore valable.
    const rDeja = await supprimerAvecCorps('/compte', { confirmation: 'SUPPRIMER' }, hEphSession);
    verifS(rDeja.code === 401, 'compte deja parti -> 401', '-> HTTP ' + rDeja.code);
  } else {
    verifS(false, 'compte ephemere cree pour le test');
  }

  // ------------------------------------------------------------------
  // 4e partie : COMPRESSION DES REPONSES.
  //
  // Vraie mesure : le meme fichier, demande sans puis avec
  // Accept-Encoding, doit redecompresser a l'identique. Le dernier
  // controle verifie la revalidation ETag sur la representation en
  // cache (la deuxieme demande passe par la RAM, pas par les routes).
  // ------------------------------------------------------------------
  console.log('');
  console.log('  -- compression des reponses --');
  let extraC = 0;
  const verifCompr = (bon, libelle, detail) => {
    extraC++;
    if (bon) {
      ok++;
      console.log('  [OK ] ' + libelle.padEnd(36) + (detail || ''));
    } else {
      ko.push('compression : ' + libelle);
      console.log('  [KO ] ' + libelle.padEnd(36) + (detail || ''));
    }
  };
  {
    const rNue = await requeteBrute(port, '/style.css');
    verifCompr(
      rNue.code === 200 && !rNue.entetes['content-encoding'],
      'sans demande : pas compresse',
      '-> HTTP ' + rNue.code
    );
    const rGz = await requeteBrute(port, '/style.css', {
      'Accept-Encoding': 'gzip'
    });
    verifCompr(
      rGz.entetes['content-encoding'] === 'gzip',
      'style.css part en gzip',
      rNue.corps.length + ' -> ' + rGz.corps.length + ' octets'
    );
    verifCompr(
      (() => {
        try {
          return zlib.gunzipSync(rGz.corps).equals(rNue.corps);
        } catch (e) {
          return false;
        }
      })(),
      'le gzip redecompresse l original exactement'
    );
    // Le plus lourd des assets : app.js doit partir en brotli.
    const rBr = await requeteBrute(port, '/app.js', {
      'Accept-Encoding': 'gzip, deflate, br'
    });
    const tailleBrut = fs.statSync(path.join(RACINE, 'site', 'app.js')).size;
    verifCompr(
      rBr.entetes['content-encoding'] === 'br',
      'app.js part en brotli',
      Math.round(tailleBrut / 1024) + ' Ko -> ' + Math.round(rBr.corps.length / 1024) + ' Ko'
    );
    verifCompr(rBr.corps.length < tailleBrut / 3, 'le brotli divise le poids par plus de 3');
    // Revalidation sur la representation en cache : 2e demande sertie
    // depuis la RAM porte le meme etag ; reconnu, elle devient un 304.
    const etag = rGz.entetes.etag || '';
    verifCompr(etag !== '', 'un etag accompagne la representation');
    const r304 = await requeteBrute(port, '/style.css', {
      'Accept-Encoding': 'gzip',
      'If-None-Match': etag
    });
    verifCompr(r304.code === 304, 'revalidation depuis le cache -> 304', '-> HTTP ' + r304.code);
  }

  // Attendre la FIN du processus avant de nettoyer : SQLite garde le fichier
  // ouvert, et un rm dans la foulée echoue en EBUSY.
  const termine = new Promise((r) => srv.on('exit', r));
  srv.kill();
  await termine;
  await new Promise((r) => setTimeout(r, 300));
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch (e) {
    console.log('  (nettoyage du dossier temporaire ignore : ' + e.code + ')');
  }

  console.log('');
  const total = CAS.length + (u.ego ? AUTH.length : 1) + extra + extraC + extraP + extraS + extraE;
  console.log(ok + '/' + total + ' controles reussis');
  if (ko.length) {
    console.log('PROBLEMES :');
    for (const k of ko) console.log('  - ' + k);
    process.exit(1);
  }
  console.log('Aucun decrochage : aucune route n est capturee par un wildcard.');
})();
