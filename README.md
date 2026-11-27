# Relai Santé

## Lancer l’application

Copiez `.env.example` vers `.env`, puis renseignez `ANTHROPIC_API_KEY`. La clé est chargée uniquement côté serveur et n’est jamais envoyée au navigateur. `ANTHROPIC_MODEL` vaut `claude-sonnet-5` par défaut. Renseignez aussi `MONGODB_URI` et `JWT_SECRET` pour l’authentification.

Lancez `node server.js` et ouvrez `http://localhost:2000`.

L’assistante envoie au serveur Express le texte reconnu par le navigateur et les derniers tours de conversation. Express appelle l’API Messages d’Anthropic, puis renvoie une réponse et, si demandé, la page à ouvrir. La route est réservée aux utilisateurs connectés et limitée à 20 requêtes par adresse IP sur 10 minutes. Les commandes de navigation de secours restent locales si l’API IA ne répond pas.

Pour les alertes SMS, renseignez les identifiants Twilio dans `.env` : `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, et soit `TWILIO_FROM_NUMBER`, soit `TWILIO_MESSAGING_SERVICE_SID`. Après confirmation, le serveur envoie le même message aux trois numéros d’urgence enregistrés en base. Les numéros doivent être au format international E.164, par exemple `+2250700000000`. Twilio doit disposer d’un expéditeur autorisé pour les pays concernés ; en mode d’essai, les destinataires doivent être vérifiés.
