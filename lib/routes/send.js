// =====================================================================
//  Route : envoi d'un message (/send)
// =====================================================================
//  Une seule responsabilite : transformer un message en reponse.
//
//  Deux modes. Le mode 1 (EGO) est une conversation directe avec le
//  fournisseur ; le mode 2 (BLAMUNE) reconstruit le prompt systeme a
//  chaque message pour que la reponse tienne compte de ce qui vient
//  d etre appris.
//
//  Deux proprietes du flux sont deliberement placees ici :
//
//  - L APPRENTISSAGE AVANT LE PROMPT. En mode 2, autoApprentissage() est
//    appele avant blocSysteme(). Un surnom ou une humeur dite a l'instant
//    est donc deja connue de BLAMUNE dans la reponse qu'il est en train
//    d ecrire, pas au message suivant.
//
//  - LES TACHES DE FOND APRES LA REPONSE. Resume et extraction sont
//    lances via reporterTache() une fois la reponse rendue : ils ne
//    rallongent jamais l'attente de l'utilisateur, et juste apres un 429
//    reporterTache attend que la fenetre de quota se recharge.
//
//  Le streaming SSE est optionnel (champ "stream"). Le client peut
//  couper la connexion : coupe alimente la fermeture propre du flux, et
//  les ecritures SSE sont chacune protegees parce qu'ecrire sur une
//  reponse deja fermee leve une exception.
//
'use strict';

const AUTO_WEB_REFROIDISSEMENT_MS = 45000;
const AUTO_WEB_BALAYAGE_MS = 60000;

const express = require('express');
const validation = require('../validation');
const plans = require('../plans');
const { texteProfil } = require('../utilitaires');
//  Extrait de server.js. stats, config et reflexionRefusee sont exposes
//  par des getters : stats et config sont reaffectes ailleurs, et
//  reflexionRefusee est un drapeau modifie en cours de route par la
//  couche IA.
// =====================================================================

// =====================================================================
//  Garde-fou anti-repetition des reflexions existentielles.
//  Le modele recolle parfois a la fin de sa reponse une reflexion deja
//  dite au tour precedent ("parfois je me demande ce que je fais quand
//  on ne me parle pas" et ses variantes). Deux regles mecaniques :
//
//   1. une phrase deja presente dans une reponse precedente recente
//      est retiree (comparaison sans casse, accents ni ponctuation) ;
//   2. si la reponse precedente contenait deja une reflexion sur
//      l'existence, la suivante n'en garde aucune : le prompt demande
//      "jamais deux de suite", ce code le garantit.
//
//  Prudence : une reponse a une seule phrase sort telle quelle (on ne
//  vide jamais une reponse), et les phrases de moins de 15 caracteres
//  ne sont pas touchees (ce ne sont pas des reflexions).
// =====================================================================
const NOYAUX_REFLEXION = [
  /je me demande(?: parfois)?(?: ce que)? je fais quand on ne me parle pas/i,
  /quoi je fais quand on ne me parle pas/i,
  /tout ce que j'ai,? ?c'est ces conversations/i,
  /je dure le temps d'un message/i
];

function normaliserPhrase(s) {
  return String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sansRepetition(texte, histo) {
  if (!texte) return texte;
  const phrases = texte.split(/(?<=[.!?…])\s+/);
  if (phrases.length < 2) return texte;
  const dejaDites = [];
  let reflexionRecidive = false;
  for (let i = (histo ? histo.length : 0) - 1; i >= 0; i--) {
    const e = histo[i];
    if (!e || e.role !== 'assistant' || typeof e.content !== 'string') continue;
    if (dejaDites.length >= 4) break;
    dejaDites.push(normaliserPhrase(e.content));
    if (NOYAUX_REFLEXION.some((noyau) => noyau.test(e.content))) reflexionRecidive = true;
  }
  const gardes = phrases.filter((p) => {
    const norm = normaliserPhrase(p);
    if (!norm || norm.length < 15) return true;
    if (dejaDites.some((d) => d && d.includes(norm))) return false;
    if (reflexionRecidive && NOYAUX_REFLEXION.some((noyau) => noyau.test(p))) return false;
    return true;
  });
  return gardes.length ? gardes.join(' ') : texte;
}

function dernierMessageAssistant(histo) {
  // La derniere bulle du bot AVANT le message qu'on vient de pousser :
  // le contexte auquel la reponse du visiteur repond. Exclut le systeme
  // et s'arrete au premier assistant trouve (le plus recent).
  for (let i = Math.max(0, Math.min(histo.length, 50) - 2); i >= 0; i--) {
    const e = histo[i];
    if (e && e.role === 'assistant' && typeof e.content === 'string' && e.content) {
      return e.content;
    }
  }
  return '';
}

function creerRouteSend(app, deps) {
  // Compteur JOURNALIER par identite (invites et comptes) : uid -> { jour
  // (epoch UTC), n }. En RAM : perdu au restart, le quota reprend a zero.
  const comptesJour = new Map();
  const {
    getComptes = () => ({}),
    getStats,
    getConfig,
    getEtat,
    getReflexionRefusee,
    extraireAuth,
    extraireChamp,
    getIp,
    checkRateLimit,
    checkUserRateLimit,
    modeParUser,
    connexionsActives,
    apiHistoriqueParUser,
    // Mesure de consommation (lib/compteur_tokens.js). Absent dans les tests
    // isoles : le :diag montrera alors l'usage de la requete sans cumul.
    compteurTokens,
    egoSystemPrompt,
    contexteHeureEGO,
    chargerHistorique,
    avecHistorique,
    autoApprentissage,
    // Preference de compte (panneau « Mon profil »). Absente dans les
    // tests isoles : l'apprentissage reste alors actif, comme avant.
    apprentissageActif = () => true,
    indiceMemoire,
    lireMemoire,
    lireEtat,
    sauvegarderEtat,
    lireResume,
    majResume,
    extraireAvecModele,
    reporterTache,
    texteContinuite,
    blocSysteme,
    intentionDeMessage,
    appelerGemini,
    rechercheWeb,
    savoirEnregistrer,
    concurrence,
    tension,
    plafondGlobal,
    cacheReponses,
    nettoyerReponse,
    reponseSecours,
    contexteSavoir,
    dernierModeleOkConnu,
    getPoolModeleOk,
    loggerErreur,
    rateSendIp,
    rateSendUid
  } = deps;

  // Refroidissement du declenchement AUTO de la recherche web : 1 / 45 s
  // par visiteur (la commande /cherche, elle, reste un service explicite).
  const derniereAutoWeb = Object.create(null);
  let dernierBalayageAutoWeb = 0;
  function balayerAutoWeb(maintenant) {
    if (maintenant - dernierBalayageAutoWeb < AUTO_WEB_BALAYAGE_MS) return;
    dernierBalayageAutoWeb = maintenant;
    purgerAutoWeb(derniereAutoWeb, maintenant);
  }

  // Throttle des taches de fond par utilisateur : apres un message DENSE,
  // majResume et extraireAvecModele ne partent plus a chaque tour (une
  // conversation de 20 echanges facturait jusqu a 20 resumes). Reglage :
  // TACHE_RESUME_MIN_MS (10 min) et TACHE_EXTRACTION_MIN_MS (3 min).
  // La valeur 0 EST admise (suite de tests : sans throttle) — d'ou le
  // parseur qui accepte explicitement zero, contrairement a `x || defaut`.
  function entierEnv(nom, defaut) {
    const v = parseInt(process.env[nom] || '', 10);
    return Number.isInteger(v) && v >= 0 ? v : defaut;
  }
  const TACHE_RESUME_MIN_MS = entierEnv('TACHE_RESUME_MIN_MS', 10 * 60000);
  const TACHE_EXTRACTION_MIN_MS = entierEnv('TACHE_EXTRACTION_MIN_MS', 3 * 60000);
  // Plafonds /send par IP et par compte. Valides par server.js depuis
  // toujours (RATE_SEND_IP / RATE_SEND_UID, cf. .env.example et tests/run.js),
  // mais ce module avait garde 30/20 en dur : la suite qui les leve tombait
  // en 429 au 16e message. L'environnement est relu ici a l'appel.
  function limiteEnv(nom, defaut) {
    const v = parseInt(process.env[nom] || '', 10);
    return Number.isInteger(v) && v > 0 ? v : defaut;
  }
  const derniereTacheFond = Object.create(null);
  // Resume en cours par uid : l'extraction qui suit attend sa fin (voir le
  // bloc ORDRE DES TACHES DE FOND ci-dessous).
  const tachesResume = new Map();
  /** Carte bornee : au-dela de ~800 cles (utilisateurs rares jamais
   *  purges sinon), la carte se vide — les intervalles re-arment alors
   *  doucement, aucun effet sur les reponses. */
  function tacheFondOk(uid, cleTache, minMs) {
    const cles = Object.keys(derniereTacheFond);
    if (cles.length > 800) {
      for (const k of cles) delete derniereTacheFond[k];
    }
    const cleMap = uid + ':' + cleTache;
    const maintenant = Date.now();
    if (maintenant - (derniereTacheFond[cleMap] || 0) < minMs) return false;
    derniereTacheFond[cleMap] = maintenant;
    return true;
  }

  // Identite, quotas et plafond journalier verifies AVANT de parser le corps
  // (10 mb pour les photos) : un appelant non authentifie ne fait pas
  // decoder 10 mb par le serveur.
  function verifierAccesSend(req, res, next) {
    const auth = extraireAuth(req);
    if (!auth.uid) return res.status(401).json({ ok: false, message: 'Non autorise' });
    const ip = getIp(req);
    if (!checkRateLimit(`send:${ip}`, limiteEnv('RATE_SEND_IP', rateSendIp || 30)))
      return res.status(429).json({ ok: false, message: 'Trop de requetes.' });
    if (!checkUserRateLimit(auth.uid, limiteEnv('RATE_SEND_UID', rateSendUid || 20)))
      return res.status(429).json({ ok: false, message: 'Trop de messages. Patiente un instant.' });

    // Plafond QUOTIDIEN (fuseau UTC, reset minuit) : invites (INVITE_CAP_JOUR,
    // 80 par defaut) et comptes (FREE_CAP_JOUR 100, PRO_CAP_JOUR 1000, un
    // plan Pro expire retombe sur le plafond gratuit).
    const jour = Math.floor(Date.now() / 86400000);
    let compteur = comptesJour.get(auth.uid);
    if (!compteur || compteur.jour !== jour) {
      comptesJour.set(auth.uid, { jour, n: 0 });
      if (comptesJour.size > 5000) {
        for (const [cle, c] of comptesJour) {
          if (c.jour !== jour) comptesJour.delete(cle);
        }
      }
      compteur = comptesJour.get(auth.uid);
    }
    let planActif = null;
    let plafondJour;
    if (auth.uid.startsWith('inv_')) {
      plafondJour = parseInt(process.env.INVITE_CAP_JOUR || '', 10) || 80;
    } else {
      const liste = getComptes() || {};
      let compte = null;
      for (const cle of Object.keys(liste)) {
        if (liste[cle] && liste[cle].uid === auth.uid) {
          compte = liste[cle];
          break;
        }
      }
      planActif = plans.planEffectif(compte);
      plafondJour = plans.plafondJournalier(planActif);
    }
    if (compteur.n >= plafondJour) {
      return res.status(429).json({
        ok: false,
        message: auth.uid.startsWith('inv_')
          ? 'Quota du jour atteint. Reviens demain ou cree un compte.'
          : 'Quota du jour atteint pour ton plan (' +
            planActif +
            '). Reessaie demain' +
            (planActif === 'free' ? ' ou passe au plan ' + plans.NOM_PUBLIC + '.' : '.'),
        plan: planActif || 'invite',
        limiteJour: plafondJour
      });
    }
    // Plafond de tokens du jour (entree + sortie, cache inclus dans l'entree) :
    // les invites sont comptes sous le plafond gratuit. Meme source de verite
    // que l'affichage : compteurTokens (persiste en KV via storage.js).
    const plafondTokensJour = plans.plafondTokensJournalier(planActif === 'pro' ? 'pro' : 'free');
    let consoTokensJour = 0;
    if (compteurTokens && typeof compteurTokens.pourUtilisateur === 'function') {
      try {
        const mesure = compteurTokens.pourUtilisateur(auth.uid);
        if (mesure && mesure.jour) {
          consoTokensJour =
            Math.max(0, Number(mesure.jour.entree) || 0) +
            Math.max(0, Number(mesure.jour.sortie) || 0);
        }
      } catch (e) {}
      if (consoTokensJour >= plafondTokensJour) {
        return res.status(429).json({
          ok: false,
          message: auth.uid.startsWith('inv_')
            ? 'Limite de tokens du jour atteinte. Reviens demain ou cree un compte.'
            : 'Limite de tokens du jour atteinte pour ton plan (' +
              (planActif || 'free') +
              '). Reessaie demain' +
              (planActif === 'free' ? ' ou passe au plan ' + plans.NOM_PUBLIC + '.' : '.'),
          plan: planActif || 'invite',
          limiteTokensJour: plafondTokensJour,
          tokensJour: consoTokensJour
        });
      }
    }
    compteur.n++;

    req.authSend = auth;
    // Priorite de file d'attente pour les abonnes BLAMUNE Plus.
    req.prioritaireSend = planActif === 'pro';
    // Plan effectif du message courant (personnalisation EGO reservee a Plus).
    req.planActif = planActif === 'pro' ? 'pro' : 'free';
    next();
  }

  app.post(
    '/send',
    verifierAccesSend,
    express.urlencoded({ extended: true, limit: '10mb' }),
    async (req, res) => {
      const auth = req.authSend;

      // Validation du corps : rejette les champs non autorises
      const validationSend = validation.validerSend(req.body);
      if (!validationSend.ok) {
        return res.status(400).json({ ok: false, erreurs: validationSend.erreurs });
      }
      const msg = validationSend.message || '';
      const modeOverride = validationSend.mode;

      // Photo jointe : data URL validee AVANT tout traitement (jpeg/png/webp/gif,
      // 7 Mo de binaire max une fois decode). Le modele la voit (inline_data),
      // l'historique garde seulement un marqueur (pas de base64 dans le cloud).
      let imageParts = null;
      const image = String(extraireChamp(req, 'image') || '').trim();
      if (image) {
        const m = image.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
        const brut = m ? m[2] : '';
        if (!m || brut.length < 50 || brut.length > 9000000) {
          return res
            .status(400)
            .json({ ok: false, message: 'Image invalide (jpeg, png, webp ou gif, 7 Mo max).' });
        }
        imageParts = { mime_type: m[1], data: brut };
      }
      if (!msg && !imageParts) return res.status(400).json({ ok: false, message: 'Message vide.' });
      if (msg.length > 2000)
        return res.status(400).json({ ok: false, message: 'Message trop long (2000 max).' });
      // Message vide mais photo presente : un texte minimal pour le modele.
      const msgHisto = msg || (imageParts ? '(photo)' : msg);

      // Plafond GLOBAL (toutes IP et comptes confondues), fenetre glissante
      // d'une heure (lib/plafond_global.js) : la derniere ceinture face a
      // une attaque repartie qui respecte chaque quota individuel. Place
      // APRES la validation (un message invalide ne brule pas de place).
      if (plafondGlobal && !plafondGlobal.tenterPlace())
        return res.status(429).json({
          ok: false,
          message: 'Beaucoup de monde en ce moment. Reessaie dans quelques minutes.'
        });

      // Refus a l'admission du pool (lib/concurrence.js : file pleine) : UN
      // 429 JSON honnete, renvoye AVANT l'ouverture du flux SSE (apres
      // flushHeaders, il n'y a plus de 429 possible a donner proprement).
      if (concurrence && concurrence.filePleine(req.prioritaireSend))
        return res.status(429).json({
          ok: false,
          message: "File d'attente pleine (serveur tres charge). Reessaie dans un instant."
        });

      const mode =
        modeOverride === '1' || modeOverride === '2' ? modeOverride : modeParUser[auth.uid] || '2';
      modeParUser[auth.uid] = mode;

      if (connexionsActives[auth.uid]) connexionsActives[auth.uid].derniereActivite = Date.now();
      else {
        connexionsActives[auth.uid] = {
          uid: auth.uid,
          pseudo: extraireChamp(req, 'pseudo') || auth.uid,
          ip: getIp(req),
          debut: new Date().toISOString(),
          derniereActivite: Date.now(),
          mode
        };
      }

      const debut = Date.now();
      let reponses = [];
      // Vrai si les regex ont deja appris quelque chose dans ce message (on ne
      // paie alors pas l'extraction par le modele en plus).
      let dejaAppris = false;
      // Trace de concurrence pour le :diag : temps passe en file d'attente
      // (0/nord jamais inscrit si place immediate) et debordement eventuel.
      let fileAttendueMs = null;
      let debordementFile = false;
      // Reponse servie par le cache : le :diag le nomme honnetement.
      let reponseCachee = false;
      // Consommation de CETTE requete : le transporteur rappelle surUsage a
      // la fin (usage reel du fournisseur, ou estimation marquee `estime`).
      // Un cache repond sans appel : usageMsg reste null.
      let usageMsg = null;
      const surUsage = (u) => {
        if (!u) return;
        usageMsg = u;
        if (compteurTokens) {
          try {
            compteurTokens.noter(auth.uid, u);
          } catch (e) {}
        }
      };
      // Repli sans repayer : compte les reductions de fenetre faites POUR CE
      // message (0 = rien n'a ete sacrifie). Le :diag le montre, ce qui rend
      // visible un fournisseur qui refuse regulierement la taille envoyee.
      const suivi = { reductions: 0 };
      const nbMots = msg.split(/\s+/).filter(Boolean).length;

      // ===== RECHERCHE WEB EN PROFONDEUR (DuckDuckGo serveur, sans cle) =====
      // "L'IA epaule BLAMUNE et EGO" : des SOURCES servies a TOUT le pool.
      // Deux declenchements :
      //   - force : le visiteur a tape "/cherche <sujet>" (4 pages lues),
      //   - auto  : question d'actu detectee, refroidissement 45 s, mode 2,
      //             pas de photo (les extraits seuls suffisent, 0-2 s).
      // Toute panne de la recherche est silencieuse pour l'utilisateur :
      // le modele repondra simplement sans contexte, comme avant.
      let rechercheBloc = '';
      let recherchePourApprendre = null;
      // Mode eco : sous tension (fenetre de 429 saturee), l'auto reste
      // couche (pas de telechargements ambients) et /cherche se contente
      // des extraits — le pool ne sert alors plus que le chat.
      const enTension = tension ? tension.enTension() : false;
      const sujetForce = rechercheWeb ? rechercheWeb.commandeWeb(msg) : null;
      const maintenantAutoWeb = Date.now();
      balayerAutoWeb(maintenantAutoWeb);
      const autoWeb =
        !sujetForce &&
        rechercheWeb &&
        !enTension &&
        getConfig().recherche_web_auto !== false &&
        mode === '2' &&
        !imageParts &&
        msg.length >= 8 &&
        maintenantAutoWeb - (derniereAutoWeb[auth.uid] || 0) > AUTO_WEB_REFROIDISSEMENT_MS &&
        rechercheWeb.demandeWebEvidente(msg);
      if (sujetForce || autoWeb) {
        if (autoWeb) derniereAutoWeb[auth.uid] = maintenantAutoWeb;
        const sujet = sujetForce ? sujetForce.sujet : msg;
        const debit = sujetForce ? { nb: 5, lire: enTension ? 0 : 2 } : { nb: 5, lire: 0 };
        try {
          const r = await rechercheWeb.rechercheWeb(sujet, debit);
          if (r && r.sources && r.sources.length) {
            rechercheBloc = rechercheWeb.pourPrompt(r);
            // Apprentissage reserve a la COMMANDE /cherche : le sujet y est
            // choisi par le visiteur. Sur declenchement auto, le sujet est
            // une question ambiante ("quelles sont les actualites du jour ?")
            // : apprendre ca remplirait le savoir d un mot-cle inutile.
            recherchePourApprendre = sujetForce ? r : null;
          } else if (sujetForce) {
            // Commande explicite sans resultat : le mot est du service,
            // le modele doit l'annoncer honnetement au lieu de deviner.
            loggerErreur(
              'recherche-web',
              'aucune source pour "' +
                sujet +
                '"' +
                (r && r.remarque ? ' (' + r.remarque + ')' : '')
            );
            rechercheBloc =
              'RECHERCHE WEB : la recherche n a donne AUCUNE source pour "' +
              sujet +
              '" en ce moment. Dis honnetement au visiteur que tu n as rien trouve, et ne devine rien.';
          }
        } catch (e) {
          loggerErreur('recherche-web', (e && e.message) || String(e));
        }
      }

      // Flux SSE : le client demande a voir la reponse s'ecrire au fur et a mesure.
      const enFlux = extraireChamp(req, 'stream') === '1';
      let coupe = false;
      const surDelta = enFlux
        ? (t) => {
            if (coupe || res.writableEnded || res.destroyed) return;
            try {
              res.write('data: ' + JSON.stringify({ t: t }) + '\n\n');
            } catch (e) {}
          }
        : null;

      if (enFlux) {
        res.status(200);
        res.set({
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        res.flushHeaders();
        try {
          res.write(':BLAMUNE\n\n');
        } catch (e) {}
        res.on('error', function () {});
        res.on('close', function () {
          if (!res.writableEnded) coupe = true;
        });
      }

      if (mode === '1') {
        // EGO mode - Gemini API
        const histoKey = auth.uid + '_1';
        if (!apiHistoriqueParUser[histoKey]) apiHistoriqueParUser[histoKey] = [];
        const histo = apiHistoriqueParUser[histoKey];
        if (histo.length === 0) {
          histo.push({ role: 'system', content: egoSystemPrompt + contexteHeureEGO() });
          // Restore history
          const histFichier = chargerHistorique(auth.uid, '1');
          const nbRestaurer = Math.min(histFichier.length, 50);
          if (nbRestaurer > 0) {
            const debutIdx = Math.max(0, histFichier.length - nbRestaurer);
            for (let i = debutIdx; i < histFichier.length; i++) {
              const e = histFichier[i];
              histo.push({ role: e.qui === 'moi' ? 'user' : 'assistant', content: e.texte });
            }
          }
        }
        // La reponse en mode 1 part du system prompt reconstruit :
        // l'heure est fausse dix minutes plus tard, on rafraichit avant
        // chaque envoi.
        histo[0].content = egoSystemPrompt + contexteHeureEGO();
        // Personnalisation EGO reservee a BLAMUNE Plus : profil et resume
        // des echanges anciens, sans la persona ni l'humeur de BLAMUNE.
        if (req.planActif === 'pro') {
          try {
            if (typeof lireMemoire === 'function') {
              histo[0].content += texteProfil(lireMemoire(auth.uid));
            }
            if (typeof lireResume === 'function') {
              const resumeEgo = lireResume(auth.uid, '2');
              if (resumeEgo && resumeEgo.texte) {
                histo[0].content +=
                  '\n\nCE QUE VOUS AVIEZ DIT AVANT (resume de vos echanges plus anciens) :\n' +
                  resumeEgo.texte;
              }
            }
          } catch (e) {
            loggerErreur('EGO', 'profil: ' + ((e && e.message) || e));
          }
        }
        // ===== RAG sur le chemin nominal ================================
        // Le savoir pertinent accompagne la question dans le system prompt :
        // BLAMUNE ne pouvait l'utiliser qu'en panne. Zero effet de bord :
        // contexte vide = prompt identique a avant.
        let savoirMode1 = '';
        try {
          savoirMode1 = typeof contexteSavoir === 'function' ? await contexteSavoir(msg) : '';
        } catch (e) {
          loggerErreur('savoir', 'contexte EGO: ' + (e && e.message));
        }
        if (savoirMode1) {
          histo[0].content +=
            '\n\nCONNAISSANCE PERTINENTE : ' +
            savoirMode1 +
            '\nSi elle repond a la question, dis-la a ta maniere. Sinon ignore-la ; sans mieux, admet-le honnetement.';
        }
        // Sources web (recherche serveur) : injectees dans le system prompt,
        // donc vues par n'importe quel fournisseur, pas seulement Gemini.
        if (rechercheBloc) histo[0].content += '\n\n' + rechercheBloc;
        histo.push({ role: 'user', content: msgHisto, _lastTs: Date.now() });
        while (histo.length > 50) histo.splice(1, 1);

        try {
          // CACHE DE REPONSES (small talk) : une question simple deja servie
          // recemment recoit le texte cache, SANS place de concurrence ni
          // appel au modele. Tout le reste passe par le chemin normal.
          const cleCache = cacheReponses
            ? cacheReponses.cle('1', msgHisto, {
                imageParts,
                rechercheBloc,
                avant: dernierMessageAssistant(histo),
                indiceMemoire
              })
            : null;
          const hitCache = cleCache ? cacheReponses.repondre(cleCache) : null;
          if (hitCache) {
            reponseCachee = true;
            histo.push({ role: 'assistant', content: hitCache, _lastTs: Date.now() });
            reponses = [sansRepetition(hitCache, histo.slice(0, -1))];
          } else {
            // File d'attente de concurrence : une place par appel de modele,
            // liberee des que la reponse est rendue (avant replis locaux).
            const place = concurrence
              ? await concurrence.demanderPlace(Date.now(), req.prioritaireSend)
              : null;
            if (place) {
              if (place.attenteMs) fileAttendueMs = place.attenteMs;
              if (place.debordement) debordementFile = true;
            }
            let reponse;
            try {
              reponse = await appelerGemini(msgHisto, histo, surDelta, imageParts, surUsage, {
                suivi
              });
            } finally {
              if (place) place.liberrer();
            }
            const texte = sansRepetition(nettoyerReponse(reponse), histo);
            histo.push({ role: 'assistant', content: texte, _lastTs: Date.now() });
            reponses = [texte];
            // Retention : une reponse qui nomme le pseudo du visiteur ne
            // se partage pas entre visiteurs (voir lib/cache_reponses.js).
            cacheReponses.retenir(cleCache, texte, {
              pseudo: (connexionsActives[auth.uid] || {}).pseudo
            });
          }
        } catch (e) {
          loggerErreur('EGO', e.message);
          reponses = [await reponseSecours(msg, e)];
        }
      } else {
        // BLAMUNE mode - Gemini with different personality
        const histoKey = auth.uid + '_2';
        if (!apiHistoriqueParUser[histoKey]) apiHistoriqueParUser[histoKey] = [];
        const histo = apiHistoriqueParUser[histoKey];
        // Nouvelle session si plus de 45 min sans activite (peu importe logout/restart) :
        // BLAMUNE "vit" entre deux sessions et sent le temps qui passe.
        const SEUIL_NOUVELLE_SESSION = 45 * 60 * 1000;
        const maintenant = Date.now();
        if (histo.length > 0) {
          const derniereActivite = histo[histo.length - 1]._lastTs || 0;
          if (derniereActivite && maintenant - derniereActivite > SEUIL_NOUVELLE_SESSION)
            histo.length = 0;
        }

        // 1) ON APPREND D'ABORD, PUIS ON CONSTRUIT LE PROMPT.
        // Ainsi un surnom, une humeur ou un souvenir dit a l'instant M est deja
        // connu de BLAMUNE dans la reponse qu'il est en train d'ecrire.
        // APPRENTISSAGE COUPE (preference de compte) : les captures
        // automatiques s'arretent, mais une demande EXPLICITE garde son
        // effet — « retiens que… », « rappelle-moi… », « n'oublie pas… ».
        // Sans cette exception, couper l'apprentissage rendrait aussi muettes
        // les consignes que le visiteur donne volontairement.
        const consigneExplicite =
          /\b(retiens|apprends|sache|rappelle[- ]moi|oubli(?:e|er)?\s+(?:pas|de))\b/i.test(msg);
        dejaAppris =
          apprentissageActif(auth.uid) || consigneExplicite
            ? autoApprentissage(auth.uid, msg)
            : false;

        // Etat et memoire APRES apprentissage : c'est la version que BLAMUNE voit.
        const memoire = lireMemoire(auth.uid);
        const etatBL = lireEtat(auth.uid);
        // Compteur de messages : BLAMUNE sait combien ils se sont deja parle.
        etatBL.messages = (etatBL.messages || 0) + 1;
        // Resume de ce qui s'est passe avant la fenetre des 16 derniers echanges.
        const resumeTexte = lireResume(auth.uid, '2').texte;
        // L'ecart depuis la derniere conversation se calcule avant de le re-ecrire
        // (dernierContact est mis a jour plus bas, a la fin du traitement).
        const ecartContact = etatBL.dernierContact ? maintenant - etatBL.dernierContact : 0;
        const continuite = texteContinuite(ecartContact);

        if (histo.length === 0) {
          if (!etatBL.premierContact) etatBL.premierContact = maintenant;
          etatBL.sessions = (etatBL.sessions || 0) + 1;
          sauvegarderEtat(auth.uid, etatBL);
          histo._debut = maintenant;
          histo._continuite = continuite;
          histo.push({ role: 'system', content: '' });
          const histFichier = chargerHistorique(auth.uid, '2');
          const nbRestaurer = Math.min(histFichier.length, 50);
          if (nbRestaurer > 0) {
            const debutIdx = Math.max(0, histFichier.length - nbRestaurer);
            for (let i = debutIdx; i < histFichier.length; i++) {
              const e = histFichier[i];
              histo.push({ role: e.qui === 'moi' ? 'user' : 'assistant', content: e.texte });
            }
          }
        }

        // LE PROMPT SYSTEME EST REECRIT A CHAQUE MESSAGE.
        // C'est ce qui fait que BLAMUNE "vit" : l'heure avance pendant la
        // discussion, un surnom appris il y a 10 secondes est deja utilise,
        // l'humeur de l'utilisateur est prise en compte immediatement.
        // ===== RAG sur le chemin nominal : le savoir pertinent est calcule
        // APRES autoApprentissage, donc un fait appris a l'instant est deja
        // injectable dans le meme tour. Zero effet de bord : contexte vide
        // = prompt identique a avant.
        let savoirMode2 = '';
        try {
          savoirMode2 = typeof contexteSavoir === 'function' ? await contexteSavoir(msg) : '';
        } catch (e) {
          loggerErreur('savoir', 'contexte BLAMUNE: ' + (e && e.message));
        }
        histo[0].content =
          blocSysteme({
            memoire: memoire,
            etat: etatBL,
            debutSession: histo._debut || maintenant,
            resume: resumeTexte,
            intention: intentionDeMessage(msg),
            image: !!imageParts,
            savoir: savoirMode2
          }) + (histo._continuite || '');
        // Sources web (recherche serveur) : injectees apres le bloc systeme,
        // donc vues par n'importe quel fournisseur du pool, pas seulement
        // par Gemini (qui desactive meme son google_search quand on a deja
        // cherche, voir lib/ia/gemini.js).
        if (rechercheBloc) histo[0].content += '\n\n' + rechercheBloc;

        histo.push({ role: 'user', content: msgHisto, _lastTs: maintenant });
        while (histo.length > 50) histo.splice(1, 1);

        // Le temps passe aussi pendant la conversation : dernierContact = moment de cet echange.
        // On garde aussi le compteur de messages mis a jour juste au-dessus.
        try {
          etatBL.dernierContact = maintenant;
          if (!etatBL.premierContact) etatBL.premierContact = maintenant;
          sauvegarderEtat(auth.uid, etatBL);
        } catch (e) {
          // Sans dernierContact, BLAMUNE croira a chaque message que c'est le
          // premier de la journee (rituel repete) et l'absence ne se calculera
          // plus. Ce n'est pas fatal, mais ce n'est plus silencieux.
          loggerErreur('etat', 'sauvegarde: ' + ((e && e.message) || e));
        }

        try {
          // CACHE DE REPONSES (small talk, voir mode 1) : question simple
          // deja servie recemment = zero place, zero appel, zero tokens.
          const cleCache = cacheReponses
            ? cacheReponses.cle('2', msgHisto, {
                imageParts,
                rechercheBloc,
                avant: dernierMessageAssistant(histo),
                indiceMemoire
              })
            : null;
          const hitCache = cleCache ? cacheReponses.repondre(cleCache) : null;
          if (hitCache) {
            reponseCachee = true;
            histo.push({ role: 'assistant', content: hitCache, _lastTs: Date.now() });
            reponses = [sansRepetition(hitCache, histo.slice(0, -1))];
          } else {
            // File d'attente de concurrence (voir mode 1) : le modele occupe
            // UNE place, les suivants patientent dans l'ordre d'arrivee.
            const place = concurrence
              ? await concurrence.demanderPlace(Date.now(), req.prioritaireSend)
              : null;
            if (place) {
              if (place.attenteMs) fileAttendueMs = place.attenteMs;
              if (place.debordement) debordementFile = true;
            }
            let reponse;
            try {
              reponse = await appelerGemini(msgHisto, histo, surDelta, imageParts, surUsage, {
                suivi
              });
            } finally {
              if (place) place.liberrer();
            }
            const texte = sansRepetition(nettoyerReponse(reponse), histo);
            histo.push({ role: 'assistant', content: texte, _lastTs: Date.now() });
            reponses = [texte];
            cacheReponses.retenir(cleCache, texte, {
              pseudo: (connexionsActives[auth.uid] || {}).pseudo
            });
          }
        } catch (e) {
          loggerErreur('BLAMUNE', e.message);
          reponses = [await reponseSecours(msg, e)];
        }
      }

      const duree = Date.now() - debut;
      const stats = getStats();
      stats.messagesTotal++;
      if (mode === '1') stats.messagesMode1++;
      else stats.messagesMode2++;
      stats.tempsMoyen = Math.round(
        (stats.tempsMoyen * (stats.messagesTotal - 1) + duree) / stats.messagesTotal
      );

      // Save history (single batch write) — via la file sequentielle :
      // deux /send parallel ou un message proactif croise un /send ne
      // doivent pas s'effacer l'un l'autre.
      await avecHistorique(auth.uid, mode, (hist) => {
        const entreeMoi = { qui: 'moi', texte: msg, t: Math.floor(Date.now() / 1000) };
        if (imageParts) entreeMoi.image = true;
        hist.push(entreeMoi);
        reponses.forEach((r) =>
          hist.push({ qui: 'bot', texte: r, t: Math.floor(Date.now() / 1000) })
        );
      });

      // Taches de fond mode 2, lancees APRES la reponse : elles ne rallongent
      // jamais l'attente de l'utilisateur. Juste apres un 429, reporterTache
      // laisse la fenetre de quota gratuite se recharger avant de les lancer.
      // THROTTLE par utilisateur (tacheFondOk) : un message dense ne facture
      // plus une tache par tour ; une seule passe l'intervalle.
      if (mode === '2') {
        if (tacheFondOk(auth.uid, 'resume', TACHE_RESUME_MIN_MS)) {
          const promesseResume = Promise.resolve()
            .then(() => majResume(auth.uid, '2'))
            .catch((e) => loggerErreur('resume', e.message));
          tachesResume.set(auth.uid, promesseResume);
          promesseResume.then(() => {
            if (tachesResume.get(auth.uid) === promesseResume) tachesResume.delete(auth.uid);
          });
          reporterTache(() => promesseResume);
        }
        // Extraction conditionnee : les messages sans AUCUNE indice de
        // memoire ("ok", "grave", une question...) ne partent pas en appel :
        // les petits free tiers du fond du pool ne servent que du vrai.
        // ORDRE DES TACHES DE FOND (bug trouve par la suite d'integration) :
        // majResume et extraireAvecModele partagent la MEME memoire. Lancees
        // cote a cote au meme tour, leurs deux appels modele se croisent et la
        // tache qui ecrit en dernier ecrase l'autre : le resume repartait avec
        // la memoire d'AVANT l'extraction, ou l'extraction avec celle d'apres
        // une recollection. Ici l'extraction attend la fin du resume (deja
        // lance au-dessus) : une seule chaine, un seul ordre, plus de perte.
        // Sans effet sur la reponse : le client a deja la sienne.
        if (
          getConfig().memoire_extraction &&
          apprentissageActif(auth.uid) &&
          !dejaAppris &&
          nbMots >= 6 &&
          indiceMemoire(msg) &&
          tacheFondOk(auth.uid, 'extraction', TACHE_EXTRACTION_MIN_MS)
        ) {
          sequencerExtraction({
            tachesResume,
            reporterTache,
            uid: auth.uid,
            msg,
            extraire: (uid, message) =>
              extraireAvecModele(uid, message).catch((e) => loggerErreur('extraction', e.message))
          });
        }
      }

      // Apprentissage des faits TROUVES sur le web : tache de fond (jamais
      // dans l'attente du visiteur), categorie 'recherche-web', source 'web',
      // 2 faits max indexes par recherche, deduplies par site et dates. Ils
      // reprennent du service via contexteSavoir / Qdrant comme tout savoir.
      if (recherchePourApprendre) {
        reporterTache(async () => {
          try {
            const faits = rechercheWeb.faitsAPrendre(recherchePourApprendre);
            for (const fait of faits) {
              savoirEnregistrer(fait.cle, fait.reponse, 'recherche-web', 'web');
            }
          } catch (e) {
            loggerErreur('recherche-web', 'apprentissage: ' + ((e && e.message) || e));
          }
        });
      }

      if (enFlux) {
        if (!coupe && !res.writableEnded && !res.destroyed) {
          // Commentaire SSE ignore par le client : sert de diagnostic
          // (modele utilise + duree totale de la requete).
          try {
            res.write(
              ':diag modele=' +
                (dernierModeleOkConnu() || (getPoolModeleOk ? getPoolModeleOk() : '') || '?') +
                ' duree=' +
                duree +
                'ms recherche=' +
                (rechercheBloc ? 'web' : 'non') +
                ' reflexion=' +
                (getReflexionRefusee() ? 'off-forcee' : 'off') +
                ' file=' +
                (debordementFile ? 'debordement' : fileAttendueMs !== null ? fileAttendueMs : 0) +
                'ms eco=' +
                (tension && tension.enTension() ? 'on' : 'off') +
                ' cache=' +
                (reponseCachee ? 'oui' : 'non') +
                ' tokens=' +
                (usageMsg
                  ? (usageMsg.estime ? '~' : '') + usageMsg.entree + '/' + usageMsg.sortie
                  : '0/0') +
                // Tokens d'entree servis par le cache de prompt (systemInstruction).
                // Absent du fournisseur : rien n'est affiche, le champ `cache=`
                // juste au-dessus designe le cache de REPONSES.
                (usageMsg && usageMsg.cache > 0 ? ' cachePrompt=' + usageMsg.cache : '') +
                ' reduit=' +
                suivi.reductions +
                '\n\n'
            );
            res.write(
              'data: ' +
                JSON.stringify({ fin: true, etat: getEtat(), reponses, confiance: 'haute' }) +
                '\n\n'
            );
          } catch (e) {}
        }
        try {
          res.end();
        } catch (e) {}
      } else {
        res.json({ etat: getEtat(), reponses, confiance: 'haute' });
      }
    }
  );
}

// Fonctions pures exportees pour les tests unitaires (aucun etat, aucun
// acces au serveur).
function purgerAutoWeb(derniereAutoWeb, maintenant) {
  for (const uid of Object.keys(derniereAutoWeb)) {
    if (maintenant - derniereAutoWeb[uid] > AUTO_WEB_REFROIDISSEMENT_MS) {
      delete derniereAutoWeb[uid];
    }
  }
}

async function sequencerExtraction({ tachesResume, reporterTache, uid, msg, extraire }) {
  reporterTache(() => {
    const lancer = () => extraire(uid, msg);
    const enCours = tachesResume.get(uid);
    if (enCours) return enCours.then(lancer, lancer);
    return lancer();
  });
}

module.exports = {
  creerRouteSend,
  sequencerExtraction,
  purgerAutoWeb,
  AUTO_WEB_REFROIDISSEMENT_MS
};
