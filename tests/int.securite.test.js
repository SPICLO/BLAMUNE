'use strict';

const test = require('node:test');
// ====================================================================
//  Tests d'integration securite — node:test
//  Lance le VRAI server.js dans un dossier de donnees temporaire et
//  verifie que les mesures de securite fonctionnent ensemble.
// ====================================================================

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const RACINE = path.resolve(__dirname, '..');

// ------------------- Helpers -------------------
function librePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function attendre(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function req(method, urlPath, port, body, headers) {
  return new Promise((resolve, reject) => {
    const h = Object.assign({}, headers || {});
    if (body) h['Content-Type'] = 'application/json';
    const options = {
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: h
    };
    const rq = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data || '{}') });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, body: data });
        }
      });
    });
    rq.on('error', reject);
    if (body) rq.write(JSON.stringify(body));
    rq.end();
  });
}

let port;
let dataDir;
let proc;
let journal = '';

async function arreterServeur() {
  if (!proc || proc.exitCode !== null) return;
  await new Promise((resolve) => {
    const fin = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch (e) {}
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(fin);
      resolve();
    });
    try {
      proc.kill();
    } catch (e) {
      clearTimeout(fin);
      resolve();
    }
  });
}

test.before(async () => {
  port = await librePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blamune-int-securite-'));
  fs.cpSync(path.join(RACINE, 'site'), path.join(dataDir, 'site'), { recursive: true });
  fs.cpSync(path.join(RACINE, 'admin'), path.join(dataDir, 'admin'), { recursive: true });
  // Fichiers sensibles places dans le dossier servi : ils doivent rester
  // inaccessibles, pas seulement absents.
  fs.writeFileSync(path.join(dataDir, 'site', '.env'), 'SECRET=test\n');
  fs.writeFileSync(path.join(dataDir, 'site', 'comptes.json'), '{}');
  fs.writeFileSync(path.join(dataDir, 'site', 'fuite.sql'), 'SELECT 1;\n');
  proc = spawn(process.execPath, [path.join(RACINE, 'server.js')], {
    cwd: RACINE,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      BLAMUNE_DATA_DIR: dataDir,
      ADMIN_MDP: 'mot-de-passe-admin-de-test',
      RATE_ADMIN_IP: '1000',
      DON_URL: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  proc.stdout.on('data', (d) => (journal += d));
  proc.stderr.on('data', (d) => (journal += d));
  let pret = false;
  for (let i = 0; i < 60 && !pret; i++) {
    try {
      const r = await req('GET', '/ping', port);
      pret = r.status === 200;
    } catch (e) {
      pret = false;
    }
    if (!pret) await attendre(250);
  }
  if (!pret) {
    await arreterServeur();
    throw new Error('le serveur de test ne demarre pas : ' + journal);
  }
});

test.after(async () => {
  await arreterServeur();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

// ------------------- Tests -------------------

test('headers de securite unifies sur toutes les reponses', async () => {
  const r = await req('GET', '/', port);
  assert.equal(r.status, 200);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.ok(r.headers['content-security-policy'], 'CSP manquant');
  assert.ok(
    r.headers['content-security-policy'].includes("default-src 'self'"),
    'CSP par defaut manquante'
  );
  assert.equal(r.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
  assert.equal(r.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.ok(r.headers['permissions-policy'].includes('microphone=(self)'));
  assert.ok(!('x-xss-protection' in r.headers), 'X-XSS-Protection est deprecie');

  const h = await req('GET', '/health', port);
  assert.equal(h.status, 200);
  assert.equal(h.headers['referrer-policy'], 'strict-origin-when-cross-origin');

  const bloque = await req('GET', '/.env', port);
  assert.equal(bloque.status, 404);
  assert.equal(bloque.headers['referrer-policy'], 'strict-origin-when-cross-origin');
});

test('CORS : aucun wildcard sans origine, seule une origine autorisee est reflechie', async () => {
  const sansOrigine = await req('GET', '/health', port);
  assert.equal(sansOrigine.headers['access-control-allow-origin'], undefined);

  const locale = await req('GET', '/health', port, undefined, {
    Origin: 'http://localhost:3000'
  });
  assert.equal(locale.headers['access-control-allow-origin'], 'http://localhost:3000');

  const tierce = await req('GET', '/health', port, undefined, {
    Origin: 'https://evil.example'
  });
  assert.equal(tierce.headers['access-control-allow-origin'], undefined);

  const nulle = await req('GET', '/health', port, undefined, { Origin: 'null' });
  assert.equal(nulle.headers['access-control-allow-origin'], undefined);

  const journalSansOrigine = await req('GET', '/journal', port);
  assert.equal(journalSansOrigine.headers['access-control-allow-origin'], undefined);

  const journalLocale = await req('GET', '/journal', port, undefined, {
    Origin: 'http://localhost:3000'
  });
  assert.equal(journalLocale.headers['access-control-allow-origin'], 'http://localhost:3000');
});

test('fichiers sensibles bloques (404) : .env, comptes.json et extension .sql', async () => {
  for (const chemin of ['/.env', '/comptes.json', '/fuite.sql']) {
    const r = await req('GET', chemin, port);
    assert.equal(r.status, 404, chemin + ' devrait etre bloque');
  }
});

test('/send sans authentification refuse (401)', async () => {
  const r = await req('POST', '/send', port, { msg: 'test', prix: 42 });
  assert.ok(r.status === 401, 'devrait etre refuse sans auth (401)');
});

test('rate limit /login declenche un 429', async () => {
  let nbRefus = 0;
  for (let i = 0; i < 15; i++) {
    const r = await req('POST', '/login', port, { pseudo: 'test', mdp: 'wrong' });
    if (r.status === 429) nbRefus++;
  }
  assert.ok(nbRefus > 0, 'rate limit /login devrait declencher un 429');
});
