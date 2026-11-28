# Relai Sante

## Lancer l'application

Copiez `.env.example` vers `.env`, renseignez `OPENAI_API_KEY`, puis lancez `node server.js`. Le backend utilise MongoDB local par defaut (`mongodb://localhost:27017/RelaiSanté`). Pour la production, fournissez une valeur privee et aleatoire pour `JWT_SECRET` ainsi que les identifiants MongoDB adaptes.

L'assistant envoie l'historique recent a Express. Express appelle l'API OpenAI Responses et renvoie la reponse et la destination de navigation. La cle API ne quitte jamais le serveur.

Pour le vocal, le navigateur utilise d'abord sa reconnaissance vocale native lorsqu'elle est disponible. Sur les navigateurs sans cette fonction, il enregistre l'audio et demande sa transcription au backend OpenAI (`gpt-transcribe`). Le microphone doit etre autorise et le site doit etre servi sur HTTPS ou localhost.

Les demandes de rendez-vous sont enregistrees dans MongoDB et visibles depuis la page Rendez-vous apres connexion. Les recherches de centres consultent Nominatim et Overpass (OpenStreetMap); elles necessitent un acces Internet depuis le serveur.

## Alertes d'urgence

Renseignez `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` et un `TWILIO_FROM_NUMBER` compatible SMS. Pour les appels, `TWILIO_VOICE_FROM_NUMBER` peut definir un expediteur vocal distinct; s'il est vide, `TWILIO_FROM_NUMBER` est reutilise. SMS et appels sont tentes independamment vers les trois contacts. Les numeros destinataires doivent etre au format international E.164 et le compte Twilio doit autoriser les destinations. L'expediteur doit etre un numero Twilio attribue au compte ou un Sender ID autorise, pas simplement un numero personnel.

En cas d'echec, la page d'alerte affiche le code Twilio par destinataire. Le code `21408` indique que la destination est desactivee/non prise en charge dans les Geo Permissions ; `21612` indique que le type de numero expediteur ne peut pas joindre cette destination ; `21606` indique un expediteur non valide pour le compte. Twilio indique pour la Cote d'Ivoire que les numeros internationaux sont pris en charge pour le SMS sortant, avec des exigences locales de Sender ID; un numero personnel ne peut pas etre utilise comme expediteur simplement parce qu'il figure dans `.env`. La console Twilio permet de confirmer le statut final de livraison, car une reponse API acceptee peut encore etre suivie d'un echec operateur. Voir les [directives SMS Twilio pour la Cote d'Ivoire](https://www.twilio.com/en-us/guidelines/ci/sms), les [erreurs Twilio 21408](https://www.twilio.com/docs/api/errors/21408) et [21612](https://www.twilio.com/docs/api/errors/21612).

WhatsApp utilise un lien `wa.me` vers chacun des trois contacts d'urgence. Le texte est pre-rempli avec le nom, le telephone du compte et la mention Relais Sante. WhatsApp demande toujours a l'utilisateur de confirmer l'envoi dans l'application ; un lien `wa.me` ne peut pas envoyer un message en arriere-plan. Le numero `TWILIO_FROM_NUMBER` de `.env` ne devient pas l'expediteur du lien : le message part du compte WhatsApp ouvert sur le telephone.

Le quota OpenAI n'est pas necessaire pour ouvrir une recherche de ville reconnue. Les autres reponses de l'assistante et la transcription audio de secours dependent toujours d'une cle OpenAI avec quota actif.
