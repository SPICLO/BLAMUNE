// =====================================================================
//  Plans d'abonnement et quotas journaliers
// =====================================================================
//  Un compte porte `plan` ("free" ou "pro") et `planExpire` (date ISO,
//  vide = sans expiration). Un plan pro expire retombe automatiquement
//  sur l'offre gratuite. Les plafonds journaliers sont reglables par
//  l'environnement pour absorber les pics sans redeployer le code.
// =====================================================================
'use strict';

const PLANS = ['free', 'pro'];
// Nom commercial affiche (l'identifiant interne reste "pro" pour ne pas
// invalider les comptes et les sauvegardes existants).
const NOM_PUBLIC = 'BLAMUNE Plus';
const DEFAUT_FREE_CAP_JOUR = 100;
const DEFAUT_PRO_CAP_JOUR = 1000;
// Plafonds de tokens par jour (entree + sortie, cache inclus dans l'entree).
// Un message typique consomme quelques milliers de tokens : 500 k couvre
// environ 100 messages, 5 M environ 1000 messages (ratio 10x du plan Plus).
const DEFAUT_FREE_TOKENS_JOUR = 500000;
const DEFAUT_PRO_TOKENS_JOUR = 5000000;
const DEFAUT_FREE_HISTORIQUE_MAX = 2000;
const DEFAUT_PRO_HISTORIQUE_MAX = 10000;

function capEnv(nom, defaut) {
  const n = parseInt(process.env[nom] || '', 10);
  return Number.isInteger(n) && n > 0 ? n : defaut;
}

function normaliserPlan(valeur) {
  const p = String(valeur || '')
    .trim()
    .toLowerCase();
  return PLANS.includes(p) ? p : null;
}

// Retourne null (pas d'expiration), une date ISO valide, ou undefined si
// la valeur fournie est illisible (l'appelant refuse alors la requete).
function normaliserExpiration(valeur) {
  if (valeur === null || valeur === undefined || String(valeur).trim() === '') return null;
  const t = Date.parse(String(valeur));
  if (!Number.isFinite(t)) return undefined;
  return new Date(t).toISOString();
}

function planEffectif(compte, maintenant) {
  const t = maintenant || Date.now();
  if (compte && normaliserPlan(compte.plan) === 'pro') {
    if (!compte.planExpire) return 'pro';
    const fin = Date.parse(compte.planExpire);
    if (Number.isFinite(fin) && fin > t) return 'pro';
  }
  return 'free';
}

function plafondJournalier(plan) {
  return plan === 'pro'
    ? capEnv('PRO_CAP_JOUR', DEFAUT_PRO_CAP_JOUR)
    : capEnv('FREE_CAP_JOUR', DEFAUT_FREE_CAP_JOUR);
}

function plafondTokensJournalier(plan) {
  return plan === 'pro'
    ? capEnv('PRO_TOKENS_JOUR', DEFAUT_PRO_TOKENS_JOUR)
    : capEnv('FREE_TOKENS_JOUR', DEFAUT_FREE_TOKENS_JOUR);
}

function plafondHistorique(plan) {
  return plan === 'pro'
    ? capEnv('PRO_HISTORIQUE_MAX', DEFAUT_PRO_HISTORIQUE_MAX)
    : capEnv('FREE_HISTORIQUE_MAX', DEFAUT_FREE_HISTORIQUE_MAX);
}

function infosPlan(compte, maintenant) {
  const plan = planEffectif(compte, maintenant);
  return {
    plan,
    planDeclare: (compte && normaliserPlan(compte.plan)) || 'free',
    planExpire: (compte && compte.planExpire) || null,
    capJour: plafondJournalier(plan),
    capTokensJour: plafondTokensJournalier(plan)
  };
}

module.exports = {
  PLANS,
  NOM_PUBLIC,
  DEFAUT_FREE_CAP_JOUR,
  DEFAUT_PRO_CAP_JOUR,
  DEFAUT_FREE_TOKENS_JOUR,
  DEFAUT_PRO_TOKENS_JOUR,
  DEFAUT_FREE_HISTORIQUE_MAX,
  DEFAUT_PRO_HISTORIQUE_MAX,
  normaliserPlan,
  normaliserExpiration,
  planEffectif,
  plafondJournalier,
  plafondTokensJournalier,
  plafondHistorique,
  infosPlan
};
