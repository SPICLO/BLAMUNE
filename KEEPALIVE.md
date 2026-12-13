# BLAMUNE - Keep-Alive (supprime les interruptions)

## Probleme

Render.com met le service gratuit en veille apres environ 15 minutes sans
requete entrante. Au reveil, la premiere requete met 5 a 30 secondes a
repondre : le visiteur croit que le site est casse.

## Ce qui est deja en place

Deux rappel automatiques. Aucun compte a creer.

| Mecanisme      | Ou                                         | Garantit                                                       |
| -------------- | ------------------------------------------ | -------------------------------------------------------------- |
| Rappel interne | `lib/keepalive.js`, cable dans `server.js` | Maintient l'instance eveillee **tant que le processus tourne** |
| Rappel externe | `.github/workflows/keepalive.yml`          | Maintient **et reveille** l'instance                           |

### Rappel interne

Toutes les 2 min 30 (et une fois au demarrage), le serveur appelle sa propre
route `/health`, **meme si des visiteurs sont connectes** : une connexion
n'est jamais fermee par le client, s'en servir comme condition arretait le
rappel pour de bon des qu'un onglet avait ete ouvert.

Pour le desactiver (developpement, tests) : `KEEPALIVE=0`. **En production,
ne jamais la mettre a 0** : c'est le seul mecanisme qui tourne sans
dependre d'un tiers.

### Rappel externe

Workflow GitHub Actions planifie (deux crons : toutes les 5 minutes, et toutes
les 6 heures en secours), avec cinq tentatives espacees de 15 secondes
(`--retry-all-errors` rejoue aussi les 502/503 du reveil). Il se reprogramme a
chaque push sur `main`.

Pour changer l'URL : **Settings > Secrets and variables > Actions >
Variables > BLAMUNE_URL**. Sans elle, le repli est
`https://blamune.onrender.com`. Une variable `KEEPALIVE_URL` (facultative) fait
pinger un second service en fin de job.

## Deux limites, dites franchement

**Le rappel interne ne reveille pas une instance arretee.** Un minuteur
interne ne s'execute pas quand le processus dort. C'est le rappel externe
qui fait les deux offices, et lui seul.

**Le rappel externe n'est PAS fiable, et on l'a mesure.** En pratique, le
cron de 5 minutes ne passe qu'une fois toutes les 8 a 25 heures (historique
GitHub Actions observe). Causes : GitHub ne garantit pas la ponctualite des
crons, et **desactive purement et simplement les workflows planifies d'un
depot inactif depuis 60 jours**. Le rappel interne continue de tourner, mais
l'externe, lui, ne part plus - et c'est le seul qui reveille une instance
endormie.

**Conclusion : garder GitHub Actions comme filet, mais ajouter un service de
monitoring dedie** (gratuit, 2 a 5 minutes) pour une vraie regularite. Un
moniteur qui pointe regulierement est la seule solution fiable sur l'offre
gratuite de Render.

## Option externe, pour aller plus loin

### UptimeRobot (le plus fiable)

1. Compte gratuit sur <https://uptimerobot.com>
2. **Add New Monitor** -> type **HTTP(s)**
3. URL : `https://TON_URL_ON_RENDER/health`
4. Intervalle : **5 minutes** (minimum du plan gratuit)

### cron-job.org (intervalle plus court)

1. Compte gratuit sur <https://cron-job.org>
2. **Create schedule** -> URL `https://TON_URL_ON_RENDER/health`
3. Intervalle : **Every 2 minutes**, methode **GET**

### Render payant (~7 $/mois)

Zero delai, service toujours actif. Supprime la question.

## Verification

1. Ouvre <https://blamune.onrender.com/health> : doit repondre `{"ok":true,...}`
2. Regarde les executions du workflow : `Actions > Keep-alive` (onglet GitHub).
   Un ecart de plus d'**1 heure** entre deux executions = le monitoring GitHub
   ne fait pas le travail, il faut le service externe ci-dessus.
3. Attends 20 minutes sans interaction, recharge, envoie un message : la
   reponse doit etre immediate.
4. Si l'instance redemarre souvent, `uptime` dans `/health` le montre : un
   uptime en minutes apres des heures d'inactivite = l'instance a ete endormie
   et reveillee par un visiteur.

Verification automatique de l'ecart des executions :

```
gh api repos/SPICLO/BLAMUNE/actions/workflows/keepalive.yml/runs?per_page=10
```
