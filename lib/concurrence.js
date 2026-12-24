// =====================================================================
//  Limiteur de concurrence IA + file d'attente equitable
// =====================================================================
//  Le probleme que ce module coupe : plusieurs visiteurs qui envoient un
//  message au MÊME instant envoient tous ensemble leur appel au pool IA.
//  Meme en respectant les limites par IP/utilisateur (30/min, 20/min),
//  une rafale de 8 echanges simultanes cree 8 appels concurrents et
//  provoque des 429 en chaine arbitraires (quand le fournisseur ecrase
//  les bandes-par-minute en prediction de charge).
//
//  Le principe : un semaphore comptant les appels IA EN COURS. Audela
//  de MAX_CONC places, les suivants sont marques dans UNE FILE ordonnee
//  (premier arrive, premier servi) et partent des qu'une place se libere.
//  Si l'attente depasse MAX_ATTENTE_MS, on laisse passer le demandeur
//  (fail-open, on ne fait JAMAIS perdre un message) et on compte un
//  "debordement" pour /admin : la file sert a lisser, pas a bloquer.
//
//  Client : pendant l'attente il voit ses points de suspension habituels
//  (la bulle d'echo est deja affichee avant le premier jeton) ; et la
//  ligne :diag du flux SSE porte le temps attendu en file.
//
//  Invocation : lib/routes/send.js attend une place juste AUTOUR de
//  l'appel au modele (la ressource rare), pas pendant la recherche web
//  (reseau du serveur, pas quota de pool). Singleton volontaire, comme
//  lib/rate_limit.js : un comptage honnete pour tout le processus.
// =====================================================================
'use strict';

let max = parseInt(process.env.MAX_CONC || '', 10) || 3; // places simultanees
let MAX_ATTENTE_MS = parseInt(process.env.MAX_ATTENTE_MS || '', 10) || 10000;
// Plafond de la file d'attente : au-dela, le demandeur est REFUSE net
// (la route repond un 429 honnete). Sans lui, une attaque repartie sur
// beaucoup d'IP ferait grandir la file sans borne ; avec lui, la file
// reste une source de lisser modeste et bornée en memoire.
let MAX_FILE = parseInt(process.env.MAX_FILE || '', 10) || 200;

// Fenetre des debordements recents (10 min) : memore courte qui ramassage
// la pression locale pour l'eco preemptif, sans cacher les debordements
// du jour (compteur separe, tenu au-dessus).
const DEBORDS_FENETRE_MS = 10 * 60 * 1000;
const debords = [];

function purgerDebords(instant) {
  while (debords.length && debords[0] < instant - DEBORDS_FENETRE_MS) debords.shift();
}

// FIFO : { resolve, annuler, prioritaire } dans l'ordre d'arrivee.
// Les abonnes BLAMUNE Plus (prioritaire) doublent les demandeurs gratuits
// en attente, sans jamais passer devant un autre abonne.
const file = [];
let enCours = 0;
// Debordements : demandeurs passes par manque de place (fail-open).
let debordements = 0;
let jourDebordements = null;
let debordementsJour = 0;

function jourDe(instant) {
  return new Date(instant).toISOString().slice(0, 10);
}

function nouvellePlace() {
  const place = {
    libre: false,
    attenteMs: 0,
    liberrer() {
      if (place.libre) return; // idempotent : jamais une double liberte
      place.libre = true;
      enCours = Math.max(0, enCours - 1);
      pomper();
    }
  };
  enCours++;
  return place;
}

// Sert la file tant que des places sont libres : premier arrive, premier
// servi. Un setTimeout apres corps de file ne peut pas doubler (l'entree
// est retiree de la file AVANT resolve ; JS single-thread rend le reste
// de file stable entre pomper et le prochain timer).
function pomper() {
  while (enCours < max && file.length) {
    const entree = file.shift();
    clearTimeout(entree.annuler);
    const place = nouvellePlace();
    place.attenteMs = entree.depuis ? Date.now() - entree.depuis : 0;
    entree.resolve(place);
  }
}

/** Resolve TOUJOURS une place : reelle (attente terminee) ou fantome
 *  (debordement, apres MAX_ATTENTE_MS d'attente) ; jamais null, pour que
 *  le finally de l'appelant reste uniforme. */
function demanderPlace(instant, prioritaire) {
  const epoch = instant || Date.now();
  if (enCours < max) return Promise.resolve(nouvellePlace());
  return new Promise((resolve) => {
    const entree = { resolve, annuler: null, depuis: epoch, prioritaire: !!prioritaire };
    entree.annuler = setTimeout(() => {
      const i = file.indexOf(entree);
      if (i >= 0) file.splice(i, 1);
      // Fail-open : le demandeur part sans place reelle. Resolve d'un
      // fantome : libre des la naissance, liberrer() no-op, marqueur
      // `debordement` pour le :diag du routeur — jamais null, le finally
      // de l'appelant reste uniforme.
      debordements++;
      const jour = jourDe(Date.now());
      if (jour !== jourDebordements) {
        jourDebordements = jour;
        debordementsJour = 0;
      }
      debordementsJour++;
      // Fenetre recente des debordements : le signal dont le mode eco
      // PREEMPTIF s'arme (lib/tension.js) avant que le fournisseur ne
      // reponde 429.
      debords.push(Date.now());
      purgerDebords(Date.now());
      resolve({ libre: true, debordement: true, attenteMs: Date.now() - epoch, liberrer() {} });
    }, MAX_ATTENTE_MS);
    if (entree.prioritaire) {
      // Apres les autres prioritaires, avant les gratuits.
      let i = file.length;
      while (i > 0 && !file[i - 1].prioritaire) i--;
      file.splice(i, 0, entree);
    } else {
      file.push(entree);
    }
  });
}

/** Reglage de test (et survie si MAX_CONC fonctionne deja). */
function configurer(opts) {
  if (!opts) return;
  if (opts.max && opts.max >= 1) max = opts.max;
  if (opts.attenteMs !== undefined && opts.attenteMs >= 0) MAX_ATTENTE_MS = opts.attenteMs;
  if (opts.maxFile && opts.maxFile >= 1) MAX_FILE = opts.maxFile;
}

/** REFUS A L'ADMISSION : vrai quand on ne peut PLUS garantir une place ni
 *  une attente raisonnable (places occupees ET file pleines). La route
 *  /send l'appelle AVANT d'ouvrir le flux SSE : un 429 JSON reste alors
 *  possible (apres res.flushHeaders il n'y a plus de 429 honnete a donner).
 *  demanderPlace garde son fail-open pour un demandeur qui aurait passe
 *  ce controle a un cheveu pres (course de quelques ms) : jamais un
 *  message legitime n'est perdu a cause du plafond. */
function filePleine(prioritaire) {
  // Un abonne prioritaire garde une marge (plafond double) : la file ne
  // doit pas lui fermer la porte au meme seuil qu'un visiteur gratuit.
  const limite = prioritaire ? MAX_FILE * 2 : MAX_FILE;
  return enCours >= max && file.length >= limite;
}

/** Etat lisible pour /admin et /health. */
function etat() {
  return {
    max,
    enCours,
    file: file.length,
    maxFile: MAX_FILE,
    attenteMaxMs: MAX_ATTENTE_MS,
    debordements,
    debordementsJour,
    debordementsFenetre: debords.length
  };
}

/** Remise a zero pour les tests (etats + file, timers des tests purges). */
function reinitialiser() {
  for (const entree of file.splice(0)) clearTimeout(entree.annuler);
  enCours = 0;
  debordements = 0;
  jourDebordements = null;
  debordementsJour = 0;
  debords.length = 0;
  MAX_FILE = parseInt(process.env.MAX_FILE || '', 10) || 200;
}

module.exports = { demanderPlace, filePleine, configurer, etat, reinitialiser };
