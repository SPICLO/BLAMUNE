# BLAMUNE

> Ton ami IA. Discute, apprends-lui des choses, garde ton historique.

BLAMUNE est un **serveur de chat** Node.js/Express accompagne d'un **bot local**
en C++ (moteur de regles, 100 % hors ligne), d'un **site web (PWA)** et d'un
**panneau d'administration**. Le serveur sert l'interface, gere les comptes,
l'historique et la memoire, et peut interroger une IA (Gemini ou tout
fournisseur compatible OpenAI) pour la conversation intelligente.

## Sommaire

- [Fonctionnalites](#fonctionnalites)
- [Soutenir BLAMUNE](#soutenir-blamune)
- [Architecture](#architecture)
- [Scripts Windows](#scripts-windows)
- [Prerequis](#prerequis)
- [Installation](#installation)
- [Configuration de l'IA](#configuration-de-lia)
- [Variables d'environnement](#variables-denvironnement)
- [Utilisation](#utilisation)
- [Tests](#tests)
- [Outillage](#outillage)
- [Deploiement](#deploiement)
- [Persistance](#persistance)
- [Securite](#securite)
- [Licence](#licence)

## Fonctionnalites

- Chat a deux modes : **BLAMUNE** (personnalite, etat interne, humeur) et
  **EGO** (conversation directe).
- **Memoire** par utilisateur (nom, age, ville, gouts...) extraite par regex
  puis par le modele.
- **Historique** persistant et **resume** automatique des longues conversations.
- **Recherche en profondeur** : un chercheur **serveur** (DuckDuckGo, sans
  cle) lit les resultats et les pages, injecte les sources dans le prompt —
  **tout modele du pool peut alors parler du jour** (pas seulement Gemini) ;
  commande **/cherche** (4 pages lues, faits rentrent dans le savoir avec
  source et date) et declenchement auto discret sur question d'actualite
  (extraits seuls). L'outil `google_search` de Gemini reste actif en filet
  si le chercheur serveur n'a rien donne ; `RECHERCHE_WEB_AUTO=0` coupe le
  chercheur serveur, `RECHERCHE_WEB=0` coupe l'outil Gemini.
- **Gardiens anti-saturation** : file d'attente de concurrence
  (`MAX_CONC`, fail-open apres attente max, **refus a l'admission quand
  la file depasse `MAX_FILE`** — un 429 honnete en replacant le message
  dans le champ), comptage des 429 avec
  **mode eco** automatique (recherche coupee, taches de fond suspendues,
  historique envoye au modele tronque a 6 echanges (`HISTO_ECO_MAX`),
  retour au calme avec anti-clignotement) — et **PREEMPTIF** : la pression
  locale (file chargee, debordements recents) l'arme avant meme le premier
  429 du fournisseur (`TENSION_PREEMPT_FILE/DEB/SEJOUR_MS`), en-tete standard
  `Retry-After` lu sur les 429 (attente exacte demandee par le
  fournisseur), cache des sujets deja
  cherches (`CACHE_RECHERCHE_MS`). **Diete de tokens** : prompt systeme
  ordonne pour le prompt-cache des fournisseurs (persona stable en
  tete, date/heure en fin : les tokens caches ne comptent pas dans les
  plafonds RPM/TPM), historique hors-eco ramene a 10 echanges
  (`HISTO_API_MAX`), extraction conditionnee aux vrais indices de
  memoire (`indiceMemoire`, `lib/memoire.js`) et resume seuille a 10
  echanges non couverts (`RESUME_SEUIL`). Taches de fond → fond du pool
  (`questionModele` → `membreFond`, jamais le principal) et **throttle
  par utilisateur** : resume et extraction ne partent plus a chaque tour
  d'une conversation dense (`TACHE_RESUME_MIN_MS` 10 min,
  `TACHE_EXTRACTION_MIN_MS` 3 min). **Cache de reponses** (`lib/cache_reponses.js`)
  : le small talk deja servil recemment ne recoit plus d'appel IA —
  cle normalisee (casse/accents/ponctuation), TTL 45 min
  (`CACHE_REPONSES_MS`), jamais une reponse qui nomme le visiteur, ni une
  question avec photo, commande, indice de memoire ou bloc web. Le panneau
  `/admin` affiche la file, les 429, l'etat eco (et le pre-emptif), le
  plafond global et les caches (section « Gardiens anti-saturation »).
  Agrandir la capacite reelle = ajouter une cle posee dans l'`API_POOL`
  (voir Pool multi-fournisseur).
- **Bande passante surveillee** (`lib/sortie.js`, champ `sortie` dans
  `/health`) : octets sortants du jour par famille (`statique`, `api`,
  `sse` — les flux comptent a part : suspect n.1 d'un debit continu),
  la veille pour comparer, et le palmares des 5 chemins les plus
  gourmands. Grade anti-boucle sur les fichiers servis
  (`RATE_STATIQUE_GET=120` requetes/min/IP) : un robot ou un moniteur
  qui retelécharge la page en boucle recoit un 429 a corps minuscule au
  lieu des megaoctets. Apres la suspension du workspace Hobby (5 Go
  sortants mensuels), le drain se lit des le lendemain.
- **PWA** installable (service worker, mode hors ligne) et **admin** (stats,
  utilisateurs, logs, sauvegarde/restauration).
- **Multi-fournisseur IA** : Gemini par defaut, ou tout endpoint compatible OpenAI.
- Le bot C++ (`bot.exe`) repond **sans aucune cle** : l'IA en ligne est optionnelle.
- **Recherche dans l'historique** : le dossier entier est fouille, pas juste
  l'ecran. **Etat interieur visible** : humeur de BLAMUNE, ce qu'elle a note
  de toi, promesses en cours. **Notifications push** (Web Push, VAPID,
  zero dependance) quand BLAMUNE ose ecrire en ton absence.
- **Invites ephemeres** : un compte d'invitation (`POST /invite`) vit 24 h
  depuis sa creation (`INVITE_VIE_MS`), puis son espace — dossier
  `users/<uid>/`, memoire et historiques du cloud, jeton — est purge
  automatiquement par une ronde horaire (`PURGE_INVITES_MS`) et son uid
  est refuse pour toujours (pierre tombale). Un invite qui veut rester
  cree un compte.

## Soutenir BLAMUNE

BLAMUNE est **gratuit, avec des dons facultatifs**. L'offre payante
**BLAMUNE Plus** (4,99 €/mois ou 39 €/an TTC, paiement Stripe, sans
engagement) ajoute des quotas journaliers élargis (messages et tokens), un
historique conservé plus longtemps, un mode EGO personnalisé (profil et
mémoire des échanges anciens) et la priorité quand la file d'attente est
saturée. Les dons
et l'abonnement se gèrent depuis l'application (`/app`), sur la page
[`/soutenir`](https://blamune.onrender.com/soutenir) ou via les liens du
profil ; sans lien configuré, ces pages l'indiquent honnêtement.

Pour activer la monétisation : renseigner `DON_URL`,
`STRIPE_PLUS_MENSUEL_URL`, `STRIPE_PLUS_ANNUEL_URL` et
`STRIPE_WEBHOOK_SECRET` (voir `.env.example`), puis pointer le webhook
Stripe sur `/stripe/webhook` (`checkout.session.completed`,
`customer.subscription.updated`, `customer.subscription.deleted`). Sans
secret, le webhook répond 503 et le plan s'active à la main dans `/admin`.
Aucune publicité ni traceur tiers n'est ajouté.

## Architecture

```
PROJET/
|
|- --- Serveur ---
|- server.js          Express : assemble les modules, ne definit plus de route
|- storage.js         Persistance cloud Cloudflare KV (CF_KV_*)
|- savoir_db.js       Source de verite SQLite des connaissances
|- migrer_savoir_sqlite.js  Migration savoir.txt -> savoir.db (au 1er demarrage)
|- lib/               Modules metier (voir "Modules extraits" plus bas)
|- lib/routes/        Un module de routes par domaine
|
|- --- Bot local ---
|- bot.cpp / bot.exe  Moteur de regles C++ (compile par build_bot.ps1)
|- bot_service.py     Service HTTP qui enveloppe bot.cpp (cloud, Linux)
|- savoir.txt         Connaissances du bot (export lisible ; source : savoir.db)
|- vocabulaire.txt    Vocabulaire du composeur de phrases
|- vocabulaire_partage.txt  Mots appris en mode 1, partages avec le mode 2
|- personnalite.txt   Personnalite du bot
|- replis.txt         Banque de repli francaise quand l'IA est injoignable
|- replis.js          Detection de situation + tirage anti-repetition
|
|- --- Scripts Windows (usage local) ---
|- build_bot.ps1 / .bat     Compile bot.cpp ; sort en erreur si ca echoue
|- ouvrir_bot.bat           Lance la version locale C++ (compile si besoin)
|- ouvrir_admin.bat         Lance le panneau d administration
|- serveur_bot.ps1          Serveur du bot local (le vrai, 1 962 lignes)
|- serveur_admin.ps1        Serveur du panneau d administration
|- protection.ps1           Integrite SHA256 + surveillance (voir plus bas)
|- sauvegarde.ps1           Sauvegarde complete locale, hors cloud
|- ouvrir_parefeu.bat/.ps1 Regles pare-feu locales
|
|- --- Outils Python (optionnels) ---
|- extraire_savoir.py       Extrait des personas parquet (pyarrow)
|- fusionner_vocabulaire.py Fusionne les ajouts dans le vocabulaire
|- verifier_deploiement.py  Garde-fous de depot et de deploiement
|
|- --- Front et donnees ---
|- site/              PWA (index.html, app.js, style.css, sw.js, manifest.json)
|- admin/             Panneau d administration (HTML / JS / CSS)
|- tests/             run.js, unit.test.js, lib.test.js, routes_smoke.test.js,
|                     bot_service.test.py
|- users/             Donnees par utilisateur (ignore par git)
|- logs/ backups/     Journaux et sauvegardes (ignores par git)
|
|- --- Deploiement ---
|- Dockerfile / Dockerfile.bot   Images, epinglees par digest
|- docker-compose.yml           Stack cloud (serveur + Ollama + bot)
|- render.yaml                  Service Render (plan gratuit)
|- PUBLICATION.md / CLOUD.md    Guide de publication et choix de serveur
|- KEEPALIVE.md                 Eviter la mise en veille de l instance
|- SECURITY.md / CONTRIBUTING.md
```

### Scripts Windows

`ouvrir_bot.bat` et `ouvrir_admin.bat` sont les deux portes d'entrée : elles
lancent le bon serveur et, pour le bot, compilent `bot.exe` s'il est absent.

`serveur_bot.ps1` et `serveur_admin.ps1` sont les serveurs réels de la
version locale, distincts de `server.js`. Ils tournent en parallèle de la
version web, pas à sa place.

### Les serveurs PowerShell, « miroir local » — décision actée (octobre 2026)

Ces ~2 600 lignes de PowerShell (`serveur_bot.ps1` 2 078 + `serveur_admin.ps1` 513) sont **conservées, en miroir local**. Ce qu'elles sont : un chemin
Windows sans aucune installation (pas de Node requis) qui sert `site/`, fait
tourner `bot.exe` et Ollama sur ce poste, et un panneau admin local (port 8081) qui lit le serveur local. Ce qu'elles ne sont pas : un clone de
`server.js` — pas de compte, pas de chiffre de requêtes, pas de cloud.

Les règles qui suivent cette décision :

- `server.js` reste **la référence** pour la sécurité (rate limit, trust
  proxy, headers) et l'API qu'utilisent les clients web réels. Aucun
  correctif de sécurité ne peut rester uniquement côté PowerShell ;
  - un changement arrive dans le miroir seulement s'il a un sens local
    (textes du bot, vocabulaire, lancement). Parité totale, non recherchée ;
  - la CI ne compile et ne teste que du Node/C++/Python : les .ps1 ne sont pas
    testés automatiquement ; tout changement y est vérifié a la main ;
  - si un jour le local passe par `server.js` (Node sur le poste), les
    deux fichiers seront retirés : c'est la fin de route prévue du miroir.

### protection.ps1

Sert à vérifier qu'aucun fichier critique n'a été modifié, et à surveiller
les fichiers en temps réel.

```powershell
.\protection.ps1 -Verifier    # compare les hachages, sort si l'un differe
.\protection.ps1 -Reparer     # retire le lecture seule pour permettre une edition
.\protection.ps1 -Surveiller  # FileSystemWatcher, alerte a chaque ecriture
```

Trois limites, à connaître :

1. **17 fichiers seulement** (`bot.cpp`, `site/app.js`, `admin/*`, les
   scripts de lancement, `vocabulaire.txt`...). Un `npm install` n'y touche
   rien, et n'est jamais surveillé.
2. **Faux positifs possibles sur les fins de ligne.** Les hachages sont
   calculés sur les octets. `.gitattributes` impose LF sauf pour `.ps1` et
   `.bat`, qui doivent rester en CRLF : un `core.autocrlf` mal réglé, ou un
   éditeur qui réécrit ces fichiers, fera signaler une modification qui est
   en fait un simple changement d'encodage. Le fichier de référence
   `.protection_hash.json` est ignoré par git, donc chaque machine
   enregistre sa propre base.
3. **Windows uniquement**, et **non couvert par la CI** : la CI tourne sous
   Linux. Son comportement est vérifié à la main, pas automatiquement.

### Modules extraits de `server.js`

`server.js` ne définit plus **aucune route** : il branche des modules, qui
reçoivent leurs dépendances par injection au lieu de les importer. Conséquence
directe : ils sont testables sans démarrer le serveur — voir
`tests/lib.test.js`.

**Règle d'injection :** tout ce qui est réaffecté quelque part passe par un
**getter**, tout ce qui n'est muté que par propriété passe par référence. Une
référence injectée à l'initialisation devient périmée après une restauration
de sauvegarde — c'est le piège que `comptes` et `stats` posent, et la
raison pour laquelle `getComptes()` / `getStats()` existent.

| Module                      | Rôle                                                                            |
| --------------------------- | ------------------------------------------------------------------------------- |
| `lib/config_ia.js`          | Fournisseur, modèles de secours, rotation du dernier modèle répondu             |
| `lib/rate_limit.js`         | Fenêtre glissante par IP et par utilisateur, purge périodique                   |
| `lib/memoire.js`            | `users/<uid>/`, `memoire.txt` (format plat partagé avec le bot C++)             |
| `lib/historique.js`         | `historique_mode<1\|2>.json`, push cloud                                        |
| `lib/resume.js`             | Repliage des anciens échanges en tâche de fond                                  |
| `lib/pool_ia.js`            | Pool de secours `API_POOL` : ordres de passage, cooldowns, réutilisation sticky |
| `lib/keepalive.js`          | Rappel planifié sur `/health` quand personne n'est connecté (anti-veille)       |
| `lib/compression.js`        | Compression des réponses (zlib natif) : brotli puis gzip, cache RAM, ETag       |
| `lib/ia/gemini.js`          | Transport Gemini, historique envoyé au modèle, reprise sur 429, état de quota   |
| `lib/ia/openai.js`          | Fournisseurs compatibles OpenAI (Groq, DeepSeek, Ollama…), même cascade 429     |
| `lib/qdrant_faits.js`       | Mémoire vectorielle du savoir (Qdrant) : embeddings injectés ou hachage local   |
| `lib/service_bot.js`        | Bot C++ local via HTTP, cache LRU 5 min des messages récurrents                 |
| `lib/savoir.js`             | Base de connaissances : SQLite, embeddings + Qdrant, banque de replis           |
| `lib/auto_apprentissage.js` | Apprentissage immédiat du message (nom, âge, goûts, « retiens que... »)         |
| `lib/recherche.js`          | Recherche d'historique (`?q=`) : sans accents, casse insensible, bornée         |
| `lib/recherche_web.js`      | Chercheur web serveur : DuckDuckGo + lecture de pages, faits datés              |
| `lib/push.js`               | Web Push : VAPID (RFC 8292) + chiffrement aes128gcm (RFC 8291), zéro dépendance |

| Module de routes             | Couvre                                                                      |
| ---------------------------- | --------------------------------------------------------------------------- |
| `lib/routes/send.js`         | `/send` — message → réponse, streaming SSE, apprentissage avant prompt      |
| `lib/routes/admin.js`        | `/ping`, `/health`, `/connexions`, tout `/admin/*`, `/stats`, `/config-api` |
| `lib/routes/compte.js`       | `/register`, `/login`, `/logout`, `/invite`, `/savoir`                      |
| `lib/routes/consultation.js` | `/historique`, `/proactif`, `/stats-perso`, `/mode`, `/profil`              |
| `lib/routes/push.js`         | `/push/config`, `/push/abonnement`, `/push/essai`, `/push/retirer`          |
| `lib/routes/statique.js`     | Site PWA et panneau admin, avec garde-fous de traversée de chemin           |

La couche HTTP est intégralement extraite : Gemini (`lib/ia/gemini.js`, sorti
le premier car il possède un état transversal — rotation des clés, drapeaux
de retraitement, instant du dernier 429 — que le reste de la couche lit et
écrit), puis le fournisseur compatible OpenAI (`lib/ia/openai.js`), le
service du bot C++ (`lib/service_bot.js`) et le secours savoir
(`lib/savoir.js`). Restent dans `server.js` l'assemblage des modules, la
construction des prompts (`blocSysteme`, rituels, intentions) et
l'apprentissage automatique local (`autoApprentissage` : nom, âge, révê,
anniversaire, promesses, et depuis peu les faits « retiens que… »).

````

## Prerequis

- **Node.js >= 22.5** (voir `.nvmrc` : 22). Requis pour le module natif
  `node:sqlite`, qui stocke les connaissances. Aucune dépendance native à
  compiler, donc `npm install` fonctionne partout.
- npm.
- (optionnel) Python 3 et `pip install -r requirements.txt` pour les outils `*.py`.

Pour régénérer le vocabulaire depuis des personas parquet :

```powershell
pip install -r requirements.txt
python extraire_savoir.py --ecrire --dossier "D:\donne pour fair apprendre a un ia"
python fusionner_vocabulaire.py --ecrire
Get-Content vocabulaire_ajouts.txt | Where-Object { $_ -and -not $_.StartsWith('#') } | Add-Content vocabulaire.txt
````

## Installation

```powershell
git clone <ton-depot> blamune
cd blamune
npm install
copy .env.example .env   # puis ajuster si besoin
npm start
```

Le serveur ecoute sur `http://localhost:8080` (ou `PORT`). Au demarrage, il charge automatiquement le fichier `.env` (sauf lorsque `NODE_ENV=test`).

## Construire le bot C++

Le bot local est recompile depuis `bot.cpp` avec :

```powershell
.\build_bot.ps1
```

ou depuis l'invite de commandes :

```cmd
build_bot.bat
```

Cela appelle :

```powershell
g++ -std=c++14 bot.cpp -o bot.exe -lwininet
```

Le projet utilise C++14 car la version MinGW de Dev-C++ ne supporte pas C++17.

`bot.exe` est ignore par git : un clone frais ne contient donc pas le
binaire. `ouvrir_bot.bat` le compile automatiquement au premier lancement
(il appelle `build_bot.ps1` si `bot.exe` est absent) et s'arrete avec un
message clair si la compilation echoue, au lieu de demarrer un serveur
qui ne pourra pas repondre.

`build_bot.ps1` renvoie un code de sortie non nul si la compilation echoue :
un script qui "reussit" en ayant produit aucun binaire ferait echouer la
detection plus tard, au pire moment.

## Configuration de l'IA

Le bot fonctionne **sans cle**. Pour activer la conversation intelligente :

| Fournisseur                          | `API_PROVIDER` | `API_URL`                                          | `API_MODEL` (exemple)                   |
| ------------------------------------ | -------------- | -------------------------------------------------- | --------------------------------------- |
| Google Gemini                        | `gemini`       | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.5-flash`                      |
| Groq                                 | `groq`         | `https://api.groq.com/openai/v1`                   | `llama-3.1-8b-instant`                  |
| OpenRouter                           | `openrouter`   | `https://openrouter.ai/api/v1`                     | `meta-llama/llama-3.1-8b-instruct:free` |
| Ollama (local, illimite)             | `ollama`       | `http://127.0.0.1:11434/v1`                        | `llama3.1`                              |
| NVIDIA NIM (credits gratuits)        | `nvidia`       | `https://integrate.api.nvidia.com/v1`              | `meta/llama-3.1-8b-instruct`            |
| Eden AI (passerelle, ~1 100 modeles) | `edenai`       | `https://api.edenai.run/v3`                        | `openai/gpt-4o-mini`                    |

Tous les fournisseurs `groq`, `openrouter`, `ollama`, `lmstudio`, `vllm`,
`mistral`, `deepseek`, `openai`, `nvidia`, `edenai` utilisent le format
**OpenAI** (`POST {API_URL}/chat/completions`). Renseigne `API_KEY` (sauf Ollama local).

Pour lister les modeles disponibles d'un fournisseur compatible OpenAI :

```bash
curl -s "{API_URL}/models" -H "Authorization: Bearer {API_KEY}"
```

## Variables d'environnement

Voir `.env.example` (commentaires complets). Principales :

- `API_PROVIDER`, `API_KEY`, `API_MODEL`, `API_MODELS`, `API_URL`, `API_MAX_TOKENS`, `API_TEMPERATURE`
- `MEMOIRE_EXTRACTION`, `RECHERCHE_WEB`, `EXTRACT_PAUSE_MS`, `RECHERCHE_WEB_AUTO`
- `CACHE_RECHERCHE_MS` — cache du chercheur web (defaut 30 min, 0 = desactive)
- `MAX_CONC`, `MAX_ATTENTE_MS`, `MAX_FILE` — plafond d'appels IA simultanes
  et file d'attente (refus net au-dela)
- `TENSION_FENETRE_MS`, `TENSION_SEUIL`, `TENSION_SEJOUR_MS` — mode eco sur 429
- `TENSION_PREEMPT_FILE`, `TENSION_PREEMPT_DEB`, `TENSION_PREEMPT_SEJOUR_MS` —
  eco pre-empt arme par la pression locale (defaut file 30, 3 debordements
  en fenetre 10 min, sejour 90 s)
- `TACHE_RESUME_MIN_MS`, `TACHE_EXTRACTION_MIN_MS` — throttle des taches
  de fond par utilisateur (defaut 10 min / 3 min)
- `CACHE_REPONSES_MS`, `CACHE_REPONSES_MOTS`, `CACHE_REPONSES_MAX` —
  cache de reponses du small talk (defaut 45 min, 12 mots, 200 entrees)
- `SEND_MAX_HEURE_TOUT` — plafond global des messages /send par heure
  (toutes IP confondues, defaut 720) : ceinture finale face a une attaque
  repartie qui respecterait chaque quota individuel
- `RATE_SEND_IP`, `RATE_SEND_UID`, `QUOTA_ATTENTE_MAX_MS`, `QUOTA_ATTENTE_MSG_MS`
- `ADMIN_PSEUDO`, `ADMIN_UID`
- `CF_KV_ACCOUNT_ID`, `CF_KV_NAMESPACE_ID`, `CF_KV_API_TOKEN`, `CF_KV_API_URL`,
  `STORAGE_SNAP_MIN_MS`
- `EMAIL_PROVIDER` (`brevo` ou `resend`), `EMAIL_API_KEY`, `EMAIL_FROM`,
  `EMAIL_FROM_NAME`, `PUBLIC_URL`
- `FREE_CAP_JOUR`, `PRO_CAP_JOUR`, `INVITE_CAP_JOUR` (quotas journaliers de messages)
- `FREE_TOKENS_JOUR`, `PRO_TOKENS_JOUR` (plafonds journaliers de tokens, tâches de fond incluses)
- `FREE_HISTORIQUE_MAX`, `PRO_HISTORIQUE_MAX` (historique conservé par compte)
- `DON_URL`, `STRIPE_PLUS_MENSUEL_URL`, `STRIPE_PLUS_ANNUEL_URL`,
  `STRIPE_WEBHOOK_SECRET` (dons et BLAMUNE Plus, facultatifs)
- `PORT`, `BLAMUNE_DATA_DIR`
- **Côté bot C++ local** (`bot.exe` lit l'environnement système, pas le `.env`) :
  `BLAMUNE_HOTE` — hôte de la version en ligne qu'un `bot.exe` appelle ;
  par défaut `blamune.onrender.com`. Utile pour pointer un bot compilé
  maison vers sa propre instance (test, auto-hébergement).

## Utilisation

Deux entrées existent :

- **Version web IA externe / serveur Node** : `npm start` ; fonctionne sans clé en mode local limité, mais l'IA conversationnelle complète nécessite `API_KEY`.
- **Version locale C++ sans clé** : `ouvrir_bot.bat` ou `.\serveur_bot.ps1` ;
  utilise `bot.exe` et `site/`. Au premier lancement, `ouvrir_bot.bat`
  compile `bot.exe` s'il est absent.

- Vitrine publique (tarifs, pitch) : `http://localhost:8080/`
- Application : `http://localhost:8080/app` — dons : `/soutenir`
- Admin : `http://localhost:8080/admin`
- Endpoints : `/ping`, `/health` (health check), `/send`, `/historique`,
  `/register`, `/login`, `/stats`...

## Tests

```powershell
npm test                          # tests d'integration (lance un vrai server.js + faux modele)
npm run test:unit                 # tests unitaires (node:test) : coherence + modules de lib/
python tests\bot_service.test.py  # service HTTP du bot (poignee de main, /health, /respond)
```

Le bot C++ est compile par la CI, pas par les tests ci-dessus. Le job
`bot-cpp` verifie **les deux branches plateforme** de `bot.cpp` :

| Branche  | Commande                                                        | Ce qu'elle couvre                                                        |
| -------- | --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `_WIN32` | `x86_64-w64-mingw32-g++-posix -std=c++14 -fsyntax-only bot.cpp` | toute l'implementation reelle : WinINet, appel en ligne, `pousserSavoir` |
| POSIX    | `g++ -std=c++14 -fsyntax-only bot.cpp`                          | ce que compile `Dockerfile.bot`                                          |

La branche POSIX ne contient que des stubs (`pousserSavoir` et
`appelerEnLigne` y sont vides) : verifier uniquement celle-ci laisserait
passer la moitie du fichier.

`tests/bot_service.test.py` reproduit le protocole d'invites de `bot.cpp`
avec un faux processus, sans avoir besoin du binaire. Les 24 tests
s'executent sous Windows et sous Linux : la couche de transport utilise
`socket.socketpair()` là où `select()` n'accepte pas les tubes, et shimme
`os.read()` le temps des tests qui lisent.

Verification du dossier de deploiement :

```powershell
python verifier_deploiement.py
```

## Outillage

| Outil                     | Role                                    | Etat                         |
| ------------------------- | --------------------------------------- | ---------------------------- |
| `npm run lint`            | ESLint (flat config) sur tout le JS     | **0 erreur, 0 warning**      |
| `.github/dependabot.yml`  | npm, pip, images Docker, actions GitHub | hebdomadaire                 |
| `prettier`                | `.prettierrc.json` + `.prettierignore`  | **appliqué à tout le dépôt** |
| `verifier_deploiement.py` | garde-fous de depot                     | tourne dans la CI            |

### Le cas prettier, en clair

La configuration a longtemps été décorative (le paquet n'était pas
installé, puis le code n'était pas passé sous la moulinette). C'est
réglé : le formatage est appliqué à tout le dépôt, un commit dédié à
chaque reprise de code pour ne pas masquer les refactorings dans
`git log -p`.

```bash
npm run format        # applique la configuration
npm run format:check  # signale les écarts sans les corriger
```

`.prettierignore` écarte les fichiers dont le format **est** la donnée
(`savoir.txt`, vocabulaires…), le Python, et les scripts Windows dont le
CRLF est imposé par `.editorconfig`. La CI ne bloque pas sur ce point :
un écart de formatage doit rester cosmétique, jamais un verrou qui
retarde un correctif.

### Dependabot

Ouvert chaque lundi sur cinq ecosystèmes : `npm`, `pip`, `Dockerfile`,
`Dockerfile.bot`, et les actions GitHub. Les patchs npm sont regroupés en un
seul lot — une PR par dépendance de sécurité, c'est du bruit qui retarde le
vrai merge.

Dependabot sait mettre à jour un épinglage par digest, ce qui compte ici :
les images Docker sont volontairement figées sur un digest (voir
[Deploiement](#deploiement)).

## Deploiement

### Stack cloud unifiee (latence minimale)

`docker-compose.yml` fait tourner **server.js + Ollama + bot.cpp sur un seul
serveur**. Les composants se parlent via le reseau Docker interne, donc aucun
aller-retour public n'est ajoute. Modele recommande : `qwen2.5:3b`, garde
chaud via `OLLAMA_KEEP_ALIVE=-1`.

```powershell
docker compose up -d
```

Voir [CLOUD.md](./CLOUD.md) pour le detail (choix du serveur, GPU, latence,
securite, limites).

### Render

`render.yaml` decrit le service (runtime Node, plan free). Renseigne
`CF_KV_ACCOUNT_ID`, `CF_KV_NAMESPACE_ID` et `CF_KV_API_TOKEN` dans le
dashboard (Environment), ainsi que les variables email si tu actives les
emails transactionnels. Voir `PUBLICATION.md`, `KEEPALIVE.md` et la section
« Capacite et couts » de `CLOUD.md`.

### Docker

```powershell
docker build -t blamune .
docker run -p 8080:8080 --env-file .env blamune
```

## Persistance

Deux couches indépendantes :

- **SQLite** (`savoir.db`) : source de vérité des connaissances. Clé
  normalisée en `PRIMARY KEY` (unicité garantie), transactions atomiques,
  mode `WAL`. `savoir.txt` n'est plus qu'un export lisible (git, bot local).
  Migration : `node migrer_savoir_sqlite.js` (automatique au 1er démarrage).
- **Cloudflare KV** (`storage.js`) : comptes, mémoires, historiques et
  sauvegarde cloud. Sans les trois variables `CF_KV_ACCOUNT_ID`,
  `CF_KV_NAMESPACE_ID` et `CF_KV_API_TOKEN`, ces données sont perdues à chaque
  redéploiement.

## Securite

- Mots de passe hashes (scrypt + sel).
- En-tetes de securite (CSP, X-Frame-Options, HSTS...).
- Fichiers sensibles (`comptes.json`, `config.json`...) servis en 404.
- Limitation de debit par IP et par utilisateur.
- Role admin configure via `ADMIN_PSEUDO` / `ADMIN_UID`.

**A lire avant une exposition publique : [SECURITY.md](./SECURITY.md).** Il
documente ce qui protege l'application et les points connus qui meritent
d'etre tranches.

Le compte `admin` est cree au premier demarrage. Son mot de passe vient de
`ADMIN_MDP`, ou est **genere aleatoirement et affiche une seule fois** dans
les journaux : il n'existe nulle part dans le depot. Voir `.env.example`
pour la mise en place sur Render.

Pour contribuer : [CONTRIBUTING.md](./CONTRIBUTING.md).

## Licence

MIT - voir [LICENSE](./LICENSE).
