// BLAMUNE - interface du chat (charge par index.html).
// Toutes les donnees passent par l'API JSON du serveur (/send, /historique,
// /relancer, /mode, /profil, /stats). Le texte est toujours insere via
// textContent : jamais de HTML brut provenant du bot ou de l'utilisateur.

var actionEnCours = false;
var chargerEnCours = false;
var arretSignale = false;
var dernierQui = null;
var dernierEpoch = 0;
var nbErreursConnexion = 0;
var nbPollsDemarrage = 0;
var MAX_POLLS_DEMARRAGE = 40;
var modeEnCours = false;
var _chargerInterval = null;
var dernierModeCharge = null;
// Horodatage du dernier envoi : sert a charger() pour ne pas re-ecrire le
// fil pendant que le serveur finit d'ecrire l'echange dans l'historique.
var _dernierEnvoiMs = 0;
// Nombre de reports consecutifs du re-rendu (garde-fou anti-boucle).
var _chargerRetards = 0;

var _chargerPending = false;
var _animEntree = false;
var authEnCours = false;

// Consoles (Xbox/PlayStation/Switch) : interface pilotee au pad, pas a la
// souris. On allege les animations pour eviter les saccades GPU qui font
// vibrer/defiler la page.
var estConsole = /xbox|playstation|nintendo/i.test(navigator.userAgent || '');
if (estConsole) document.documentElement.classList.add('console');

// ---------------- OUTILS D'ANIMATION ----------------

function delai(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

// Pilule glissante EGO / BLAMUNE
function deplacerPilule(mode, instant) {
  var btn = document.getElementById(mode === '1' ? 'mode1' : mode === '2' ? 'mode2' : null);
  var pill = document.getElementById('piluleMode');
  if (!btn || !pill) return;
  var x = btn.offsetLeft;
  var w = btn.offsetWidth;
  if (!w) return; // panneau masque : on attendra le prochain passage
  if (instant) {
    pill.style.transition = 'none';
  }
  pill.style.left = x + 'px';
  pill.style.width = w + 'px';
  if (instant) {
    void pill.offsetWidth;
    pill.style.transition = '';
  }
}

// Remet les boutons de mode sur BLAMUNE (2) apres une deconnexion
function reinitaliserModeUI() {
  var mode1Btn = document.getElementById('mode1');
  var mode2Btn = document.getElementById('mode2');
  if (mode1Btn) {
    mode1Btn.classList.remove('actif');
    mode1Btn.setAttribute('aria-pressed', 'false');
  }
  if (mode2Btn) {
    mode2Btn.classList.add('actif');
    mode2Btn.setAttribute('aria-pressed', 'true');
  }
  sauverProfilLocal('mode', '2');
  deplacerPilule('2', true);
}

// Cascade des messages a l'entree du chat
function animerEntreeChat() {
  var msgs = document.querySelectorAll('#chat .msg:not(.attente), #chat .accueil');
  for (var i = 0; i < msgs.length; i++) {
    msgs[i].style.animation = 'cascadeIn 0.55s cubic-bezier(0.34, 1.56, 0.64, 1) both';
    msgs[i].style.animationDelay = 80 + i * 70 + 'ms';
  }
}

function genererUserId() {
  return 'u' + Date.now().toString(36) + Math.random().toString(36).substring(2, 11);
}

// ---------------- AUTHENTIFICATION ----------------

var AUTH_CLES = {
  ego: 'blamune_ego',
  pseudo: 'blamune_pseudo_auth',
  userId: 'blamune_userId',
  jeton: 'blamune_invite_jeton',
  // Recette rendue par /invite (correctif A) : le seul moyen de retrouver
  // un jeton si le navigateur l'a perdu. Elle expire en 10 min cote serveur.
  nonce: 'blamune_invite_nonce',
  // SESSION PERSISTANTE : jeton long (180 jours) emis par /login et
  // /register, garde hache cote serveur. C'est lui qui rouvre l'application
  // installee sans redemander le mot de passe. L'ego seul n'est valable
  // que 24 h : il ne suffisait pas a une application qu'on rouvre chaque
  // jour.
  session: 'blamune_session'
};

function getAuthEgo() {
  return localStorage.getItem(AUTH_CLES.ego) || '';
}
function getAuthPseudo() {
  return localStorage.getItem(AUTH_CLES.pseudo) || '';
}
function getAuthUserId() {
  var uid = localStorage.getItem(AUTH_CLES.userId);
  return uid || '';
}
function getAuthJeton() {
  return localStorage.getItem(AUTH_CLES.jeton) || '';
}
function getAuthSession() {
  return localStorage.getItem(AUTH_CLES.session) || '';
}
function setAuthInfo(ego, pseudo, uid, session) {
  localStorage.setItem(AUTH_CLES.ego, ego);
  localStorage.setItem(AUTH_CLES.pseudo, pseudo);
  localStorage.setItem(AUTH_CLES.userId, uid);
  // Un compte classique n'a pas besoin du jeton invite.
  localStorage.removeItem(AUTH_CLES.jeton);
  localStorage.removeItem(AUTH_CLES.nonce);
  // Session persistante : sans elle, l'application installee redemanderait
  // le mot de passe des que l'ego de 24 h a expire.
  if (session) localStorage.setItem(AUTH_CLES.session, session);
  else localStorage.removeItem(AUTH_CLES.session);
}
function clearAuth() {
  localStorage.removeItem(AUTH_CLES.ego);
  localStorage.removeItem(AUTH_CLES.pseudo);
  localStorage.removeItem(AUTH_CLES.userId);
  localStorage.removeItem(AUTH_CLES.jeton);
  localStorage.removeItem(AUTH_CLES.nonce);
  localStorage.removeItem(AUTH_CLES.session);
}
function estAuth() {
  return !!(getAuthEgo() || getAuthSession());
}
// Un compte enregistre (pas une invitation) : seul un compte peut etre
// supprime. L'uid est la seule source fiable, y compris apres reconnexion.
function estCompteEnregistre() {
  var uid = getAuthUserId();
  return !!uid && uid.indexOf('inv_') !== 0 && estAuth();
}

// L'identite voyage dans les entetes (X-EGO / X-UID / X-Jeton). Le serveur
// les lit avant le corps et le query string : un "authBody" qui recopierait
// les memes valeurs dans le corps n aurait donc jamais ete utilise. Il a ete
// supprime avec estInvite(), qui n etait appele nulle part non plus.
function authHeaders() {
  var h = {};
  var e = getAuthEgo();
  if (e) h['X-EGO'] = e;
  h['X-UID'] = getAuthUserId();
  var j = getAuthJeton();
  if (j) h['X-Jeton'] = j;
  var s = getAuthSession();
  if (s) h['X-Session'] = s;
  return h;
}

// Mise a niveau silencieuse : un compte connecte AVANT cette version n'a
// que l'ego (24 h). Au chargement, on echange cet ego encore valable contre
// une session longue, sans redemander le mot de passe. Une invite n'y a pas
// droit (sa duree de vie est celle de son jeton).
async function migrerSession() {
  if (getAuthSession()) return;
  if (!getAuthEgo()) return;
  var uid = getAuthUserId();
  if (!uid || uid.indexOf('inv_') === 0) return;
  try {
    var ctrl = new AbortController();
    var minuteur = setTimeout(function () {
      ctrl.abort();
    }, 8000);
    var r = await fetch('/session', {
      method: 'POST',
      headers: authHeaders(),
      signal: ctrl.signal
    });
    clearTimeout(minuteur);
    if (!r.ok) return;
    var j = await r.json();
    if (j && j.ok && j.session) localStorage.setItem(AUTH_CLES.session, j.session);
  } catch (e) {}
}

// ==================== MENU DES LANGUES ====================
// Le select de l'ecran d'authentification (et celui de l'app) est rempli
// par le HTML ; ici on branche le changement et on garde la selection
// a jour apres un changement venu d'ailleurs (autre onglet, module).
(function initChoixLangue() {
  function brancher(id) {
    var sel = document.getElementById(id);
    if (!sel) return;
    sel.value = window.I18N ? window.I18N.get() : 'ht';
    sel.addEventListener('change', function () {
      if (window.I18N) window.I18N.changer(sel.value);
    });
    // Un changement venu d'ailleurs resynchronise le select.
    window.addEventListener('blamune:langue', function () {
      sel.value = window.I18N ? window.I18N.get() : sel.value;
    });
  }
  brancher('choixLangue');
  brancher('choixLangueApp');
})();

// ==================== AVIS (👍/👎) ====================
// Dernier message de l'utilisateur : rattache a chaque bulle du bot pour
// que le vote rappelle LE couple question/reponse (la boussole lit le
// pire couple, pas une reponse orpheline).
var dernierMessageMoi = '';

function envoyerAvis(avis, msg, reponse, motif) {
  var corps = { avis: avis, msg: msg || '', reponse: reponse || '' };
  if (motif) corps.motif = motif;
  return fetch('/avis', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders()),
    body: JSON.stringify(corps)
  })
    .then(function (r) {
      return !!(r && r.ok);
    })
    .catch(function () {
      return false;
    });
}

// Signalement d'une reponse IA (exigence Google Play pour les applications
// qui generent du contenu). Le motif reste une liste fermee : le serveur ne
// stocke jamais de texte libre. Le panneau vit dans la bulle, pas dans une
// fenetre native : il fonctionne aussi dans la WebView Capacitor.
function ouvrirSignalement(conteneur, msg, reponse, tr) {
  if (conteneur.querySelector('.avis-signalement')) return;
  var boite = document.createElement('div');
  boite.className = 'avis-signalement';
  var label = document.createElement('label');
  label.className = 'avis-signalement-label';
  label.textContent = tr('Motif du signalement');
  var sel = document.createElement('select');
  sel.className = 'avis-signalement-motif';
  var motifs = [
    ['dangereux', tr('Contenu dangereux')],
    ['harcelement', tr('Harcelement')],
    ['fausse-info', tr('Fausse information')],
    ['autre', tr('Autre')]
  ];
  motifs.forEach(function (m) {
    var o = document.createElement('option');
    o.value = m[0];
    o.textContent = m[1];
    sel.appendChild(o);
  });
  var envoyer = document.createElement('button');
  envoyer.type = 'button';
  envoyer.className = 'btn-avis-action';
  envoyer.textContent = tr('Envoyer');
  var annuler = document.createElement('button');
  annuler.type = 'button';
  annuler.className = 'btn-avis-action btn-avis-annuler';
  annuler.textContent = tr('Annuler');
  var etat = document.createElement('span');
  etat.className = 'avis-signalement-etat';
  label.appendChild(sel);
  boite.appendChild(label);
  boite.appendChild(envoyer);
  boite.appendChild(annuler);
  boite.appendChild(etat);
  conteneur.appendChild(boite);
  sel.focus();

  annuler.addEventListener('click', function () {
    boite.remove();
  });
  envoyer.addEventListener('click', async function () {
    envoyer.disabled = true;
    annuler.disabled = true;
    var ok = await envoyerAvis('report', msg, reponse, sel.value);
    if (ok) {
      conteneur.classList.add('signale');
      boite.replaceChildren();
      etat.textContent = tr('Signalement envoye. Merci.');
      boite.appendChild(etat);
    } else {
      envoyer.disabled = false;
      annuler.disabled = false;
      etat.textContent = tr('Signalement impossible pour le moment.');
    }
  });
}

// Retrouver un jeton d'invite (correctif A). Sans jeton, le serveur REFUSE
// l'invite : plus de "mode legacy" ou le uid seul ouvrait la conversation.
// Deux preuves acceptees (voir POST /invite/jeton) : le jeton encore valide,
// ou le nonce remis par /invite a CELUI qui a demande l'invitation. Le
// nonce vaut 10 min et un seul usage : le recuperer a la demande, jamais
// un secret long — c'est ce qui fait la difference avec un jeton..
async function migrerJetonInvite() {
  var uid = getAuthUserId();
  if (!uid || uid.indexOf('inv_') !== 0) return;
  var nonce = localStorage.getItem(AUTH_CLES.nonce) || '';
  // Jeton present et nonce absent : rien a reprendre, on ne fait pas d'appel.
  if (getAuthJeton() && !nonce) return;
  try {
    var ctrl = new AbortController();
    var minuteur = setTimeout(function () {
      ctrl.abort();
    }, 8000);
    var entetes = { 'Content-Type': 'application/x-www-form-urlencoded', 'X-UID': uid };
    if (nonce) entetes['X-Invite-Nonce'] = nonce;
    if (getAuthJeton()) entetes['X-Jeton'] = getAuthJeton();
    var r = await fetch('/invite/jeton', {
      method: 'POST',
      headers: entetes,
      body: 'uid=' + encodeURIComponent(uid) + (nonce ? '&nonce=' + encodeURIComponent(nonce) : ''),
      signal: ctrl.signal
    });
    clearTimeout(minuteur);
    if (!r.ok) {
      // Jeton et nonce refuses : l'invite est perdue (expiree, purgee, ou
      // nonce use). On repart honnete plutot que d'afficher une app
      // condamnee a un 401 par message.
      if (r.status === 401 && !getAuthJeton()) clearAuth();
      return;
    }
    var j = await r.json();
    if (j && j.ok && j.jeton) {
      localStorage.setItem(AUTH_CLES.jeton, j.jeton);
      localStorage.removeItem(AUTH_CLES.nonce); // usage unique
    }
  } catch (e) {}
}

function afficherApp() {
  var ecranAuth = document.getElementById('ecranAuth');
  var appContenu = document.getElementById('appContenu');
  majEchec(false);
  if (ecranAuth) ecranAuth.style.display = 'none';
  if (appContenu) {
    appContenu.style.display = 'flex';
    appContenu.style.flexDirection = 'column';
  }
  finaliserAffichageApp();
  // L'etat interieur de BLAMUNE (pastille) suit chaque entree dans l'app :
  // chargement initial, (re)connexion, sorties d'invite.
  actualiserEtatIA();
}

function finaliserAffichageApp() {
  var pseudo = getAuthPseudo();
  var noteInvite = document.getElementById('noteInvite');
  var btnDeconnexion = document.getElementById('btnDeconnexion');
  if (pseudo) {
    if (noteInvite) noteInvite.style.display = 'none';
  } else {
    // .note-invite vaut display:none dans la feuille : vider le style inline
    // ne l'afficherait pas, il faut poser explicitement une valeur.
    if (noteInvite) noteInvite.style.display = 'inline';
  }
  // #btnDeconnexion porte la classe .cache (display:none !important) : il
  // faut RETIRER la classe, pas seulement vider le style inline — sinon le
  // bouton restait invisible pour tout le monde (invite comme connecte).
  if (btnDeconnexion) {
    var cleDeco = pseudo ? 'Deconnexion' : 'Quitter';
    // La cle de traduction suit le profil : le selecteur de langue reecrit
    // ensuite le libelle dans la langue active.
    btnDeconnexion.setAttribute('data-i18n', cleDeco);
    btnDeconnexion.textContent = T_(cleDeco);
    btnDeconnexion.title = T_(cleDeco);
    btnDeconnexion.classList.remove('cache');
  }
  charger();
  // Sonde proactif : uniquement pour un compte enregistre (les invites n'ont
  // pas de vie persistante, inutile de leur faire ecrire BLAMUNE en premier).
  if (estAuth()) demarrerProactif();
}

// ---------------- ANIMATIONS CONNEXION / DECONNEXION ----------------

function forcerReflow(el) {
  if (el) {
    void el.offsetWidth;
  }
}

function afficherToastDeco(texte, type) {
  var ancien = document.querySelector('.deco-toast');
  if (ancien) ancien.remove();
  var d = document.createElement('div');
  d.className = 'deco-toast' + (type === 'ok' ? ' deco-toast-ok' : '');
  d.textContent = texte;
  document.body.appendChild(d);
  setTimeout(function () {
    if (d && d.parentNode) d.parentNode.removeChild(d);
  }, 2300);
}

// Joue le check anime + le fondu vers l'app. Utilisee apres connexion,
// inscription et mode invite : meme animation, message personnalise.
function jouerTransitionConnexion(message) {
  var ecranAuth = document.getElementById('ecranAuth');
  var appContenu = document.getElementById('appContenu');
  var principal = document.getElementById('authPrincipal');
  var success = document.getElementById('authSuccess');
  var successTexte = document.getElementById('authSuccessTexte');

  majEchec(false);
  if (successTexte) successTexte.textContent = message || 'Connexion reussie !';
  if (principal) principal.style.display = 'none';
  if (success) {
    success.classList.remove('actif');
    forcerReflow(success);
    success.classList.add('actif');
  }

  // Laisse admirer le check un instant, puis bascule vers l'app :
  // l'ecran auth se floute/zoome en sortie pendant que l'app apparait en fondu.
  setTimeout(function () {
    _animEntree = true;
    if (ecranAuth) {
      ecranAuth.classList.remove('sortie-auth');
      forcerReflow(ecranAuth);
      ecranAuth.classList.add('sortie-auth');
    }
    if (appContenu) {
      appContenu.style.display = 'flex';
      appContenu.style.flexDirection = 'column';
      appContenu.classList.remove('entree-app');
      forcerReflow(appContenu);
      appContenu.classList.add('entree-app');
    }
    finaliserAffichageApp();

    setTimeout(function () {
      if (ecranAuth) {
        ecranAuth.style.display = 'none';
        ecranAuth.classList.remove('sortie-auth');
      }
      if (success) success.classList.remove('actif');
      if (principal) principal.style.display = '';
    }, 560);
  }, 950);
}

// Fondu de l'app vers l'ecran d'authentification, avec un petit toast.
function jouerTransitionDeconnexion() {
  var ecranAuth = document.getElementById('ecranAuth');
  var appContenu = document.getElementById('appContenu');

  afficherToastDeco('A bientot !');

  if (appContenu) {
    appContenu.classList.remove('sortie-app');
    forcerReflow(appContenu);
    appContenu.classList.add('sortie-app');
  }
  if (ecranAuth) {
    ecranAuth.style.display = '';
    ecranAuth.classList.remove('entree-auth');
    forcerReflow(ecranAuth);
    ecranAuth.classList.add('entree-auth');
  }

  setTimeout(function () {
    if (appContenu) {
      appContenu.style.display = 'none';
      appContenu.classList.remove('sortie-app');
      appContenu.classList.remove('entree-app');
    }
  }, 460);
}

function afficherAuth() {
  var ecranAuth = document.getElementById('ecranAuth');
  var appContenu = document.getElementById('appContenu');
  majEchec(false);
  // Un swap en cours laisserait ses timers allumes : ils re-afficheraient
  // le mauvais formulaire juste apres. On coupe tout avant de remettre a zero.
  annulerSwap();
  // Retour propre sur le formulaire de connexion (carte a sa taille normale)
  var boite = document.querySelector('.auth-box');
  var login = document.getElementById('authFormLogin');
  var reg = document.getElementById('authFormRegister');
  var forgot = document.getElementById('authFormForgot');
  if (boite) boite.classList.remove('large');
  // Masquage par la classe .cache (display:none !important), pas par un
  // style inline : depuis la suppression des styles inline (CSP), un
  // `style.display = ''` ne peut plus rendre visible un element qui porte
  // encore .cache. C'est ce qui bloquait l'inscription.
  if (reg) {
    reg.classList.add('cache');
    reg.style.display = '';
  }
  if (forgot) {
    forgot.classList.add('cache');
    forgot.style.display = '';
  }
  if (login) {
    login.classList.remove('cache');
    login.style.display = '';
  }
  if (ecranAuth) ecranAuth.style.display = '';
  if (appContenu) appContenu.style.display = 'none';
}

async function authRegister() {
  if (authEnCours) return;
  var pseudoEl = document.getElementById('authPseudoReg');
  var emailEl = document.getElementById('authEmailReg');
  var mdpEl = document.getElementById('authMdpReg');
  var errEl = document.getElementById('authErrRegister');
  var btnRegister = document.getElementById('btnRegister');
  if (!pseudoEl || !emailEl || !mdpEl || !errEl || !btnRegister) return;
  var pseudo = pseudoEl.value.trim();
  var email = emailEl.value.trim();
  var mdp = mdpEl.value;
  errEl.textContent = '';
  // Memes regles que le serveur (lib/validation.js) : pseudo 3-32 caracteres
  // alphanumeriques (_, ., - admis) et mot de passe 8 minimum. Avant, la page
  // acceptait 2 et 6 puis le serveur repondait 400 : le visiteur voyait
  // "Creation..." puis un refus, sans savoir quel champ corriger.
  var pseudoOk = pseudo.length >= 3 && pseudo.length <= 32 && /^[A-Za-z0-9_.\-]+$/.test(pseudo);
  var mdpOk = mdp.length >= 8;
  if (
    !marquerChamp(pseudoEl, pseudoOk, true) ||
    !marquerChamp(emailEl, email.indexOf('@') >= 0, true) ||
    !marquerChamp(mdpEl, mdpOk, true)
  ) {
    errEl.textContent =
      'Pseudo : 3 a 32 lettres, chiffres, point, tiret ou underscore. Mot de passe : 8 caracteres minimum.';
    majEchec(true);
    return;
  }
  majEchec(false);
  fermerClavier(); // le clavier se ferme avant la transition
  authEnCours = true;
  btnRegister.disabled = true;
  btnRegister.textContent = 'Creation...';
  try {
    var body =
      'pseudo=' +
      encodeURIComponent(pseudo) +
      '&email=' +
      encodeURIComponent(email) +
      '&mdp=' +
      encodeURIComponent(mdp);
    var req = fetch('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body
    }).then(function (r) {
      // Un 4xx ("pseudo deja pris", "mot de passe trop court") est une
      // reponse JSON voulue : l'ancien throw la noyait dans le catch, qui
      // affichait le faux "Serveur injoignable." pour une erreur connue.
      // Seul un vrai echec reseau (ou un corps illisible) bascule le catch.
      return r.json().catch(function () {
        return { ok: false, message: 'Reponse du serveur illisible.' };
      });
    });
    var j = (await Promise.all([req, delai(1500)]))[0];
    if (j.ok) {
      majEchec(false);
      setAuthInfo(j.ego, j.pseudo, j.uid, j.session);
      jouerTransitionConnexion('Bienvenue' + (j.pseudo ? ', ' + j.pseudo : '') + ' !');
    } else {
      marquerChamp(pseudoEl, false, true);
      marquerChamp(emailEl, false, true);
      marquerChamp(mdpEl, false, true);
      majEchec(true);
      errEl.textContent = j.message || 'Erreur.';
    }
  } catch (e) {
    majEchec(true);
    errEl.textContent = 'Serveur injoignable.';
  }
  btnRegister.disabled = false;
  btnRegister.textContent = 'Creer mon compte';
  authEnCours = false;
}

async function authLogin() {
  if (authEnCours) return;
  var emailEl = document.getElementById('authEmail');
  var mdpEl = document.getElementById('authMdp');
  var errEl = document.getElementById('authErrLogin');
  var btnLogin = document.getElementById('btnLogin');
  if (!emailEl || !mdpEl || !errEl || !btnLogin) return;
  var email = emailEl.value.trim();
  var mdp = mdpEl.value;
  errEl.textContent = '';
  if (
    !marquerChamp(emailEl, email.indexOf('@') >= 0, true) ||
    !marquerChamp(mdpEl, mdp.length >= 1, true)
  ) {
    errEl.textContent = 'Des champs sont invalides.';
    majEchec(true);
    return;
  }
  majEchec(false);
  fermerClavier(); // le clavier se ferme avant la transition
  authEnCours = true;
  btnLogin.disabled = true;
  btnLogin.textContent = 'Connexion...';
  try {
    var body = 'email=' + encodeURIComponent(email) + '&mdp=' + encodeURIComponent(mdp);
    var req = fetch('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body
    }).then(function (r) {
      // Meme regle que /register : un 4xx est une reponse voulue, pas une
      // panne. "Identifiants invalides" doit s'afficher tel quel.
      return r.json().catch(function () {
        return { ok: false, message: 'Reponse du serveur illisible.' };
      });
    });
    var j = (await Promise.all([req, delai(1400)]))[0];
    if (j.ok) {
      majEchec(false);
      setAuthInfo(j.ego, j.pseudo, j.uid, j.session);
      jouerTransitionConnexion('Content de te revoir' + (j.pseudo ? ', ' + j.pseudo : '') + ' !');
    } else {
      marquerChamp(emailEl, false, true);
      marquerChamp(mdpEl, false, true);
      majEchec(true);
      errEl.textContent = j.message || 'Erreur.';
    }
  } catch (e) {
    majEchec(true);
    errEl.textContent = 'Serveur injoignable.';
  }
  btnLogin.disabled = false;
  btnLogin.textContent = 'Se connecter';
  authEnCours = false;
}

async function authForgotPassword() {
  if (authEnCours) return;
  var emailEl = document.getElementById('authEmailForgot');
  var errEl = document.getElementById('authErrForgot');
  var btn = document.getElementById('btnForgot');
  if (!emailEl || !errEl || !btn) return;
  var email = emailEl.value.trim();
  errEl.textContent = '';
  if (email.indexOf('@') < 1) {
    marquerChamp(emailEl, false, true);
    errEl.textContent = 'Entre une adresse email valide.';
    majEchec(true);
    return;
  }
  authEnCours = true;
  btn.disabled = true;
  errEl.textContent = 'Envoi...';
  try {
    var r = await fetch('/mdp-oublie', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'email=' + encodeURIComponent(email)
    });
    var j = await r.json().catch(function () {
      return { ok: false, message: 'Reponse du serveur illisible.' };
    });
    errEl.textContent = j.message || (j.ok ? 'Lien envoye.' : 'Erreur.');
    majEchec(!j.ok);
  } catch (e) {
    errEl.textContent = 'Serveur injoignable.';
    majEchec(true);
  }
  btn.disabled = false;
  authEnCours = false;
}

function afficherFormForgot(oui) {
  var login = document.getElementById('authFormLogin');
  var reg = document.getElementById('authFormRegister');
  var forgot = document.getElementById('authFormForgot');
  if (!login || !forgot) return;
  var boite = document.querySelector('.auth-box');
  if (boite) boite.classList.remove('large');
  if (oui) {
    login.classList.add('cache');
    if (reg) reg.classList.add('cache');
    forgot.classList.remove('cache');
    var champ = document.getElementById('authEmailForgot');
    if (champ) champ.focus();
  } else {
    forgot.classList.add('cache');
    login.classList.remove('cache');
  }
}

async function authInvite() {
  if (authEnCours) return;
  var btnInvite = document.getElementById('btnInvite');
  if (!btnInvite) return;
  authEnCours = true;
  btnInvite.disabled = true;
  try {
    var req = fetch('/invite', { method: 'POST' }).then(function (r) {
      // JSON des 4xx aussi : un refus annonce (quota, invitations fermees)
      // doit se voir tel quel. L'ancienne version passait tout au catch,
      // qui clamait "Mode invite actif !" sans un mot du refus.
      return r.json().catch(function () {
        return null;
      });
    });
    var j = (await Promise.all([req, delai(1200)]))[0];
    if (j && j.ok) {
      localStorage.removeItem(AUTH_CLES.ego);
      localStorage.removeItem(AUTH_CLES.pseudo);
      // Une session de compte encore stockee prendrait le dessus sur
      // l'invite (X-Session est prioritaire) : on la retire.
      localStorage.removeItem(AUTH_CLES.session);
      localStorage.setItem(AUTH_CLES.userId, j.uid);
      if (j.jeton) localStorage.setItem(AUTH_CLES.jeton, j.jeton);
      // Recette de reprise (correctif A) : sans elle, un jeton perdu
      // condamne l'invitation. Elle expire en 10 min, usage unique.
      if (j.nonce) localStorage.setItem(AUTH_CLES.nonce, j.nonce);
      else localStorage.removeItem(AUTH_CLES.nonce);
      jouerTransitionConnexion('Mode invite active !');
    } else if (j) {
      // Serveur vivant mais refuse : pas de faux "Mode invite actif !".
      afficherToastDeco(j.message || 'Invitation refusee.', '');
    } else {
      // Reellement injoignable : on retombe sur un uid local (fallback).
      localStorage.removeItem(AUTH_CLES.ego);
      localStorage.removeItem(AUTH_CLES.pseudo);
      localStorage.removeItem(AUTH_CLES.session);
      if (!localStorage.getItem(AUTH_CLES.userId)) {
        localStorage.setItem(AUTH_CLES.userId, genererUserId());
      }
      jouerTransitionConnexion('Mode invite active !');
    }
  } catch (e) {
    // Le fetch lui-meme a echoue (reseau mort) : fallback local, meme code.
    localStorage.removeItem(AUTH_CLES.ego);
    localStorage.removeItem(AUTH_CLES.pseudo);
    localStorage.removeItem(AUTH_CLES.session);
    if (!localStorage.getItem(AUTH_CLES.userId)) {
      localStorage.setItem(AUTH_CLES.userId, genererUserId());
    }
    jouerTransitionConnexion('Mode invite active !');
  }
  btnInvite.disabled = false;
  authEnCours = false;
}

function marquerChamp(el, ok, retrembler) {
  if (!el) return false;
  var champ = el.closest ? el.closest('.champ') : null;
  if (!champ) return ok;
  if (ok) {
    // Plus de ✓ vert : on efface simplement l'etat d'erreur.
    champ.classList.remove('faux');
  } else {
    champ.classList.add('faux');
    if (retrembler) {
      var input = el;
      input.style.animation = 'none';
      void input.offsetWidth;
      input.style.animation = '';
    }
  }
  return ok;
}

// Echec : tout le fond de l'ecran d'authentification vire au rouge.
function majEchec(on) {
  var e = document.getElementById('ecranAuth');
  if (!e) return;
  if (on) {
    e.classList.add('echec');
    if (majEchec._t) clearTimeout(majEchec._t);
    majEchec._t = setTimeout(function () {
      majEchec(false);
    }, 6000);
  } else {
    e.classList.remove('echec');
    if (majEchec._t) {
      clearTimeout(majEchec._t);
      majEchec._t = null;
    }
  }
}

function fermerClavier() {
  var actif = document.activeElement;
  if (actif && typeof actif.blur === 'function') actif.blur();
}

// Bascule connexion <-> inscription en "swap" : la forme active sort en
// faisant un demi-tour 3D, puis l'autre entre dans l'autre sens. La carte
// s'elargit pour que l'inscription profite de tout l'espace.
var swapEnCours = false;
var swapT1 = null;
var swapT2 = null;

// coupe un swap en cours et remet les deux formes dans leur etat normal
function annulerSwap() {
  if (swapT1) {
    clearTimeout(swapT1);
    swapT1 = null;
  }
  if (swapT2) {
    clearTimeout(swapT2);
    swapT2 = null;
  }
  swapEnCours = false;
  var login = document.getElementById('authFormLogin');
  var reg = document.getElementById('authFormRegister');
  if (login) login.classList.remove('sortie-swap', 'entree-swap');
  if (reg) reg.classList.remove('sortie-swap', 'entree-swap');
}

function basculerForm(vers) {
  // Pas de swap pendant une requete : l'erreur irait dans un formulaire
  // masquee. Pas de swap pendant un swap non plus.
  if (swapEnCours || authEnCours) return;
  var login = document.getElementById('authFormLogin');
  var reg = document.getElementById('authFormRegister');
  var boite = document.querySelector('.auth-box');
  if (!login || !reg) return;
  var depuis = vers === 'register' ? login : reg;
  var cible = vers === 'register' ? reg : login;
  if (depuis.classList.contains('cache')) return;
  swapEnCours = true;
  majEchec(false);

  var champs = depuis.querySelectorAll('.champ');
  for (var i = 0; i < champs.length; i++) champs[i].classList.remove('faux');
  var ancienErr = depuis.querySelector('.auth-err');
  if (ancienErr) ancienErr.textContent = '';

  if (boite) boite.classList.toggle('large', vers === 'register');

  depuis.classList.add('sortie-swap');
  swapT1 = setTimeout(function () {
    swapT1 = null;
    depuis.classList.remove('sortie-swap');
    depuis.classList.add('cache');
    cible.classList.remove('cache');
    forcerReflow(cible);
    cible.classList.add('entree-swap');
    swapT2 = setTimeout(function () {
      swapT2 = null;
      cible.classList.remove('entree-swap');
      swapEnCours = false;
    }, 380);
  }, 200);
}

function initAuth() {
  var btnLogin = document.getElementById('btnLogin');
  var btnRegister = document.getElementById('btnRegister');
  var btnInvite = document.getElementById('btnInvite');
  var authShowRegister = document.getElementById('authShowRegister');
  var authShowLogin = document.getElementById('authShowLogin');
  var authMdp = document.getElementById('authMdp');
  var authMdpReg = document.getElementById('authMdpReg');
  var envoyerBtn = document.getElementById('envoyer');
  var mode1Btn = document.getElementById('mode1');
  var mode2Btn = document.getElementById('mode2');
  var zoneEl = document.getElementById('zone');

  if (btnLogin) btnLogin.onclick = authLogin;
  if (btnRegister) btnRegister.onclick = authRegister;
  if (btnInvite) btnInvite.onclick = authInvite;

  // Validation en direct : tremblement rouge si invalide (plus de ✓ vert).
  // Taper = l'utilisateur corrige, donc le fond rouge disparait.
  var CHAMPS = [
    {
      id: 'authPseudoReg',
      valide: function (v) {
        return v.trim().length >= 2;
      }
    },
    {
      id: 'authEmailReg',
      valide: function (v) {
        return v.indexOf('@') >= 0;
      }
    },
    {
      id: 'authMdpReg',
      valide: function (v) {
        return v.length >= 6;
      }
    },
    {
      id: 'authEmail',
      valide: function (v) {
        return v.indexOf('@') >= 0;
      }
    },
    {
      id: 'authMdp',
      valide: function (v) {
        return v.length >= 1;
      }
    }
  ];
  CHAMPS.forEach(function (def) {
    var el = document.getElementById(def.id);
    if (!el) return;
    var delaiValidation = null;
    el.addEventListener('input', function () {
      majEchec(false);
      if (delaiValidation) clearTimeout(delaiValidation);
      delaiValidation = setTimeout(function () {
        marquerChamp(el, def.valide(el.value));
      }, 450);
    });
  });

  if (authShowRegister) {
    authShowRegister.onclick = function (e) {
      e.preventDefault();
      basculerForm('register');
    };
  }
  if (authShowLogin) {
    authShowLogin.onclick = function (e) {
      e.preventDefault();
      basculerForm('login');
    };
  }
  var authShowForgot = document.getElementById('authShowForgot');
  var authShowForgotBack = document.getElementById('authShowForgotBack');
  var btnForgot = document.getElementById('btnForgot');
  if (authShowForgot) {
    authShowForgot.onclick = function (e) {
      e.preventDefault();
      afficherFormForgot(true);
    };
  }
  if (authShowForgotBack) {
    authShowForgotBack.onclick = function (e) {
      e.preventDefault();
      afficherFormForgot(false);
    };
  }
  if (btnForgot) btnForgot.onclick = authForgotPassword;
  var authEmailForgot = document.getElementById('authEmailForgot');
  if (authEmailForgot) {
    authEmailForgot.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') authForgotPassword();
    });
  }

  if (authMdp) {
    authMdp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') authLogin();
    });
  }
  if (authMdpReg) {
    authMdpReg.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') authRegister();
    });
  }

  // Enter key sur les champs email
  var authEmail = document.getElementById('authEmail');
  var authEmailReg = document.getElementById('authEmailReg');
  if (authEmail) {
    authEmail.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') authLogin();
    });
  }
  if (authEmailReg) {
    authEmailReg.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') authRegister();
    });
  }

  // Bouton deconnexion
  var btnDeconnexion = document.getElementById('btnDeconnexion');
  if (btnDeconnexion) {
    btnDeconnexion.onclick = function () {
      fetch('/logout', { method: 'POST', headers: authHeaders() }).catch(function () {});
      clearAuth();
      arreterProactif();
      retirerPhotoChoisie();
      viderChat();
      reinitaliserModeUI();
      jouerTransitionDeconnexion();
    };
  }

  // Boutons mode et envoi
  if (envoyerBtn) envoyerBtn.onclick = envoyer;
  if (mode1Btn)
    mode1Btn.onclick = function () {
      changerMode(1);
    };
  if (mode2Btn)
    mode2Btn.onclick = function () {
      changerMode(2);
    };

  // Bouton photo : choix d'un fichier, apercu dans la barre, envoi avec le
  // prochain message (ou seul, le serveur accepte un message vide + image).
  var btnImage = document.getElementById('btnImage');
  var fichierImage = document.getElementById('fichierImage');
  if (btnImage && fichierImage) {
    btnImage.onclick = function () {
      if (actionEnCours) return;
      fichierImage.click();
    };
    fichierImage.onchange = function () {
      choisirImage(fichierImage.files && fichierImage.files[0]);
    };
    var apX = document.getElementById('apercuPhotoAnnuler');
    if (apX) apX.onclick = retirerPhotoChoisie;
  }

  if (zoneEl) {
    zoneEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        envoyer();
      }
    });
  }

  initialiserRecherche();
  initialiserNotifications();
  initialiserMenuMobile();

  // Position initiale de la pilule EGO / BLAMUNE
  setTimeout(function () {
    deplacerPilule(chargerProfilLocal().mode === '1' ? '1' : '2', true);
  }, 50);

  // Quand l'onglet redevient visible, on verifie l'etat du serveur
  // ET les messages que BLAMUNE aurait pu ecrire pendant notre absence.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      charger();
      verifierProactif();
    }
  });

  if (estAuth()) {
    fetch('/historique', { headers: authHeaders() })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (j.ok !== false) afficherApp();
        else {
          // 401 : la session a vraiment ete refusee (jeton revoque ou
          // expire). La, et seulement la, on redemande le mot de passe.
          clearAuth();
          afficherAuth();
        }
      })
      .catch(function () {
        // Panne reseau, serveur endormi (Render), PWA hors ligne : ce n'est
        // PAS une deconnexion. Vider la session ici obligerait l'utilisateur
        // a retaper son mot de passe a cause d'un simple hoquet reseau.
        // On entre dans l'app avec ce que le navigateur connait ; les
        // requetes suivantes repartiront quand le serveur repondra.
        if (estAuth()) afficherApp();
        else afficherAuth();
      });
  } else {
    afficherAuth();
  }
}

function getUserId() {
  return getAuthUserId();
}

// ---------------- LOCALSTORAGE : PROFIL UTILISATEUR ----------------

var PROFIL_CLES = {
  pseudo: 'blamune_pseudo',
  mode: 'blamune_mode',
  theme: 'blamune_theme'
};

function chargerProfilLocal() {
  var p = {};
  for (var k in PROFIL_CLES) {
    p[k] = localStorage.getItem(PROFIL_CLES[k]) || '';
  }
  if (!p.mode) p.mode = '2';
  p.userId = getUserId();
  return p;
}

function sauverProfilLocal(cle, valeur) {
  if (PROFIL_CLES[cle]) {
    localStorage.setItem(PROFIL_CLES[cle], valeur);
  }
}

// ---------------- CONSTRUCTION DES MESSAGES ----------------

function conteneur() {
  var chat = document.getElementById('chat');
  if (!chat) return null;
  var c = chat.querySelector('.conteneur');
  if (!c) {
    c = document.createElement('div');
    c.className = 'conteneur';
    chat.appendChild(c);
  }
  return c;
}

function heureDepuis(epoch) {
  var d = epoch ? new Date(epoch * 1000) : new Date();
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

function defilerSiEnBas() {
  var chat = document.getElementById('chat');
  if (!chat) return;
  var proche = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 140;
  if (proche) {
    requestAnimationFrame(function () {
      chat.scrollTop = chat.scrollHeight;
    });
  }
}

function ajouterMessage(qui, texte, confiance, epoch) {
  var t = epoch ? epoch * 1000 : Date.now();
  var d = document.createElement('div');
  d.className = 'msg ' + qui;
  if (qui === dernierQui && t - dernierEpoch < 300000) d.classList.add('groupe');
  dernierQui = qui;
  dernierEpoch = t;

  var avatar = document.createElement('div');
  avatar.className = 'avatar ' + (qui === 'bot' ? 'avatar-bot' : 'avatar-moi');
  if (qui === 'bot') {
    var logo = document.createElement('img');
    logo.src = cheminAvatarBot();
    logo.setAttribute('data-avatar-bot', '');
    logo.alt = '';
    avatar.appendChild(logo);
  } else {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z'
    );
    svg.appendChild(path);
    avatar.appendChild(svg);
  }

  var corps = document.createElement('div');
  corps.className = 'corps';

  var bulle = document.createElement('div');
  bulle.className = 'bulle';
  bulle.textContent = texte;
  corps.appendChild(bulle);

  // Indicateur de confiance pour les reponses du bot
  if (qui === 'bot' && confiance && confiance !== 'haute') {
    var badge = document.createElement('span');
    badge.className = 'confiance confiance-' + confiance;
    if (confiance === 'basse') badge.textContent = '⚠ je ne suis pas sur';
    else badge.textContent = '💡 je pense que...';
    corps.appendChild(badge);
  }

  var heure = document.createElement('span');
  heure.className = 'heure';
  heure.textContent = heureDepuis(epoch);
  corps.appendChild(heure);

  // ==================== VOIX (▶ lire) ====================
  // Web Speech API : le navigateur lit la reponse a voix haute. Aucune
  // cle, aucun serveur ; depend du moteur vocal de la machine (present
  // partout, mobiles inclus). La lecture est coupee si la bulle repart
  // (langue : celle du navigateur ; l'arabe et le francais passent sur
  // la plupart des moteurs modernes).
  if (qui === 'bot' && window.speechSynthesis) {
    var T = window.I18N
      ? window.I18N.t
      : function (c) {
          return c;
        };
    var lire = document.createElement('button');
    lire.type = 'button';
    lire.className = 'btn-lire';
    lire.setAttribute('aria-label', T('Lire a voix haute'));
    lire.textContent = T('▶ lire');
    var estEnLecture = false;
    lire.addEventListener('click', function () {
      var synth = window.speechSynthesis;
      if (!synth) return;
      if (estEnLecture) {
        synth.cancel();
        estEnLecture = false;
        lire.textContent = T('▶ lire');
        return;
      }
      // Fragmentchercheur : streaming = la bulle change en cours de route.
      // On lit ce qui est affiche AU CLIC ; complet ou pas, ca reste naturel.
      var u = new SpeechSynthesisUtterance(String(texte));
      // Langue de la voix : celle de l'interface (fr, en, es, ar), pas
      // seulement celle du navigateur — un visiteur en anglais doit
      // entendre une voix anglaise meme sur un telephone en francais.
      u.lang =
        {
          fr: 'fr-FR',
          en: 'en-US',
          es: 'es-ES',
          ar: 'ar-SA'
        }[(window.I18N && window.I18N.get()) || ''] ||
        document.documentElement.lang ||
        'fr-FR';
      u.onend = u.onerror = function () {
        estEnLecture = false;
        lire.textContent = T('▶ lire');
      };
      estEnLecture = true;
      lire.textContent = T('⏹ stop');
      synth.cancel();
      synth.speak(u);
    });
    // Dans .corps, apres l'heure.
    var voix = document.createElement('div');
    voix.className = 'voix';
    voix.appendChild(lire);
    corps.appendChild(voix);
  }

  // ==================== AVIS (👍/👎) ====================
  // Un vote par bulle du bot : la boussole produit. Stocke cote serveur
  // (avis.json), relu dans le panneau admin. Reserve aux comptes connects
  // (le vote est rattache a l'uid pour l'anti-spam ; un invite n'a pas
  // d'uid stable). Une bulle deja votee n'est pas revotable.
  if (qui === 'bot' && estAuth()) {
    var tr = window.I18N
      ? window.I18N.t
      : function (c) {
          return c;
        };
    var avis = document.createElement('div');
    avis.className = 'avis';
    var texteVote = texte;
    var msgVote = dernierMessageMoi;
    var btnOk = document.createElement('button');
    btnOk.type = 'button';
    btnOk.className = 'btn-avis';
    btnOk.setAttribute('aria-label', 'Bonne reponse');
    btnOk.textContent = '👍';
    var btnKo = document.createElement('button');
    btnKo.type = 'button';
    btnKo.className = 'btn-avis';
    btnKo.setAttribute('aria-label', 'Reponse a retravailler');
    btnKo.textContent = '👎';
    var btnSignaler = document.createElement('button');
    btnSignaler.type = 'button';
    btnSignaler.className = 'btn-avis btn-signaler';
    btnSignaler.setAttribute('aria-label', tr('Signaler cette reponse'));
    btnSignaler.textContent = tr('Signaler');
    btnOk.addEventListener('click', function () {
      if (avis.classList.contains('vote')) return;
      avis.classList.add('vote');
      btnOk.classList.add('choisi');
      envoyerAvis('up', msgVote, texteVote);
    });
    btnKo.addEventListener('click', function () {
      if (avis.classList.contains('vote')) return;
      avis.classList.add('vote');
      btnKo.classList.add('choisi');
      envoyerAvis('down', msgVote, texteVote);
    });
    btnSignaler.addEventListener('click', function () {
      if (avis.classList.contains('signale')) return;
      ouvrirSignalement(avis, msgVote, texteVote, tr);
    });
    avis.appendChild(btnOk);
    avis.appendChild(btnKo);
    avis.appendChild(btnSignaler);
    corps.appendChild(avis);
  }

  if (qui === 'moi') {
    d.appendChild(corps);
    d.appendChild(avatar);
  } else {
    d.appendChild(avatar);
    d.appendChild(corps);
  }

  var c = conteneur();
  if (!c) return null;
  c.appendChild(d);
  defilerSiEnBas();
  return d;
}

function ajouterSysteme(texte) {
  var d = document.createElement('div');
  d.className = 'msg systeme';
  var s = document.createElement('span');
  s.textContent = texte;
  d.appendChild(s);
  var c = conteneur();
  if (c) c.appendChild(d);
  defilerSiEnBas();
  dernierQui = null;
}

function ajouterInfo(texte) {
  var d = document.createElement('div');
  d.className = 'msg info';
  var b = document.createElement('div');
  b.className = 'bulle';
  b.textContent = texte;
  d.appendChild(b);
  var c = conteneur();
  if (c) c.appendChild(d);
  defilerSiEnBas();
  dernierQui = null;
}

function attente(on) {
  var c = conteneur();
  if (!c) return;
  var a = c.querySelector('.attente');
  if (a) a.remove();
  if (on) {
    var d = document.createElement('div');
    d.className = 'msg bot attente';
    var av = document.createElement('div');
    av.className = 'avatar avatar-bot';
    var logo = document.createElement('img');
    logo.src = cheminAvatarBot();
    logo.setAttribute('data-avatar-bot', '');
    logo.alt = '';
    av.appendChild(logo);
    var corps = document.createElement('div');
    corps.className = 'corps';
    var bulle = document.createElement('div');
    bulle.className = 'bulle';
    var pts = document.createElement('span');
    pts.className = 'points';
    var p1 = document.createElement('i');
    var p2 = document.createElement('i');
    var p3 = document.createElement('i');
    pts.appendChild(p1);
    pts.appendChild(p2);
    pts.appendChild(p3);
    bulle.appendChild(pts);
    corps.appendChild(bulle);
    d.appendChild(av);
    d.appendChild(corps);
    c.appendChild(d);
    requestAnimationFrame(function () {
      // FIX #3: scroll after DOM update
      var chat = document.getElementById('chat');
      if (chat) chat.scrollTop = chat.scrollHeight;
    });
  }
}

function viderChat() {
  var c = conteneur();
  if (c) c.replaceChildren();
  dernierQui = null;
  dernierEpoch = 0;
}

// ---------------- ETAT DU BOT / SERVEUR ----------------

function majStatut(etat, texte) {
  var p = document.getElementById('pointStatut');
  var t = document.getElementById('texteStatut');
  if (!p || !t) return;
  // Traduction (module I18N de site/langues.js, si charge).
  var T = window.I18N
    ? window.I18N.t
    : function (c) {
        return c;
      };
  switch (etat) {
    case 'pret':
      p.className = 'point enligne';
      t.textContent = T('En ligne');
      break;
    case 'demarrage':
      p.className = 'point demarrage';
      t.textContent = texte || T('Demarrage...');
      break;
    case 'arrete':
    case 'erreur':
      p.className = 'point horsligne';
      t.textContent = texte || T('Hors ligne');
      break;
    case 'pense':
      p.className = 'point pense';
      t.textContent = T('Reflechit...');
      break;
    case 'horsligne':
      p.className = 'point horsligne';
      t.textContent = texte || T('Serveur injoignable');
      break;
    default:
      p.className = 'point horsligne';
      t.textContent = texte || T('Statut inconnu');
  }
}

function signalerArret() {
  if (arretSignale) return;
  var c = conteneur();
  if (!c) return;
  var enfants = c.children;
  for (var i = enfants.length - 1; i >= 0 && i >= enfants.length - 3; i--) {
    var txt = enfants[i].textContent.toLowerCase();
    if (txt.indexOf('arrete') >= 0 || txt.indexOf('relancer') >= 0) return;
  }
  arretSignale = true;
  var d = document.createElement('div');
  d.className = 'msg info';
  var b = document.createElement('div');
  b.className = 'bulle';
  b.textContent = 'Le bot est arrete. ';
  var btn = document.createElement('button');
  btn.textContent = 'Relancer';
  btn.style.cssText =
    'display:inline;color:var(--accent);font-weight:600;text-decoration:underline;background:none;border:none;cursor:pointer;font-size:inherit;margin-left:4px;';
  btn.onclick = function () {
    var m = chargerProfilLocal().mode === '1' ? 1 : 2;
    changerMode(m);
  };
  b.appendChild(btn);
  d.appendChild(b);
  c.appendChild(d);
  defilerSiEnBas();
  dernierQui = null;
}

function majMode(mode, animer) {
  // FIX #6: validate mode values (only '1', '2', or '3')
  if (mode !== '1' && mode !== '2' && mode !== '3') mode = '2';
  var m1 = document.getElementById('mode1');
  var m2 = document.getElementById('mode2');
  if (m1) {
    m1.classList.toggle('actif', mode === '1');
    m1.setAttribute('aria-pressed', mode === '1');
  }
  if (m2) {
    m2.classList.toggle('actif', mode === '2');
    m2.setAttribute('aria-pressed', mode === '2');
  }
  deplacerPilule(mode === '1' ? '1' : '2', !animer);
  sauverProfilLocal('mode', mode);
}

// ---------------- ECRAN D'ACCUEIL ----------------

function afficherAccueil() {
  // FIX #2: reset all chat state
  actionEnCours = false;
  arretSignale = false;
  dernierQui = null;
  dernierEpoch = 0;
  nbErreursConnexion = 0;
  nbPollsDemarrage = 0;
  var z = document.getElementById('zone');
  if (z) z.value = '';
  desactiver(false);

  var c = conteneur();
  if (!c) return;
  c.replaceChildren();
  var a = document.createElement('div');
  a.className = 'accueil';
  var gros = document.createElement('div');
  gros.className = 'gros-avatar';
  var grosLogo = document.createElement('img');
  grosLogo.src = cheminAvatarBot();
  grosLogo.setAttribute('data-avatar-bot', '');
  grosLogo.alt = 'BLAMUNE';
  gros.appendChild(grosLogo);
  var titre = document.createElement('h2');
  titre.textContent = 'Bienvenue !';
  var sous = document.createElement('p');
  sous.textContent =
    'Je suis BLAMUNE. Discute avec moi, pose-moi des questions, ou apprends-moi des choses que je retiendrai.';
  var s = document.createElement('div');
  s.className = 'suggestions';
  var chips = [
    'Salut, comment ça va ?',
    'Pose-moi une question',
    "Je t'apprends que la lune est un satellite de la terre"
  ];
  chips.forEach(function (txt) {
    var b = document.createElement('button');
    b.textContent = txt;
    b.onclick = function () {
      var z = document.getElementById('zone');
      if (z) {
        z.value = txt;
        z.focus();
      }
    };
    s.appendChild(b);
  });
  a.appendChild(gros);
  a.appendChild(titre);
  a.appendChild(sous);
  a.appendChild(s);
  c.appendChild(a);
}

// ---------------- CHARGEMENT DE L'HISTORIQUE ----------------

async function charger() {
  // FIX #5: guard against missing UID
  if (!getAuthUserId()) return;
  // Une recherche en cours n'est pas le fil : les resultats affiches ne
  // doivent pas etre ecrases par un rechargement arrive pendant la lecture.
  if (rechercheActive()) return;
  if (chargerEnCours || actionEnCours) {
    _chargerPending = true;
    return;
  }
  chargerEnCours = true;
  try {
    var abortCtrl = new AbortController();
    var abortTimer = setTimeout(function () {
      abortCtrl.abort();
    }, 120000);
    var r = await fetch('/historique', { headers: authHeaders(), signal: abortCtrl.signal });
    clearTimeout(abortTimer);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var j = await r.json();
    if (j.ok === false) {
      chargerEnCours = false;
      return;
    }
    if (_chargerInterval) {
      clearTimeout(_chargerInterval);
      _chargerInterval = null;
    }
    nbErreursConnexion = 0;
    majMode(j.mode || '2');
    majStatut(j.etat);
    if (j.etat === 'pret' || j.etat === 'demarrage') arretSignale = false;
    if (j.etat === 'pret' || j.etat === 'arrete' || j.etat === 'erreur') nbPollsDemarrage = 0;
    var hist = j.historique || [];
    _histFil = hist; // memorise : sert a restaurer le fil a la fermeture de recherche
    var c = conteneur();
    if (!c) {
      chargerEnCours = false;
      return;
    }
    var modeChange = dernierModeCharge !== null && dernierModeCharge !== j.mode;
    dernierModeCharge = j.mode;
    var existants = c.querySelectorAll('.msg:not(.attente)');
    var nbExistants = existants.length;
    var nbHistorique = hist.length;
    // CORRIGE : juste apres un envoi, l'historique du serveur peut etre
    // encore PLUS COURT que ce qui est affiche (ecriture finie apres la
    // reponse, flush differe). Re-rendre le fil a ce moment EFFACAIT la
    // reponse que l'utilisateur venait de lire. Tant qu'un envoi date de
    // moins de 10 s et que l'historique est plus court, on ne re-ecrit
    // pas : on re-essaie tres vite. Au-dela (purge /oublie, autre
    // appareil), la difference est legitime : on re-ecrit.
    var envoiRecent = Date.now() - (_dernierEnvoiMs || 0) < 10000;
    if (!modeChange && nbExistants > nbHistorique && envoiRecent && _chargerRetards < 3) {
      _chargerRetards++;
      chargerEnCours = false;
      _chargerInterval = setTimeout(charger, 1500);
      return;
    }
    _chargerRetards = 0;
    if (modeChange || nbExistants !== nbHistorique) {
      afficherFil(hist);
      if (nbHistorique === 0 && (j.etat === 'pret' || j.etat === 'demarrage')) {
        afficherAccueil();
      }
    } else if (
      nbHistorique === 0 &&
      !c.querySelector('.accueil') &&
      (j.etat === 'pret' || j.etat === 'demarrage')
    ) {
      afficherAccueil();
    }
    if (_animEntree) {
      _animEntree = false;
      animerEntreeChat();
    }
    if (j.etat === 'arrete' || j.etat === 'erreur') signalerArret();
    else if (j.etat === 'demarrage') {
      nbPollsDemarrage++;
      if (nbPollsDemarrage < MAX_POLLS_DEMARRAGE) _chargerInterval = setTimeout(charger, 1500);
      else majStatut('erreur', 'Demarrage trop long');
    }
    chargerEnCours = false;
    if (_chargerPending) {
      _chargerPending = false;
      _chargerInterval = setTimeout(charger, 100);
    }
  } catch (e) {
    chargerEnCours = false;
    if (_chargerPending) {
      _chargerPending = false;
      _chargerInterval = setTimeout(charger, 100);
    }
    nbErreursConnexion++;
    // CORRIGE : un seul echec isole de /historique (micro-coupure, 429
    // passager) affichait aussitot « Serveur injoignable » alors que la
    // conversation venait de fonctionner. On ne l'annonce qu'apres le
    // second echec consecutive ; le premier est silencieux.
    if (nbErreursConnexion >= 2) majStatut('horsligne', 'Serveur injoignable');
    if (nbErreursConnexion < 30)
      _chargerInterval = setTimeout(charger, Math.min(4000 + nbErreursConnexion * 1000, 30000));
  }
}

// ---------------- RECHERCHE DANS L'HISTORIQUE (sprint E) ----------------

// Dernier fil normal charge (hors recherche) : c'est lui qu'on re-affiche
// quand la recherche se ferme, sans attendre le reseau.
var _histFil = [];

function afficherFil(hist) {
  var c = conteneur();
  if (!c) return;
  viderChat();
  (hist || []).forEach(function (h) {
    if (h.qui === 'systeme') ajouterSysteme(h.texte);
    else if (h.qui === 'bot' || h.qui === 'moi') {
      // Photo envoyee : seul le marqueur revient du serveur (pas de
      // base64 dans l'historique), donc un simple emoji dans la bulle.
      var texteAffiche = h.image
        ? (h.texte || '') + (h.texte || '' ? ' ' : '') + '\ud83d\udcf7'
        : h.texte;
      ajouterMessage(h.qui, texteAffiche, undefined, h.t);
    } else ajouterInfo(h.texte);
  });
}

// La recherche est active tant que le panneau est ouvert avec un motif
// de deux caracteres ou plus : charger() s'abstient tant qu'on lit.
function rechercheActive() {
  var z = document.getElementById('zoneRecherche');
  if (!z || z.style.display === 'none') return false;
  var champ = document.getElementById('champRecherche');
  return !!champ && String(champ.value || '').trim().length >= 2;
}

// sansCharger : true quand on ferme juste avant d'envoyer un message
// (envoyer()), pour ne pas demeler le rendu qui suit le flux.
function fermerRecherche(sansCharger) {
  var z = document.getElementById('zoneRecherche');
  var champ = document.getElementById('champRecherche');
  var note = document.getElementById('noteRecherche');
  if (z) z.style.display = 'none';
  if (champ) champ.value = '';
  if (note) note.textContent = '';
  afficherFil(_histFil);
  if (!sansCharger) charger();
}

var _delaiRecherche = null;

async function lancerRecherche(q) {
  q = String(q || '').trim();
  var note = document.getElementById('noteRecherche');
  if (q.length < 2) {
    if (note) note.textContent = '';
    afficherFil(_histFil);
    return;
  }
  try {
    var r = await fetch('/historique?q=' + encodeURIComponent(q), {
      headers: authHeaders()
    });
    if (!r.ok) return;
    var j = await r.json();
    if (j.ok === false) return;
    afficherFil(j.historique || []);
    if (note) note.textContent = j.total + ' correspondance' + (j.total <= 1 ? '' : 's');
  } catch (e) {}
}

// ---------------- MENU MOBILE (header, < 600px) ----------------
// Sur telephone les boutons secondaires vivent dans le panneau
// #menuMobile, ouvert par le bouton 3 barres. Ici : ouverture, fermeture
// (clic sur une action, clic dehors, onglet redevient visible) et
// l'etat actif du bouton. Sur PC le panneau est transparent (display:
// contents) : rien ne se passe visiblement, aucun risque.
function initialiserMenuMobile() {
  var menu = document.getElementById('menuMobile');
  var btnMenu = document.getElementById('btnMenuMobile');
  if (!menu || !btnMenu) return;

  function basculer(ouvrir) {
    menu.classList.toggle('menu-ouvert', !!ouvrir);
    btnMenu.classList.toggle('actif', !!ouvrir);
    btnMenu.setAttribute('aria-expanded', ouvrir ? 'true' : 'false');
  }
  function estOuvert() {
    return menu.classList.contains('menu-ouvert');
  }

  btnMenu.addEventListener('click', function (e) {
    // On arrete la propagation : le clic dehors document fermerait
    // aussitot le panneau qu'on vient d'ouvrir.
    e.stopPropagation();
    basculer(!estOuvert());
  });

  // Un clic sur une action referme le panneau : on a fait notre choix.
  menu.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('button')) basculer(false);
  });

  // Un clic n'importe ou ailleurs referme aussi.
  document.addEventListener('click', function (e) {
    if (!estOuvert()) return;
    if (menu.contains(e.target) || btnMenu.contains(e.target)) return;
    basculer(false);
  });
}

function initialiserRecherche() {
  var z = document.getElementById('zoneRecherche');
  var btn = document.getElementById('btnRechercher');
  var champ = document.getElementById('champRecherche');
  var fermer = document.getElementById('btnFermerRecherche');
  if (!z || !btn || !champ || !fermer) return;
  btn.addEventListener('click', function () {
    var ouvert = z.style.display !== 'none';
    if (ouvert) fermerRecherche();
    else {
      z.style.display = 'flex';
      lancerRecherche(champ.value);
      champ.focus();
    }
  });
  fermer.addEventListener('click', function () {
    fermerRecherche();
  });
  champ.addEventListener('input', function () {
    if (_delaiRecherche) clearTimeout(_delaiRecherche);
    var v = champ.value;
    _delaiRecherche = setTimeout(function () {
      _delaiRecherche = null;
      lancerRecherche(v);
    }, 300);
  });
}

// ---------------- ETAT DE BLAMUNE VISIBLE (sprint E) ----------------
// L'humeur de BLAMUNE et ce qu'elle a note de l'utilisateur vivent dans la
// memoire, mais etaient invisibles hors du profil complet. Une pastille dis-
// crete sous le statut les rend visibles, seulement quand il y a quelque
// chose a dire : pas d'humeur, pas d'humeur detectee, aucune promesse en
// cours -> la pastille se retire.

var LIBELLES_HUMEUR = {
  calme: 'au calme',
  joyeux: 'joyeuse',
  triste: 'triste',
  energique: 'energique'
};
var LIBELLES_HUMEUR_USER = {
  calme: 'au calme',
  joyeux: 'joyeux ou joyeuse',
  triste: 'triste',
  fatigue: 'fatigue(e)',
  energique: "plein(e) d'energie"
};

function majEtatIA(j) {
  var el = document.getElementById('etatIA');
  if (!el) return;
  var b = j && j.blamune;
  var morceaux = [];
  if (b && b.humeur) {
    morceaux.push('BLAMUNE se sent ' + (LIBELLES_HUMEUR[b.humeur] || b.humeur));
  }
  if (b && b.humeurUser) {
    morceaux.push('Tu sembles ' + (LIBELLES_HUMEUR_USER[b.humeurUser] || b.humeurUser));
  }
  if (b && b.promesses && b.promesses.length) {
    morceaux.push(
      'Promesse en cours : ' +
        b.promesses.slice(0, 2).join(', ') +
        (b.promesses.length > 2 ? '...' : '')
    );
  }
  var texte = morceaux.join(' \u00b7 ');
  if (!texte) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.textContent = texte;
  el.style.display = 'block';
}

async function actualiserEtatIA() {
  if (!getAuthUserId()) return;
  try {
    var r = await fetch('/stats-perso', { headers: authHeaders() });
    if (!r.ok) return;
    var j = await r.json();
    if (j.ok) majEtatIA(j);
  } catch (e) {}
}

// ---------------- MON PROFIL (ce que BLAMUNE sait de toi) ----------------
// Le panneau #zoneProfil (index.html) est vivant ici : lecture par
// /profil (GET), correction champ par champ (POST champ/valeur), oubli
// total (DELETE). Les champs prives du serveur (humeur interne,
// promesses) n'arrivent jamais ici : /profil ne les livre pas.
var CHAMPS_PROFIL = [
  { cle: 'nom', etiquette: 'Nom' },
  { cle: 'age', etiquette: 'Age' },
  { cle: 'ville', etiquette: 'Ville' },
  { cle: 'travail', etiquette: 'Metier' },
  { cle: 'plat', etiquette: 'Plat prefere' },
  { cle: 'hobby', etiquette: 'Passe-temps' },
  { cle: 'sport', etiquette: 'Sport' },
  { cle: 'musique', etiquette: 'Musique' },
  { cle: 'serie', etiquette: 'Serie ou film' },
  { cle: 'reve', etiquette: 'Reve' },
  { cle: 'genre', etiquette: 'Genre' },
  { cle: 'aime', etiquette: 'Ce que tu aimes' },
  { cle: 'aimePas', etiquette: 'Ce que tu n aimes pas' },
  { cle: 'motsFavoris', etiquette: 'Mots favoris' },
  { cle: 'anniversaire', etiquette: 'Anniversaire (JJ-MM)' }
];

function ouvrirProfil() {
  var z = document.getElementById('zoneProfil');
  if (!z) return;
  // La classe .ouvert porte l'affichage ET le declenchement de
  // l'animation d'entree (cascade des lignes, see CSS) : on ne pose plus
  // display:flex en style inline, sinon aucun fondu ne pourrait suivre.
  z.hidden = false;
  z.classList.add('ouvert');
  chargerProfil();
  chargerPreferences();
  // Suppression du compte : visible pour un compte enregistre seulement,
  // et toujours repliee a l'ouverture du panneau.
  var danger = document.getElementById('profilDanger');
  if (danger) {
    danger.classList.toggle('cache', !estCompteEnregistre());
    var confirme = document.getElementById('profilDangerConfirme');
    var bouton = document.getElementById('btnProfilSupprimer');
    if (confirme) confirme.classList.add('cache');
    if (bouton) bouton.classList.remove('cache');
  }
}

function fermerProfil() {
  var z = document.getElementById('zoneProfil');
  if (!z) return;
  z.classList.remove('ouvert');
  z.hidden = true;
  var bouton = document.getElementById('btnProfil');
  if (bouton) bouton.focus();
}

function T_(c) {
  return window.I18N ? window.I18N.t(c) : c;
}

// "motsFavoris" -> "Mots favoris", "aimePas" -> "Aime pas".
// Les cles du bot sont en camelCase sans accents : on coupe avant chaque
// majuscule, on met la premiere lettre en capitale. Le resultat passe
// ensuite par T_() : si une traduction existe, elle gagne.
function humaniserCle(cle) {
  var mots = String(cle || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!mots) return '';
  return mots.charAt(0).toUpperCase() + mots.slice(1);
}

async function chargerProfil() {
  var liste = document.getElementById('listeProfil');
  if (!liste) return;
  // Identite au moment de la demande : si elle change pendant la requete
  // (deconnexion, passage en invite), la reponse concerne l'ancien compte et
  // ne doit pas peindre le panneau du nouveau.
  var uid = getAuthUserId();
  liste.textContent = '';
  var note = document.createElement('p');
  note.className = 'profil-note';
  note.textContent = T_('Charger le profil...');
  liste.appendChild(note);
  try {
    var r = await fetch('/profil', { headers: authHeaders() });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var j = await r.json();
    if (uid !== getAuthUserId()) {
      // L'identite a change pendant la requete : cette reponse ne concerne
      // plus personne. On relit le profil du compte courant, une fois.
      chargerProfil();
      return;
    }
    var profil = (j && j.profil) || {};
    liste.textContent = '';
    var connu = false;
    var nbConnus = 0;
    // Une valeur n'est "connue" que si sa forme TEXTE est non vide.
    // Certains champs du serveur sont des tableaux (motsFavoris) : un
    // tableau vide est truthy en JS, mais String([]) === '' — sans ce
    // test, le badge annoncait "1 souvenir" devant des champs vides.
    function valeurTexte(v) {
      if (v === null || v === undefined) return '';
      if (Array.isArray(v)) return v.filter(Boolean).join(', ');
      return String(v);
    }
    // Une ligne = un champ. La croix oublie CE champ seulement
    // (DELETE /profil/:champ) : retirer sa ville ne doit pas emporter son
    // nom et son anniversaire.
    function ajouterLigne(cle, etiquette) {
      var ligne = document.createElement('div');
      ligne.className = 'profil-ligne';
      var lab = document.createElement('label');
      lab.className = 'profil-label';
      lab.setAttribute('for', 'prof_' + cle);
      lab.textContent = etiquette;
      lab.title = cle;
      var inp = document.createElement('input');
      inp.type = 'text';
      inp.id = 'prof_' + cle;
      inp.className = 'profil-champ';
      inp.maxLength = 200;
      inp.value = valeurTexte(profil[cle]);
      if (inp.value) {
        connu = true;
        nbConnus++;
      }
      var oub = document.createElement('button');
      oub.type = 'button';
      oub.className = 'profil-oublier-champ';
      oub.textContent = '\u00d7';
      oub.title = T_('Oublier ce champ');
      oub.setAttribute('aria-label', T_('Oublier ce champ') + ' : ' + etiquette);
      oub.addEventListener('click', function () {
        oublierChampProfil(cle, etiquette);
      });
      ligne.appendChild(lab);
      ligne.appendChild(inp);
      ligne.appendChild(oub);
      liste.appendChild(ligne);
    }

    CHAMPS_PROFIL.forEach(function (c) {
      ajouterLigne(c.cle, T_(c.etiquette));
    });
    // Champs connus du bot hors grille (memoire libre) : visibles et
    // modifiables eux aussi — le visiteur controle TOUT ce qui est retenu.
    Object.keys(profil).forEach(function (c) {
      if (
        CHAMPS_PROFIL.some(function (x) {
          return x.cle === c;
        })
      )
        return;
      // Cle brute du bot (motsFavoris, aimePas...) : on l'humanise pour
      // l'affichage ("motsFavoris" -> "Mots favoris"), la cle technique
      // reste dans l'id du champ et dans le POST.
      ajouterLigne(c, T_(humaniserCle(c)));
    });
    majCompteProfil(nbConnus);
    if (!connu && !Object.keys(profil).length) {
      var vide = document.createElement('p');
      vide.className = 'profil-note';
      vide.textContent = T_('Rien, pour le moment. BLAMUNE apprend en te parlant.');
      liste.appendChild(vide);
    }
  } catch (e) {
    liste.textContent = '';
    majCompteProfil(-1);
    var err = document.createElement('p');
    err.className = 'profil-note';
    err.textContent = T_('Profil indisponible pour le moment.');
    liste.appendChild(err);
  }
}

// Badge "n souvenir(s)" du panneau : n < 0 = indisponible, 0 = rien encore.
// Le badge est cree par JS (pas de data-i18n) : on memorise le nombre sur
// l'element pour pouvoir le retraduire quand la langue change.
function majCompteProfil(n) {
  var el = document.getElementById('compteProfil');
  if (!el) return;
  el.dataset.nb = String(n);
  if (n < 0) {
    el.textContent = '';
    el.classList.remove('profil-compte-plein');
    return;
  }
  if (!n) {
    el.textContent = T_('Aucun souvenir');
    el.classList.remove('profil-compte-plein');
    return;
  }
  el.textContent = n + ' ' + T_(n > 1 ? 'souvenirs' : 'souvenir');
  el.classList.add('profil-compte-plein');
}

// Changement de langue : le badge et les libelles du profil sont poses par
// JS, donc hors du balayage [data-i18n] de langues.js. On les refait ici.
// Le nombre est relu depuis le DOM (dataset.nb) : si le panneau n'a jamais
// ete charge, il n'y a rien a retraduire et on ne declenche pas de requete.
window.addEventListener('blamune:langue', function () {
  var el = document.getElementById('compteProfil');
  if (el && el.dataset.nb !== undefined && el.dataset.nb !== '') {
    majCompteProfil(Number(el.dataset.nb));
  }
  var liste = document.getElementById('listeProfil');
  if (liste && liste.querySelector('.profil-champ')) chargerProfil();
});

async function sauverProfil() {
  var liste = document.getElementById('listeProfil');
  if (!liste) return;
  var champs = liste.querySelectorAll('.profil-champ');
  var echecs = 0;
  try {
    for (var i = 0; i < champs.length; i++) {
      var inp = champs[i];
      var cle = (inp.id || '').replace(/^prof_/, '');
      if (!cle) continue;
      // Le serveur refuse une valeur vide (`ecrireMemoire` renvoie false) :
      // envoyer les champs vides faisait echouer la sauvegarde et affichait
      // « Certains champs n'ont pas pu etre enregistres » des que le profil
      // n'etait pas entierement rempli. Un champ vide n'a rien a envoyer ;
      // pour tout effacer, le bouton « Tout oublier » existe.
      var valeur = String(inp.value || '').trim();
      if (!valeur) continue;
      var r = await fetch('/profil', {
        method: 'POST',
        headers: Object.assign(
          { 'Content-Type': 'application/x-www-form-urlencoded' },
          authHeaders()
        ),
        body: 'champ=' + encodeURIComponent(cle) + '&valeur=' + encodeURIComponent(valeur)
      });
      // Le serveur repond 200 avec ok:false pour un champ qu'il ne connait
      // pas : sans ce controle, l'interface annoncait « sauvegarde » alors
      // que le champ etait ignore (bug des champs prenom/metier/gouts).
      var j = null;
      try {
        j = await r.json();
      } catch (e) {}
      if (!r.ok || (j && j.ok === false)) echecs++;
    }
    var bouton = document.getElementById('btnProfilSauver');
    if (bouton) {
      bouton.classList.remove('profil-flash', 'profil-flash-err');
      // Reflow force : rejouer l'animation sur un second clic immediat.
      void bouton.offsetWidth;
      bouton.classList.add(echecs ? 'profil-flash-err' : 'profil-flash');
      setTimeout(function () {
        bouton.classList.remove('profil-flash', 'profil-flash-err');
      }, 900);
    }
    if (echecs) {
      afficherToastDeco(T_("Certains champs n'ont pas pu etre enregistres."));
    } else {
      afficherToastDeco(T_('Profil sauvegarde.'), 'ok');
      // Le badge compte ce qui est REELLEMENT enregistre : sans ce
      // recalcul il restait fige sur l'etat d'ouverture du panneau
      // ("Aucun souvenir" devant deux champs tout juste sauvegardes).
      var remplis = 0;
      for (var k = 0; k < champs.length; k++) {
        if (String(champs[k].value || '').trim()) remplis++;
      }
      majCompteProfil(remplis);
      var compte = document.getElementById('compteProfil');
      if (compte) {
        compte.classList.remove('profil-pop');
        void compte.offsetWidth;
        compte.classList.add('profil-pop');
      }
    }
  } catch (e) {
    afficherToastDeco(T_('Profil indisponible pour le moment.'));
  }
}

async function oublierProfil() {
  if (!window.confirm(T_('Effacer tout ce que BLAMUNE a retenu de toi ?'))) return;
  try {
    var r = await fetch('/profil', { method: 'DELETE', headers: authHeaders() });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    afficherToastDeco(T_('Profil oublie.'), 'ok');
    fermerProfil();
  } catch (e) {
    afficherToastDeco(T_('Profil indisponible pour le moment.'));
  }
}

// Oubli d'UN champ : la croix d'une ligne du profil. Le serveur garde les
// autres souvenirs intacts (DELETE /profil/:champ).
async function oublierChampProfil(cle, etiquette) {
  if (!window.confirm(T_('Oublier ce souvenir ?') + ' (' + etiquette + ')')) return;
  try {
    var r = await fetch('/profil/' + encodeURIComponent(cle), {
      method: 'DELETE',
      headers: authHeaders()
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    afficherToastDeco(T_('Souvenir oublie.'), 'ok');
    chargerProfil();
  } catch (e) {
    afficherToastDeco(T_('Profil indisponible pour le moment.'));
  }
}

// Suppression du compte : la seule action qui efface le COMPTE (et non le
// profil). Le serveur exige la confirmation textuelle et protege l'admin.
async function supprimerMonCompte() {
  var bouton = document.getElementById('btnConfirmerSuppression');
  if (bouton) bouton.disabled = true;
  try {
    var r = await fetch('/compte', {
      method: 'DELETE',
      headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders()),
      body: JSON.stringify({ confirmation: 'SUPPRIMER' })
    });
    var j = {};
    try {
      j = await r.json();
    } catch (e) {}
    if (!r.ok) {
      afficherToastDeco(j.message || T_('Suppression impossible pour le moment.'));
      if (bouton) bouton.disabled = false;
      return;
    }
    clearAuth();
    afficherToastDeco(T_('Compte supprime. A bientot.'), 'ok');
    setTimeout(function () {
      window.location.reload();
    }, 700);
  } catch (e) {
    afficherToastDeco(T_('Suppression impossible pour le moment.'));
    if (bouton) bouton.disabled = false;
  }
}

(function initSuppressionCompte() {
  var ouvrir = document.getElementById('btnProfilSupprimer');
  var confirme = document.getElementById('profilDangerConfirme');
  var annuler = document.getElementById('btnAnnulerSuppression');
  var valider = document.getElementById('btnConfirmerSuppression');
  if (ouvrir && confirme) {
    ouvrir.addEventListener('click', function () {
      confirme.classList.remove('cache');
      ouvrir.classList.add('cache');
    });
  }
  if (annuler && confirme && ouvrir) {
    annuler.addEventListener('click', function () {
      confirme.classList.add('cache');
      ouvrir.classList.remove('cache');
      if (valider) valider.disabled = false;
    });
  }
  if (valider) valider.addEventListener('click', supprimerMonCompte);
})();

// Preference de compte : l'apprentissage automatique. Elle n'est pas dans
// le profil (qui peut etre efface d'un clic) : elle vit dans comptes.json,
// donc elle survit a « Tout oublier », a la reconnexion et a l'appareil.
async function chargerPreferences() {
  var cb = document.getElementById('profilApprentissage');
  if (!cb) return;
  // Meme garde que chargerProfil : une reponse arrivee apres un changement
  // de compte (ou un passage en invite) ne doit pas regler la case du suivant.
  var uid = getAuthUserId();
  try {
    var r = await fetch('/preferences', { headers: authHeaders() });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var j = await r.json();
    if (uid !== getAuthUserId()) {
      chargerPreferences();
      return;
    }
    cb.checked = j && j.apprentissage !== false;
    // Une invite n'a pas de compte : la case est visible mais figee.
    var sansCompte = !!(j && j.modifiable === false);
    cb.disabled = sansCompte;
    var note = document.getElementById('profilApprentissageNote');
    if (note) note.classList.toggle('cache', !sansCompte);
    var err = document.getElementById('profilApprentissageErreur');
    if (err) err.classList.add('cache');
    var planEl = document.getElementById('profilPlan');
    if (planEl && j && j.modifiable) {
      var estPlus = j.plan === 'pro';
      var detailsPlan = [];
      if (j.capJour) detailsPlan.push(j.capJour + ' messages / jour');
      if (j.capTokensJour != null) {
        detailsPlan.push(
          Math.round(Number(j.tokensJour) || 0).toLocaleString('fr-FR') +
            ' / ' +
            Number(j.capTokensJour).toLocaleString('fr-FR') +
            ' tokens aujourd hui'
        );
      }
      if (j.planExpire) detailsPlan.push('jusqu au ' + String(j.planExpire).slice(0, 10));
      detailsPlan.push(j.emailVerifie ? 'email verifie' : 'email non verifie');
      planEl.textContent = '';
      if (estPlus) {
        var badgePlus = document.createElement('span');
        badgePlus.className = 'profil-badge-plus';
        badgePlus.textContent = 'BLAMUNE Plus';
        planEl.appendChild(badgePlus);
        planEl.appendChild(document.createTextNode(' · '));
      } else {
        planEl.appendChild(document.createTextNode('Plan Gratuit · '));
      }
      planEl.appendChild(document.createTextNode(detailsPlan.join(' · ')));
      planEl.classList.remove('cache');
    }
    // Offre BLAMUNE Plus : liens Payment Link Stripe connus via /config-public.
    // client_reference_id porte l'uid et la duree pour le webhook.
    var plusEl = document.getElementById('profilPlus');
    if (plusEl && j && j.modifiable) {
      var cp = null;
      try {
        var rp = await fetch('/config-public');
        if (rp.ok) cp = await rp.json();
      } catch (e) {}
      var urlPlus = function (base, suffixe) {
        if (!base) return '';
        return (
          base +
          (base.indexOf('?') >= 0 ? '&' : '?') +
          'client_reference_id=' +
          encodeURIComponent(uid + suffixe)
        );
      };
      var urlM = cp ? urlPlus(cp.plusMensuelUrl, '-mo') : '';
      var urlA = cp ? urlPlus(cp.plusAnnuelUrl, '-an') : '';
      var lm = document.getElementById('lienPlusMensuel');
      var la = document.getElementById('lienPlusAnnuel');
      var sep = document.getElementById('sepPlusAnnuel');
      if (j.plan !== 'pro' && (urlM || urlA)) {
        if (lm) {
          if (urlM) {
            lm.href = urlM;
            lm.classList.remove('cache');
          } else lm.classList.add('cache');
        }
        if (la) {
          if (urlA) {
            la.href = urlA;
            la.classList.remove('cache');
          } else la.classList.add('cache');
        }
        if (sep) sep.classList.toggle('cache', !(urlM && urlA));
        plusEl.classList.remove('cache');
      } else {
        plusEl.classList.add('cache');
      }
    }
  } catch (e) {
    // Panne reseau ou quota : on ne sait pas si le compte existe, donc on ne
    // reprend PAS le message « il faut un compte » (il serait faux pour un
    // compte connecte) — un repli neutre, case figee le temps de reessayer.
    cb.disabled = true;
    var note2 = document.getElementById('profilApprentissageNote');
    if (note2) note2.classList.add('cache');
    var err2 = document.getElementById('profilApprentissageErreur');
    if (err2) err2.classList.remove('cache');
  }
}

async function changerApprentissage(cb) {
  if (!cb) return;
  var voulu = cb.checked;
  cb.disabled = true;
  try {
    var r = await fetch('/preferences', {
      method: 'POST',
      headers: Object.assign(
        { 'Content-Type': 'application/x-www-form-urlencoded' },
        authHeaders()
      ),
      body: 'apprentissage=' + (voulu ? '1' : '0')
    });
    var j = null;
    try {
      j = await r.json();
    } catch (e) {}
    if (!r.ok || (j && j.ok === false)) throw new Error('HTTP ' + r.status);
    afficherToastDeco(
      voulu ? T_('Apprentissage automatique active.') : T_('Apprentissage automatique coupe.'),
      'ok'
    );
  } catch (e) {
    // Le serveur n'a pas suivi : la case doit dire la verite.
    cb.checked = !voulu;
    afficherToastDeco(T_('Reglage impossible pour le moment.'));
  } finally {
    cb.disabled = false;
  }
}

(function initBoutonProfil() {
  var b = document.getElementById('btnProfil');
  if (!b) return;
  b.addEventListener('click', ouvrirProfil);
  var f = document.getElementById('btnFermerProfil');
  if (f) f.addEventListener('click', fermerProfil);
  var s = document.getElementById('btnProfilSauver');
  if (s) s.addEventListener('click', sauverProfil);
  var o = document.getElementById('btnProfilOublier');
  if (o) o.addEventListener('click', oublierProfil);
  var cb = document.getElementById('profilApprentissage');
  if (cb) {
    cb.addEventListener('change', function () {
      changerApprentissage(cb);
    });
  }
})();

// ---------------- NOTIFICATIONS PUSH (sprint E) ----------------
// Un seul bouton, une seule decision : /push/config dit si le serveur est
// capable d'envoyer (VAPID configure). Bouton cache sinon. L'abonnement
// n'est pas regenere a chaque visite : on le relit, on l'envoie une fois,
// puis le bouton passe a l'etat label repose.
function clesDeApplicationServerKey(b64url) {
  var pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  var brut = window.atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  var octets = new Uint8Array(brut.length);
  for (var i = 0; i < brut.length; i++) octets[i] = brut.charCodeAt(i);
  return octets;
}

async function initialiserNotifications() {
  var btn = document.getElementById('btnNotifications');
  if (!btn) return;
  // Le Web Push du navigateur n'existe pas dans une WebView. Les
  // notifications natives (APNs/FCM) viendront dans un second temps avec
  // leur propre bouton.
  if (estApplicationNative()) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  try {
    var rc = await fetch('/push/config');
    if (!rc.ok) return;
    var cfg = await rc.json();
    if (!cfg || cfg.ok === false || !cfg.actif || !cfg.cle) return;
    // Le bouton est masque par defaut dans index.html (feature eteinte) :
    // la config OK est le seul endroit qui le demasque. On retire la classe
    // .cache (display:none !important) : un style inline ne la battrait pas.
    btn.classList.remove('cache');
    var reg = (await navigator.serviceWorker.getRegistration()) || null;
    var sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      btn.setAttribute('data-i18n', 'Notifications OK');
      btn.textContent = T_('Notifications OK');
      btn.disabled = true;
      return;
    }
    btn.setAttribute('data-i18n', 'Activer les notifications');
    btn.textContent = T_('Activer les notifications');
    btn.addEventListener('click', async function () {
      try {
        var permission =
          window.Notification && window.Notification.requestPermission
            ? await window.Notification.requestPermission()
            : 'granted';
        if (permission !== 'granted') {
          ajouterInfo(
            T_(
              'Notifications refusees — active-les dans les reglages du site si tu changes d avis.'
            )
          );
          return;
        }
        var pret = await navigator.serviceWorker.ready;
        var ab = await pret.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: clesDeApplicationServerKey(cfg.cle)
        });
        var envoi = await fetch('/push/abonnement', {
          method: 'POST',
          headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders()),
          body: JSON.stringify({ abonnement: ab.toJSON ? ab.toJSON() : ab })
        });
        var reponse = await envoi.json();
        if (reponse.ok) {
          btn.setAttribute('data-i18n', 'Notifications OK');
          btn.textContent = T_('Notifications OK');
          btn.disabled = true;
          ajouterInfo(
            T_('Notifications activees : BLAMUNE pourra t ecrire meme quand le site est ferme.')
          );
        } else {
          ajouterInfo('L abonnement a ete refuse : ' + (reponse.message || 'raison inconnue'));
        }
      } catch (e) {
        ajouterInfo(T_("Les notifications n'ont pas pu s activer sur cet appareil."));
      }
    });
  } catch (e) {}
}

// ---------------- ACTIONS ----------------

function desactiver(on) {
  var envoyerBtn = document.getElementById('envoyer');
  var mode1Btn = document.getElementById('mode1');
  var mode2Btn = document.getElementById('mode2');
  if (envoyerBtn) envoyerBtn.disabled = on;
  if (mode1Btn) mode1Btn.disabled = on;
  if (mode2Btn) mode2Btn.disabled = on;
}

// Rebuild du fil de conversation pour l'IA de secours directe : les bulles deja
// affichees dans le DOM font office d'historique (le serveur est justement
// injoignable, /historique ne repondra pas). Les messages systeme/info
// (.msg.systeme / .msg.info) et la bulle d'attente sont ignores.
function historiquePourIA() {
  var noeuds = document.querySelectorAll('#chat .msg.moi, #chat .msg.bot');
  var out = [];
  var bulles = [];
  for (var i = 0; i < noeuds.length; i++) {
    var b = noeuds[i].querySelector('.bulle');
    var t = b ? b.textContent.trim() : '';
    if (!t) continue;
    bulles.push({
      role: noeuds[i].classList.contains('moi') ? 'user' : 'assistant',
      content: t
    });
  }
  // 10 derniers echanges, en garantissant que le tour commence par un user
  // (le modele exige un historique coherent).
  var fin = bulles.slice(-10);
  while (fin.length && fin[0].role !== 'user') fin.shift();
  for (var k = 0; k < fin.length; k++) out.push({ role: fin[k].role, content: fin[k].content });
  return out;
}

// Palier EN LIGNE depuis la page : serveur BLAMUNE injoignable, mais
// internet encore la → une IA libre sans cle est appelee directement par le
// navigateur (gpt-oss via text.pollinations.ai, quota 1 / 30 s par IP).
async function tenterIAEnLigne(surDelta) {
  if (!window.IA_Secours || typeof IA_Secours.repondreEnLigne !== 'function')
    return { fait: false };
  if (navigator.onLine === false) return { fait: false };
  if (imageChoisie) return { fait: false };
  var hist = historiquePourIA();
  if (hist.length === 0) return { fait: false };
  if (
    !window.confirm(
      T_(
        'Serveur BLAMUNE injoignable. Envoyer ton message a un service tiers (text.pollinations.ai) sans cle ? Il peut etre indisponible ou conserver tes donnees.'
      )
    )
  )
    return { fait: false };
  majStatut('pense', 'IA en ligne (repli direct)...');
  try {
    await IA_Secours.repondreEnLigne(hist, surDelta);
    majStatut('horsligne', 'Serveur injoignable - IA directe');
    return { fait: true };
  } catch (e) {
    majStatut('horsligne', 'Serveur injoignable');
    return { fait: false, erreur: e };
  }
}

// Lecture d'une reponse en flux (SSE) : le texte du bot s'ecrit au fur et a
// mesure de la generation au lieu d'attendre la fin. Chaque evenement porte
// le texte entier (absolu), donc un repli/relance ne cree jamais de doublon.
function lireFlux(reponse, surDelta, surFin) {
  var lecteur = reponse.body.getReader();
  var decodeur = new TextDecoder();
  var tampon = '';

  function traiterBloc(bloc) {
    var lignes = bloc.split('\n');
    for (var i = 0; i < lignes.length; i++) {
      var ligne = lignes[i];
      if (ligne.substring(0, 5) !== 'data:') continue;
      var brut = ligne.substring(5).trim();
      if (!brut) continue;
      var d;
      try {
        d = JSON.parse(brut);
      } catch (e) {
        continue;
      }
      if (d.fin) {
        surFin(d);
      } else if (typeof d.t === 'string') {
        surDelta(d.t);
      }
    }
  }

  return lecteur.read().then(function suite(res) {
    if (res.done) {
      // Dernier bloc non suivi d'une ligne vide : on le traite quand meme.
      tampon += decodeur.decode();
      if (tampon.trim()) traiterBloc(tampon);
      return;
    }
    tampon += decodeur.decode(res.value, { stream: true });
    var blocs = tampon.split('\n\n');
    tampon = blocs.pop();
    for (var i = 0; i < blocs.length; i++) traiterBloc(blocs[i]);
    return lecteur.read().then(suite);
  });
}

// ---------------- PHOTOS ----------------
// Une photo par data URL, redimensionnee avant envoi (1280 px, jpeg 0.82) :
// ~200-400 ko au lieu de plusieurs Mo. L'historique ne garde qu'un marqueur
// (pas de base64 dans le cloud).
var imageChoisie = null;

function retirerPhotoChoisie() {
  imageChoisie = null;
  var ap = document.getElementById('apercuPhoto');
  var f = document.getElementById('fichierImage');
  // .cache est en display:none !important : on repasse par la classe pour
  // que l'apercu se masque vraiment (un style inline ne suffit pas).
  if (ap) ap.classList.add('cache');
  if (f) f.value = '';
}

function choisirImage(fichier) {
  if (!fichier) return;
  if (!/^image\//.test(fichier.type)) {
    ajouterInfo("Ce fichier n'est pas une image.");
    return;
  }
  var lecteur = new FileReader();
  lecteur.onload = function (ev) {
    var img = new Image();
    img.onload = function () {
      var max = 1280;
      var l = img.width,
        h = img.height;
      if (l > max || h > max) {
        if (l >= h) {
          h = Math.round((h * max) / l);
          l = max;
        } else {
          l = Math.round((l * max) / h);
          h = max;
        }
      }
      var c = document.createElement('canvas');
      c.width = l;
      c.height = h;
      var ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, l, h);
      var dataUrl;
      try {
        dataUrl = c.toDataURL('image/jpeg', 0.82);
      } catch (e) {
        dataUrl = ev.target.result;
      }
      if (dataUrl.length > 9000000) {
        ajouterInfo('Photo trop lourde (7 Mo max).');
        return;
      }
      imageChoisie = dataUrl;
      var ap = document.getElementById('apercuPhoto');
      var apImg = document.getElementById('apercuPhotoImg');
      var apNom = document.getElementById('apercuPhotoNom');
      if (apImg) apImg.src = dataUrl;
      if (apNom) apNom.textContent = fichier.name || 'photo.jpg';
      // L'apercu est cache par la classe .cache (display:none !important) :
      // il faut la retirer, sinon l'aperçu restait invisible.
      if (ap) ap.classList.remove('cache');
      var z = document.getElementById('zone');
      if (z) z.focus();
    };
    img.onerror = function () {
      ajouterInfo('Image illisible.');
    };
    img.src = ev.target.result;
  };
  lecteur.readAsDataURL(fichier);
}

// La photo dans la bulle envoyee (l'historique, lui, ne remet qu'un marqueur).
function ajouterPhotoBubble(node, src) {
  if (!node || !src) return;
  var corps = node.querySelector('.corps');
  if (!corps) return;
  var img = document.createElement('img');
  img.className = 'photo-envoyee';
  img.loading = 'lazy';
  img.src = src;
  img.alt = 'Photo envoyee';
  var bulle = corps.querySelector('.bulle');
  if (bulle && bulle.nextSibling) corps.insertBefore(img, bulle.nextSibling);
  else corps.appendChild(img);
}

// ---------------- COMMANDES PERSO ----------------
// /aide, /stats, /oublie : traitees cote client, jamais envoyees au modele.
async function traiterCommande(m) {
  var z = document.getElementById('zone');
  var mot = m.split(/\s+/)[0].toLowerCase();
  if (mot === '/aide' || mot === '/help') {
    if (z) z.value = '';
    ajouterSysteme(
      'Commandes : /cherche (BLAMUNE cherche sur le web et te repond avec ses sources), /stats (ta vie avec BLAMUNE), /oublie (effacer la conversation, profil conserve), /aide (cette liste). Le bouton photo envoie une image.'
    );
    return;
  }
  if (mot === '/stats') {
    if (z) z.value = '';
    try {
      var r = await fetch('/stats-perso', { headers: authHeaders() });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var j = await r.json();
      if (!j.ok) throw new Error('refus');
      var lignes =
        'Messages echanges : ' + j.messages + ' (conversation n\u00b0' + j.sessions + ')';
      if (j.jours <= 0) lignes += "\nVous vous connaissez depuis aujourd'hui.";
      else
        lignes +=
          '\nVous vous connaissez depuis ' + j.jours + ' jour' + (j.jours > 1 ? 's' : '') + '.';
      if (j.dernierContact) {
        var ecart = Math.floor((Date.now() - j.dernierContact) / 86400000);
        lignes +=
          ecart <= 0
            ? "\nDernier contact : aujourd'hui."
            : '\nDernier contact : il y a ' + ecart + ' jour' + (ecart > 1 ? 's' : '') + '.';
      }
      if (j.anniversaire) {
        lignes +=
          '\nAnniversaire : ' +
          j.anniversaire +
          (j.joursAnniversaire === 0
            ? " (aujourd'hui !)"
            : j.joursAnniversaire > 0
              ? ' (dans ' +
                j.joursAnniversaire +
                ' jour' +
                (j.joursAnniversaire > 1 ? 's' : '') +
                ')'
              : '');
      }
      // Etat interieur (sprint E) : la memoire emotionnelle, en clair.
      var b = j.blamune || {};
      if (b.humeur) {
        lignes += '\nHumeur de BLAMUNE : ' + (LIBELLES_HUMEUR[b.humeur] || b.humeur) + '.';
      }
      if (b.humeurUser) {
        lignes +=
          "\nCe qu'elle a note chez toi : tu sembles " +
          (LIBELLES_HUMEUR_USER[b.humeurUser] || b.humeurUser) +
          '.';
      }
      if (b.promesses && b.promesses.length) {
        lignes += '\nPromesses en cours : ' + b.promesses.join(' ; ');
      }
      ajouterSysteme(lignes);
      majEtatIA(j);
    } catch (e) {
      ajouterInfo('Stats indisponibles pour le moment.');
    }
    return;
  }
  if (mot === '/oublie') {
    if (z) z.value = '';
    var ok = window.confirm(
      'Effacer toute la conversation ? Ton profil (nom, souvenirs) est conserve.'
    );
    if (!ok) return;
    try {
      var r2 = await fetch('/historique', { method: 'DELETE', headers: authHeaders() });
      if (!r2.ok) throw new Error('HTTP ' + r2.status);
      viderChat();
      afficherAccueil();
      afficherToastDeco('Conversation effac\u00e9e.', 'ok');
    } catch (e2) {
      ajouterInfo('Effacement impossible pour le moment.');
    }
    return;
  }
  if (z) z.value = '';
  ajouterInfo('Commande inconnue : tape /aide pour la liste.');
}

// ---------------- MESSAGES PROACTIFS ----------------
// BLAMUNE ecrit le premier : on sonde /proactif en arriere-plan, la bulle
// arrive comme une vraie reponse (et l'historique serveur la contient deja,
// donc aucun doublon au rechargement).
var minuterieProactif = null;
var proactifEnCours = false;

function demarrerProactif() {
  if (minuterieProactif) return;
  minuterieProactif = setInterval(verifierProactif, 90000);
  setTimeout(verifierProactif, 20000);
}

function arreterProactif() {
  if (minuterieProactif) {
    clearInterval(minuterieProactif);
    minuterieProactif = null;
  }
}

async function verifierProactif() {
  if (proactifEnCours || actionEnCours || !estAuth() || !getAuthUserId()) return;
  proactifEnCours = true;
  try {
    var ctrl = new AbortController();
    var t = setTimeout(function () {
      ctrl.abort();
    }, 10000);
    var r = await fetch('/proactif', { headers: authHeaders(), signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return;
    var j = await r.json();
    if (j && j.ok && j.message && j.message.texte) {
      ajouterMessage('bot', j.message.texte, undefined, j.message.t);
      afficherToastDeco('BLAMUNE t\u2019a ecrit !', 'ok');
      defilerSiEnBas();
    }
  } catch (e) {}
  proactifEnCours = false;
}

async function envoyer() {
  if (!getAuthUserId()) return;
  // Une recherche ouverte va etre ecrasee par les bulles qui arrivent :
  // on restaure le fil avant d'envoyer (sans recharger, le flux s'en charge).
  if (rechercheActive()) fermerRecherche(true);
  var z = document.getElementById('zone');
  if (!z) return;
  var m = z.value.trim();
  // Le texte TEL QU'IL ETAIT au moment de l'envoi : si l'utilisateur tape
  // pendant la generation, la fin de la reponse ne doit pas lui ecraser
  // le clavier (l'ancienne version vidait le champ inconditionnellement).
  var texteEnvoye = z.value;
  if (m.charAt(0) === '/') {
    if (/^\/cherche\b/i.test(m)) {
      var csuj = m.replace(/^\/cherche\b/i, '').trim();
      if (!csuj) {
        if (z) z.value = '';
        ajouterInfo(
          'Usage : /cherche ce-que-tu-cherches. BLAMUNE fait la recherche sur le web puis te repond avec ses sources.'
        );
        return;
      }
      // La commande part TELLE QUE : c'est le serveur qui recherche
      // (DuckDuckGo sans cle) avant de repondre ; la suite du flux est
      // le chemin normal de /send (bulle, flux SSE, historique...).
    } else {
      traiterCommande(m);
      return;
    }
  }
  if ((!m && !imageChoisie) || actionEnCours) return;
  actionEnCours = true;
  desactiver(true);
  majStatut('pense');
  _dernierEnvoiMs = Date.now();
  dernierMessageMoi = m || '';
  var msgNode = ajouterMessage('moi', m || '');
  if (imageChoisie) ajouterPhotoBubble(msgNode, imageChoisie);
  attente(true);

  // Bulle du bot : creee des le premier fragment recu.
  var bulleBot = null;
  var termine = false; // une fois la reponse finalisee, plus aucun fragment

  // Vide le champ seulement si l'utilisateur n'y a rien retape depuis
  // l'envoi ; sinon son brouillon en cours est conserve.
  function viderSiIntact() {
    if (z.value === texteEnvoye) z.value = '';
  }

  function direct(texte) {
    if (termine || !texte) return;
    if (!bulleBot) {
      attente(false);
      bulleBot = ajouterMessage('bot', texte);
      defilerSiEnBas();
    } else {
      var b = bulleBot.querySelector('.bulle');
      if (b && b.textContent !== texte) {
        b.textContent = texte;
        defilerSiEnBas();
      }
    }
  }

  function finaliser(j) {
    if (termine) return;
    termine = true;
    attente(false);
    viderSiIntact();
    majStatut(j.etat);
    var reps = j.reponses || [];
    if (reps.length > 0) {
      if (bulleBot) {
        var b = bulleBot.querySelector('.bulle');
        if (b) b.textContent = reps[0]; // version nettoyee par le serveur
        for (var i = 1; i < reps.length; i++) ajouterMessage('bot', reps[i], j.confiance);
        bulleBot = null;
      } else {
        reps.forEach(function (rep) {
          ajouterMessage('bot', rep, j.confiance);
        });
      }
      if (j.etat === 'arrete' || j.etat === 'erreur') signalerArret();
      lireVoix(reps[0]);
    } else if (bulleBot) {
      // CORRIGE : le serveur a envoye fin sans reponse, mais du texte est
      // deja affiche a l'ecran. L'ancien code EFFACAIT la bulle : la
      // reponse visible disparaissait sous les yeux de l'utilisateur. Le
      // texte diffuse EST la reponse : on le garde tel quel.
      bulleBot = null;
    }
  }

  // Le chrono couvre TOUTE la requete, corps de flux compris : avant, il
  // s'arretait des les en-tetes et un flux qui s'arrete gelait l'application
  // (bouton d'envoi bloque, plus aucun rafraichissement).
  var abortCtrl = new AbortController();
  var abortTimer = setTimeout(function () {
    abortCtrl.abort();
  }, 120000);

  try {
    var profil = chargerProfilLocal();
    var modeServ = dernierModeCharge || profil.mode || '2';
    var body =
      'msg=' + encodeURIComponent(m) + '&mode=' + encodeURIComponent(modeServ) + '&stream=1';
    if (imageChoisie) body += '&image=' + encodeURIComponent(imageChoisie);
    var headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    var ah = authHeaders();
    for (var k in ah) headers[k] = ah[k];
    var r = await fetch('/send', {
      method: 'POST',
      headers: headers,
      body: body,
      signal: abortCtrl.signal
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    viderSiIntact();
    retirerPhotoChoisie();
    var ct = r.headers.get('content-type') || '';
    if (ct.indexOf('text/event-stream') >= 0 && r.body && r.body.getReader) {
      var recuFin = false;
      await lireFlux(r, direct, function (d) {
        recuFin = true;
        finaliser(d);
      });
      if (!recuFin) {
        // CORRIGE : un flux coupe avant l'evenement fin (reseau, proxy,
        // timeout) effacait le parcours normal meme quand la reponse
        // COMPLETE etait deja affichee. Si du texte est arrive, il EST la
        // reponse : on le garde, retour a l'etat en ligne. Sinon (rien
        // recu du tout), seulement maintenant c'est un echec.
        var texteFlux = bulleBot
          ? ((bulleBot.querySelector('.bulle') || {}).textContent || '').trim()
          : '';
        if (texteFlux) {
          termine = true;
          attente(false);
          viderSiIntact();
          majStatut('pret');
          lireVoix(texteFlux);
          bulleBot = null;
        } else {
          throw new Error('Flux interrompu');
        }
      }
    } else if (ct.indexOf('text/event-stream') >= 0) {
      // Flux annonce mais non lisible : on ne peut pas faire mieux que d'echouer.
      throw new Error('Flux non supporte par ce navigateur');
    } else {
      // Serveur ancien (pas de flux) : on garde l'ancien chemin JSON.
      finaliser(await r.json());
    }
  } catch (e) {
    attente(false);
    if (bulleBot) {
      // Une partie de la reponse est deja arrivee : on la garde.
      viderSiIntact();
      majStatut('horsligne', 'Connexion interrompue');
    } else {
      // Serveur injoignable : le seul palier restant est une IA libre
      // appelee DIRECTEMENT par la page (si l'internet vit) ; sinon,
      // message d'echec honnete, sans invention.
      var local = await tenterIAEnLigne(direct);
      if (local.fait) {
        var texteLocal = bulleBot ? (bulleBot.querySelector('.bulle') || {}).textContent || '' : '';
        bulleBot = null;
        ajouterInfo(
          'Reponse generee DIRECTEMENT par ton navigateur (IA libre en ligne, sans serveur BLAMUNE).'
        );
        lireVoix(texteLocal);
      } else {
        // Le repli direct a pu commencer une bulle avant d'echouer : on la
        // retire avec le message utilisateur pour ne pas laisser d'orpheline.
        if (bulleBot) {
          bulleBot.remove();
          bulleBot = null;
        }
        if (msgNode) msgNode.remove();
        // Message remis dans le champ pour pouvoir le renvoyer — sauf si
        // l'utilisateur a deja commence autre chose pendant l'attente.
        if (z.value === texteEnvoye) z.value = m;
        majStatut('horsligne', 'Serveur injoignable');
        ajouterInfo('Envoi echoue : le serveur ne repond pas (timeout 120s). Reessaie.');
        if (local.erreur && /30 s/i.test(local.erreur.message || '')) {
          ajouterInfo(local.erreur.message + '.');
        }
      }
    }
  } finally {
    clearTimeout(abortTimer);
    actionEnCours = false;
    if (_chargerInterval) {
      clearTimeout(_chargerInterval);
      _chargerInterval = null;
    }
    desactiver(false);
    z.focus();
    setTimeout(function () {
      charger();
      // L'apprentissage vient de tourner : l'etat affiche peut avoir change
      // (humeur, promesse). On rafraichit apres le rechargement du fil.
      setTimeout(actualiserEtatIA, 600);
    }, 500);
  }
}

async function changerMode(m) {
  if (m !== 1 && m !== 2 && m !== 3) return;
  if (modeEnCours) return;
  modeEnCours = true;
  if (actionEnCours) {
    modeEnCours = false;
    return;
  }
  actionEnCours = true;
  desactiver(true);
  arretSignale = false;
  majStatut('demarrage', 'Changement de mode...');
  attente(true);

  // Animation de bascule (delai visuel garanti + rotation de l'avatar)
  var appContenu = document.getElementById('appContenu');
  if (appContenu) {
    appContenu.classList.remove('mode-bascule');
    forcerReflow(appContenu);
    appContenu.classList.add('mode-bascule');
  }
  try {
    var abortCtrl = new AbortController();
    var abortTimer = setTimeout(function () {
      abortCtrl.abort();
    }, 120000);
    var req = fetch('/mode', {
      method: 'POST',
      headers: Object.assign({}, authHeaders(), {
        'Content-Type': 'application/x-www-form-urlencoded'
      }),
      body: 'm=' + m,
      signal: abortCtrl.signal
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
    var j = (await Promise.all([req, delai(1100)]))[0];
    clearTimeout(abortTimer);
    majMode(String(j.mode || '2'), true);
    majStatut(j.etat);
    // Le serveur local dit pourquoi un mode n'a pas pu s'activer (EGO sans
    // Ollama) : le montrer tel quel plutot qu'un "Mode actif" mensonger.
    if (j.message) {
      afficherToastDeco(String(j.message));
    } else {
      afficherToastDeco('Mode ' + (String(j.mode) === '1' ? 'EGO' : 'BLAMUNE') + ' actif !', 'ok');
    }
  } catch (e) {
    majStatut('horsligne', 'Serveur injoignable');
  }
  attente(false);
  actionEnCours = false;
  if (_chargerInterval) {
    clearTimeout(_chargerInterval);
    _chargerInterval = null;
  }
  if (appContenu) {
    setTimeout(function () {
      appContenu.classList.remove('mode-bascule');
    }, 700);
  }
  modeEnCours = false;
  try {
    await charger();
  } catch (_) {}
  desactiver(false);
  var z = document.getElementById('zone');
  if (z) z.focus();
}

// ---------------- MODE VOCAL ----------------
// Un seul bouton dans la barre : il ecoute (dictee vocale), il lit les
// reponses (synthese vocale), et en mode actif la conversation tourne toute
// seule : BLAMUNE parle, puis il ecoute la reponse, puis il recommence.
// La langue du micro suit celle du navigateur (anglais, francais...).
var voixOn = false;
var reco = null;
var recoEnCours = false;
var langueVoix = navigator.language || 'fr-FR';

function eteindreVoix() {
  voixOn = false;
  var b = document.getElementById('btnVoix');
  if (b) {
    b.classList.remove('actif');
    b.setAttribute('aria-pressed', 'false');
  }
  try {
    if (reco) reco.stop();
  } catch (e) {}
  recoEnCours = false;
  try {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  } catch (e) {}
}

function ecouterVoix() {
  if (!voixOn || recoEnCours || actionEnCours) return;
  if (!reco) {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    reco = new SR();
    reco.lang = langueVoix;
    reco.interimResults = true;
    reco.continuous = false;
    reco.maxAlternatives = 1;
    var entendu = ''; // ce qui a deja ete tranche par le navigateur
    reco.onresult = function (ev) {
      var interim = '';
      for (var i = ev.resultIndex; i < ev.results.length; i++) {
        var res = ev.results[i];
        if (res.isFinal) entendu += res[0].transcript;
        else interim += res[0].transcript;
      }
      var z = document.getElementById('zone');
      if (z) z.value = (entendu + ' ' + interim).trim();
    };
    reco.onerror = function (ev) {
      recoEnCours = false;
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        eteindreVoix();
        afficherToastDeco('Micro refuse : mode vocal eteint.');
      }
    };
    reco.onend = function () {
      recoEnCours = false;
      if (!voixOn) return;
      var z = document.getElementById('zone');
      var texte = z ? z.value.trim() : '';
      if (texte) {
        var attendreEnvoi = function () {
          if (!voixOn) return;
          if (!actionEnCours) {
            envoyer();
            return;
          }
          setTimeout(attendreEnvoi, 600);
        };
        attendreEnvoi();
        return;
      }
      // Silence : on garde l'oreille ouverte tant que le mode est actif.
      if (!actionEnCours) setTimeout(ecouterVoix, 600);
    };
  }
  try {
    recoEnCours = true;
    reco.start();
  } catch (e) {
    recoEnCours = false;
  }
}

function lireVoix(texte) {
  if (!voixOn || !('speechSynthesis' in window) || !texte) return;
  try {
    window.speechSynthesis.cancel();
    var u = new SpeechSynthesisUtterance(texte);
    u.lang = langueVoix;
    u.rate = 1;
    u.onend = function () {
      if (voixOn) setTimeout(ecouterVoix, 500);
    };
    u.onerror = function () {
      if (voixOn) setTimeout(ecouterVoix, 500);
    };
    window.speechSynthesis.speak(u);
  } catch (e) {}
}

(function initBoutonVoix() {
  var b = document.getElementById('btnVoix');
  if (!b) return;
  var sr = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!sr && !('speechSynthesis' in window)) {
    b.style.display = 'none';
    return;
  }
  b.addEventListener('click', function () {
    if (voixOn) {
      eteindreVoix();
      afficherToastDeco('Mode vocal eteint.');
      return;
    }
    if (!sr) {
      afficherToastDeco('Ce navigateur ne gere pas la dictee vocale.');
      return;
    }
    voixOn = true;
    b.classList.add('actif');
    b.setAttribute('aria-pressed', 'true');
    afficherToastDeco('Mode vocal : je t\u2019ecoute.', 'ok');
    ecouterVoix();
  });
})();

// ---------------- APPARENCE : avatar, palette, taille du texte ----------------
// Trois choix par APPAREIL (localStorage), comme le theme : rien a
// demander au serveur, et l'application se fait avant la premiere
// peinture. L'avatar est celui de BLAMUNE (cinq dessins deja livres dans
// site/) ; la palette ne touche qu'aux accents, le clair/sombre reste au
// bouton Theme ; la taille passe par la racine en rem (style.css n'a plus
// une seule taille de texte en px, sinon le reglage ne ferait rien).
var APPARENCE_CLES = {
  avatar: 'blamune_avatar',
  palette: 'blamune_palette',
  taille: 'blamune_taille'
};
// Les fichiers d'avatars de site/ ne contiennent que DEUX dessins
// distincts : logo-repos.svg (perle immobile) et logo-anime.svg (la perle
// parcourt le lien). logo-ecrit/perle/reflechit sont des copies de
// logo-repos, d'ou deux choix seulement — en proposer cinq identiques
// serait un faux choix. Ajouter un dessin = un fichier + une ligne ici.
var AVATARS_BOT = {
  repos: 'logo-repos.svg',
  anime: 'logo-anime.svg'
};
var PALETTES_BOT = ['ciel', 'ambre', 'rose', 'vert', 'violet'];
var TAILLES_TEXTE = ['normal', 'grand', 'tres-grand'];

function choixApparence(cle, defaut, valides) {
  var v = localStorage.getItem(cle) || '';
  return valides.indexOf(v) >= 0 ? v : defaut;
}

function avatarBotChoisi() {
  return choixApparence(APPARENCE_CLES.avatar, 'repos', Object.keys(AVATARS_BOT));
}

function cheminAvatarBot() {
  return AVATARS_BOT[avatarBotChoisi()];
}

// Toutes les images de BLAMUNE portent data-avatar-bot : celles de la page
// (connexion, en-tete) comme celles creees par ajouterMessage/attente. Un
// seul selecteur les tient a jour.
function appliquerAvatarBot() {
  var src = cheminAvatarBot();
  var imgs = document.querySelectorAll('[data-avatar-bot]');
  for (var i = 0; i < imgs.length; i++) imgs[i].src = src;
}

function appliquerPalette(nom) {
  document.documentElement.setAttribute('data-palette', nom);
}

function appliquerTailleTexte(nom) {
  document.documentElement.setAttribute('data-taille', nom);
}

function appliquerApparence() {
  appliquerAvatarBot();
  appliquerPalette(choixApparence(APPARENCE_CLES.palette, 'ciel', PALETTES_BOT));
  appliquerTailleTexte(choixApparence(APPARENCE_CLES.taille, 'normal', TAILLES_TEXTE));
}

// Etat visuel des boutons du panneau : aria-pressed dit ce qui est actif,
// et le CSS s'en sert pour l'anneau. Appele a l'ouverture, apres chaque
// choix, et au changement de langue (les libelles sont traduits ailleurs).
function rafraichirApparence() {
  var avatar = avatarBotChoisi();
  var palette = choixApparence(APPARENCE_CLES.palette, 'ciel', PALETTES_BOT);
  var taille = choixApparence(APPARENCE_CLES.taille, 'normal', TAILLES_TEXTE);
  var groupes = [
    ['#zoneApparence [data-avatar]', 'avatar', avatar],
    ['#zoneApparence [data-palette]', 'palette', palette],
    ['#zoneApparence [data-taille]', 'taille', taille]
  ];
  groupes.forEach(function (g) {
    var els = document.querySelectorAll(g[0]);
    for (var i = 0; i < els.length; i++) {
      var actif = els[i].getAttribute('data-' + g[1]) === g[2];
      els[i].setAttribute('aria-pressed', actif ? 'true' : 'false');
      els[i].classList.toggle('actif', actif);
    }
  });
}

function choisirAvatar(nom) {
  if (!AVATARS_BOT[nom]) return;
  localStorage.setItem(APPARENCE_CLES.avatar, nom);
  appliquerAvatarBot();
  rafraichirApparence();
}

function choisirPalette(nom) {
  if (PALETTES_BOT.indexOf(nom) < 0) return;
  localStorage.setItem(APPARENCE_CLES.palette, nom);
  appliquerPalette(nom);
  rafraichirApparence();
}

function choisirTailleTexte(nom) {
  if (TAILLES_TEXTE.indexOf(nom) < 0) return;
  localStorage.setItem(APPARENCE_CLES.taille, nom);
  appliquerTailleTexte(nom);
  rafraichirApparence();
}

function ouvrirApparence() {
  var z = document.getElementById('zoneApparence');
  if (!z) return;
  z.hidden = false;
  z.classList.add('ouvert');
  rafraichirApparence();
}

function fermerApparence() {
  var z = document.getElementById('zoneApparence');
  if (!z) return;
  z.classList.remove('ouvert');
  z.hidden = true;
  var b = document.getElementById('btnApparence');
  if (b) b.focus();
}

(function initApparence() {
  // Applique AVANT tout le reste : pas de flash de l'ancien avatar ni du
  // bleu par defaut quand un autre choix est enregistre.
  appliquerApparence();
  var b = document.getElementById('btnApparence');
  if (b) b.addEventListener('click', ouvrirApparence);
  var f = document.getElementById('btnFermerApparence');
  if (f) f.addEventListener('click', fermerApparence);
  var avatars = document.querySelectorAll('#zoneApparence [data-avatar]');
  for (var i = 0; i < avatars.length; i++) {
    (function (el) {
      el.addEventListener('click', function () {
        choisirAvatar(el.getAttribute('data-avatar'));
      });
    })(avatars[i]);
  }
  var palettes = document.querySelectorAll('#zoneApparence [data-palette]');
  for (var j = 0; j < palettes.length; j++) {
    (function (el) {
      el.addEventListener('click', function () {
        choisirPalette(el.getAttribute('data-palette'));
      });
    })(palettes[j]);
  }
  var tailles = document.querySelectorAll('#zoneApparence [data-taille]');
  for (var k = 0; k < tailles.length; k++) {
    (function (el) {
      el.addEventListener('click', function () {
        choisirTailleTexte(el.getAttribute('data-taille'));
      });
    })(tailles[k]);
  }
  rafraichirApparence();
  window.addEventListener('blamune:langue', rafraichirApparence);
})();

// ---------------- THEME : clair / sombre ----------------
// Le choix vive dans le navigateur (blamune_theme) : aucun aller-retour
// serveur, il s'applique des le premier rendu, ecran de connexion compris.
// Le <meta name="theme-color"> suit : c'est lui qui colore la barre du
// navigateur mobile (PWA).
//
// Tant que l'utilisateur n'a PAS clique sur le bouton, on suit la
// preference du systeme (prefers-color-scheme) : c'est ce qu'attend un
// visiteur qui a regle son OS en clair. Des qu'il choisit, son choix
// gagne et n'est plus jamais ecrase par le systeme.
var COULEUR_THEME = { clair: '#eef2f9', sombre: '#0b1020' };
var THEME_ANIM_MS = 420;
var themeAnimMinuterie = null;

function themePrefere() {
  var choisi = localStorage.getItem('blamune_theme');
  if (choisi === 'clair' || choisi === 'sombre') return choisi;
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'clair';
    }
  } catch (e) {}
  return 'sombre';
}

function mouvementReduit() {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) {
    return false;
  }
}

// L'onde circulaire : un seul element #themeOnde, cree a la demande et
// reutilise. Elle part du bouton clique et recouvre l'ecran de la couleur
// d'arrivee, ce qui masque l'instant ou les variables basculent.
function jouerOndeTheme(nom, origine) {
  if (mouvementReduit() || document.documentElement.classList.contains('console')) return;
  var onde = document.getElementById('themeOnde');
  if (!onde) {
    onde = document.createElement('div');
    onde.id = 'themeOnde';
    onde.setAttribute('aria-hidden', 'true');
    document.body.appendChild(onde);
  }
  var x = origine && origine.x;
  var y = origine && origine.y;
  if (typeof x !== 'number' || typeof y !== 'number') {
    x = window.innerWidth / 2;
    y = window.innerHeight / 2;
  }
  onde.style.left = x + 'px';
  onde.style.top = y + 'px';
  onde.style.setProperty('--couleur-arrivee', COULEUR_THEME[nom] || COULEUR_THEME.sombre);
  // Reflow force : rejouer l'animation sur deux clics rapproches.
  onde.classList.remove('onde-active');
  void onde.offsetWidth;
  onde.classList.add('onde-active');
  setTimeout(function () {
    onde.classList.remove('onde-active');
  }, 700);
}

// anime=false : premier rendu, changement de langue, restauration au
// login. Aucune transition ne doit jouer dans ces cas-la (sinon l'ecran
// de connexion "flashe" au chargement).
function appliquerTheme(nom, anime, origine) {
  var clair = nom === 'clair';
  var racine = document.documentElement;
  var avant = racine.getAttribute('data-theme');
  var change = anime && avant && avant !== (clair ? 'clair' : 'sombre');

  if (change) {
    // 1. On arme la transition AVANT de changer la variable, sinon le
    //    navigateur calcule deja la nouvelle couleur sans interpoler.
    racine.classList.add('theme-anim');
    jouerOndeTheme(clair ? 'clair' : 'sombre', origine);
    var b0 = document.getElementById('btnTheme');
    if (b0) {
      b0.classList.remove('theme-vire-clair', 'theme-vire-sombre');
      void b0.offsetWidth;
      b0.classList.add(clair ? 'theme-vire-clair' : 'theme-vire-sombre');
    }
    if (themeAnimMinuterie) clearTimeout(themeAnimMinuterie);
    themeAnimMinuterie = setTimeout(function () {
      racine.classList.remove('theme-anim');
      themeAnimMinuterie = null;
    }, THEME_ANIM_MS);
  }

  racine.setAttribute('data-theme', clair ? 'clair' : 'sombre');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', clair ? COULEUR_THEME.clair : COULEUR_THEME.sombre);
  var b = document.getElementById('btnTheme');
  if (b) {
    var T = window.I18N
      ? window.I18N.t
      : function (c) {
          return c;
        };
    // Le libelle annonce le mode d'arrivee, pas celui d'aujourd'hui.
    b.textContent = clair ? T('Sombre') : T('Clair');
    b.title = clair ? T('Passer en mode sombre') : T('Passer en mode clair');
  }
}

(function initBoutonTheme() {
  var b = document.getElementById('btnTheme');
  if (!b) return;
  appliquerTheme(themePrefere(), false);
  // Le libelle est pose en JS (pas de data-i18n) : on le rafraichit quand la
  // langue change, sinon il reste dans l'ancienne langue jusqu'au clic.
  window.addEventListener('blamune:langue', function () {
    appliquerTheme(themePrefere(), false);
  });
  b.addEventListener('click', function () {
    var suivant = themePrefere() === 'clair' ? 'sombre' : 'clair';
    localStorage.setItem('blamune_theme', suivant);
    sauverProfilLocal('theme', suivant);
    // L'onde part du centre du bouton : c'est de la que l'oeil regarde.
    // (Clic souris comme clavier : le bouton a toujours un rect.)
    var r = b.getBoundingClientRect();
    appliquerTheme(suivant, true, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
  });
  // Suivi du systeme : uniquement tant qu'aucun choix explicite n'existe.
  try {
    var mq = window.matchMedia('(prefers-color-scheme: light)');
    var surSysteme = function () {
      if (localStorage.getItem('blamune_theme')) return;
      appliquerTheme(themePrefere(), true);
    };
    if (mq.addEventListener) mq.addEventListener('change', surSysteme);
    else if (mq.addListener) mq.addListener(surSysteme);
  } catch (e) {}
})();

// ---------------- EXPORT DE L'HISTORIQUE ----------------
// Ce que tu as dit t'appartient. Un clic, et l'historique du mode courant
// (les 100 dernieres bulles que le serveur garde en affichage) part dans
// un fichier .txt lisible, telecharge LOCALEMENT : rien n'est renvoye
// nulle part, aucun compte, aucun service tiers.
function exporterHistorique() {
  fetch('/historique', { headers: authHeaders() })
    .then(function (r) {
      return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status));
    })
    .then(function (j) {
      var liste = (j && j.historique) || [];
      if (!liste.length) {
        afficherToastDeco('Rien a exporter : historique vide.');
        return;
      }
      var lignes = [
        'Historique BLAMUNE - exporte le ' + new Date().toLocaleString('fr-FR'),
        'Mode : ' +
          ((j.mode || '2') === '1' ? 'EGO' : 'BLAMUNE') +
          ' (les bulles affichees sont gardees cote serveur, 100 derniers echanges)',
        ''
      ];
      // Format fichier de l'historique : { qui: 'moi'|'bot', texte, t }
      // (t en secondes), identique pour les deux modes.
      for (var i = 0; i < liste.length; i++) {
        var m = liste[i] || {};
        var role = m.qui === 'moi' ? 'Toi' : (j.mode || '2') === '1' ? 'EGO' : 'BLAMUNE';
        var quand = m.t ? new Date(m.t * 1000).toLocaleString('fr-FR') : '';
        lignes.push('[' + quand + '] ' + role);
        lignes.push(String(m.texte || '').trim());
        lignes.push('');
      }
      var nomFichier = 'BLAMUNE-conversation-' + new Date().toISOString().substring(0, 10) + '.txt';
      var texte = lignes.join('\n');
      if (estApplicationNative()) {
        // Dans la WebView Capacitor, <a download> ne telecharge rien : on
        // passe par le partage natif quand il sait partager un fichier.
        var fichier = null;
        try {
          if (typeof window.File === 'function') {
            fichier = new window.File([texte], nomFichier, { type: 'text/plain' });
          }
        } catch (e) {}
        if (
          fichier &&
          navigator.share &&
          navigator.canShare &&
          navigator.canShare({ files: [fichier] })
        ) {
          navigator
            .share({ files: [fichier], title: nomFichier })
            .then(function () {
              afficherToastDeco('Historique partage : ' + liste.length + ' bulles.', 'ok');
            })
            .catch(function () {});
          return;
        }
        afficherToastDeco(
          "Export indisponible dans l'application : ouvre BLAMUNE dans un navigateur pour telecharger l'historique."
        );
        return;
      }
      var blob = new Blob([texte], { type: 'text/plain;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = nomFichier;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        try {
          URL.revokeObjectURL(a.href);
        } catch (e) {}
      }, 1000);
      afficherToastDeco('Historique exporte : ' + liste.length + ' bulles.', 'ok');
    })
    .catch(function () {
      afficherToastDeco('Export impossible pour le moment.');
    });
}

(function initBoutonExport() {
  var b = document.getElementById('btnExport');
  if (!b) return;
  b.addEventListener('click', exporterHistorique);
})();

// Journal public du bot : page vitrine (site/journal.html), chiffres
// seulement. Un onglet separe : on ne quitte pas la conversation.
(function initBoutonJournal() {
  var b = document.getElementById('btnJournal');
  if (!b) return;
  b.addEventListener('click', function () {
    // Dans l'application native, window.open ouvrirait une fenetre que la
    // WebView ne sait pas toujours afficher : on navigue dans la meme vue.
    if (estApplicationNative()) {
      window.location.href = '/journal.html';
      return;
    }
    window.open('/journal.html', '_blank', 'noopener');
  });
})();

// ---------------- APPLICATION INSTALLABLE (PWA) ----------------
// Le site est deja une PWA (manifest.json + sw.js + icones) : le
// navigateur sait l'installer, mais rien ne le dit au visiteur. Ce bloc
// rend l'installation visible et explicite :
//  - une entree « Installer BLAMUNE » existe AVANT la connexion, sur
//    l'ecran d'accueil, et une autre dans le menu apres connexion ;
//  - les deux passent par le MEME parcours (demanderInstallation) ;
//  - si Chrome/Edge/Android emettent beforeinstallprompt, ce parcours
//    ouvre la vraie boite d'installation ;
//  - sinon (iOS, Android sans evenement, navigateur integre) il affiche un
//    mode d'emploi adapte a l'appareil, avec « Ouvrir dans Chrome » sur
//    Android et le visuel Partager sur iPhone ;
//  - une fois installee (display-mode: standalone), les entrees
//    disparaissent ;
//  - fermer l'aide vaut refus : l'entree d'accueil se tait 7 jours, mais
//    celle du menu reste disponible.
var CLE_REFUS_INSTALL = 'blamune_install_refus';
var REFUS_INSTALL_JOURS = 7;
var installPromptDiffere = null;
var dernierFocusAide = null;

// Application native (Capacitor) : le site est embarque, il n'y a rien a
// installer et le service worker n'a pas de sens dans la WebView. Le drapeau
// est pose par site/natif.js, charge avant ce fichier.
function estApplicationNative() {
  return (
    window.BLAMUNE_NATIF === true ||
    !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())
  );
}

function installationDejaFaite() {
  if (estApplicationNative()) return true;
  return (
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true
  );
}

function estIOS() {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function estAndroid() {
  return /Android/i.test(navigator.userAgent || '');
}

// Navigateurs internes (Instagram, Facebook, WhatsApp, TikTok...) : ils
// affichent la page mais n'exposent NI l'installation PWA ni « Sur l'ecran
// d'accueil ». C'est la cause n°1 du « impossible de l'installer sur mon
// telephone » : la personne a ouvert le lien depuis une application.
function estNavigateurIntegre() {
  return /(Instagram|FBAN|FBAV|FB_IAB|Messenger|Line\/|WhatsApp|Twitter|TikTok|Snapchat|LinkedInApp|Pinterest)/i.test(
    navigator.userAgent || ''
  );
}

// Chrome Custom Tabs (lien ouvert depuis une application Android, sans
// WebView complete) : le user-agent est celui de Chrome, impossible a
// distinguer autrement que par le referrer « android-app:// ».
function estOngletIntegreAndroid() {
  return estAndroid() && /^android-app:\/\//.test(document.referrer || '');
}

// Refus d'installation memorise 7 jours : sans cela, la meme demande
// revient a chaque visite et devient du harcelement.
function refusInstallRecent() {
  try {
    var quand = parseInt(window.localStorage.getItem(CLE_REFUS_INSTALL), 10);
    if (!quand || isNaN(quand)) return false;
    return Date.now() - quand < REFUS_INSTALL_JOURS * 24 * 60 * 60 * 1000;
  } catch (e) {
    return false;
  }
}

function memoriserRefusInstall() {
  try {
    window.localStorage.setItem(CLE_REFUS_INSTALL, String(Date.now()));
  } catch (e) {
    // Navigation privee ou stockage refuse : on continue sans memoire.
  }
}

function oublierRefusInstall() {
  try {
    window.localStorage.removeItem(CLE_REFUS_INSTALL);
  } catch (e) {}
}

// Lien intent:// : depuis un onglet integre Android, ouvre la page dans
// Chrome (le seul navigateur Android qui expose le prompt d'installation).
function lienOuvrirChrome() {
  var schema = location.protocol === 'https:' ? 'https' : 'http';
  return (
    'intent://' +
    location.host +
    location.pathname +
    location.search +
    '#Intent;scheme=' +
    schema +
    ';package=com.android.chrome;end'
  );
}

// Mode d'emploi adapte a l'appareil, affiche quand aucune boite native
// n'est disponible. Sans lui, l'utilisateur n'a aucune piste.
function texteAideInstallation() {
  var ua = navigator.userAgent || '';
  if (estNavigateurIntegre() || estOngletIntegreAndroid()) {
    return T_(
      'Ouvre ce lien dans Chrome (Android) ou Safari (iPhone) : le navigateur integre a une application ne peut pas installer BLAMUNE.'
    );
  }
  if (estIOS()) {
    if (/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)) {
      return T_(
        "Sur iPhone, seul Safari installe l'application : ouvre cette page dans Safari, bouton Partager, puis Sur l'ecran d'accueil."
      );
    }
    return T_("Sur iPhone : bouton Partager, puis Sur l'ecran d'accueil.");
  }
  if (estAndroid()) {
    return T_(
      "Dans Chrome : menu ⋮ en haut a droite, puis Installer l'application (ou Ajouter a l'ecran d'accueil)."
    );
  }
  return T_("Dans la barre d'adresse : icone Installer, ou menu ⋮ puis Installer BLAMUNE.");
}

// Un seul etat pour les deux entrees : installee = tout disparait ;
// refus recent = seul le CTA d'accueil se tait (le menu reste).
function montrerBouton() {
  var installee = installationDejaFaite();
  var refus = refusInstallRecent();
  var menu = document.getElementById('btnInstaller');
  var accueil = document.getElementById('btnInstallerAccueil');
  if (menu) menu.classList.toggle('cache', installee);
  if (accueil) accueil.classList.toggle('cache', installee || refus);
}

// Piege de focus + fermeture par Echap, pendant que la boite est ouverte.
function surToucheAide(e) {
  if (e.key === 'Escape' || e.key === 'Esc') {
    e.preventDefault();
    fermerAideInstallation(true);
    return;
  }
  if (e.key !== 'Tab') return;
  var aide = document.getElementById('aideInstallation');
  if (!aide) return;
  var noeuds = aide.querySelectorAll('a[href], button:not([disabled])');
  var visibles = [];
  for (var i = 0; i < noeuds.length; i++) {
    if (!noeuds[i].classList.contains('cache')) visibles.push(noeuds[i]);
  }
  if (visibles.length < 2) return;
  var premier = visibles[0];
  var dernier = visibles[visibles.length - 1];
  if (e.shiftKey && document.activeElement === premier) {
    e.preventDefault();
    dernier.focus();
  } else if (!e.shiftKey && document.activeElement === dernier) {
    e.preventDefault();
    premier.focus();
  }
}

function ouvrirAideInstallation() {
  var aide = document.getElementById('aideInstallation');
  if (!aide) return;
  var texte = document.getElementById('aideInstallationTexte');
  if (texte) texte.textContent = texteAideInstallation();

  // Visuel « Partager -> Sur l'ecran d'accueil » : iPhone Safari seulement.
  var safariIOS = estIOS() && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(navigator.userAgent || '');
  var ios = document.getElementById('aideIOS');
  if (ios) ios.classList.toggle('cache', !safariIOS);

  // « Ouvrir dans Chrome » : Android uniquement (iOS n'a pas d'intent).
  var chrome = document.getElementById('btnOuvrirChrome');
  if (chrome) {
    if (estAndroid()) {
      chrome.href = lienOuvrirChrome();
      chrome.classList.remove('cache');
    } else {
      chrome.classList.add('cache');
    }
  }

  dernierFocusAide = document.activeElement;
  aide.classList.remove('cache');
  var fermerX = document.getElementById('btnFermerAideInstallationX');
  if (fermerX) fermerX.focus();
  document.addEventListener('keydown', surToucheAide);
}

function fermerAideInstallation(memoriser) {
  var aide = document.getElementById('aideInstallation');
  if (!aide || aide.classList.contains('cache')) return;
  aide.classList.add('cache');
  document.removeEventListener('keydown', surToucheAide);
  if (memoriser) {
    memoriserRefusInstall();
    montrerBouton();
  }
  var focus = dernierFocusAide;
  dernierFocusAide = null;
  if (focus && typeof focus.focus === 'function' && !focus.classList.contains('cache')) {
    try {
      focus.focus();
    } catch (e) {}
  }
}

// Parcours unique : prompt natif si disponible, sinon mode d'emploi.
async function demanderInstallation() {
  var prompt = installPromptDiffere;
  if (prompt) {
    // Un prompt ne se rejoue pas : on le consomme avant l'attente.
    installPromptDiffere = null;
    try {
      prompt.prompt();
      var choix = await prompt.userChoice;
      if (choix && choix.outcome === 'accepted') {
        oublierRefusInstall();
        montrerBouton();
      }
      return;
    } catch (e) {
      // Prompt casse (deja consomme, navigateur capricieux) : on retombe
      // sur le mode d'emploi plutot que de laisser un clic sans effet.
    }
  }
  ouvrirAideInstallation();
}

(function initInstallation() {
  // Le bouton est visible MEME sans beforeinstallprompt : sur telephone cet
  // evenement n'arrive pas toujours (premiere visite, navigateur integre,
  // Firefox). Le masquer laissait l'utilisateur sans aucun moyen de
  // decouvrir l'installation — d'ou le « on ne peut pas le telecharger ».
  montrerBouton();

  window.addEventListener('beforeinstallprompt', function (e) {
    // Sans preventDefault, Chrome affiche sa propre banniere et le bouton
    // perd la main sur le declenchement.
    e.preventDefault();
    installPromptDiffere = e;
    montrerBouton();
  });

  window.addEventListener('appinstalled', function () {
    installPromptDiffere = null;
    oublierRefusInstall();
    montrerBouton();
    afficherToastDeco(T_('Application installee.'), 'ok');
  });

  var boutons = [
    document.getElementById('btnInstallerAccueil'),
    document.getElementById('btnInstaller')
  ];
  for (var i = 0; i < boutons.length; i++) {
    if (boutons[i]) boutons[i].addEventListener('click', demanderInstallation);
  }

  var fermerX = document.getElementById('btnFermerAideInstallationX');
  var fermer = document.getElementById('btnFermerAideInstallation');
  if (fermerX) {
    fermerX.addEventListener('click', function () {
      fermerAideInstallation(true);
    });
  }
  if (fermer) {
    fermer.addEventListener('click', function () {
      fermerAideInstallation(true);
    });
  }

  var aide = document.getElementById('aideInstallation');
  if (aide) {
    // Clic sur le voile = fermeture, comme une feuille mobile.
    aide.addEventListener('click', function (e) {
      if (e.target === aide) fermerAideInstallation(true);
    });
  }

  // La langue peut changer pendant que l'aide est ouverte : on la reecrit
  // dans la langue active (le mode d'emploi depend de l'appareil).
  window.addEventListener('blamune:langue', function () {
    var boite = document.getElementById('aideInstallation');
    var texte = document.getElementById('aideInstallationTexte');
    if (boite && texte && !boite.classList.contains('cache')) {
      texte.textContent = texteAideInstallation();
    }
  });
})();

window.addEventListener('load', async function () {
  var profil = chargerProfilLocal();
  if (profil.mode === '3') {
    sauverProfilLocal('mode', '2');
  }
  // Theme DES LA PREMIERE SECONDE : l'ecran de connexion aussi est colore,
  // et on ne re-render pas au brusque passage sombre->clair au login.
  // anime=false : au chargement, aucune transition ne doit jouer.
  appliquerTheme(themePrefere(), false);
  // Avant la premiere requete : une invitation sans jeton tente de le
  // retrouver (nonce de /invite), sinon elle sera refusee — plus de
  // "mode legacy" (correctif A).
  try {
    await migrerJetonInvite();
  } catch (e) {}
  // Compte connecte avant cette version (ego seul, 24 h) : on echange
  // silencieusement l'ego contre une session longue AVANT de decider si
  // l'ecran de connexion s'affiche.
  try {
    await migrerSession();
  } catch (e) {}
  initAuth();
  try {
    var params = new window.URLSearchParams(window.location.search);
    if (params.get('email') === 'verifie') afficherToastDeco('Adresse email verifiee.', 'ok');
    else if (params.get('email') === 'invalide') {
      afficherToastDeco('Lien de verification invalide ou expire.');
    }
  } catch (e) {}
  // En application native, les assets sont deja locaux : pas de service
  // worker (les schemes capacitor:// ne l'autorisent pas sur iOS).
  if ('serviceWorker' in navigator && !estApplicationNative()) {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }
});
