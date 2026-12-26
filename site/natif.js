// BLAMUNE - adaptation a l'application native (Capacitor Android/iOS).
//
// Charge AVANT app.js (voir index.html, journal.html et push.html). Dans un
// navigateur, ce fichier ne fait strictement rien : le site continue de
// parler a son propre serveur avec des chemins relatifs.
//
// Dans l'application, la page est servie depuis le stockage local de la
// WebView (https://localhost sur Android, capacitor://localhost sur iOS).
// Les assets (HTML/CSS/JS) sont donc locaux, mais l'API reste distante :
// on prefixe les fetch relatifs par l'adresse du serveur.
(function () {
  'use strict';

  var protocole = window.location.protocol;
  var hote = window.location.hostname;
  // Capacitor n'utilise jamais de port : exiger l'absence de port evite de
  // prendre un serveur de developpement https://localhost:8443 pour l'app.
  var natif =
    protocole === 'capacitor:' ||
    (protocole === 'https:' && hote === 'localhost' && !window.location.port);
  if (!natif) return;

  // Adresse du serveur de production. La changer ici ET dans la fiche du
  // store si le deploiement Render est renomme.
  var API = 'https://blamune.onrender.com';

  window.BLAMUNE_NATIF = true;
  window.BLAMUNE_API = API;

  // La WebView sert des FICHIERS (site/ copie par cap sync), pas les routes
  // Express : /confidentialite n'existe pas, seul /confidentialite.html.
  // On reecrit les liens legaux au chargement pour que la navigation interne
  // de l'application ne tombe pas sur une page blanche. Le site web garde
  // ses URLs propres, la page n'etant reecrite que dans la WebView.
  var CARTE_LEGALE = {
    '/app': '/index.html',
    '/soutenir': '/soutenir.html',
    '/confidentialite': '/confidentialite.html',
    '/conditions': '/conditions.html',
    '/cookies': '/cookies.html',
    '/mentions-legales': '/mentions-legales.html',
    '/cgv': '/cgv.html',
    '/reset-mdp': '/reinitialiser.html',
    '/supprimer-compte': '/supprimer-compte.html'
  };
  var liens = document.querySelectorAll('a[href]');
  for (var i = 0; i < liens.length; i++) {
    var href = liens[i].getAttribute('href') || '';
    var coupe = href.indexOf('?');
    var chemin = coupe >= 0 ? href.substring(0, coupe) : href;
    var cible = CARTE_LEGALE[chemin];
    // Conserve ?token=... (lien de reinitialisation de mot de passe).
    if (cible) liens[i].setAttribute('href', cible + (coupe >= 0 ? href.substring(coupe) : ''));
  }

  // fetch relatif -> absolu. Les URLs deja absolues (IA de secours
  // text.pollinations.ai) ne sont pas touchees.
  var fetchOriginal = window.fetch ? window.fetch.bind(window) : null;
  if (fetchOriginal) {
    window.fetch = function (entree, init) {
      if (typeof entree === 'string' && entree.charAt(0) === '/') {
        entree = API + entree;
      }
      return fetchOriginal(entree, init);
    };
  }
})();
