// =====================================================================
//  Emails transactionnels (reset mot de passe, verification d'adresse)
// =====================================================================
//  Deux fournisseurs par API HTTPS, sans dependance npm :
//    - Brevo  : POST https://api.brevo.com/v3/smtp/email
//    - Resend : POST https://api.resend.com/emails
//  Sans EMAIL_API_KEY, le service reste inactif : le serveur repond
//  normalement et l'echec est trace sans jamais bloquer une inscription.
// =====================================================================
'use strict';

const URL_BREVO = 'https://api.brevo.com/v3/smtp/email';
const URL_RESEND = 'https://api.resend.com/emails';
const DELAI_MS = 8000;

function adresseValide(valeur) {
  const v = String(valeur || '').trim();
  return v.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v);
}

function creerServiceEmail(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const fetchImpl = o.fetchImpl || fetch;
  const logger = typeof o.logger === 'function' ? o.logger : () => {};

  const fournisseur = String(env.EMAIL_PROVIDER || 'brevo')
    .trim()
    .toLowerCase();
  const cle = String(env.EMAIL_API_KEY || '').trim();
  const expediteur = String(env.EMAIL_FROM || 'contact@blamune.com').trim();
  const nomExpediteur = String(env.EMAIL_FROM_NAME || 'BLAMUNE').trim();
  const actif = !!cle && ['brevo', 'resend'].includes(fournisseur) && adresseValide(expediteur);

  function basePublique() {
    const brut = String(env.PUBLIC_URL || 'https://blamune.onrender.com').trim();
    return brut.replace(/\/+$/, '');
  }

  async function envoyer(message) {
    const m = message || {};
    if (!actif) {
      logger('email', 'service inactif (EMAIL_API_KEY / EMAIL_PROVIDER manquant)');
      return { ok: false, nonConfigure: true };
    }
    if (!adresseValide(m.destinataire)) {
      return { ok: false, erreur: 'destinataire invalide' };
    }
    const sujet = String(m.sujet || '')
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 200);
    const texte = String(m.texte || '');
    const html = String(m.html || '');
    let url;
    let headers;
    let corps;
    if (fournisseur === 'resend') {
      url = URL_RESEND;
      headers = {
        Authorization: 'Bearer ' + cle,
        'Content-Type': 'application/json'
      };
      corps = {
        from: nomExpediteur + ' <' + expediteur + '>',
        to: [String(m.destinataire).trim()],
        subject: sujet,
        text: texte,
        html: html || undefined
      };
    } else {
      url = URL_BREVO;
      headers = {
        'api-key': cle,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      };
      corps = {
        sender: { name: nomExpediteur, email: expediteur },
        to: [{ email: String(m.destinataire).trim() }],
        subject: sujet,
        textContent: texte,
        htmlContent: html || undefined
      };
    }
    const controle = new AbortController();
    const minuteur = setTimeout(() => controle.abort(), DELAI_MS);
    try {
      const reponse = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(corps),
        signal: controle.signal
      });
      if (!reponse.ok) {
        const detail = await reponse.text().catch(() => '');
        logger('email', fournisseur + ' HTTP ' + reponse.status + ' ' + detail.slice(0, 200));
        return { ok: false, erreur: 'HTTP ' + reponse.status };
      }
      return { ok: true };
    } catch (e) {
      logger('email', fournisseur + ' echec envoi : ' + ((e && e.message) || e));
      return { ok: false, erreur: (e && e.message) || 'reseau' };
    } finally {
      clearTimeout(minuteur);
    }
  }

  function config() {
    return { actif, fournisseur, expediteur, nomExpediteur };
  }

  return { envoyer, config, basePublique };
}

module.exports = { creerServiceEmail, adresseValide, URL_BREVO, URL_RESEND };
