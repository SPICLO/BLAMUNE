// =====================================================================
//  Routes : diagnostic et administration
// =====================================================================
//  /ping et /health (sondes de disponibilite), /connexions, et tout le
//  panneau admin : export de donnees, liste des utilisateurs, journal des
//  erreurs, sauvegarde et restauration, export brut des messages.
//
//  Extrait de server.js. Comme dans lib/routes/compte.js, comptes et stats
//  passent par des getters car ils sont reaffectes ailleurs.
//
//  Le droit admin est centralise dans isAdminUid(), utilise par toutes ces
//  routes : le laisser ici evite d'avoir a le reconcilier a chaque route.
// =====================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const adminRegle = require('../admin_regle');
const plans = require('../plans');

function creerRoutesAdmin(app, deps) {
  const {
    racine,
    logsDir,
    usersDir,
    getComptes,
    getStats,
    getConfig,
    persisterConfig,
    getEtat,
    getPoolSante,
    getQdrantSante,
    getEtatEmbeddings,
    getGardiens,
    getSortie,
    getEcritures,
    // Consommation de tokens (fenetre 60 s + jour) : mesure reelle des
    // appels modele, par fournisseur quand il la donne.
    getTokens,
    // Reprise / forcage de l'etat et du proactif differes (voir /admin/etat).
    lireEtat,
    reprendreEtat,
    lireProactif,
    reprendreProactif,
    getGardeFichiers,
    connexionsActives,
    modeParUser,
    savoirDb,
    lireMemoire,
    chargerHistorique,
    etatAlertes,
    etatModele,
    getIp,
    checkRateLimit,
    extraireAuth,
    creerSauvegarde,
    appliquerSauvegarde,
    loggerErreur,
    sauvegarderComptes,
    // Registre + dossier + cloud + RAM, implementation partagee avec
    // DELETE /compte (lib/suppression_compte.js).
    supprimerCompte,
    hashMdpScrypt,
    savoirListe,
    savoirEnregistrer,
    savoirSupprimer,
    faitsEnAttente,
    validerFait,
    getTestIdentite,
    storage
  } = deps;

  // Helper: check if user is admin.
  // La regle (ADMIN_PSEUDO / ADMIN_UID, avec repli sur "admin" pour une
  // valeur de configuration invalide) vit dans lib/admin_regle.js : le
  // panneau et le serveur doivent repondre PAREIL sur un meme compte.
  function isAdminUid(uid) {
    const comptes = getComptes();
    for (const cle of Object.keys(comptes)) {
      const c = comptes[cle];
      if (c.uid === uid) return adminRegle.estAdminCompte(c);
    }
    return false;
  }

  // Connexions actives : on ignore tout ce qui est inactif depuis 5 min,
  // sinon la liste grossirait a chaque message sans jamais se vider.
  function connexionsVivantes() {
    const now = Date.now();
    return Object.values(connexionsActives).filter((c) => now - c.derniereActivite < 300000);
  }

  /** Parcourt users/ et renvoie tous les echanges, tous utilisateurs confondus. */
  function lireTousLesMessages() {
    const messages = [];
    const d = path.join(usersDir);
    if (!fs.existsSync(d)) return messages;
    const dirs = fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory());
    for (const x of dirs) {
      for (const mode of ['1', '2']) {
        const f = path.join(d, x.name, `historique_mode${mode}.json`);
        if (!fs.existsSync(f)) continue;
        try {
          const hist = JSON.parse(fs.readFileSync(f, 'utf8'));
          hist.forEach((h) => messages.push({ uid: x.name, ...h }));
        } catch (e) {}
      }
    }
    return messages;
  }

  // Health check
  app.get('/ping', (req, res) => {
    const auth = extraireAuth(req);
    const mode = auth.uid && modeParUser[auth.uid] ? modeParUser[auth.uid] : '2';
    res.json({ ok: true, etat: getEtat(), mode });
  });

  // Keep-alive health check (pour UptimeRobot/cron)
  app.get('/health', async (req, res) => {
    // sante() est asynchrone (va questionner Qdrant) : on attend le
    // resultat avant de repondre, sinon JSON criserait une Promise en {}.
    let etatQdrant = null;
    try {
      if (getQdrantSante) etatQdrant = await getQdrantSante();
    } catch (e) {
      etatQdrant = null;
    }
    // Reponse a DEUX NIVEAUX :
    //  - sans auth admin : le RESUME — ok + uptime + qdrant (la sonde
    //    Render/UptimeRobot n'a besoin que de « l'instance est vivante »).
    //    Le detail complet (file de concurrence, cooldowns par
    //    fournisseur, octets du jour, top chemins, paliers) est une carte
    //    donnee a un attaquant : il y lit nos seuils exacts et l'etat de
    //    saturation en temps reel, pour calibrer son rythme juste sous.
    //  - avec auth admin : le detail complet, comme avant.
    const auth = extraireAuth(req);
    const admin = auth.uid && isAdminUid(auth.uid);
    if (!admin) {
      return res.json({ ok: true, timestamp: Date.now(), uptime: process.uptime() });
    }
    res.json({
      ok: true,
      timestamp: Date.now(),
      uptime: process.uptime(),
      // Pool IA : cooldowns en cours par fournisseur (supervision
      // anti-saturation). Champs ajoutes en fin : les sondes existantes
      // ignorent ce qu'elles ne connaissent pas.
      pool: getPoolSante ? getPoolSante() : undefined,
      // Gardiens anti-saturation : file de concurrence, tension (429),
      // cache de recherche. Les sondes existantes ignorent ce champ.
      gardiens: getGardiens ? getGardiens() : undefined,
      // Consommation de tokens : fenetre glissante de 60 s + totaux du jour.
      tokens: getTokens ? getTokens() : undefined,
      // Bande passante sortante (octets du jour, familles + top chemins) :
      // la seule statistique qui previent une suspension Render avant
      // qu'elle n'arrive. gardeFichiers : le mur en octets par IP/jour
      // (etat public, sans aucune liste d'IP).
      sortie: getSortie ? getSortie() : undefined,
      // Ecritures disque (phase 3, P3-1) : demandees vs reellement faites.
      // Un rapport ecritures/demandes proche de 1 dit que la fenetre n'absorbe
      // rien ; proche de 0, que le flush groupe fait son travail.
      ecritures: getEcritures ? getEcritures() : undefined,
      gardeFichiers: getGardeFichiers ? getGardeFichiers() : undefined,
      // Index semantique savoir (null si Qdrant non configure).
      qdrant: etatQdrant && etatQdrant.statut === 'inactif' ? null : etatQdrant,
      // Embeddings (phase 3, P3-4) : mode (gemini/local/inactif), faits
      // restant a calculer, echecs. Sans ce chiffre, un boot qui repaie
      // 10 000 embeddings est invisible.
      embeddings: getEtatEmbeddings ? getEtatEmbeddings() : undefined
    });
  });

  // Active connections (admin only)
  app.get('/connexions', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    res.json({ ok: true, connexions: connexionsVivantes() });
  });

  // Admin: all data
  app.get('/admin/data', (req, res) => {
    const ip = getIp(req);
    if (!checkRateLimit(`admin-route:${ip}`, 300))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    const connexions = connexionsVivantes();
    const messages = [];
    const d = path.join(usersDir);
    if (fs.existsSync(d)) {
      const dirs = fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory());
      for (const x of dirs) {
        for (const mode of ['1', '2']) {
          const f = path.join(d, x.name, `historique_mode${mode}.json`);
          if (fs.existsSync(f)) {
            try {
              const hist = JSON.parse(fs.readFileSync(f, 'utf8'));
              let pendingUser = null;
              let pendingTime = null;
              for (let i = 0; i < hist.length; i++) {
                const h = hist[i];
                if (h.qui === 'moi') {
                  if (pendingUser) {
                    messages.push({
                      uid: x.name,
                      pseudo: x.name,
                      message: pendingUser,
                      reponse: '',
                      heure: pendingTime
                    });
                  }
                  pendingUser = h.texte;
                  pendingTime = h.t ? new Date(h.t * 1000).toLocaleTimeString('fr-FR') : '-';
                } else if (h.qui === 'bot') {
                  messages.push({
                    uid: x.name,
                    pseudo: x.name,
                    message: pendingUser || '',
                    reponse: h.texte,
                    heure:
                      pendingTime || (h.t ? new Date(h.t * 1000).toLocaleTimeString('fr-FR') : '-')
                  });
                  pendingUser = null;
                }
              }
              if (pendingUser) {
                messages.push({
                  uid: x.name,
                  pseudo: x.name,
                  message: pendingUser,
                  reponse: '',
                  heure: pendingTime
                });
              }
            } catch (e) {}
          }
        }
      }
    }
    // Pagination : limit (défaut 50, max 200) et page (défaut 1).
    const limit = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200);
    const page = Math.max(parseInt(req.query.page || '1', 10) || 1, 1);
    const offset = (page - 1) * limit;
    messages.sort((a, b) => {
      const ta = a.heure || '';
      const tb = b.heure || '';
      return tb.localeCompare(ta);
    });
    const messagesTotal = messages.length;
    const messagesPagines = messages.slice(offset, offset + limit);
    const savoirTotal = [];
    try {
      for (const e of savoirDb.toutesAvecCategorie()) {
        savoirTotal.push({ topic: e.cle, contenu: e.reponse, categorie: e.categorie });
      }
    } catch (e) {}
    const vocabTotal = [];
    try {
      const f = path.join(racine, 'vocabulaire.txt');
      if (fs.existsSync(f)) {
        fs.readFileSync(f, 'utf8')
          .split('\n')
          .filter((l) => l.trim())
          .forEach((l) => vocabTotal.push(l.trim()));
      }
    } catch (e) {}
    // Premier profil utilisateur non vide : sert d apercu dans l admin.
    let profil = {};
    try {
      if (fs.existsSync(d)) {
        const dirs2 = fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory());
        for (const x of dirs2) {
          const mem = lireMemoire(x.name);
          if (
            mem.nom ||
            mem.age ||
            mem.hobby ||
            mem.plat ||
            mem.aime ||
            mem.aimePas ||
            mem.genre ||
            mem.humeur
          ) {
            profil = mem;
            break;
          }
        }
      }
    } catch (e) {}
    const modeGlobal =
      Object.keys(modeParUser).length > 0 ? modeParUser[Object.keys(modeParUser)[0]] : '2';
    const config = getConfig();
    res.json({
      ok: true,
      stats: getStats(),
      alertes: etatAlertes(),
      modele: etatModele(),
      // Gardiens anti-saturation : file de concurrence, comptage 429 /
      // mode eco, cache de recherche. Champ ajouté en fin : le tableau
      // existant l'ignore s'il ne le connait pas.
      gardiens: getGardiens ? getGardiens() : undefined,
      tokens: getTokens ? getTokens() : undefined,
      connexions,
      messages: messagesPagines,
      messagesTotal,
      messagesPage: page,
      messagesLimit: limit,
      messagesPages: Math.max(1, Math.ceil(messagesTotal / limit)),
      savoir: savoirTotal.slice(0, 100),
      savoirTotal: savoirTotal.length,
      vocabulaire: vocabTotal.slice(0, 100),
      vocabulaireTotal: vocabTotal.length,
      profil,
      mode: modeGlobal,
      config: {
        api_provider: config.api_provider,
        api_configured: !!config.api_key && config.api_key !== 'ego'
      }
    });
  });

  // Admin: users list
  app.get('/admin/users', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    const comptes = getComptes();
    const users = [];
    for (const cle of Object.keys(comptes)) {
      const c = comptes[cle];
      let msgCount = 0;
      for (const mode of ['1', '2']) {
        const f = path.join(usersDir, c.uid, `historique_mode${mode}.json`);
        if (fs.existsSync(f)) {
          try {
            msgCount += JSON.parse(fs.readFileSync(f, 'utf8')).length;
          } catch (e) {}
        }
      }
      const infos = plans.infosPlan(c);
      users.push({
        pseudo: c.pseudo,
        email: c.email,
        uid: c.uid,
        cree: c.cree || '-',
        messages: msgCount,
        plan: infos.plan,
        planDeclare: infos.planDeclare,
        planExpire: infos.planExpire,
        capJour: infos.capJour,
        emailVerifie: c.emailVerifie === true
      });
    }
    res.json({ ok: true, users });
  });

  // Attribution d'un plan (free/pro) et d'une expiration par l'admin.
  app.post('/admin/plan', (req, res) => {
    const ip = getIp(req);
    if (!checkRateLimit(`admin-route:${ip}`, 300))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    const ident = String((req.body && (req.body.uid || req.body.pseudo)) || '').trim();
    if (!ident) return res.status(400).json({ ok: false, message: 'uid ou pseudo requis' });
    const comptes = getComptes();
    let compte = null;
    if (comptes[ident.toLowerCase()]) compte = comptes[ident.toLowerCase()];
    if (!compte) {
      for (const cle of Object.keys(comptes)) {
        if (comptes[cle] && comptes[cle].uid === ident) {
          compte = comptes[cle];
          break;
        }
      }
    }
    if (!compte) return res.status(404).json({ ok: false, message: 'Compte introuvable' });
    const plan = plans.normaliserPlan(req.body.plan);
    if (!plan) return res.status(400).json({ ok: false, message: 'Plan invalide (free ou pro).' });
    const expiration = plans.normaliserExpiration(req.body.planExpire);
    if (expiration === undefined)
      return res.status(400).json({ ok: false, message: 'Date d expiration invalide.' });
    compte.plan = plan;
    compte.planExpire = expiration;
    sauvegarderComptes();
    res.json({
      ok: true,
      uid: compte.uid,
      pseudo: compte.pseudo,
      ...plans.infosPlan(compte)
    });
  });

  // ==================== NETTOYAGE ADMIN DU SAVOIR ====================
  // Le savoir est un melange de faits appris en usage (l'extraction peut
  // avoir buggue avant ses garde-fous) et de faits amenes a la main. Un
  // humain relit, corrige ou OUBLIE : l'apprentissage automatique ne
  // supprime jamais, par principe (regle de propriete du savoir_db).
  // Route   : /admin/savoir (lecture paginee + recherche + file des faits
  //           PROPOSES par les invites, en attente de validation)
  // Ecriture: /admin/savoir/mettre (corrige, passe par le choke point
  //           savoirEnregistrer : mem nettoyage, export, Qdrant)
  // Oubli   : /admin/savoir/supprimer (base + capture memoire + Qdrant)
  // Accord  : /admin/savoir/valider (P3-5 : un invite propose, l'admin
  //           accepte ou supprime ; il n'existe pas de troisieme etat)
  // Un refus par PREUVE est distinct d'un refus de DROIT : un client qui
  // envoie un ego (fuite en logs, session expiree) obtient un 401 « prouve
  // ton identite » au lieu d'un 403 « tu n'es pas admin » qui laissait croire
  // a une erreur de compte.
  function adminAutorise(req, res) {
    const auth = extraireAuth(req);
    if (!auth.uid) {
      res.status(401).json({ ok: false, message: 'Non autorise' });
      return null;
    }
    if (!isAdminUid(auth.uid)) {
      res.status(403).json({ ok: false, message: 'Non autorise' });
      return null;
    }
    return auth;
  }

  app.get('/admin/savoir', (req, res) => {
    if (!adminAutorise(req, res)) return;
    try {
      const q = (req.query.recherche || '').toString().substring(0, 120);
      const page = parseInt(req.query.page || '1', 10);
      const par = parseInt(req.query.par || '100', 10);
      // `enAttente` est une LISTE (pas un compteur) : l'admin doit voir le
      // texte propose avant de l'accepter dans savoir.txt. Plafonnee comme
      // la page de faits : au-dela, c'est du triage a la main, pas une file.
      const attente = typeof faitsEnAttente === 'function' ? faitsEnAttente() : [];
      res.json({
        ok: true,
        ...savoirListe(q, page, par),
        enAttente: attente.slice(0, 200),
        enAttenteTotal: attente.length
      });
    } catch (e) {
      loggerErreur('admin-savoir', e.message);
      res.status(500).json({ ok: false, message: 'Erreur de lecture du savoir' });
    }
  });

  // Etat interieur d'un utilisateur (conscience/proactif) : reprise EN MEMOIRE
  // de la version differee (phase 3, P3-1). Depuis que etat_blamune.json est
  // ecrit par fenetre, une fixture posee sur le disque serait ecrasee par le
  // cache en attente au message suivant. Cette route ne fait que deux choses :
  // relire l'etat au moment voulu, ou le FORCER (remplacement complet).
  app.post('/admin/etat', express.json({ limit: '20kb' }), (req, res) => {
    if (!adminAutorise(req, res)) return;
    const uid = String(req.body.uid || '').trim();
    if (!uid) return res.status(400).json({ ok: false, message: 'uid obligatoire' });
    // proactif: true = relire proactif.json du disque MAINTENANT (les tests
    // posent une fixture sur le fichier ; la version differee du serveur
    // doit laisser la place au disque, sans reecrire de notice).
    if (req.body.proactif === true) {
      reprendreProactif(uid);
      return res.json({ ok: true, proactif: lireProactif(uid) });
    }
    if (req.body.etat && typeof req.body.etat === 'object') {
      const e = req.body.etat;
      const nombre = (v) => (typeof v === 'number' ? v : 0);
      reprendreEtat(uid, {
        premierContact: nombre(e.premierContact),
        dernierContact: nombre(e.dernierContact),
        sessions: nombre(e.sessions),
        messages: nombre(e.messages),
        souvenirs: Array.isArray(e.souvenirs) ? e.souvenirs : []
      });
      return res.json({ ok: true, force: true, etat: lireEtat(uid) });
    }
    res.json({ ok: true, etat: lireEtat(uid) });
  });

  app.post('/admin/savoir/mettre', express.json({ limit: '20kb' }), (req, res) => {
    if (!adminAutorise(req, res)) return;
    const cle = String(req.body.cle || '').trim();
    const reponse = String(req.body.reponse || '').trim();
    if (!cle || !reponse)
      return res.status(400).json({ ok: false, message: 'cle et reponse obligatoires' });
    const cat = Number.isFinite(Number(req.body.categorie))
      ? Number(req.body.categorie)
      : undefined;
    // Le choke point s'occupe de la normalisation '|', de l'export et de
    // la mise a jour semantique : l'admin ne copie aucun de ces soins.
    const ok = savoirEnregistrer(cle, reponse, cat === undefined ? undefined : cat, 'admin');
    if (!ok) return res.status(500).json({ ok: false, message: 'Ecriture refusee' });
    res.json({ ok: true });
  });

  // Valider un fait propose par un invite (P3-5). Le fait est deja en base
  // (valide = 0) : on ne le reecrit pas a la main, validerFait refait les
  // reflets (Map de secours, export, index semantique) par le choke point.
  app.post('/admin/savoir/valider', express.json({ limit: '4kb' }), async (req, res) => {
    if (!adminAutorise(req, res)) return;
    const cle = String(req.body.cle || '').trim();
    if (!cle) return res.status(400).json({ ok: false, message: 'cle obligatoire' });
    try {
      const ok = await validerFait(cle);
      if (!ok) return res.status(404).json({ ok: false, message: 'fait en attente introuvable' });
      res.json({ ok: true });
    } catch (e) {
      loggerErreur('admin-savoir', 'validation: ' + e.message);
      res.status(500).json({ ok: false, message: 'Validation impossible' });
    }
  });

  app.post('/admin/savoir/supprimer', express.json({ limit: '20kb' }), async (req, res) => {
    if (!adminAutorise(req, res)) return;
    const cle = String(req.body.cle || '').trim();
    if (!cle) return res.status(400).json({ ok: false, message: 'cle obligatoire' });
    try {
      const r = await savoirSupprimer(cle);
      if (!r.ok) return res.status(404).json({ ok: false, message: r.remarque || 'introuvable' });
      // La suppression Qdrant est un fond : on attend grace au catch
      // interne (non bloquant), la reponse ne depend pas d'elle.
      res.json({ ok: true });
    } catch (e) {
      loggerErreur('admin-savoir', e.message);
      res.status(500).json({ ok: false, message: 'Erreur de suppression' });
    }
  });

  // Avis (👍/👎) : compteur global + dernieres reponsees baissees — la
  // boussole produit : ce que les visiteurs ont trouve bacle.
  // BOUCLE FERMEE (phase 3, P3-6) : chaque avis porte `traite` (0/1) ; un
  // 👎 n'est plus un chiffre perdu dans un fichier, c'est une ligne que
  // l'admin ferme — soit en corrigeant le savoir, soit en l'ignorant. Les
  // `enAttente` sont les 👎 des 7 derniers jours non traites : le seul
  // chiffre a regarder pour savoir si le savoir deraille.
  function lireAvis() {
    try {
      const f = path.join(racine, 'avis.json');
      if (!fs.existsSync(f)) return [];
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      return Array.isArray(j) ? j : [];
    } catch (e) {
      return [];
    }
  }

  // Ecriture atomique (tmp + rename) : un avis corrompu a moitie ferait
  // perdre le fichier entier, comme dans lib/routes/avis.js.
  function ecrireAvis(liste) {
    const f = path.join(racine, 'avis.json');
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(liste, null, 0), 'utf8');
    fs.renameSync(tmp, f);
  }

  app.get('/admin/avis', (req, res) => {
    if (!adminAutorise(req, res)) return;
    const liste = lireAvis();
    const stats = getStats();
    const haut = stats.avisHaute || 0;
    const bas = stats.avisBasse || 0;
    liste.sort((a, b) => b.t - a.t);
    const depuis7J = Date.now() - 7 * 86400000;
    const enAttente = liste.filter(
      (a) => a.avis === 'down' && !a.traite && (a.t || 0) >= depuis7J
    ).length;
    // Signalements de contenu IA : meme file de travail que les 👎, mais
    // comptes a part — un signalement n'est pas un jugement de qualite.
    const signalements = liste.filter(
      (a) => a.avis === 'report' && !a.traite && (a.t || 0) >= depuis7J
    ).length;
    res.json({
      ok: true,
      counters: { haute: haut, basse: bas },
      enAttente,
      signalements,
      derniers: liste.slice(0, 100),
      total: liste.length
    });
  });

  // Marquer un avis comme traite (ou le rouvrir). L'idee : l'admin voit un
  // 👎, corrige le fait dans /admin/savoir/mettre, puis ferme l'avis. Sans
  // cette route, la liste ne faisait que grossir.
  app.post('/admin/avis/traiter', express.json({ limit: '4kb' }), (req, res) => {
    if (!adminAutorise(req, res)) return;
    const t = Number(req.body.t);
    if (!Number.isFinite(t) || t <= 0)
      return res.status(400).json({ ok: false, message: 'avis (t) obligatoire' });
    const traite = req.body.traite !== false;
    const liste = lireAvis();
    // Un avis est identifie par son HORODATAGE (pose a la creation) : les
    // votes sont anonymes dans l'usage, il n'y a pas d'id stable a exposer.
    const cible = liste.find((a) => a && Number(a.t) === t);
    if (!cible) return res.status(404).json({ ok: false, message: 'avis introuvable' });
    cible.traite = traite ? 1 : 0;
    cible.traiteLe = traite ? new Date().toISOString() : null;
    try {
      ecrireAvis(liste);
    } catch (e) {
      loggerErreur('admin-avis', 'ecriture: ' + e.message);
      return res.status(500).json({ ok: false, message: 'Ecriture impossible' });
    }
    res.json({ ok: true, traite: !!traite });
  });

  // ==================== AUTO-TEST D'IDENTITE ====================
  // Rapport de la tache de fond (voir lib/autotest_identite.js) : chaque
  // jour, le bot se pose ses questions d'identite dans 4 langues ; si une
  // reponse desole, le signal arrive ICI (et dans les logs), bien avant
  // qu'un visiteur ne le remarque.
  app.get('/admin/test-identite', (req, res) => {
    if (!adminAutorise(req, res)) return;
    res.json({ ok: true, ...(getTestIdentite ? getTestIdentite() : { actif: false }) });
  });

  // Journal des erreurs (admin) : les 200 dernieres lignes de logs/erreurs.log.
  // Sert a voir en prod ce qui a casse (modeles en echec, quota, plantages).
  app.get('/admin/logs', (req, res) => {
    const ip = getIp(req);
    if (!checkRateLimit(`admin-route:${ip}`, 300))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    let texte = '';
    try {
      const f = path.join(logsDir, 'erreurs.log');
      if (fs.existsSync(f)) texte = fs.readFileSync(f, 'utf8');
    } catch (e) {}
    res.json({
      ok: true,
      lignes: texte
        .split('\n')
        .filter((l) => l.trim())
        .slice(-200)
    });
  });

  // Sauvegarde complete (admin) : telecharge tout ce qui doit survivre a la
  // perte de l'instance Render. Meme reponse que celle envoyee au cloud.
  // Chiffrement optionnel : si la query ?cle= est presente, les donnees sont
  // chiffrees en AES-256-CBC (cle derivee par scrypt). L'admin doit conserver
  // cette cle pour pouvoir restaurer.
  app.get('/admin/backup', (req, res) => {
    const ip = getIp(req);
    if (!checkRateLimit(`admin-route:${ip}`, 300))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    try {
      const snap = creerSauvegarde();
      const donnees = JSON.stringify(snap, null, 2);
      const cle = String(req.query.cle || '').trim();
      const nom = 'blamune-sauvegarde-' + new Date().toISOString().slice(0, 10) + '.json';
      if (cle) {
        // Chiffrement AES-256-CBC avec cle derivee par scrypt.
        const sel = crypto.randomBytes(16);
        const cleDerivee = crypto.scryptSync(cle, sel, 32);
        const iv = crypto.randomBytes(16);
        const chiffreur = crypto.createCipheriv('aes-256-cbc', cleDerivee, iv);
        let chiffre = chiffreur.update(donnees, 'utf8', 'base64');
        chiffre += chiffreur.final('base64');
        const paquet = {
          version: 1,
          algorithme: 'aes-256-cbc',
          sel: sel.toString('base64'),
          iv: iv.toString('base64'),
          donnees: chiffre
        };
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="' + nom.replace('.json', '.encrypted.json') + '"'
        );
        res.setHeader('X-Blamune-Chiffre', '1');
        res.send(JSON.stringify(paquet, null, 2));
      } else {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="' + nom + '"');
        res.send(donnees);
      }
    } catch (e) {
      loggerErreur('backup', e.message);
      res.status(500).json({ ok: false, message: 'Erreur de sauvegarde' });
    }
  });

  // Restauration (admin) : reecrit les fichiers de la sauvegarde puis
  // recharge comptes/invites/stats en memoire. Pas de redemarrage.
  // Identite et quota verifies AVANT de parser jusqu'a 50 mb.
  function verifierRestauration(req, res, next) {
    const ip = getIp(req);
    if (!checkRateLimit(`restore:${ip}`, 5))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    next();
  }
  app.post('/admin/restore', verifierRestauration, express.json({ limit: '50mb' }), (req, res) => {
    try {
      let donnees = req.body;
      // Detecte une sauvegarde chiffree (paquet { version, algorithme, sel, iv, donnees }).
      if (
        donnees &&
        typeof donnees === 'object' &&
        !Array.isArray(donnees) &&
        donnees.version === 1 &&
        donnees.algorithme === 'aes-256-cbc' &&
        donnees.sel &&
        donnees.iv &&
        donnees.donnees
      ) {
        const cle = String(req.body.cle || req.query.cle || '').trim();
        if (!cle)
          return res.status(400).json({ ok: false, message: 'Cle de dechiffrement requise.' });
        const sel = Buffer.from(donnees.sel, 'base64');
        const iv = Buffer.from(donnees.iv, 'base64');
        const cleDerivee = crypto.scryptSync(cle, sel, 32);
        const dechiffreur = crypto.createDecipheriv('aes-256-cbc', cleDerivee, iv);
        let dechiffre = dechiffreur.update(donnees.donnees, 'base64', 'utf8');
        dechiffre += dechiffreur.final('utf8');
        donnees = JSON.parse(dechiffre);
      }
      const ecrits = appliquerSauvegarde(donnees);
      console.log(`[BLAMUNE] Restauration : ${ecrits} fichier(s) reecrit(s)`);
      res.json({ ok: true, fichiers: ecrits });
    } catch (e) {
      loggerErreur('restore', e.message);
      res.status(400).json({ ok: false, message: e.message });
    }
  });

  // All messages (admin only) — avec pagination pour eviter la lecture O(n)
  // de tous les historiques a chaque appel.
  app.get('/tous-les-messages', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid) return res.status(401).json({ ok: false, error: 'Non autorise' });
    // Pagination : limit (défaut 50, max 200) et page (défaut 1).
    const limit = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200);
    const page = Math.max(parseInt(req.query.page || '1', 10) || 1, 1);
    const offset = (page - 1) * limit;
    // Le passage sur la liste des comptes n'est pas decoratif : sans au
    // moins un compte enregistre il n'existe pas d'admin, et l'export
    // global doit rester refuse.
    const estAdmin = Object.keys(getComptes()).length > 0 && isAdminUid(auth.uid);
    if (estAdmin) {
      const tous = lireTousLesMessages();
      const total = tous.length;
      const pagines = tous.slice(offset, offset + limit);
      res.json({
        ok: true,
        messages: pagines,
        total,
        page,
        limit,
        pages: Math.max(1, Math.ceil(total / limit))
      });
      return;
    }
    const messages = [];
    for (const mode of ['1', '2']) {
      const hist = chargerHistorique(auth.uid, mode);
      hist.forEach((h) => messages.push({ uid: auth.uid, ...h }));
    }
    const total = messages.length;
    const pagines = messages.slice(offset, offset + limit);
    res.json({
      ok: true,
      messages: pagines,
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit))
    });
  });

  // Stats (admin only)
  app.get('/stats', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid) return res.status(403).json({ ok: false, message: 'Non autorise' });
    // Comme /tous-les-messages : sans aucun compte enregistre, l'admin
    // n'existe pas et la route doit rester fermee.
    if (!(Object.keys(getComptes()).length > 0 && isAdminUid(auth.uid))) {
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    }
    res.json({
      ...getStats(),
      apiProvider: getConfig().api_provider,
      apiConfigured: !!getConfig().api_key && getConfig().api_key !== 'ego',
      sauvegarde: storage.etatSauvegarde(),
      alertes: etatAlertes(),
      modele: etatModele(),
      tokens: getTokens ? getTokens() : undefined
    });
  });

  // Config API (admin only)
  app.post('/config-api', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise (admin requis)' });
    try {
      const config = getConfig();
      // "***" est le masque affiche dans le panneau : le renvoyer tel quel
      // n'aurait pas d'effet et effacerait la cle si on ne filtrait pas.
      const branches = {};
      if (req.body.api_key && req.body.api_key !== '***') branches.api_key = req.body.api_key;
      if (req.body.api_provider) branches.api_provider = req.body.api_provider;
      if (req.body.api_model) branches.api_model = req.body.api_model;
      if (req.body.api_url) branches.api_url = req.body.api_url;
      if (!Object.keys(branches).length)
        return res.status(400).json({
          ok: false,
          message: 'Aucune valeur reconnue (api_key/api_provider/api_model/api_url).'
        });
      for (const champ of Object.keys(branches)) config[champ] = branches[champ];
      // Persistance : sinon la configuration saisie ne survit pas au
      // redemarrage de l'instance (dans le cas de Render, a ch Преdeploiement).
      const ecriture = persisterConfig(branches);
      let message = 'Configuration mise a jour.';
      if (ecriture.persistes.length)
        message +=
          ' Enregistree pour les prochains demarrages (' + ecriture.persistes.join(', ') + ').';
      if (ecriture.bloquesEnv && Object.keys(ecriture.bloquesEnv).length) {
        const noms = Object.keys(ecriture.bloquesEnv)
          .map((k) => k + ' (fixe par ' + ecriture.bloquesEnv[k] + ')')
          .join(', ');
        message += ' Attention, non persiste : ' + noms + ' — l environnement reste prioritaire.';
      }
      res.json({
        ok: true,
        message,
        persistes: ecriture.persistes,
        bloques_env: ecriture.bloquesEnv
      });
    } catch (e) {
      res.json({ ok: false, message: 'Erreur de configuration' });
    }
  });

  // Suppression d'un compte (admin) : efface le registre, le dossier
  // utilisateur (memoire, historiques, resumes), la copie cloud
  // (historiques + memoire) et la RAM du serveur. Destructif a souhait
  // mais utilise pour les comptes de test et les faux comptes.
  // Impossibilites voulues : supprimer un admin (dans quel panneau se
  // reconnecterait-on ?) et supprimer l'admin connecte (son token survivrait).
  app.post('/admin/supprimer-compte', (req, res) => {
    const ip = getIp(req);
    if (!checkRateLimit(`admin-route:${ip}`, 300))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    const uid = String((req.body && req.body.uid) || '').trim();
    if (!uid) return res.status(400).json({ ok: false, message: 'uid requis' });
    // Un uid est fabrique par ce serveur : 'inv_' + 24 hex (invite) ou
    // 'u' + 12 hex (compte). Sans ce garde, le corps adresserait fs.rmSync
    // ou il veut : '../x' effacerait un dossier arbitraire. Cote admin
    // seulement, mais un simple copier-coller rate suffit pour detruire.
    if (!/^inv_[0-9a-f]{24}$/.test(uid) && !/^u[0-9a-f]{12}$/.test(uid))
      return res.status(400).json({ ok: false, message: 'uid invalide' });
    if (isAdminUid(uid))
      return res
        .status(400)
        .json({ ok: false, message: 'Un compte admin ne peut pas etre supprime ici.' });
    const comptes = getComptes();
    const cle = Object.keys(comptes).find((k) => comptes[k].uid === uid);
    if (!cle) return res.status(404).json({ ok: false, message: 'Compte introuvable' });
    const pseudo = comptes[cle].pseudo;
    if (!supprimerCompte(uid))
      return res.status(404).json({ ok: false, message: 'Compte introuvable' });
    res.json({ ok: true, message: 'Compte ' + pseudo + ' supprime' });
  });

  // Change admin password (admin only)
  app.post('/admin/change-mdp', (req, res) => {
    const auth = extraireAuth(req);
    if (!auth.uid || !isAdminUid(auth.uid))
      return res.status(403).json({ ok: false, message: 'Non autorise' });
    const nouveauMdp = (req.body.nouveau_mdp || '').trim();
    // 8 caracteres : meme plancher que ADMIN_MDP. La variable d'env et la
    // route du panneau doivent exiger la meme politique, sinon on peut
    // affaiblir depuis le panneau ce que l'environnement interdit.
    if (nouveauMdp.length < 8)
      return res.status(400).json({ ok: false, message: 'Mot de passe trop court (8 min).' });
    const comptes = getComptes();
    for (const cle of Object.keys(comptes)) {
      if (comptes[cle].uid === auth.uid) {
        const sel = crypto.randomBytes(16).toString('hex');
        comptes[cle].sel = sel;
        comptes[cle].hash = hashMdpScrypt(nouveauMdp, sel);
        comptes[cle].erreursLogin = 0;
        comptes[cle].lockoutUntil = null;
        // Un mot de passe change ferme les sessions ouvertes : c'est le
        // geste qu'on fait quand on croit son compte compromis. Les jetons
        // longs (application installee) ne doivent pas y survivre.
        comptes[cle].sessions = {};
        sauvegarderComptes();
        return res.json({ ok: true, message: 'Mot de passe change.' });
      }
    }
    res.status(404).json({ ok: false, message: 'Compte introuvable' });
  });

  return { isAdminUid };
}

module.exports = { creerRoutesAdmin };
