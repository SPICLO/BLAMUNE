// =====================================================================
//  Page /reset-mdp : choix du nouveau mot de passe apres lien recu
// =====================================================================
//  Lit le jeton dans ?token=, envoie le nouveau mot de passe a
//  /reset-mdp (formulaire urlencoded), puis renvoie vers la connexion.
// =====================================================================
'use strict';

(function () {
  var token = '';
  try {
    token = new window.URLSearchParams(window.location.search).get('token') || '';
  } catch (e) {}

  function brancher(formId, inputId, msgId, btnId) {
    var form = document.getElementById(formId);
    if (!form) return;
    var input = document.getElementById(inputId);
    var msg = document.getElementById(msgId);
    var btn = document.getElementById(btnId);
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!msg) return;
      if (!token) {
        msg.textContent =
          'Lien invalide ou expire. Demande un nouveau lien depuis la page de connexion.';
        return;
      }
      var mdp = input ? input.value : '';
      if (mdp.length < 8) {
        msg.textContent = 'Le mot de passe doit contenir au moins 8 caracteres.';
        return;
      }
      if (btn) btn.disabled = true;
      msg.textContent = 'Enregistrement...';
      try {
        var r = await fetch('/reset-mdp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'token=' + encodeURIComponent(token) + '&mdp=' + encodeURIComponent(mdp)
        });
        var j = await r.json().catch(function () {
          return { ok: false, message: 'Reponse du serveur illisible.' };
        });
        if (j && j.ok) {
          msg.textContent = 'Mot de passe reinitialise. Redirection vers la connexion...';
          setTimeout(function () {
            window.location.href = '/';
          }, 1200);
        } else {
          msg.textContent = (j && j.message) || 'Lien invalide ou expire.';
          if (btn) btn.disabled = false;
        }
      } catch (err) {
        msg.textContent = 'Serveur injoignable. Reessaie dans un instant.';
        if (btn) btn.disabled = false;
      }
    });
  }

  brancher('formReset', 'nouveauMdp', 'msgReset', 'btnReset');
  brancher('formResetEn', 'nouveauMdpEn', 'msgResetEn', 'btnResetEn');
})();
