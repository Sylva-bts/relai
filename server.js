const mongoose = require('mongoose');
const express = require('express');
const path = require('path');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const mongoUri = process.env.MONGODB_URI || 'mongodb+srv://diezecorporation_db_user:o67T9J7jo1SYZS3H@diezecluster.f1uxh0j.mongodb.net/';
const jwtSecret = process.env.JWT_SECRET || 'relai-sante-development-secret-change-me';
let databaseReady = false;
mongoose.connect(mongoUri).then(() => {
  databaseReady = true;
  console.log('MongoDB connecté');
}).catch((error) => console.error('Connexion MongoDB impossible:', error.message));

const contactSchema = new mongoose.Schema({ name: { type: String, trim: true }, phone: { type: String, trim: true } }, { _id: false });
const userSchema = new mongoose.Schema({
  nom: { type: String, required: true, trim: true },
  prenom: { type: String, required: true, trim: true },
  contact: { type: String, required: true, unique: true, trim: true },
  emergencyContacts: { type: [contactSchema], validate: (v) => v.length === 3 },
  passwordHash: { type: String, required: true }
}, { timestamps: true });
const User = mongoose.model('User', userSchema);

function requireDatabase(req, res, next) {
  if (!databaseReady) return res.status(503).json({ message: 'La base de données est indisponible. Réessayez dans quelques instants.' });
  next();
}
function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  try { req.userId = jwt.verify(token, jwtSecret).sub; next(); }
  catch { res.status(401).json({ message: 'Veuillez vous connecter.' }); }
}
const safeUser = (user) => ({ id: user._id, nom: user.nom, prenom: user.prenom, contact: user.contact, emergencyContacts: user.emergencyContacts });
const normalizeContacts = (contacts) => Array.isArray(contacts) ? contacts.slice(0, 3).map((c) => ({ name: String(c.name || '').trim(), phone: String(c.phone || '').trim() })) : [];

app.post('/api/auth/register', requireDatabase, async (req, res) => {
  try {
    const { nom, prenom, contact, password, confirmation } = req.body;
    const emergencyContacts = normalizeContacts(req.body.emergencyContacts);
    if (![nom, prenom, contact, password, confirmation].every((v) => typeof v === 'string' && v.trim())) return res.status(400).json({ message: 'Veuillez remplir tous les champs.' });
    if (password.length < 8) return res.status(400).json({ message: 'Le mot de passe doit contenir au moins 8 caractères.' });
    if (password !== confirmation) return res.status(400).json({ message: 'Les mots de passe ne correspondent pas.' });
    if (emergencyContacts.length !== 3 || emergencyContacts.some((c) => !c.name || !c.phone)) return res.status(400).json({ message: 'Renseignez les trois contacts d’urgence.' });
    if (await User.exists({ contact: contact.trim() })) return res.status(409).json({ message: 'Ce contact est déjà associé à un compte.' });
    const user = await User.create({ nom, prenom, contact, emergencyContacts, passwordHash: await bcrypt.hash(password, 12) });
    const token = jwt.sign({}, jwtSecret, { subject: String(user._id), expiresIn: '7d' });
    res.status(201).json({ token, user: safeUser(user) });
  } catch (error) { res.status(500).json({ message: error.code === 11000 ? 'Ce contact est déjà associé à un compte.' : 'Impossible de créer le compte.' }); }
});

app.post('/api/auth/login', requireDatabase, async (req, res) => {
  const { contact, password } = req.body;
  const user = await User.findOne({ contact: String(contact || '').trim() });
  if (!user || !(await bcrypt.compare(String(password || ''), user.passwordHash))) return res.status(401).json({ message: 'Contact ou mot de passe incorrect.' });
  const token = jwt.sign({}, jwtSecret, { subject: String(user._id), expiresIn: '7d' });
  res.json({ token, user: safeUser(user) });
});

app.get('/api/me', requireDatabase, requireAuth, async (req, res) => {
  const user = await User.findById(req.userId);
  if (!user) return res.status(404).json({ message: 'Compte introuvable.' });
  res.json({ user: safeUser(user) });
});
app.put('/api/me/contacts', requireDatabase, requireAuth, async (req, res) => {
  const emergencyContacts = normalizeContacts(req.body.emergencyContacts);
  if (emergencyContacts.length !== 3 || emergencyContacts.some((c) => !c.name || !c.phone)) return res.status(400).json({ message: 'Renseignez les trois contacts d’urgence.' });
  const user = await User.findByIdAndUpdate(req.userId, { emergencyContacts }, { new: true, runValidators: true });
  if (!user) return res.status(404).json({ message: 'Compte introuvable.' });
  res.json({ user: safeUser(user) });
});

app.post('/api/assistant', async (req, res) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(503).json({ message: 'L’assistante IA doit être configurée avec OPENAI_API_KEY.' });
  const message = typeof req.body.message === 'string' ? req.body.message.trim().slice(0, 1200) : '';
  if (!message) return res.status(400).json({ message: 'Écrivez ou dictez une question.' });
  const history = Array.isArray(req.body.history) ? req.body.history.slice(-8).filter((item) => ['user', 'assistant'].includes(item.role) && typeof item.content === 'string').map((item) => ({ role: item.role, content: item.content.slice(0, 800) })) : [];
  const pageIds = ['none', 'home', 'centres', 'services', 'rendezvous', 'suivi', 'assistant', 'suiviMedical', 'alerte'];
  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-6.2-sol',
        instructions: 'Tu es Relais, l’assistante vocale de l’application Relai Santé. Réponds en français, avec une voix naturelle, chaleureuse, concise et utile. Tu connais les pages suivantes: centres (recherche de centres, localisation, horaires), services (consultations, maternité, pédiatrie, vaccination, soins infirmiers, laboratoire), rendezvous (centre, service, date et créneau), suivi (orientation générale à partir de symptômes), suiviMedical (informations de suivi médical), alerte (contacts d’urgence). Quand l’utilisateur demande explicitement d’ouvrir, trouver, faire ou accéder à une fonctionnalité, retourne son identifiant de page dans page. Choisis searchQuery pour un centre ou service mentionné. Sinon page vaut none. Les changements de page sont effectués par l’application. Ne pose jamais de diagnostic médical. En cas de difficulté respiratoire, douleur thoracique ou danger immédiat, recommande les services d’urgence locaux. Ne prétends pas effectuer une réservation, un appel ou une recherche externe.',
        input: [...history, { role: 'user', content: message }],
        text: { format: { type: 'json_schema', name: 'relai_voice_reply', strict: true, schema: {
          type: 'object', additionalProperties: false,
          properties: {
            answer: { type: 'string' },
            page: { type: 'string', enum: pageIds },
            searchQuery: { type: 'string' }
          }, required: ['answer', 'page', 'searchQuery']
        } } },
        max_output_tokens: 260
      })
    });
    const payload = await response.json();
    if (!response.ok) {
      console.error('Erreur API assistante:', payload.error?.code || response.status);
      return res.status(502).json({ message: 'L’assistante IA est momentanément indisponible.' });
    }
    const result = JSON.parse(payload.output_text || '{}');
    if (!pageIds.includes(result.page)) result.page = 'none';
    res.json({ answer: String(result.answer || 'Je n’ai pas compris, pouvez-vous reformuler ?'), page: result.page, searchQuery: String(result.searchQuery || '').slice(0, 100) });
  } catch (error) {
    console.error('Erreur assistante IA:', error.message);
    res.status(502).json({ message: 'Impossible de joindre l’assistante IA pour le moment.' });
  }
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
const port = process.env.PORT || 2000;
app.listen(port, () => console.log(`Serveur lancé sur http://localhost:${port}`));
