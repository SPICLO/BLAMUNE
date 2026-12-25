// =====================================================================
//  Routes : monétisation (dons, offre BLAMUNE Plus, webhook Stripe)
// =====================================================================
//  - GET  /config-public : URLs publiques (dons, Payment Links Plus).
//  - GET  /soutenir      : redirige vers DON_URL, ou page d'attente honnete.
//  - POST /stripe/webhook: active/renouvelle/expire BLAMUNE Plus apres
//                          paiement Stripe (signature verifiee, corps brut).
//
//  Aucune dependance npm : la signature Stripe est un HMAC-SHA256 natif.
//  Sans STRIPE_WEBHOOK_SECRET, le webhook repond 503 et rien n'est active :
//  l'admin garde POST /admin/plan pour une activation manuelle.
// =====================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const TOLERANCE_SIGNATURE_S = 300;
const JOURS_MENSUEL = 31;
const JOURS_ANNUEL = 366;

function urlPublique(valeur) {
  const s = String(valeur || '').trim();
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : '';
}

function trouverParUid(comptes, uid) {
  if (!uid) return null;
  for (const cle of Object.keys(comptes)) {
    const c = comptes[cle];
    if (c && c.uid === uid) return c;
  }
  return null;
}

function trouverParChamp(comptes, champ, valeur) {
  if (!valeur) return null;
  for (const cle of Object.keys(comptes)) {
    const c = comptes[cle];
    if (c && c[champ] && c[champ] === valeur) return c;
  }
  return null;
}

// client_reference_id vient d'un Payment Link que nous construisons :
// "<uid>-mo" (mensuel) ou "<uid>-an" (annuel).
function lireReference(valeur) {
  const s = String(valeur || '').trim();
  if (!s) return null;
  const m = s.match(/^(.+)-(mo|an)$/);
  if (m) return { uid: m[1], jours: m[2] === 'an' ? JOURS_ANNUEL : JOURS_MENSUEL };
  return { uid: s, jours: JOURS_MENSUEL };
}

// HMAC-SHA256 sur "<t>.<corps brut>", comparaison a temps constant.
function verifierSignatureStripe(corpsBrut, entete, secret, maintenant) {
  if (!secret || !entete) return false;
  let t = null;
  const signatures = [];
  for (const morceau of String(entete).split(',')) {
    const i = morceau.indexOf('=');
    if (i <= 0) continue;
    const k = morceau.slice(0, i).trim();
    const v = morceau.slice(i + 1).trim();
    if (k === 't') t = v;
    else if (k === 'v1') signatures.push(v);
  }
  const ts = parseInt(t, 10);
  if (!Number.isFinite(ts)) return false;
  const maintenantS = Math.floor((maintenant === undefined ? Date.now() : maintenant) / 1000);
  if (Math.abs(maintenantS - ts) > TOLERANCE_SIGNATURE_S) return false;
  const brut = Buffer.isBuffer(corpsBrut)
    ? corpsBrut
    : Buffer.from(String(corpsBrut || ''), 'utf8');
  const payload = Buffer.concat([Buffer.from(ts + '.', 'utf8'), brut]);
  const attendu = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const attenduBuf = Buffer.from(attendu, 'utf8');
  return signatures.some((sig) => {
    const buf = Buffer.from(sig, 'utf8');
    return buf.length === attenduBuf.length && crypto.timingSafeEqual(buf, attenduBuf);
  });
}

function finDePeriode(sub) {
  const direct = Number(sub && sub.current_period_end);
  if (Number.isFinite(direct) && direct > 0) return direct * 1000;
  const item = sub && sub.items && sub.items.data && sub.items.data[0];
  const itemFin = Number(item && item.current_period_end);
  return Number.isFinite(itemFin) && itemFin > 0 ? itemFin * 1000 : null;
}

/**
 * Applique un evenement Stripe aux comptes (mutation en place). Retourne
 * { action, uid } pour le journal ; ne leve jamais sur un evenement inconnu.
 * Idempotent : un rejeu du meme evenement donne le meme resultat, et un
 * evenement plus ancien que le dernier traite est ignore.
 */
function appliquerEvenementStripe(evenement, comptes, maintenant) {
  const maintenantMs = maintenant === undefined ? Date.now() : maintenant;
  const evt = evenement && typeof evenement === 'object' ? evenement : {};
  const type = String(evt.type || '');
  const obj = (evt.data && evt.data.object) || {};
  const created = Number(evt.created) || 0;

  if (
    type === 'checkout.session.completed' ||
    type === 'checkout.session.async_payment_succeeded'
  ) {
    const ref = lireReference((obj.metadata && obj.metadata.uid) || obj.client_reference_id || '');
    const compte = ref && trouverParUid(comptes, ref.uid);
    if (!compte) return { action: 'ignore', uid: ref && ref.uid };
    // checkout.session.completed peut arriver avant l'encaissement (SEPA,
    // virement...) : seul un paiement confirme ouvre l'acces.
    const paye =
      type === 'checkout.session.async_payment_succeeded' ||
      obj.payment_status === 'paid' ||
      obj.payment_status === 'no_payment_required';
    if (!paye) return { action: 'ignore', uid: compte.uid };
    if (compte.stripeDernierEvent && created && created < compte.stripeDernierEvent)
      return { action: 'ignore-ancien', uid: compte.uid };
    const duree = (obj.metadata && obj.metadata.duree) === 'an' ? JOURS_ANNUEL : ref.jours;
    const baseMs = (Number(obj.created) || Math.floor(maintenantMs / 1000)) * 1000;
    const finMs = baseMs + duree * 86400000;
    const existant = Date.parse(compte.planExpire || '');
    const fin = Number.isFinite(existant) && existant > finMs ? existant : finMs;
    compte.plan = 'pro';
    compte.planExpire = new Date(fin).toISOString();
    if (obj.customer) compte.stripeClientId = String(obj.customer);
    if (obj.subscription) compte.stripeSubscriptionId = String(obj.subscription);
    if (created) compte.stripeDernierEvent = created;
    return { action: 'active', uid: compte.uid };
  }

  if (type === 'checkout.session.async_payment_failed') {
    const ref = lireReference((obj.metadata && obj.metadata.uid) || obj.client_reference_id || '');
    return { action: 'ignore', uid: ref ? ref.uid : null };
  }

  if (type === 'customer.subscription.updated' || type === 'customer.subscription.deleted') {
    const souscription = obj;
    const refUid = (souscription.metadata && souscription.metadata.uid) || '';
    const compte =
      trouverParChamp(comptes, 'stripeSubscriptionId', souscription.id) ||
      trouverParChamp(comptes, 'stripeClientId', souscription.customer) ||
      trouverParUid(comptes, refUid);
    if (!compte) return { action: 'ignore', uid: refUid || null };
    if (compte.stripeDernierEvent && created && created < compte.stripeDernierEvent)
      return { action: 'ignore-ancien', uid: compte.uid };
    const finMs = finDePeriode(souscription);
    const statut = String(souscription.status || '');
    if (type === 'customer.subscription.deleted' || statut === 'incomplete_expired') {
      // Resiliation : l'acces reste ouvert jusqu'a la fin de la periode payee.
      const fin = finMs && finMs > maintenantMs ? finMs : maintenantMs;
      compte.planExpire = new Date(fin).toISOString();
    } else if (statut === 'active' || statut === 'trialing' || statut === 'past_due') {
      if (!finMs) return { action: 'ignore', uid: compte.uid };
      compte.plan = 'pro';
      compte.planExpire = new Date(finMs).toISOString();
    } else if (statut === 'canceled' || statut === 'unpaid') {
      compte.planExpire = new Date(
        finMs && finMs > maintenantMs ? finMs : maintenantMs
      ).toISOString();
    } else {
      return { action: 'ignore', uid: compte.uid };
    }
    if (souscription.id) compte.stripeSubscriptionId = String(souscription.id);
    if (souscription.customer) compte.stripeClientId = String(souscription.customer);
    if (created) compte.stripeDernierEvent = created;
    return {
      action: type === 'customer.subscription.deleted' ? 'resilie' : 'mise-a-jour',
      uid: compte.uid
    };
  }

  return { action: 'ignore', uid: null };
}

function creerRoutesPaiement(app, deps) {
  const {
    getComptes,
    sauvegarderComptes,
    loggerErreur,
    env = process.env,
    siteDir,
    checkRateLimit,
    getIp
  } = deps;

  app.get('/config-public', (req, res) => {
    res.json({
      ok: true,
      donUrl: urlPublique(env.DON_URL),
      plusMensuelUrl: urlPublique(env.STRIPE_PLUS_MENSUEL_URL),
      plusAnnuelUrl: urlPublique(env.STRIPE_PLUS_ANNUEL_URL)
    });
  });

  app.get('/soutenir', (req, res) => {
    if (checkRateLimit && getIp && !checkRateLimit('soutenir:' + getIp(req), 60))
      return res.status(429).send('Trop de requetes.');
    const don = urlPublique(env.DON_URL);
    if (don) return res.redirect(302, don);
    const page = siteDir ? path.join(siteDir, 'soutenir.html') : '';
    if (page && fs.existsSync(page)) {
      res.set('Cache-Control', 'no-store');
      return res.sendFile(page);
    }
    return res.status(404).send('Les dons ne sont pas encore ouverts.');
  });

  app.post('/stripe/webhook', express.raw({ type: () => true, limit: '1mb' }), (req, res) => {
    const secret = String(env.STRIPE_WEBHOOK_SECRET || '').trim();
    if (!secret) {
      if (loggerErreur) loggerErreur('stripe', 'webhook recu mais STRIPE_WEBHOOK_SECRET absent');
      return res.status(503).json({ ok: false });
    }
    const corps = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifierSignatureStripe(corps, req.headers['stripe-signature'], secret)) {
      if (loggerErreur) loggerErreur('stripe', 'signature webhook invalide');
      return res.status(400).json({ ok: false, message: 'Signature invalide.' });
    }
    let evt;
    try {
      evt = JSON.parse(corps.toString('utf8'));
    } catch (e) {
      return res.status(400).json({ ok: false, message: 'JSON invalide.' });
    }
    try {
      const resultat = appliquerEvenementStripe(evt, getComptes() || {});
      if (resultat.action !== 'ignore' && resultat.action !== 'ignore-ancien') {
        sauvegarderComptes();
      }
      return res.json({ ok: true, received: true, action: resultat.action });
    } catch (e) {
      if (loggerErreur) loggerErreur('stripe', 'traitement: ' + ((e && e.message) || e));
      return res.status(500).json({ ok: false });
    }
  });
}

module.exports = {
  creerRoutesPaiement,
  verifierSignatureStripe,
  appliquerEvenementStripe,
  lireReference,
  urlPublique
};
