# Relai Sante

## Lancer l'application

Copiez `.env.example` vers `.env`, renseignez `OPENAI_API_KEY`, puis lancez `node server.js`. Le backend utilise MongoDB local par defaut (`mongodb://localhost:27017/RelaiSanté`). Pour la production, fournissez une valeur privee et aleatoire pour `JWT_SECRET` ainsi que les identifiants MongoDB adaptes.

L'assistant envoie l'historique recent a Express. Express appelle l'API OpenAI Responses et renvoie la reponse et la destination de navigation. La cle API ne quitte jamais le serveur.

Pour le vocal, le navigateur utilise d'abord sa reconnaissance vocale native lorsqu'elle est disponible. Sur les navigateurs sans cette fonction, il enregistre l'audio et demande sa transcription au backend OpenAI (`gpt-transcribe`). Le microphone doit etre autorise et le site doit etre servi sur HTTPS ou localhost.

Les demandes de rendez-vous sont enregistrees dans MongoDB et visibles depuis la page Rendez-vous apres connexion. Les recherches de centres consultent Nominatim et Overpass (OpenStreetMap); elles necessitent un acces Internet depuis le serveur.

## Alertes d'urgence

Renseignez `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` et un `TWILIO_FROM_NUMBER` autorise pour SMS et appels. Apres confirmation, le serveur tente les SMS et appels vers les trois contacts. Les numeros doivent etre au format international E.164 et le compte Twilio doit autoriser les destinations.

WhatsApp est envoye directement par l'API WhatsApp Business Cloud de Meta, sans passer par Twilio. Configurez `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_ALERT_TEMPLATE_NAME` et, si necessaire, `WHATSAPP_ALERT_TEMPLATE_LANGUAGE`. Le numero WhatsApp doit etre inscrit a la plateforme Meta ; le numero visible seul ne suffit pas. Le modele approuve doit avoir deux variables de corps : `{{1}}` pour le prenom de l'utilisateur et `{{2}}` pour son telephone. Les messages d'alerte utilisent un modele car ils peuvent etre envoyes hors de la fenetre de conversation. Consultez la [documentation Meta WhatsApp Business](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview).

Le quota OpenAI n'est pas necessaire pour ouvrir une recherche de ville reconnue. Les autres reponses de l'assistante et la transcription audio de secours dependent toujours d'une cle OpenAI avec quota actif.
