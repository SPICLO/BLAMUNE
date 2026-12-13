'use strict';
// =====================================================================
//  Regles du compte administrateur (une seule source)
// =====================================================================
//  ADMIN_PSEUDO (defaut "admin") et, en option, ADMIN_UID pour figer l'uid.
//
//  Deux details qui ont deja coute cher :
//   1. Un NOM de variable ne doit jamais devenir un refus : une valeur mal
//      collee (ADMIN_PSEUDO="ADMIN_PSEUDO", copier-coller classique dans
//      .env) rendait tout le panneau inaccessible. Toute valeur qui n'est
//      pas un identifiant plausible retombe sur "admin".
//   2. Le pseudo admin est LU dans le compte a chaque appel : un compte
//      renomme perd ses droits immediatement, y compris sur une session
//      ouverte avant le renommage.
// =====================================================================

function pseudoAdmin() {
  const v = String(process.env.ADMIN_PSEUDO || 'admin')
    .trim()
    .toLowerCase();
  if (!v || v === 'admin_pseudo' || !/^[a-z0-9_.-]{3,20}$/.test(v)) return 'admin';
  return v;
}

// ADMIN_UID est un secret : seul un format d'UID emis par ce serveur a un sens.
function uidAdmin() {
  const v = String(process.env.ADMIN_UID || '').trim();
  return /^u[0-9a-f]{12}$/.test(v) ? v : '';
}

function estAdminCompte(compte) {
  if (!compte || typeof compte !== 'object') return false;
  const fixe = uidAdmin();
  if (fixe && compte.uid !== fixe) return false;
  return String(compte.pseudo || '').toLowerCase() === pseudoAdmin();
}

module.exports = { pseudoAdmin, uidAdmin, estAdminCompte };
