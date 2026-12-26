// =====================================================================
//  Routes : fichiers statiques (site PWA et panneau admin)
// =====================================================================
//  Sert site/ sur la racine et admin/ sous /admin.
//
//  Deux garde-fous, non negociables :
//   1. estBloque() (lib/securite.js) : aucune extension ou nom sensible
//      n'est servi, meme si le fichier existe dans le dossier.
//   2. Le chemin resolu, liens symboliques compris (realpathSync), doit
//      rester dans le dossier racine servi, sinon 403.
//
//  Le controle d'extension passe AVANT la resolution : inutile d'aller
//  lire un chemin que l'on refusera ensuite.
//
//  Extrait de server.js.
// =====================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { estBloque, BLOCKED_EXT } = require('../securite');

const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml'
};

/**
 * Repond 404 : page HTML de la racine servie si elle existe (site/404.html),
 * texte brut sinon (admin). Le statut reste 404 et la page n'est pas mise
 * en cache, pour ne pas transformer une erreur en ressource permanente.
 */
function introuvable(res, racine) {
  const page = path.join(racine, '404.html');
  if (fs.existsSync(page)) {
    res.status(404);
    res.set('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html');
    res.sendFile(page);
    return true;
  }
  res.status(404).send('Page introuvable');
  return true;
}

/**
 * Envoie un fichier statique en refusant toute sortie du dossier racine.
 * Retourne undefined si la requete a ete traitee (succes ou refus).
 */
function estDansRacine(racine, cible) {
  const rel = path.relative(racine, cible);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function servirFichier(res, req, racine, fichier) {
  if (estBloque(fichier)) {
    res.status(404).send('Non autorise');
    return true;
  }
  const racineResolue = path.resolve(racine);
  const resolved = path.resolve(racineResolue, fichier);
  if (!estDansRacine(racineResolue, resolved)) {
    res.status(403).send('Acces interdit');
    return true;
  }
  if (!fs.existsSync(resolved)) {
    return introuvable(res, racineResolue);
  }
  let racineReelle;
  let reel;
  try {
    racineReelle = fs.realpathSync(racineResolue);
    reel = fs.realpathSync(resolved);
  } catch (e) {
    return introuvable(res, racineResolue);
  }
  if (!estDansRacine(racineReelle, reel)) {
    res.status(403).send('Acces interdit');
    return true;
  }
  if (estBloque(reel)) {
    res.status(404).send('Non autorise');
    return true;
  }
  if (fs.statSync(reel).isDirectory()) {
    const index = path.join(reel, 'admin.html');
    if (fs.existsSync(index)) {
      res.sendFile(index);
      return true;
    }
    return introuvable(res, racineReelle);
  }
  // Le manifeste PWA a son propre type : un .json ordinaire reste
  // application/json, mais les navigateurs attendent
  // application/manifest+json pour l'installabilite. Servir manifest.json
  // en application/json marche dans Chrome, pas garanti partout.
  const ext = path.extname(reel).toLowerCase();
  const estManifeste =
    path.basename(fichier).toLowerCase() === 'manifest.json' || ext === '.webmanifest';
  res.setHeader(
    'Content-Type',
    estManifeste ? 'application/manifest+json' : MIME_TYPES[ext] || 'application/octet-stream'
  );
  res.sendFile(reel);
  return true;
}

function creerRoutesStatique(app, deps) {
  const {
    siteDir,
    adminDir,
    // Double garde (optionnelles pour rester testable isolement) :
    //   1. fenetre d'une minute par IP ET par (IP + chemin) : coupe la
    //      violent d'un robot qui martelait un seul fichier ;
    //   2. plafond en OCTETS par IP et par jour (lib/garde_fichiers.js) :
    //      une limite en requetes laisse passer des gigaoctets a la
    //      frequence legale ; la limite en octets, non.
    checkRateLimit,
    getIp,
    limiteStatiqueGet = 120,
    limiteFichierGet = 30,
    gardeFichiers
  } = deps;

  // Refus commun aux 4 routes qui servent des fichiers. Vrai = reponse
  // deja envoyee (429 a corps minuscule : quelques octets, pas des Mo).
  function verrouiller(req, res) {
    if (!checkRateLimit || !getIp) return false;
    const ip = getIp(req);
    if (!checkRateLimit('fich:' + ip, limiteStatiqueGet)) {
      res.status(429).json({ ok: false, message: 'Trop de requetes.' });
      return true;
    }
    if (!checkRateLimit('fich:' + ip + ':' + req.path, limiteFichierGet)) {
      res.status(429).json({ ok: false, message: 'Trop de requetes sur ce fichier.' });
      return true;
    }
    if (gardeFichiers) {
      const v = gardeFichiers.peutServir(ip);
      if (v.refuse) {
        res.status(429).json({ ok: false, message: 'Quota du jour atteint.' });
        return true;
      }
      // Note au finish : Content-Length quand l'entete existe (exact),
      // sinon la somme des fragments passes a res.write/res.end.
      let somme = 0;
      const rWrite = res.write;
      const rEnd = res.end;
      res.write = function (c) {
        if (c) somme += Buffer.isBuffer(c) ? c.length : Buffer.byteLength(String(c));
        return rWrite.apply(res, arguments);
      };
      res.end = function (c) {
        if (c) somme += Buffer.isBuffer(c) ? c.length : Buffer.byteLength(String(c));
        return rEnd.apply(res, arguments);
      };
      res.on('finish', () => {
        try {
          const cl = res.getHeader ? res.getHeader('content-length') : null;
          const unis = cl != null && !Number.isNaN(Number(cl)) ? Number(cl) : somme;
          gardeFichiers.noter(ip, unis);
        } catch (e) {
          // Aucun echec de comptage ne doit casser la reponse.
        }
      });
    }
    return false;
  }

  // Admin panel
  app.get('/admin', (req, res) => {
    if (verrouiller(req, res)) return;
    res.set('Cache-Control', 'no-store');
    const index = path.join(adminDir, 'admin.html');
    if (fs.existsSync(index)) return res.sendFile(index);
    return res.status(404).send('Admin panel not found');
  });

  // Express 5 passe a path-to-regexp v8 : un wildcard porte obligatoirement
  // un nom ("/*splat"), le " * " nu est refuse au demarrage. Autre rupture :
  // un wildcard n'attrape jamais /, d'ou la route racine explicite.
  app.get('/admin/*splat', (req, res) => {
    if (verrouiller(req, res)) return;
    res.set('Cache-Control', 'no-store');
    let fichier = req.path.replace(/^\/admin\/?/, '');
    if (fichier === '/' || fichier === '' || fichier === 'admin.html') fichier = 'admin.html';
    servirFichier(res, req, adminDir, fichier);
  });

  // Racine : page vitrine publique (pitch, tarifs, CTA). L'application
  // elle-meme vit sur /app. (/*splat ci-dessous ne couvre pas /.)
  app.get('/', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'vitrine.html');
  });

  // Application (ecran de connexion + chat). /app/ accepte aussi : un lien
  // partage avec slash final ne doit pas tomber sur la vitrine.
  app.get(['/app', '/app/'], (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'index.html');
  });

  // Pages legales : URLs propres, exigees par les stores (politique de
  // confidentialite accessible) et plus lisibles que /confidentialite.html.
  // Declarees AVANT le catcher, sinon /*splat les traiterait comme des
  // fichiers sans extension -> 404.
  app.get('/confidentialite', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'confidentialite.html');
  });

  app.get('/conditions', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'conditions.html');
  });

  app.get('/cookies', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'cookies.html');
  });

  app.get('/mentions-legales', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'mentions-legales.html');
  });

  app.get('/cgv', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'cgv.html');
  });

  app.get('/reset-mdp', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'reinitialiser.html');
  });

  // Suppression de compte hors application : Google Play exige une page
  // publique, accessible sans installer l'app, en plus du parcours in-app.
  app.get('/supprimer-compte', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, 'supprimer-compte.html');
  });

  // Ancienne page /push.html (sprint E) : l'abonnement aux notifications se
  // fait desormais dans l'application (bouton "Notifications"). On redirige
  // au lieu de laisser un 404 sur une URL qui a circule, et /push sans
  // extension par coherence.
  app.get(['/push.html', '/push'], (req, res) => res.redirect(301, '/app'));

  // Site static files — catcher, TOUJOURS EN DERNIER. Comme pour /admin,
  // il ne sert que des GET (et HEAD) : une methode inconnue garde le 404
  // natif de Express, comme avant.
  app.get('/*splat', (req, res) => {
    if (verrouiller(req, res)) return;
    servirFichier(res, req, siteDir, req.path.replace(/^\//, ''));
  });
}

module.exports = { creerRoutesStatique, servirFichier, BLOCKED_EXT, MIME_TYPES };
