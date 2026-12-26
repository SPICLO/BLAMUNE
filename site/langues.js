// =====================================================================
//  I18N du site (fr, en, es, ar, ht)
// =====================================================================
//  Le bot parle deja plusieurs langues ; les boutons et menus du site aussi.
//  Principe VOLONTAIREMENT petit :
//   - un dictionnaire par langue, une cle par texte de l'INTERFACE.
//     Les NIEMES textes du chat ne traduisent pas ici : c'est le bot
//     qui choisit sa langue (regle deja en place dans les prompts).
//   - la cle par defaut EST la phrase francaise : t('En ligne') renvoie
//     le texte FR si la langue n'a pas la cle (ou si le module manque).
//  Langue choisie : localStorage 'blamune_langue' ; sinon le creole
//  haitien (ht), langue par defaut du site. Le choix persiste.
//  Arabe : la direction passe a RTL (document.dir), le CSS le supporte
//  via les proprietes sans gauche/droite.
// =====================================================================
'use strict';

(function () {
  var CLE = 'blamune_langue';

  var DICT = {
    // Le francais n'a pas besoin de traduction : la cle EST le texte
    // francais. Une exception : les cles symboliques (ex. JournalNote),
    // dont la cle n'est pas une phrase lisible. Elles ont donc leur
    // entree ici, avec les accents.
    fr: {
      JournalNote:
        "Des nombres seulement : ce que des visiteurs confient au bot reste privé. Ici, on célèbre le volume de ce qu'il apprend, jamais le contenu."
    },
    en: {
      /* ecran d'authentification */
      'Bienvenue sur BLAMUNE': 'Welcome to BLAMUNE',
      'Connecte-toi pour garder ton historique et personnaliser ton experience.':
        'Log in to keep your history and personalise your experience.',
      'Ton email': 'Your email',
      'Mot de passe': 'Password',
      'Se connecter': 'Log in',
      'Pas encore de compte ?': 'No account yet?',
      'Creer un compte': 'Create an account',
      'Choisis un pseudo': 'Choose a username',
      'Choisis un mot de passe': 'Choose a password',
      'Creer mon compte': 'Create my account',
      'Deja un compte ?': 'Already have an account?',
      ou: 'or',
      "Continuer en tant qu'invite": 'Continue as guest',
      "L'invite ne sauvegarde pas tes messages.": 'The guest mode does not save your messages.',
      'Connexion reussie !': 'Logged in!',
      /* header / statut */
      'En ligne': 'Online',
      'Demarrage...': 'Starting...',
      'Hors ligne': 'Offline',
      'Reflechit...': 'Thinking...',
      'Serveur injoignable': 'Server unreachable',
      'Serveur BLAMUNE injoignable. Envoyer ton message a un service tiers (text.pollinations.ai) sans cle ? Il peut etre indisponible ou conserver tes donnees.':
        'BLAMUNE server unreachable. Send your message to a third-party service (text.pollinations.ai) without a key? It may be unavailable or retain your data.',
      'Statut inconnu': 'Unknown status',
      Rechercher: 'Search',
      Notifications: 'Notifications',
      Export: 'Export',
      Clair: 'Light',
      Sombre: 'Dark',
      Deconnexion: 'Log out',
      Quitter: 'Leave',
      'Mode invite': 'Guest mode',
      'Mon profil': 'My profile',
      Fermer: 'Close',
      Installer: 'Install',
      "Installer l'application sur cet appareil": 'Install the app on this device',
      'Installer BLAMUNE': 'Install BLAMUNE',
      'Ouvrir dans Chrome': 'Open in Chrome',
      "Acces direct depuis ton ecran d'accueil, comme une app.":
        'Direct access from your home screen, like an app.',
      Partager: 'Share',
      "Sur l'ecran d'accueil": 'Add to Home Screen',
      "Sur iPhone : bouton Partager, puis Sur l'ecran d'accueil.":
        'On iPhone: Share button, then Add to Home Screen.',
      "Dans le menu du navigateur : Installer l'application ou Ajouter a l'ecran d'accueil.":
        'In the browser menu: Install app or Add to Home Screen.',
      'Application installee.': 'App installed.',
      'Ouvre ce lien dans Chrome (Android) ou Safari (iPhone) : le navigateur integre a une application ne peut pas installer BLAMUNE.':
        'Open this link in Chrome (Android) or Safari (iPhone): an in-app browser cannot install BLAMUNE.',
      "Sur iPhone, seul Safari installe l'application : ouvre cette page dans Safari, bouton Partager, puis Sur l'ecran d'accueil.":
        'On iPhone, only Safari can install the app: open this page in Safari, tap Share, then Add to Home Screen.',
      "Dans Chrome : menu ⋮ en haut a droite, puis Installer l'application (ou Ajouter a l'ecran d'accueil).":
        'In Chrome: menu ⋮ at the top right, then Install app (or Add to Home screen).',
      "Dans la barre d'adresse : icone Installer, ou menu ⋮ puis Installer BLAMUNE.":
        'In the address bar: Install icon, or menu ⋮ then Install BLAMUNE.',
      'Activer les notifications': 'Enable notifications',
      'Notifications OK': 'Notifications on',
      'Notifications activees : BLAMUNE pourra t ecrire meme quand le site est ferme.':
        'Notifications enabled: BLAMUNE can write to you even when the site is closed.',
      'Notifications refusees — active-les dans les reglages du site si tu changes d avis.':
        'Notifications denied — enable them in the site settings if you change your mind.',
      "Les notifications n'ont pas pu s activer sur cet appareil.":
        'Notifications could not be enabled on this device.',
      /* ecran profil */
      'Ce que BLAMUNE sait de toi': 'What BLAMUNE knows about you',
      Enregistrer: 'Save',
      'Tout oublier': 'Forget everything',
      'Supprimer mon compte': 'Delete my account',
      'Supprimer definitivement': 'Delete permanently',
      Annuler: 'Cancel',
      'Cette action efface definitivement ton compte, tes messages et tout ce que BLAMUNE a retenu. Elle est irreversible.':
        'This permanently deletes your account, your messages and everything BLAMUNE remembers. It cannot be undone.',
      'Compte supprime. A bientot.': 'Account deleted. See you soon.',
      'Suppression impossible pour le moment.': 'Deletion is unavailable right now.',
      /* liens legaux (auth + profil) */
      'En continuant, tu acceptes les': 'By continuing, you accept the',
      "conditions d'utilisation": 'terms of use',
      'et la': 'and the',
      'politique de confidentialité': 'privacy policy',
      Confidentialité: 'Privacy',
      Cookies: 'Cookies',
      "Conditions d'utilisation": 'Terms of use',
      'Profil sauvegarde.': 'Profile saved.',
      "Certains champs n'ont pas pu etre enregistres.": 'Some fields could not be saved.',
      'Profil oublie.': 'Profile forgotten.',
      /* signalement d'une reponse IA (exigence Google Play) */
      Signaler: 'Report',
      'Signaler cette reponse': 'Report this reply',
      'Motif du signalement': 'Reason for reporting',
      'Contenu dangereux': 'Dangerous content',
      Harcelement: 'Harassment',
      'Fausse information': 'False information',
      Autre: 'Other',
      Envoyer: 'Send',
      'Signalement envoye. Merci.': 'Report sent. Thank you.',
      'Signalement impossible pour le moment.': 'Reporting is unavailable right now.',
      'Charger le profil...': 'Loading profile...',
      'Rien, pour le moment. BLAMUNE apprend en te parlant.':
        'Nothing yet. BLAMUNE learns by talking with you.',
      /* badge de comptage du panneau profil */
      'Aucun souvenir': 'No memories yet',
      souvenir: 'memory',
      souvenirs: 'memories',
      'Mots favoris': 'Favourite words',
      'Aime pas': 'Dislikes',
      Genre: 'Gender',
      Reve: 'Dream',
      Hobby: 'Hobby',
      Sport: 'Sport',
      Musique: 'Music',
      /* profil : champs + boutons */
      Nom: 'Name',
      Prenom: 'First name',
      Age: 'Age',
      Ville: 'City',
      Metier: 'Job',
      Gouts: 'Likes',
      'Anniversaire (JJ-MM)': 'Birthday (DD-MM)',
      'Effacer tout ce que BLAMUNE a retenu de toi ?':
        'Erase everything BLAMUNE remembers about you?',
      'Profil indisponible pour le moment.': 'Profile unavailable right now.',
      /* oubli cible d'un champ + apprentissage automatique */
      'Oublier ce champ': 'Forget this field',
      'Oublier ce souvenir ?': 'Forget this memory?',
      'Souvenir oublie.': 'Memory forgotten.',
      'Apprendre automatiquement': 'Learn automatically',
      'BLAMUNE retient ce que tu racontes. Les consignes explicites marchent toujours.':
        'BLAMUNE remembers what you tell it. Explicit instructions always work.',
      'Ce reglage demande un compte : une invitation n a pas de profil enregistre.':
        'This setting needs an account: an invitation has no saved profile.',
      'Reglage indisponible pour le moment : reessaie dans un instant.':
        'Setting unavailable right now: try again in a moment.',
      'Apprentissage automatique active.': 'Automatic learning on.',
      'Apprentissage automatique coupe.': 'Automatic learning off.',
      'Reglage impossible pour le moment.': 'Setting unavailable right now.',
      /* champs du profil complet (cles du bot humanisees) */
      'Plat prefere': 'Favourite dish',
      'Passe-temps': 'Hobby',
      'Serie ou film': 'Series or film',
      'Ce que tu aimes': 'What you like',
      'Ce que tu n aimes pas': "What you don't like",
      /* panneau apparence */
      Apparence: 'Appearance',
      'Avatar, couleur et taille du texte': 'Avatar, colour and text size',
      'Avatar de BLAMUNE': 'BLAMUNE avatar',
      'Avatar Repos': 'Resting avatar',
      'Avatar Anime': 'Animated avatar',
      'Couleur d accent': 'Accent colour',
      Ciel: 'Sky',
      Ambre: 'Amber',
      Rose: 'Pink',
      Vert: 'Green',
      Violet: 'Purple',
      'Taille du texte': 'Text size',
      Normal: 'Normal',
      Grand: 'Large',
      'Tres grand': 'Extra large',
      /* voix */
      'Lire a voix haute': 'Read aloud',
      '▶ lire': '▶ read',
      '⏹ stop': '⏹ stop',
      /* selecteur de langue */
      Langue: 'Language',
      /* statuts divers */
      'Passer en mode sombre': 'Switch to dark mode',
      'Passer en mode clair': 'Switch to light mode',
      'Retirer la photo': 'Remove the photo',
      'Envoyer une photo': 'Send a photo',
      'Envoyer (Entrée)': 'Send (Enter)',
      "Voir ce que BLAMUNE enregistre sur toi (et l'oublier)":
        'See what BLAMUNE remembers about you (and forget it)',
      "Rechercher dans l'historique": 'Search your history',
      'Recevoir les messages de BLAMUNE hors du site':
        "Receive BLAMUNE's messages outside the site",
      "Exporter l'historique (fichier texte, il reste chez toi)":
        'Export your history (text file, it stays with you)',
      'Revenir au fil de la conversation': 'Back to the conversation',
      'Autres actions': 'Other actions',
      'Mode vocal : dicter tes messages et entendre les reponses':
        'Voice mode: dictate your messages and hear the replies',
      'Mode vocal': 'Voice mode',
      Conversation: 'Conversation',
      'Aller au contenu principal': 'Skip to main content',
      /* page journal.html (liens + libelles des cartes) */
      'Journal du bot': 'Bot journal',
      'Les bonnes surprises du jour': "Today's good surprises",
      JournalNote:
        'Numbers only: what visitors tell the bot stays private. Here we celebrate how much it learns, never the content.',
      'faits appris au total': 'facts learned in total',
      'appris cette semaine': 'learned this week',
      'messages échangés': 'messages exchanged',
      'réponses notées 👍/👎': 'answers rated 👍/👎',
      'réponses jugées bonnes': 'answers rated good',
      "jours d'activité": 'active days',
      'membres inscrits': 'registered members',
      'Journal indisponible pour le moment.': 'Journal unavailable right now.',
      '← Discuter avec BLAMUNE': '← Chat with BLAMUNE',
      Journal: 'Journal',
      "Voir le journal public du bot (ce qu'il apprend, en chiffres)":
        "See the bot's public journal (what it learns, in numbers)",
      /* recherche + bas de page */
      'Retrouver une phrase de ton historique...': 'Find a sentence from your history...',
      'Écris un message...': 'Write a message...',
      'Pas de resultat.': 'No result.',
      'Aucun message transporte avant la connexion.': '',
      'Mot de passe oublie ?': 'Forgot password?',
      'Entre ton email : un lien de reinitialisation te sera envoye.':
        'Enter your email: a reset link will be sent to you.',
      'Envoyer le lien': 'Send link',
      'Retour a la connexion': 'Back to login',
      CGV: 'Terms of Sale',
      'Mentions légales': 'Legal notice',
      'Soutenir BLAMUNE': 'Support BLAMUNE',
      'gratuit, dons facultatifs': 'free, donations optional',
      'Passer à BLAMUNE Plus': 'Get BLAMUNE Plus',
      'Offre annuelle': 'Annual plan'
    },
    es: {
      'Bienvenue sur BLAMUNE': 'Bienvenido a BLAMUNE',
      'Connecte-toi pour garder ton historique et personnaliser ton experience.':
        'Inicia sesion para guardar tu historial y personalizar tu experiencia.',
      'Ton email': 'Tu correo',
      'Mot de passe': 'Contraseña',
      'Se connecter': 'Iniciar sesion',
      'Pas encore de compte ?': '¿Aun sin cuenta?',
      'Creer un compte': 'Crear una cuenta',
      'Choisis un pseudo': 'Elige un seudónimo',
      'Choisis un mot de passe': 'Elige una contraseña',
      'Creer mon compte': 'Crear mi cuenta',
      'Deja un compte ?': '¿Ya tienes cuenta?',
      ou: 'o',
      "Continuer en tant qu'invite": 'Continuar como invitado',
      "L'invite ne sauvegarde pas tes messages.": 'El modo invitado no guarda tus mensajes.',
      'Connexion reussie !': '¡Sesion iniciada!',
      'En ligne': 'En linea',
      'Demarrage...': 'Arrancando...',
      'Hors ligne': 'Desconectado',
      'Reflechit...': 'Pensando...',
      'Serveur injoignable': 'Servidor inaccesible',
      'Serveur BLAMUNE injoignable. Envoyer ton message a un service tiers (text.pollinations.ai) sans cle ? Il peut etre indisponible ou conserver tes donnees.':
        'Servidor BLAMUNE inaccesible. ¿Enviar tu mensaje a un servicio externo (text.pollinations.ai) sin clave? Puede no estar disponible o conservar tus datos.',
      'Statut inconnu': 'Estado desconocido',
      Rechercher: 'Buscar',
      Notifications: 'Notificaciones',
      Export: 'Exportar',
      Clair: 'Claro',
      Sombre: 'Oscuro',
      Deconnexion: 'Salir',
      Quitter: 'Salir',
      'Mode invite': 'Modo invitado',
      'Mon profil': 'Mi perfil',
      Fermer: 'Cerrar',
      Installer: 'Instalar',
      "Installer l'application sur cet appareil": 'Instalar la aplicacion en este dispositivo',
      'Installer BLAMUNE': 'Instalar BLAMUNE',
      'Ouvrir dans Chrome': 'Abrir en Chrome',
      "Acces direct depuis ton ecran d'accueil, comme une app.":
        'Acceso directo desde tu pantalla de inicio, como una app.',
      Partager: 'Compartir',
      "Sur l'ecran d'accueil": 'Anadir a pantalla de inicio',
      "Sur iPhone : bouton Partager, puis Sur l'ecran d'accueil.":
        'En iPhone: boton Compartir y luego Anadir a pantalla de inicio.',
      "Dans le menu du navigateur : Installer l'application ou Ajouter a l'ecran d'accueil.":
        'En el menu del navegador: Instalar aplicacion o Anadir a pantalla de inicio.',
      'Application installee.': 'Aplicacion instalada.',
      'Ouvre ce lien dans Chrome (Android) ou Safari (iPhone) : le navigateur integre a une application ne peut pas installer BLAMUNE.':
        'Abre este enlace en Chrome (Android) o Safari (iPhone): el navegador integrado en una aplicacion no puede instalar BLAMUNE.',
      "Sur iPhone, seul Safari installe l'application : ouvre cette page dans Safari, bouton Partager, puis Sur l'ecran d'accueil.":
        'En iPhone, solo Safari instala la aplicacion: abre esta pagina en Safari, boton Compartir y luego Anadir a pantalla de inicio.',
      "Dans Chrome : menu ⋮ en haut a droite, puis Installer l'application (ou Ajouter a l'ecran d'accueil).":
        'En Chrome: menu ⋮ arriba a la derecha, luego Instalar aplicacion (o Anadir a pantalla de inicio).',
      "Dans la barre d'adresse : icone Installer, ou menu ⋮ puis Installer BLAMUNE.":
        'En la barra de direcciones: icono Instalar, o menu ⋮ y luego Instalar BLAMUNE.',
      'Activer les notifications': 'Activar notificaciones',
      'Notifications OK': 'Notificaciones activadas',
      'Notifications activees : BLAMUNE pourra t ecrire meme quand le site est ferme.':
        'Notificaciones activadas: BLAMUNE podra escribirte incluso con el sitio cerrado.',
      'Notifications refusees — active-les dans les reglages du site si tu changes d avis.':
        'Notificaciones rechazadas — activalas en los ajustes del sitio si cambias de opinion.',
      "Les notifications n'ont pas pu s activer sur cet appareil.":
        'No se pudieron activar las notificaciones en este dispositivo.',
      'Ce que BLAMUNE sait de toi': 'Lo que BLAMUNE sabe de ti',
      Enregistrer: 'Guardar',
      'Tout oublier': 'Olvidar todo',
      'Supprimer mon compte': 'Eliminar mi cuenta',
      'Supprimer definitivement': 'Eliminar definitivamente',
      Annuler: 'Cancelar',
      'Cette action efface definitivement ton compte, tes messages et tout ce que BLAMUNE a retenu. Elle est irreversible.':
        'Esta accion borra definitivamente tu cuenta, tus mensajes y todo lo que BLAMUNE recuerda. Es irreversible.',
      'Compte supprime. A bientot.': 'Cuenta eliminada. Hasta pronto.',
      'Suppression impossible pour le moment.': 'No se puede eliminar la cuenta por el momento.',
      /* liens legaux (auth + profil) */
      'En continuant, tu acceptes les': 'Al continuar, aceptas los',
      "conditions d'utilisation": 'términos de uso',
      'et la': 'y la',
      'politique de confidentialité': 'política de privacidad',
      Confidentialité: 'Privacidad',
      Cookies: 'Cookies',
      "Conditions d'utilisation": 'Términos de uso',
      'Profil sauvegarde.': 'Perfil guardado.',
      "Certains champs n'ont pas pu etre enregistres.": 'Algunos campos no se pudieron guardar.',
      'Profil oublie.': 'Perfil olvidado.',
      /* signalement d'une reponse IA (exigence Google Play) */
      Signaler: 'Reportar',
      'Signaler cette reponse': 'Reportar esta respuesta',
      'Motif du signalement': 'Motivo del reporte',
      'Contenu dangereux': 'Contenido peligroso',
      Harcelement: 'Acoso',
      'Fausse information': 'Información falsa',
      Autre: 'Otro',
      Envoyer: 'Enviar',
      'Signalement envoye. Merci.': 'Reporte enviado. Gracias.',
      'Signalement impossible pour le moment.': 'No se puede reportar por el momento.',
      'Charger le profil...': 'Cargando el perfil...',
      'Rien, pour le moment. BLAMUNE apprend en te parlant.':
        'Nada por el momento. BLAMUNE aprende hablando contigo.',
      'Aucun souvenir': 'Sin recuerdos',
      souvenir: 'recuerdo',
      souvenirs: 'recuerdos',
      'Mots favoris': 'Palabras favoritas',
      'Aime pas': 'No le gusta',
      Genre: 'Genero',
      Reve: 'Sueno',
      Hobby: 'Pasatiempo',
      Sport: 'Deporte',
      Musique: 'Musica',
      Nom: 'Nombre',
      Prenom: 'Nombre de pila',
      Age: 'Edad',
      Ville: 'Ciudad',
      Metier: 'Trabajo',
      Gouts: 'Gustos',
      'Anniversaire (JJ-MM)': 'Cumpleaños (DD-MM)',
      'Effacer tout ce que BLAMUNE a retenu de toi ?':
        '¿Borrar todo lo que BLAMUNE recuerda de ti?',
      'Profil indisponible pour le moment.': 'Perfil no disponible por el momento.',
      /* oubli cible d'un champ + apprentissage automatique */
      'Oublier ce champ': 'Olvidar este campo',
      'Oublier ce souvenir ?': '¿Olvidar este recuerdo?',
      'Souvenir oublie.': 'Recuerdo olvidado.',
      'Apprendre automatiquement': 'Aprender automaticamente',
      'BLAMUNE retient ce que tu racontes. Les consignes explicites marchent toujours.':
        'BLAMUNE recuerda lo que cuentas. Las instrucciones explicitas siempre funcionan.',
      'Ce reglage demande un compte : une invitation n a pas de profil enregistre.':
        'Este ajuste requiere una cuenta: una invitacion no tiene perfil guardado.',
      'Reglage indisponible pour le moment : reessaie dans un instant.':
        'Ajuste no disponible por el momento: intentalo de nuevo en un instante.',
      'Apprentissage automatique active.': 'Aprendizaje automatico activado.',
      'Apprentissage automatique coupe.': 'Aprendizaje automatico desactivado.',
      'Reglage impossible pour le moment.': 'Ajuste no disponible por el momento.',
      /* champs du profil complet (cles du bot humanisees) */
      'Plat prefere': 'Plato favorito',
      'Passe-temps': 'Pasatiempo',
      'Serie ou film': 'Serie o pelicula',
      'Ce que tu aimes': 'Lo que te gusta',
      'Ce que tu n aimes pas': 'Lo que no te gusta',
      /* panneau apparence */
      Apparence: 'Apariencia',
      'Avatar, couleur et taille du texte': 'Avatar, color y tamano del texto',
      'Avatar de BLAMUNE': 'Avatar de BLAMUNE',
      'Avatar Repos': 'Avatar en reposo',
      'Avatar Anime': 'Avatar animado',
      'Couleur d accent': 'Color de acento',
      Ciel: 'Cielo',
      Ambre: 'Ambar',
      Rose: 'Rosa',
      Vert: 'Verde',
      Violet: 'Violeta',
      'Taille du texte': 'Tamaño del texto',
      Normal: 'Normal',
      Grand: 'Grande',
      'Tres grand': 'Muy grande',
      'Lire a voix haute': 'Leer en voz alta',
      '▶ lire': '▶ leer',
      '⏹ stop': '⏹ parar',
      Langue: 'Idioma',
      'Passer en mode sombre': 'Cambiar a modo oscuro',
      'Passer en mode clair': 'Cambiar a modo claro',
      'Retirer la photo': 'Quitar la foto',
      'Envoyer une photo': 'Enviar una foto',
      'Envoyer (Entrée)': 'Enviar (Entrar)',
      "Voir ce que BLAMUNE enregistre sur toi (et l'oublier)":
        'Ver lo que BLAMUNE guarda de ti (y olvidarlo)',
      "Rechercher dans l'historique": 'Buscar en el historial',
      'Recevoir les messages de BLAMUNE hors du site':
        'Recibir los mensajes de BLAMUNE fuera del sitio',
      "Exporter l'historique (fichier texte, il reste chez toi)":
        'Exportar el historial (archivo de texto, se queda contigo)',
      'Revenir au fil de la conversation': 'Volver a la conversación',
      'Autres actions': 'Otras acciones',
      'Mode vocal : dicter tes messages et entendre les reponses':
        'Modo voz: dicta tus mensajes y escucha las respuestas',
      'Mode vocal': 'Modo voz',
      Conversation: 'Conversación',
      'Aller au contenu principal': 'Ir al contenido principal',
      /* page journal.html */
      'Journal du bot': 'Diario del bot',
      'Les bonnes surprises du jour': 'Las buenas sorpresas del día',
      JournalNote:
        'Solo números: lo que los visitantes confían al bot queda privado. Aquí celebramos cuánto aprende, nunca el contenido.',
      'faits appris au total': 'hechos aprendidos en total',
      'appris cette semaine': 'aprendidos esta semana',
      'messages échangés': 'mensajes intercambiados',
      'réponses notées 👍/👎': 'respuestas valoradas 👍/👎',
      'réponses jugées bonnes': 'respuestas juzgadas buenas',
      "jours d'activité": 'días activos',
      'membres inscrits': 'miembros inscritos',
      'Journal indisponible pour le moment.': 'Diario no disponible por el momento.',
      '← Discuter avec BLAMUNE': '← Hablar con BLAMUNE',
      Journal: 'Diario',
      "Voir le journal public du bot (ce qu'il apprend, en chiffres)":
        'Ver el diario publico del bot (lo que aprende, en cifras)',
      'Retrouver une phrase de ton historique...': 'Encuentra una frase de tu historial...',
      'Écris un message...': 'Escribe un mensaje...',
      'Pas de resultat.': 'Sin resultados.',
      'Mot de passe oublie ?': '¿Olvidaste tu contraseña?',
      'Entre ton email : un lien de reinitialisation te sera envoye.':
        'Escribe tu correo: te enviaremos un enlace de restablecimiento.',
      'Envoyer le lien': 'Enviar enlace',
      'Retour a la connexion': 'Volver al inicio de sesion',
      CGV: 'Condiciones de venta',
      'Mentions légales': 'Aviso legal',
      'Soutenir BLAMUNE': 'Apoyar BLAMUNE',
      'gratuit, dons facultatifs': 'gratis, donaciones opcionales',
      'Passer à BLAMUNE Plus': 'Pasar a BLAMUNE Plus',
      'Offre annuelle': 'Plan anual'
    },
    ar: {
      'Bienvenue sur BLAMUNE': 'مرحبا بك في BLAMUNE',
      'Connecte-toi pour garder ton historique et personnaliser ton experience.':
        'سجّل الدخول للاحتفاظ بسجلك وتخصيص تجربتك.',
      'Ton email': 'بريدك الالكتروني',
      'Mot de passe': 'كلمة المرور',
      'Se connecter': 'تسجيل الدخول',
      'Pas encore de compte ?': 'ليس لديك حساب؟',
      'Creer un compte': 'انشاء حساب',
      'Choisis un pseudo': 'اختر اسما مستعارا',
      'Choisis un mot de passe': 'اختر كلمة المرور',
      'Creer mon compte': 'انشاء حسابي',
      'Deja un compte ?': 'لديك حساب بالفعل؟',
      ou: 'أو',
      "Continuer en tant qu'invite": 'المتابعة كزائر',
      "L'invite ne sauvegarde pas tes messages.": 'وضع الزائر لا يحفظ رسائلك.',
      'Connexion reussie !': 'تم تسجيل الدخول!',
      'En ligne': 'على الخط',
      'Demarrage...': 'جار التشغيل...',
      'Hors ligne': 'غير متصل',
      'Reflechit...': 'يفكر...',
      'Serveur injoignable': 'الخادم غير متاح',
      'Serveur BLAMUNE injoignable. Envoyer ton message a un service tiers (text.pollinations.ai) sans cle ? Il peut etre indisponible ou conserver tes donnees.':
        'خادم BLAMUNE غير متاح. هل ترسل رسالتك إلى خدمة خارجية (text.pollinations.ai) بدون مفتاح؟ قد تكون غير متاحة أو تحتفظ ببياناتك.',
      'Statut inconnu': 'حالة مجهولة',
      Rechercher: 'بحث',
      Notifications: 'الاشعارات',
      Export: 'تصدير',
      Clair: 'فاتح',
      Sombre: 'داكن',
      Deconnexion: 'خروج',
      Quitter: 'خروج',
      'Mode invite': 'وضع الزائر',
      'Mon profil': 'ملفي الشخصي',
      Fermer: 'اغلاق',
      Installer: 'تثبيت',
      "Installer l'application sur cet appareil": 'ثبت التطبيق على هذا الجهاز',
      'Installer BLAMUNE': 'تثبيت BLAMUNE',
      'Ouvrir dans Chrome': 'افتح في Chrome',
      "Acces direct depuis ton ecran d'accueil, comme une app.":
        'وصول مباشر من الشاشة الرئيسية، مثل تطبيق.',
      Partager: 'مشاركة',
      "Sur l'ecran d'accueil": 'إضافة إلى الشاشة الرئيسية',
      "Sur iPhone : bouton Partager, puis Sur l'ecran d'accueil.":
        'على iPhone: زر المشاركة ثم إضافة إلى الشاشة الرئيسية.',
      "Dans le menu du navigateur : Installer l'application ou Ajouter a l'ecran d'accueil.":
        'في قائمة المتصفح: تثبيت التطبيق أو إضافة إلى الشاشة الرئيسية.',
      'Application installee.': 'تم تثبيت التطبيق.',
      'Ouvre ce lien dans Chrome (Android) ou Safari (iPhone) : le navigateur integre a une application ne peut pas installer BLAMUNE.':
        'افتح هذا الرابط في Chrome (أندرويد) أو Safari (آيفون): المتصفح المدمج في تطبيق لا يستطيع تثبيت BLAMUNE.',
      "Sur iPhone, seul Safari installe l'application : ouvre cette page dans Safari, bouton Partager, puis Sur l'ecran d'accueil.":
        'على آيفون، Safari وحده يستطيع تثبيت التطبيق: افتح هذه الصفحة في Safari، ثم زر المشاركة، ثم إضافة إلى الشاشة الرئيسية.',
      "Dans Chrome : menu ⋮ en haut a droite, puis Installer l'application (ou Ajouter a l'ecran d'accueil).":
        'في Chrome: قائمة ⋮ أعلى اليمين، ثم تثبيت التطبيق (أو إضافة إلى الشاشة الرئيسية).',
      "Dans la barre d'adresse : icone Installer, ou menu ⋮ puis Installer BLAMUNE.":
        'في شريط العنوان: أيقونة التثبيت، أو قائمة ⋮ ثم تثبيت BLAMUNE.',
      'Activer les notifications': 'تفعيل الإشعارات',
      'Notifications OK': 'الإشعارات مفعلة',
      'Notifications activees : BLAMUNE pourra t ecrire meme quand le site est ferme.':
        'تم تفعيل الإشعارات: يمكن لـ BLAMUNE أن يكتب لك حتى عندما يكون الموقع مغلقا.',
      'Notifications refusees — active-les dans les reglages du site si tu changes d avis.':
        'تم رفض الإشعارات — فعلها من إعدادات الموقع إذا غيرت رأيك.',
      "Les notifications n'ont pas pu s activer sur cet appareil.":
        'تعذر تفعيل الإشعارات على هذا الجهاز.',
      'Ce que BLAMUNE sait de toi': 'ما يعرفه BLAMUNE عنك',
      Enregistrer: 'حفظ',
      'Tout oublier': 'نسيان كل شيء',
      'Supprimer mon compte': 'حذف حسابي',
      'Supprimer definitivement': 'حذف نهائي',
      Annuler: 'إلغاء',
      'Cette action efface definitivement ton compte, tes messages et tout ce que BLAMUNE a retenu. Elle est irreversible.':
        'هذا الإجراء يحذف نهائيا حسابك ورسائلك وكل ما يتذكره BLAMUNE. لا يمكن التراجع عنه.',
      'Compte supprime. A bientot.': 'تم حذف الحساب. إلى اللقاء.',
      'Suppression impossible pour le moment.': 'تعذر حذف الحساب حاليا.',
      /* liens legaux (auth + profil) */
      'En continuant, tu acceptes les': 'بالمتابعة، فإنك تقبل',
      "conditions d'utilisation": 'شروط الاستخدام',
      'et la': 'و',
      'politique de confidentialité': 'سياسة الخصوصية',
      Confidentialité: 'الخصوصية',
      Cookies: 'ملفات تعريف الارتباط',
      "Conditions d'utilisation": 'شروط الاستخدام',
      'Profil sauvegarde.': 'تم حفظ الملف.',
      "Certains champs n'ont pas pu etre enregistres.": 'تعذر حفظ بعض الحقول.',
      'Profil oublie.': 'تم نسيان الملف.',
      /* signalement d'une reponse IA (exigence Google Play) */
      Signaler: 'الإبلاغ',
      'Signaler cette reponse': 'الإبلاغ عن هذا الرد',
      'Motif du signalement': 'سبب الإبلاغ',
      'Contenu dangereux': 'محتوى خطير',
      Harcelement: 'تحرش',
      'Fausse information': 'معلومات كاذبة',
      Autre: 'أخرى',
      Envoyer: 'إرسال',
      'Signalement envoye. Merci.': 'تم إرسال البلاغ. شكرا.',
      'Signalement impossible pour le moment.': 'تعذر الإبلاغ حاليا.',
      'Charger le profil...': 'جار تحميل الملف...',
      'Rien, pour le moment. BLAMUNE apprend en te parlant.':
        'لا شيء بعد. يتعلم BLAMUNE عبر الحديث معك.',
      'Aucun souvenir': 'لا توجد ذكريات',
      souvenir: 'ذكرى',
      souvenirs: 'ذكريات',
      'Mots favoris': 'كلمات مفضلة',
      'Aime pas': 'لا يحب',
      Genre: 'الجنس',
      Reve: 'الحلم',
      Hobby: 'هواية',
      Sport: 'رياضة',
      Musique: 'موسيقى',
      Nom: 'الاسم',
      Prenom: 'الاسم الأول',
      Age: 'العمر',
      Ville: 'المدينة',
      Metier: 'المهنة',
      Gouts: 'الاهتمامات',
      'Anniversaire (JJ-MM)': 'عيد الميلاد (يوم-شهر)',
      'Effacer tout ce que BLAMUNE a retenu de toi ?': 'هل تريد محو كل ما يتذكره BLAMUNE عنك؟',
      'Profil indisponible pour le moment.': 'الملف غير متاح حاليا.',
      /* oubli cible d'un champ + apprentissage automatique */
      'Oublier ce champ': 'انس هذا الحقل',
      'Oublier ce souvenir ?': 'هل تنسى هذه الذكرى؟',
      'Souvenir oublie.': 'تم نسيان الذكرى.',
      'Apprendre automatiquement': 'التعلم التلقائي',
      'BLAMUNE retient ce que tu racontes. Les consignes explicites marchent toujours.':
        'بلامون يتذكر ما تحكيه. التعليمات الصريحة تعمل دائما.',
      'Ce reglage demande un compte : une invitation n a pas de profil enregistre.':
        'هذا الاعداد يتطلب حسابا: الدعوة ليس لها ملف محفوظ.',
      'Reglage indisponible pour le moment : reessaie dans un instant.':
        'الاعداد غير متاح حاليا: اعد المحاولة بعد لحظات.',
      'Apprentissage automatique active.': 'تم تشغيل التعلم التلقائي.',
      'Apprentissage automatique coupe.': 'تم ايقاف التعلم التلقائي.',
      'Reglage impossible pour le moment.': 'الاعداد غير ممكن حاليا.',
      /* champs du profil complet (cles du bot humanisees) */
      'Plat prefere': 'الطبق المفضل',
      'Passe-temps': 'هواية',
      'Serie ou film': 'مسلسل أو فيلم',
      'Ce que tu aimes': 'ما تحبه',
      'Ce que tu n aimes pas': 'ما لا تحبه',
      /* panneau apparence */
      Apparence: 'المظهر',
      'Avatar, couleur et taille du texte': 'الصورة واللون وحجم النص',
      'Avatar de BLAMUNE': 'صورة بلامون',
      'Avatar Repos': 'صورة في الراحة',
      'Avatar Anime': 'صورة متحركة',
      'Couleur d accent': 'لون التمييز',
      Ciel: 'سماء',
      Ambre: 'كهرماني',
      Rose: 'وردي',
      Vert: 'أخضر',
      Violet: 'بنفسجي',
      'Taille du texte': 'حجم النص',
      Normal: 'عادي',
      Grand: 'كبير',
      'Tres grand': 'كبير جدا',
      'Lire a voix haute': 'قراءة بصوت عال',
      '▶ lire': '▶ قراءة',
      '⏹ stop': '⏹ إيقاف',
      Langue: 'اللغة',
      'Passer en mode sombre': 'التبديل إلى الوضع الداكن',
      'Passer en mode clair': 'التبديل إلى الوضع الفاتح',
      'Retirer la photo': 'إزالة الصورة',
      'Envoyer une photo': 'إرسال صورة',
      'Envoyer (Entrée)': 'إرسال (Enter)',
      "Voir ce que BLAMUNE enregistre sur toi (et l'oublier)": 'شاهد ما يحفظه BLAMUNE عنك (وانسه)',
      "Rechercher dans l'historique": 'البحث في السجل',
      'Recevoir les messages de BLAMUNE hors du site': 'استلام رسائل BLAMUNE خارج الموقع',
      "Exporter l'historique (fichier texte, il reste chez toi)":
        'تصدير السجل (ملف نصي، يبقى عندك)',
      'Revenir au fil de la conversation': 'العودة إلى المحادثة',
      'Autres actions': 'إجراءات أخرى',
      'Mode vocal : dicter tes messages et entendre les reponses':
        'الوضع الصوتي: أمِل رسائلك واسمع الردود',
      'Mode vocal': 'الوضع الصوتي',
      Conversation: 'المحادثة',
      'Aller au contenu principal': 'الانتقال إلى المحتوى الرئيسي',
      /* page journal.html */
      'Journal du bot': 'سجل البوت',
      'Les bonnes surprises du jour': 'مفاجآت اليوم الجميلة',
      JournalNote:
        'أرقام فقط: ما يبوح به الزوار للبوت يبقى خاصا. هنا نحتفل بحجم ما يتعلمه، وليس بمحتواه.',
      'faits appris au total': 'معلومة تعلمها في المجموع',
      'appris cette semaine': 'تعلمها هذا الأسبوع',
      'messages échangés': 'رسالة متبادلة',
      'réponses notées 👍/👎': 'رد قُيّم 👍/👎',
      'réponses jugées bonnes': 'رد اعتُبر جيدا',
      "jours d'activité": 'يوما نشاط',
      'membres inscrits': 'عضو مسجل',
      'Journal indisponible pour le moment.': 'السجل غير متاح حاليا.',
      '← Discuter avec BLAMUNE': '← تحدث مع BLAMUNE',
      Journal: 'السجل',
      "Voir le journal public du bot (ce qu'il apprend, en chiffres)":
        'شاهد سجل البوت العام (ما يتعلمه، بالأرقام)',
      'Retrouver une phrase de ton historique...': 'ابحث عن جملة من سجلك...',
      'Écris un message...': 'اكتب رسالة...',
      'Pas de resultat.': 'لا نتائج.',
      'Mot de passe oublie ?': 'نسيت كلمة المرور؟',
      'Entre ton email : un lien de reinitialisation te sera envoye.':
        'أدخل بريدك الإلكتروني: سيتم إرسال رابط إعادة التعيين إليك.',
      'Envoyer le lien': 'إرسال الرابط',
      'Retour a la connexion': 'العودة إلى تسجيل الدخول',
      CGV: 'شروط البيع',
      'Mentions légales': 'الإشعارات القانونية',
      'Soutenir BLAMUNE': 'ادعم BLAMUNE',
      'gratuit, dons facultatifs': 'مجاني، التبرعات اختيارية',
      'Passer à BLAMUNE Plus': 'انتقل إلى BLAMUNE Plus',
      'Offre annuelle': 'الخطة السنوية'
    },
    ht: {
      /* ecran d'authentification */
      'Bienvenue sur BLAMUNE': 'Byenveni sou BLAMUNE',
      'Connecte-toi pour garder ton historique et personnaliser ton experience.':
        'Konekte pou kenbe istwa ou epi pèsonalize eksperyans ou.',
      'Ton email': 'Imèl ou',
      'Mot de passe': 'Modpas',
      'Se connecter': 'Konekte',
      'Pas encore de compte ?': 'Ou poko gen yon kont?',
      'Creer un compte': 'Kreye yon kont',
      'Choisis un pseudo': 'Chwazi yon non itilizatè',
      'Choisis un mot de passe': 'Chwazi yon modpas',
      'Creer mon compte': 'Kreye kont mwen',
      'Deja un compte ?': 'Ou deja gen yon kont?',
      ou: 'oswa',
      "Continuer en tant qu'invite": 'Kontinye kòm envite',
      "L'invite ne sauvegarde pas tes messages.": 'Mòd envite pa konsève mesaj ou yo.',
      'Connexion reussie !': 'Koneksyon reyisi !',
      'Connexion...': 'Koneksyon...',
      /* header / statut */
      'En ligne': 'An liy',
      'Demarrage...': 'Ap demare...',
      'Hors ligne': 'Òfliy',
      'Reflechit...': 'Ap reflechi...',
      'Serveur injoignable': 'Serveur pa reponn',
      'Serveur BLAMUNE injoignable. Envoyer ton message a un service tiers (text.pollinations.ai) sans cle ? Il peut etre indisponible ou conserver tes donnees.':
        'Sèvè BLAMUNE pa reponn. Voye mesaj ou a yon sèvis twazyèm pati (text.pollinations.ai) san kle? Li ka pa disponib oswa li ka kenbe done ou.',
      'Statut inconnu': 'Estati enkoni',
      Rechercher: 'Chèche',
      Notifications: 'Notifikasyon',
      Export: 'Ekspòte',
      Clair: 'Klè',
      Sombre: 'Fonse',
      Deconnexion: 'Dekonekte',
      Quitter: 'Kite',
      'Mode invite': 'Mòd envite',
      'Mon profil': 'Pwofil mwen',
      Fermer: 'Fèmen',
      Installer: 'Enstale',
      "Installer l'application sur cet appareil": 'Enstale aplikasyon an sou aparèy sa a',
      'Installer BLAMUNE': 'Enstale BLAMUNE',
      'Ouvrir dans Chrome': 'Louvri nan Chrome',
      "Acces direct depuis ton ecran d'accueil, comme une app.":
        'Aksè dirèk depi ekran dakèy ou, tankou yon aplikasyon.',
      Partager: 'Pataje',
      "Sur l'ecran d'accueil": 'Sou ekran dakèy la',
      "Sur iPhone : bouton Partager, puis Sur l'ecran d'accueil.":
        'Sou iPhone : bouton Pataje, epi Sou ekran dakèy la.',
      "Dans le menu du navigateur : Installer l'application ou Ajouter a l'ecran d'accueil.":
        'Nan meni navigatè a : Enstale aplikasyon an oswa Ajoute sou ekran dakèy la.',
      'Application installee.': 'Aplikasyon an enstale.',
      'Ouvre ce lien dans Chrome (Android) ou Safari (iPhone) : le navigateur integre a une application ne peut pas installer BLAMUNE.':
        'Louvri lyen sa a nan Chrome (Android) oswa Safari (iPhone) : navigatè ki entegre nan yon aplikasyon pa ka enstale BLAMUNE.',
      "Sur iPhone, seul Safari installe l'application : ouvre cette page dans Safari, bouton Partager, puis Sur l'ecran d'accueil.":
        'Sou iPhone, se Safari sèlman ki enstale aplikasyon an : louvri paj sa a nan Safari, bouton Pataje, epi Sou ekran dakèy la.',
      "Dans Chrome : menu ⋮ en haut a droite, puis Installer l'application (ou Ajouter a l'ecran d'accueil).":
        'Nan Chrome : meni ⋮ anlè adwat, epi Enstale aplikasyon an (oswa Ajoute sou ekran dakèy la).',
      "Dans la barre d'adresse : icone Installer, ou menu ⋮ puis Installer BLAMUNE.":
        'Nan ba adrès la : ikòn Enstale, oswa meni ⋮ epi Enstale BLAMUNE.',
      'Activer les notifications': 'Aktive notifikasyon yo',
      'Notifications OK': 'Notifikasyon aktive',
      'Notifications activees : BLAMUNE pourra t ecrire meme quand le site est ferme.':
        'Notifikasyon aktive : BLAMUNE ka ekri w menm lè sit la fèmen.',
      'Notifications refusees — active-les dans les reglages du site si tu changes d avis.':
        'Notifikasyon refize — aktive yo nan paramèt sit la si w chanje lide.',
      "Les notifications n'ont pas pu s activer sur cet appareil.":
        'Notifikasyon yo pa t ka aktive sou aparèy sa a.',
      /* ecran profil */
      'Ce que BLAMUNE sait de toi': 'Sa BLAMUNE konnen sou ou',
      Enregistrer: 'Anrejistre',
      'Tout oublier': 'Bliye tout',
      'Supprimer mon compte': 'Efase kont mwen',
      'Supprimer definitivement': 'Efase nètman',
      Annuler: 'Anile',
      'Cette action efface definitivement ton compte, tes messages et tout ce que BLAMUNE a retenu. Elle est irreversible.':
        'Aksyon sa a efase nètman kont ou, mesaj ou yo ak tout sa BLAMUNE te sonje. Li pa ka defèt.',
      'Compte supprime. A bientot.': 'Kont efase. N a wè pi ta.',
      'Suppression impossible pour le moment.': 'Pa ka efase pou kounye a.',
      /* liens legaux (auth + profil) */
      'En continuant, tu acceptes les': 'Lè w kontinye, ou aksepte',
      "conditions d'utilisation": 'kondisyon itilizasyon yo',
      'et la': 'ak',
      'politique de confidentialité': 'politik konfidansyalite a',
      Confidentialité: 'Konfidansyalite',
      Cookies: 'Cookies',
      "Conditions d'utilisation": 'Kondisyon itilizasyon yo',
      'Profil sauvegarde.': 'Pwofil anrejistre.',
      "Certains champs n'ont pas pu etre enregistres.": 'Kèk chan pa t ka anrejistre.',
      'Profil oublie.': 'Pwofil bliye.',
      /* signalement d'une reponse IA (exigence Google Play) */
      Signaler: 'Siyale',
      'Signaler cette reponse': 'Siyale repons sa a',
      'Motif du signalement': 'Rezon rapò a',
      'Contenu dangereux': 'Kontni danjere',
      Harcelement: 'Asèlman',
      'Fausse information': 'Fo enfòmasyon',
      Autre: 'Lòt',
      Envoyer: 'Voye',
      'Signalement envoye. Merci.': 'Rapò voye. Mèsi.',
      'Signalement impossible pour le moment.': 'Pa ka siyale pou kounye a.',
      'Charger le profil...': 'Ap chaje pwofil la...',
      'Rien, pour le moment. BLAMUNE apprend en te parlant.':
        'Anyen, pou kounye a. BLAMUNE aprann lè w ap pale avè l.',
      /* panneau profil */
      'Aucun souvenir': 'Pa gen okenn souvni',
      souvenir: 'souvni',
      souvenirs: 'souvni',
      'Mots favoris': 'Mo ou pi renmen',
      'Aime pas': 'Sa ou pa renmen',
      Genre: 'Sèks',
      Reve: 'Rèv',
      Hobby: 'Pastan',
      Sport: 'Espò',
      Musique: 'Mizik',
      Nom: 'Non',
      Prenom: 'Prenon',
      Age: 'Laj',
      Ville: 'Vil',
      Metier: 'Metye',
      Gouts: 'Sa ou renmen',
      'Anniversaire (JJ-MM)': 'Anivèsè (JJ-MM)',
      'Effacer tout ce que BLAMUNE a retenu de toi ?': 'Efase tout sa BLAMUNE sonje sou ou ?',
      'Profil indisponible pour le moment.': 'Pwofil la pa disponib pou kounye a.',
      'Oublier ce champ': 'Bliye chan sa a',
      'Oublier ce souvenir ?': 'Bliye souvni sa a ?',
      'Souvenir oublie.': 'Souvni bliye.',
      'Apprendre automatiquement': 'Aprann otomatikman',
      'BLAMUNE retient ce que tu racontes. Les consignes explicites marchent toujours.':
        'BLAMUNE sonje sa w rakonte l. Konsèy klè yo toujou fonksyone.',
      'Ce reglage demande un compte : une invitation n a pas de profil enregistre.':
        'Paramèt sa a mande yon kont : yon envitasyon pa gen pwofil anrejistre.',
      'Reglage indisponible pour le moment : reessaie dans un instant.':
        'Paramèt la pa disponib pou kounye a : eseye ankò nan yon ti moman.',
      'Apprentissage automatique active.': 'Aprantisaj otomatik aktive.',
      'Apprentissage automatique coupe.': 'Aprantisaj otomatik koupe.',
      'Reglage impossible pour le moment.': 'Pa ka chanje paramèt la pou kounye a.',
      'Plat prefere': 'Manje ou pi renmen',
      'Passe-temps': 'Pastan',
      'Serie ou film': 'Seri oswa fim',
      'Ce que tu aimes': 'Sa ou renmen',
      'Ce que tu n aimes pas': 'Sa ou pa renmen',
      /* panneau apparence */
      Apparence: 'Aparans',
      'Avatar, couleur et taille du texte': 'Avatar, koulè ak gwosè tèks la',
      'Avatar de BLAMUNE': 'Avatar BLAMUNE',
      'Avatar Repos': 'Avatar an repo',
      'Avatar Anime': 'Avatar anime',
      'Couleur d accent': 'Koulè aksan',
      Ciel: 'Syèl',
      Ambre: 'Ambre',
      Rose: 'Woz',
      Vert: 'Vèt',
      Violet: 'Vyolèt',
      'Taille du texte': 'Gwosè tèks la',
      Normal: 'Nòmal',
      Grand: 'Gran',
      'Tres grand': 'Trè gran',
      'Lire a voix haute': 'Li awotvwa',
      '▶ lire': '▶ li',
      '⏹ stop': '⏹ sispann',
      Langue: 'Lang',
      'Passer en mode sombre': 'Pase nan mòd fonse',
      'Passer en mode clair': 'Pase nan mòd klè',
      'Retirer la photo': 'Retire foto a',
      'Envoyer une photo': 'Voye yon foto',
      'Envoyer (Entrée)': 'Voye (Antre)',
      "Voir ce que BLAMUNE enregistre sur toi (et l'oublier)":
        'Gade sa BLAMUNE anrejistre sou ou (epi bliye l)',
      "Rechercher dans l'historique": 'Chèche nan istwa ou',
      'Recevoir les messages de BLAMUNE hors du site': 'Resevwa mesaj BLAMUNE yo deyò sit la',
      "Exporter l'historique (fichier texte, il reste chez toi)":
        'Ekspòte istwa ou (fichye tèks, li rete lakay ou)',
      'Revenir au fil de la conversation': 'Tounen nan konvèsasyon an',
      'Autres actions': 'Lòt aksyon',
      'Mode vocal : dicter tes messages et entendre les reponses':
        'Mòd vwa : dikte mesaj ou yo epi tande repons yo',
      'Mode vocal': 'Mòd vwa',
      Conversation: 'Konvèsasyon',
      'Aller au contenu principal': 'Ale nan kontni prensipal la',
      /* page journal.html */
      'Journal du bot': 'Jounal bot la',
      'Les bonnes surprises du jour': 'Bèl sipriz jounen an',
      JournalNote:
        'Chif sèlman : sa vizitè yo konfye bot la rete prive. Isit la nou fete kantite sa li aprann, pa kontni an.',
      'faits appris au total': 'enfòmasyon aprann an total',
      'appris cette semaine': 'aprann semèn sa a',
      'messages échangés': 'mesaj echanje',
      'réponses notées 👍/👎': 'repons evalye 👍/👎',
      'réponses jugées bonnes': 'repons jije bon',
      "jours d'activité": 'jou aktivite',
      'membres inscrits': 'manm enskri',
      'Journal indisponible pour le moment.': 'Jounal la pa disponib pou kounye a.',
      '← Discuter avec BLAMUNE': '← Pale ak BLAMUNE',
      Journal: 'Jounal',
      "Voir le journal public du bot (ce qu'il apprend, en chiffres)":
        'Gade jounal piblik bot la (sa li aprann, an chif)',
      'Retrouver une phrase de ton historique...': 'Jwenn yon fraz nan istwa ou...',
      'Écris un message...': 'Ekri yon mesaj...',
      'Pas de resultat.': 'Pa gen rezilta.',
      'Aucun message transporte avant la connexion.':
        'Pa gen mesaj ki te transpòte anvan koneksyon an.',
      'Mot de passe oublie ?': 'Ou bliye modpas?',
      'Entre ton email : un lien de reinitialisation te sera envoye.':
        'Mete imèl ou: y ap voye yon lyen pou reinitialiser modpas ou.',
      'Envoyer le lien': 'Voye lyen an',
      'Retour a la connexion': 'Tounen nan koneksyon',
      CGV: 'Kondisyon vant yo',
      'Mentions légales': 'Enfòmasyon legal yo',
      'Soutenir BLAMUNE': 'Sipòte BLAMUNE',
      'gratuit, dons facultatifs': 'gratis, don esopsyonèl',
      'Passer à BLAMUNE Plus': 'Pase nan BLAMUNE Plus',
      'Offre annuelle': 'Òf anyèl la'
    }
  };

  var NORMALISATION = {
    fr: 'fr',
    en: 'en',
    es: 'es',
    ar: 'ar',
    ht: 'ht'
  };

  function detecter() {
    var stocke = '';
    try {
      stocke = localStorage.getItem(CLE) || '';
    } catch (e) {}
    if (NORMALISATION[stocke]) return stocke;
    // Le creole haitien est la langue par defaut du site : un nouveau
    // visiteur voit BLAMUNE en kreyol, puis peut choisir une autre langue
    // (le choix est memorise dans localStorage et le suit).
    return 'ht';
  }

  var langue = detecter();

  function t(cle) {
    var d = DICT[langue];
    if (d && d[cle] !== undefined && d[cle] !== '') return d[cle];
    return cle;
  }

  function appliquer() {
    // data-i18n = texte, data-i18n-ph = placeholder, data-i18n-title =
    // title + aria-label (meme phrase dans les deux).
    var elus = document.querySelectorAll('[data-i18n], [data-i18n-ph], [data-i18n-title]');
    for (var i = 0; i < elus.length; i++) {
      var el = elus[i];
      var cle = el.getAttribute('data-i18n');
      if (cle) el.textContent = t(cle);
      var ph = el.getAttribute('data-i18n-ph');
      if (ph) el.setAttribute('placeholder', t(ph));
      var ti = el.getAttribute('data-i18n-title');
      if (ti) {
        el.setAttribute('title', t(ti));
        el.setAttribute('aria-label', t(ti));
      }
    }
    document.documentElement.lang = langue;
    document.documentElement.dir = langue === 'ar' ? 'rtl' : 'ltr';
  }

  function changer(l) {
    if (!NORMALISATION[l]) return;
    langue = l;
    try {
      localStorage.setItem(CLE, langue);
    } catch (e) {}
    appliquer();
    // Les autres modules peuvent reagir (menu des langues deja affiche).
    if (window.dispatchEvent) window.dispatchEvent(new Event('blamune:langue'));
  }

  window.I18N = {
    t: t,
    appliquer: appliquer,
    changer: changer,
    get: function () {
      return langue;
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', appliquer);
  } else {
    appliquer();
  }
})();
