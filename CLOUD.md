# BLAMUNE — Stack cloud unifiée (server.js + Ollama + bot.cpp)

Ce document décrit la déploiement où **les trois composants tournent sur un
seul serveur cloud**, ce qui est la configuration qui minimise la latence.

---

## 1. Architecture

```
Navigateur
    ↓  (1 seul aller-retour public)
┌──────────────────────────────────────────┐
│  Serveur cloud unique                     │
│                                          │
│   server.js  ──HTTP interne──►  Ollama   │  (qwen2.5:3b, GPU, modèle chaud)
│       │                                  │
│       └────HTTP interne──►  bot.cpp      │  (règles locales + apprentissage)
│                      (service sur :8090)│
└──────────────────────────────────────────┘
```

Tout est dans un seul `docker compose` : les conteneurs se parlent via le
réseau Docker interne. Aucun aller-retour ne sort de la machine.

`server.js` interroge **Ollama en priorité**. Si l'IA est indisponible ou trop
lente, il bascule sur le bot C++ local, puis sur `savoir.txt`. Le service bot
n'est donc appelé **qu'après un échec réel** : aucune latence ajoutée sur le
chemin nominal.

---

## 2. Ce qu'il faut pour le serveur

| Modèle 3b                 | RAM мини | GPU       | Sans GPU (CPU)            |
| ------------------------- | -------- | --------- | ------------------------- |
| `qwen2.5:3b` (recommandé) | 8 Go     | 4 Go VRAM | possible, 2 à 6 s/réponse |
| `llama3.2:3b`             | 8 Go     | 4 Go VRAM | possible, 2 à 6 s/réponse |
| `qwen2.5:7b`              | 16 Go    | 8 Go VRAM | 10 à 25 s/réponse         |

Sans GPU, un modèle 3b reste utilisable mais la latence augmente fortement.

---

## 3. Mise en place

```bash
# Sur le serveur cloud (Ubuntu avec GPU)
git clone <ton-depot> blamune
cd blamune

# 1. Vérifier que le GPU est visible par Docker
nvidia-smi
docker run --rm --gpus all ubuntu nvidia-smi

# 2. Démarrer toute la stack
docker compose up -d

# 3. Suivre les logs
docker compose logs -f
```

Au premier démarrage, `ollama-init` télécharge `qwen2.5:3b` et le préchauffe.
Le site répond sur le port `8080`.

Volumes nommés : `server_data` est monté sur `/data` (données du serveur,
`BLAMUNE_DATA_DIR=/data`), `bot_data` sur `/data` (données apprises du bot) et
`savoir_export` sur `/savoir` (export `savoir.txt` partagé). Le code reste
dans `/app` : `docker compose up -d --build` met vraiment l'image à jour sans
masquer les fichiers.

---

## 4. Optimisations de latence déjà appliquées

| Optimisation                 | Effet                                                                |
| ---------------------------- | -------------------------------------------------------------------- |
| `OLLAMA_KEEP_ALIVE=-1`       | le modèle ne se décharge jamais (sinon 5 à 20 s au premier message)  |
| `ollama-init`                | modèle téléchargé et chauffé avant le premier usage                  |
| réseau Docker interne        | pas d'aller-retour public entre composants                           |
| `API_MAX_TOKENS=512`         | réponses courtes = moins de tokens à générer                         |
| `OLLAMA_NUM_PARALLEL=1`      | évite de saturer une petite GPU                                      |
| cache LRU 5 min              | les messages récurrents (« salut », « merci ») ne relancent pas l'IA |
| bot local en secours         | si l'IA tombe, la réponse vient du C++ en quelques ms                |
| streaming SSE                | le visiteur voit le début de la réponse sans attendre la fin         |
| `RECHERCHE_WEB=0` par défaut | évite un appel outil inutile sur chaque message                      |

---

## 5. Variables d'environnement

Voir `.env.example`. Les essentielles côté cloud :

```env
API_PROVIDER=ollama
API_URL=http://ollama:11434/v1
API_MODEL=qwen2.5:3b
BOT_SERVICE_URL=http://bot:8090
CF_KV_ACCOUNT_ID=...
CF_KV_NAMESPACE_ID=...
CF_KV_API_TOKEN=...
```

---

## 6. Commandes utiles

```bash
docker compose ps                      # état des services
docker compose logs -f server          # journal du serveur
docker compose logs -f bot             # journal du bot C++
docker compose restart bot             # redémarrer le bot
docker compose down                    # tout arrêter
docker compose up -d --build           # reconstruire après modification
curl localhost:8080/ping               # test serveur
curl localhost:8099/health             # test bot (via docker exec)
```

Changer de modèle sans tout reconstruire :

```bash
# dans .env : OLLAMA_MODEL=llama3.2:3b
docker compose up -d ollama-init
```

---

## 7. Persistance des connaissances

La source de vérité est **SQLite** (`savoir.db`, module `savoir_db.js`).
`savoir.txt` n'est plus qu'un **export** : il reste versionné dans git, lu par
le bot Windows local, et inclus dans la sauvegarde.

| Risque                                            | Ce qui le règle                           |
| ------------------------------------------------- | ----------------------------------------- |
| Deux visiteurs apprennent en même temps           | transactions + `busy_timeout`, mode `WAL` |
| Un arrêt tronque le fichier                       | transactions atomiques (SQLite)           |
| Clé en double                                     | `cle_norm` en `PRIMARY KEY`               |
| Un export qui réordonne tout le fichier           | colonne `rang` (ordre préservé)           |
| Sauvegarde applicative (texte) d'une base binaire | la base est sauvegardée en **dump SQL**   |

Commandes utiles :

```bash
node migrer_savoir_sqlite.js --rapport   # diagnostic, aucune écriture
node migrer_savoir_sqlite.js             # migre savoir.txt -> savoir.db
```

Le serveur migre automatiquement au premier démarrage si la base est vide.

### Limite à connaître

SQLite ne se partage pas sur un système de fichiers réseau. Les conteneurs
`bot` et `server` sont donc sur le **même hôte Docker** et partagent un volume
nommé (`savoir_export`), pas la base elle-même :

- le serveur est le **seul écrivain** de la base ;
- il régénère `savoir.txt` dans le volume après chaque apprentissage ;
- le bot **lit** cet export au démarrage (`--savoir-dossier`).

Conséquence : le bot ne voit les nouvelles connaissances qu'après un
redémarrage de son conteneur :

```bash
docker compose restart bot
```

Le bot Windows local pousse ses connaissances vers `/savoir` (route
`POST /savoir`), donc son apprentissage arrive bien dans la base.

## 8. Sécurité

- Ollama est lié sur `127.0.0.1` : il **n'est jamais public**.
- Seul `server.js` est exposé sur le port `8080`.
- Le bot (`8090`) n'est joignable que depuis le réseau Docker interne.
- Les deux conteneurs tournent en **utilisateur non-root** (`node` pour le
  serveur, UID `10001` pour le bot) : un processus compromis ne peut pas
  écrire hors de `/data` et de `/savoir`.
- Les secrets (`.env.securise`, clés VAPID, Cloudflare KV, email) vivent dans `local/`,
  ignoré par git et exclu du contexte Docker. Ne les remontez jamais à la
  racine du dépôt.
- Si tu mets un reverse proxy devant `server.js`, ajoute HTTPS.
- Les mutations (`POST/PUT/PATCH/DELETE`) sont refusées si l'`Origin` est
  tierce ; le serveur à serveur (bot, curl) reste admis car il n'envoie pas
  d'`Origin`.

---

## 9. Limites connues

- **Le bot C++ apprend, mais uniquement des sujets valides.** Un mot n'est
  promu « mot-clé de catégorie » que s'il passe la validation
  (`motApprenable`) : longueur ≥ 4, pas de fragment de contraction
  (« j'aime » → « aime »), pas de verbe d'état (« j'habite » → « habite »),
  pas de chiffre ni de ponctuation. La promotion n'écrit **aucune
  affirmation** dans `savoir.txt` : l'entrée est persistée sous la forme
  `mot||categorie` (réponse vide), que le serveur ignore et que le bot ne
  prononce jamais. Une correction ultérieure
  (« non, X c'est Y ») vient la compléter normalement.
- **`bot.cpp` ne parle pas au réseau sous Linux.** La branche `appelerEnLigne`
  est un stub qui renvoie `""` : sur le cloud, c'est `server.js` qui gère le
  réseau, pas le bot.
- **Le bot est mono-utilisateur par instance.** Une seule session dexchange à
  la fois (un `stdin` / un `stdout`). Pour plusieurs utilisateurs simultanés,
  il faudrait une instance par session ou une refonte en bibliothèque.
- **512 Mo de RAM ne suffit pas.** Le plan gratuit Render ne peut pas faire
  tourner Ollama.

---

## 10. Persistance cloud : Cloudflare KV

Le stockage cloud (`storage.js`) place **toute** la sauvegarde applicative
dans une clé KV unique : `comptes.json`, `invites.json`, les `users/<uid>/*`,
et le dump SQL du savoir (`savoir.sql`, réimporté par la restauration).
Cloudflare KV est l'unique backend de persistance cloud.

Configuration : trois variables `CF_KV_ACCOUNT_ID`, `CF_KV_NAMESPACE_ID`,
`CF_KV_API_TOKEN` (dashboard Cloudflare → Workers & Pages → KV). Sans elles,
le serveur reste en mode local et perd tout à chaque redéploiement Render.

- **Capacité** : l'offre gratuite Cloudflare KV donne 1 Go de stockage et des
  valeurs jusqu'à 25 Mo, très au-dessus du snapshot actuel (savoir + quelques
  historiques). Les écritures sont différées (~3 s) et le snapshot complet est
  reconstruit au plus une fois par minute (`STORAGE_SNAP_MIN_MS`).
- **Surveillance** : `/stats` porte le bloc `sauvegarde` (dernière réussite,
  taille envoyée, `nbEchecs`). Un échec remonte dans `logs/erreurs.log`.
  `/admin/backup` télécharge la sauvegarde complète et `POST /admin/restore`
  la remet sur une instance redéployée.

---

## 11. Capacité et coûts réels (avant facturation)

Chiffres honnêtes, à relire avant d'ouvrir des abonnements payants. Le
service reste gratuit (dons facultatifs) ; BLAMUNE Plus est à 4,99 €/mois
ou 39 €/an TTC, encaissé par Stripe (frais carte indicatifs ~1,5 % + 0,25 €
par paiement en zone euro, à revérifier).

### Hébergement

| Option                | Coût               | Limite réelle                                                                                                                                                                                                                                                                                   |
| --------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Render Free           | 0 $                | 512 Mo RAM, mise en veille après ~15 min sans requête, réveil 30–60 s. Keepalive GitHub Actions **peu fiable** (cron observé toutes les 8–25 h, workflows désactivés après 60 jours d'inactivité) ; un moniteur externe (UptimeRobot/cron-job.org) est nécessaire pour une vraie disponibilité. |
| Render Starter        | ~7 $/mois          | Pas de mise en veille, 512 Mo ; c'est le minimum crédible pour un service payant.                                                                                                                                                                                                               |
| VPS (1–2 Go)          | ~5–10 €/mois       | Contrôle total, mais il faut administrer OS, TLS, sauvegardes et supervision.                                                                                                                                                                                                                   |
| Stack Docker + Ollama | 0 € logiciel + GPU | 8 Go RAM / 4 Go VRAM minimum ; pas rentable sur Render Free.                                                                                                                                                                                                                                    |

### IA

- **Groq** : offre gratuite ~30 requêtes/min (modèles GPT-OSS), suffisante
  pour un petit cercle, sans garantie de débit.
- **Gemini** : quota gratuit par clé, à surveiller (429 en cascade) ; les
  clés de secours `API_KEYS` multiplient le quota.
- **Pollinations** : sans clé, ~1 réponse / 30 s par IP de sortie — filet de
  secours, pas une capacité de production.
- **Tokens** : `lib/compteur_tokens.js` mesure entrée/sortie par utilisateur
  (fenêtre 60 s + total du jour), exposé dans `/stats` et `/health`. Avec
  `API_MAX_TOKENS=512` et un budget d'entrée ~5 000 tokens, un message coûte
  typiquement quelques milliers de tokens d'entrée et quelques centaines en
  sortie. À titre d'ordre de grandeur, sur une API payante à ~0,15 $/M
  d'entrée et ~0,60 $/M de sortie, 1 000 messages représentent ~1–2 $ : un
  abonnement BLAMUNE Plus à 4,99 €/mois (ou 39 €/an) reste rentable tant que
  la consommation moyenne reste sous ~2 000–3 000 messages/mois par abonné,
  avant frais Stripe et hébergement. Ces tarifs fournisseurs doivent être
  revérifiés avant lancement ; le compteur permet de les confronter à la
  réalité.
- **Quotas par plan** : `FREE_CAP_JOUR` (défaut 100 messages/jour) et
  `PRO_CAP_JOUR` (défaut 1 000) bornent l'usage ; `INVITE_CAP_JOUR` (80)
  borne les invités. `FREE_TOKENS_JOUR` (défaut 500 000 tokens/jour) et
  `PRO_TOKENS_JOUR` (défaut 5 000 000) bornent le budget réel de tokens
  (entrée + sortie, tâches de fond rattachées à l'uid incluses ; les invités
  sont comptés sous le plafond gratuit). L'état journalier est persisté dans
  Cloudflare KV (`tokensJour`) et remis à zéro à minuit UTC. Le mode EGO
  injecte le profil et le résumé des échanges anciens uniquement pour
  BLAMUNE Plus ; l'offre gratuite garde le prompt EGO générique. Un plan
  BLAMUNE Plus expiré retombe automatiquement
  sur le quota gratuit. `FREE_HISTORIQUE_MAX` (2 000) et
  `PRO_HISTORIQUE_MAX` (10 000) bornent l'historique conservé par compte.
  En cas de file saturée, BLAMUNE Plus passe avant les comptes gratuits
  (sans jamais bloquer ces derniers).

### Emails transactionnels

Brevo et Resend ont une offre gratuite limitée (quelques centaines d'emails
par jour) suffisante pour les réinitialisations et vérifications. Sans
`EMAIL_API_KEY`, aucun email ne part : à configurer avant d'annoncer la
récupération de mot de passe.
