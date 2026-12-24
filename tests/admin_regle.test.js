'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const adminRegle = require('../lib/admin_regle');

function avecEnv(vars, fn) {
  const avant = {};
  for (const cle of Object.keys(vars)) {
    avant[cle] = process.env[cle];
    if (vars[cle] === undefined) delete process.env[cle];
    else process.env[cle] = vars[cle];
  }
  try {
    return fn();
  } finally {
    for (const cle of Object.keys(vars)) {
      if (avant[cle] === undefined) delete process.env[cle];
      else process.env[cle] = avant[cle];
    }
  }
}

test('admin_regle : repli sur admin et compte nul refuse', () => {
  avecEnv({ ADMIN_PSEUDO: undefined, ADMIN_UID: undefined }, () => {
    const uid = 'u' + 'a'.repeat(12);
    assert.equal(adminRegle.pseudoAdmin(), 'admin');
    assert.equal(adminRegle.uidAdmin(), '');
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'admin', uid }), true);
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'AdMiN', uid }), true);
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'Alice', uid }), false);
    assert.equal(adminRegle.estAdminCompte(null), false);
    assert.equal(adminRegle.estAdminCompte(undefined), false);
  });
});

test('admin_regle : ADMIN_PSEUDO est normalise et les valeurs invalides retombent sur admin', () => {
  avecEnv({ ADMIN_PSEUDO: '  Chef.Test  ' }, () => {
    assert.equal(adminRegle.pseudoAdmin(), 'chef.test');
  });
  for (const invalide of ['ADMIN_PSEUDO', 'ab', 'mauvais pseudo', 'a'.repeat(21), '']) {
    avecEnv({ ADMIN_PSEUDO: invalide }, () => {
      assert.equal(adminRegle.pseudoAdmin(), 'admin', 'valeur invalide : ' + invalide);
    });
  }
});

test('admin_regle : ADMIN_UID fige le compte et un format invalide est ignore', () => {
  const uid = 'u' + '0123456789ab';
  const autre = 'u' + 'f'.repeat(12);
  avecEnv({ ADMIN_PSEUDO: 'root', ADMIN_UID: uid }, () => {
    assert.equal(adminRegle.uidAdmin(), uid);
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'root', uid }), true);
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'root', uid: autre }), false);
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'autre', uid }), false);
  });
  for (const invalide of ['u123', 'u' + 'A'.repeat(12), 'admin', '']) {
    avecEnv({ ADMIN_UID: invalide }, () => {
      assert.equal(adminRegle.uidAdmin(), '', 'valeur invalide : ' + invalide);
    });
  }
});

test('admin_regle : le pseudo admin est relu a chaque appel', () => {
  const uid = 'u' + 'b'.repeat(12);
  avecEnv({ ADMIN_PSEUDO: 'chef', ADMIN_UID: undefined }, () => {
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'admin', uid }), false);
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'chef', uid }), true);
  });
  avecEnv({ ADMIN_PSEUDO: 'chef2', ADMIN_UID: undefined }, () => {
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'chef', uid }), false);
    assert.equal(adminRegle.estAdminCompte({ pseudo: 'chef2', uid }), true);
  });
});
