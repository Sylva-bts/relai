# Relai Sante

## Lancer l'application

Copiez `.env.example` vers `.env`, renseignez `OPENAI_API_KEY`, puis lancez `node server.js`. Le backend utilise MongoDB local par defaut (`mongodb://localhost:27017/RelaiSanté`). Pour la production, fournissez une valeur privee et aleatoire pour `JWT_SECRET` ainsi que les identifiants MongoDB adaptes.

L'assistant envoie l'historique recent a Express. Express appelle l'API OpenAI Responses et renvoie la reponse et la destination de navigation. La cle API ne quitte jamais le serveur.

Pour le vocal, le navigateur utilise d'abord sa reconnaissance vocale native lorsqu'elle est disponible. Sur les navigateurs sans cette fonction, il enregistre l'audio et demande sa transcription au backend OpenAI (`gpt-transcribe`). Le microphone doit etre autorise et le site doit etre servi sur HTTPS ou localhost.

Les demandes de rendez-vous sont enregistrees dans MongoDB et visibles depuis la page Rendez-vous apres connexion. Les recherches de centres consultent Nominatim et Overpass (OpenStreetMap); elles necessitent un acces Internet depuis le serveur.

## Alertes d'urgence

Renseignez `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` et un `TWILIO_FROM_NUMBER` autorise pour SMS et appels. Apres confirmation, le serveur envoie un SMS aux trois contacts en parallele, puis lance les appels vocaux automatisees. Les numeros doivent etre au format international E.164. Twilio doit etre configure pour les pays des destinataires.
