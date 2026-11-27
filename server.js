const mongoose = require('mongoose');
const express = require('express');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

// Charge les variables locales sans dépendance et ne remplace jamais l’environnement du processus.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    process.env[match[1]] = match[2].replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
  }
}

const app = express();
app.use(express.json({ limit: '24kb' }));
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
const assistantUsage = new Map();
function limitAssistantRequests(req, res, next) {
  const now = Date.now();
  if (assistantUsage.size > 1000) {
    for (const [address, usage] of assistantUsage) if (usage.resetAt <= now) assistantUsage.delete(address);
  }
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const entry = assistantUsage.get(key) || { count: 0, resetAt: now + 10 * 60 * 1000 };
  if (now >= entry.resetAt) { entry.count = 0; entry.resetAt = now + 10 * 60 * 1000; }
  if (entry.count >= 20) {
    res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
    return res.status(429).json({ message: 'Trop de demandes vocales. Réessayez un peu plus tard.' });
  }
  entry.count += 1;
  assistantUsage.set(key, entry);
  next();
}

app.post('/api/auth/register', requireDatabase, async (req, res) => {
  try {
    const { nom, prenom, contact, password, confirmation } = req.body;
    const emergencyContacts = normalizeContacts(req.body.emergencyContacts);
    if (![nom, prenom, contact, password, confirmation].every((v) => typeof v === 'string' && v.trim())) return res.status(400).json({ message: 'Veuillez remplir tous les champs.' });
    if (!/^\+[1-9]\d{7,14}$/.test(contact.trim())) return res.status(400).json({ message: 'Le contact doit être au format international, par exemple +2250700000000.' });
    if (password.length < 8) return res.status(400).json({ message: 'Le mot de passe doit contenir au moins 8 caractères.' });
    if (password !== confirmation) return res.status(400).json({ message: 'Les mots de passe ne correspondent pas.' });
    if (emergencyContacts.length !== 3 || emergencyContacts.some((c) => !c.name || !/^\+[1-9]\d{7,14}$/.test(c.phone))) return res.status(400).json({ message: 'Renseignez les trois contacts avec un numéro international, par exemple +2250700000000.' });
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
  if (emergencyContacts.length !== 3 || emergencyContacts.some((c) => !c.name || !/^\+[1-9]\d{7,14}$/.test(c.phone))) return res.status(400).json({ message: 'Renseignez les trois contacts avec un numéro international, par exemple +2250700000000.' });
  const user = await User.findByIdAndUpdate(req.userId, { emergencyContacts }, { new: true, runValidators: true });
  if (!user) return res.status(404).json({ message: 'Compte introuvable.' });
  res.json({ user: safeUser(user) });
});

const alertCooldowns = new Map();
app.post('/api/alerts', requireDatabase, requireAuth, async (req, res) => {
  if (req.body.confirmed !== true) return res.status(400).json({ message: 'Confirmez l’alerte avant l’envoi.' });
  const now = Date.now();
  const lastAlert = alertCooldowns.get(req.userId) || 0;
  if (now - lastAlert < 60_000) return res.status(429).json({ message: 'Une alerte vient déjà d’être envoyée. Réessayez dans une minute si nécessaire.' });
  const [accountSid, authToken] = [process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN];
  const from = process.env.TWILIO_FROM_NUMBER;
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;
  if (!accountSid || !authToken || (!from && !messagingServiceSid)) {
    return res.status(503).json({ message: 'Le service SMS n’est pas configuré. Contactez les secours directement.' });
  }
  try {
    const user = await User.findById(req.userId).select('nom prenom contact emergencyContacts');
    if (!user) return res.status(404).json({ message: 'Compte introuvable.' });
    const contacts = user.emergencyContacts || [];
    if (contacts.length !== 3 || contacts.some((contact) => !/^\+[1-9]\d{7,14}$/.test(contact.phone || ''))) {
      return res.status(400).json({ message: 'Enregistrez trois numéros au format international, par exemple +2250700000000.' });
    }
    const body = `ALERTE URGENTE Relai Santé : ${user.prenom} ${user.nom} a lancé une alerte. Cette personne indique être mal en point et avoir besoin d’aide. Appelez-la immédiatement au ${user.contact}. Si vous ne la joignez pas, contactez les secours locaux.`;
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
    const authorization = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;
    const results = await Promise.allSettled(contacts.map(async (contact) => {
      const form = new URLSearchParams({ To: contact.phone, Body: body });
      if (messagingServiceSid) form.set('MessagingServiceSid', messagingServiceSid);
      else form.set('From', from);
      const response = await fetch(url, { method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(String(error.code || response.status));
      }
      const message = await response.json();
      return { name: contact.name, status: message.status || 'accepted' };
    }));
    const sent = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
    const failedContacts = results.map((result, index) => result.status === 'rejected' ? contacts[index].name : null).filter(Boolean);
    const failed = failedContacts.length;
    if (sent.length) alertCooldowns.set(req.userId, now);
    const result = { sent: sent.length, total: contacts.length, contacts: sent, failedContacts };
    if (failed === contacts.length) return res.status(502).json({ ...result, message: 'Aucun SMS n’a été accepté. Contactez les secours directement.' });
    if (failed) return res.status(207).json({ ...result, message: `Alerte partiellement envoyée : ${sent.length} SMS accepté(s) sur 3.` });
    res.json({ ...result, message: 'Les trois SMS d’alerte ont été acceptés pour envoi.' });
  } catch (error) {
    console.error('Erreur envoi alerte SMS:', error.message);
    res.status(502).json({ message: 'Impossible de transmettre l’alerte SMS. Contactez les secours directement.' });
  }
});

app.post('/api/assistant', limitAssistantRequests, requireDatabase, requireAuth, async (req, res) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(503).json({ message: 'L’assistante IA doit être configurée avec ANTHROPIC_API_KEY.' });
  const message = typeof req.body.message === 'string' ? req.body.message.trim().slice(0, 1200) : '';
  if (!message) return res.status(400).json({ message: 'Écrivez ou dictez une question.' });
  const history = Array.isArray(req.body.history) ? req.body.history.slice(-8).filter((item) => ['user', 'assistant'].includes(item.role) && typeof item.content === 'string').map((item) => ({ role: item.role, content: item.content.slice(0, 800) })) : [];
  const pageIds = ['none', 'home', 'centres', 'services', 'rendezvous', 'suivi', 'assistant', 'suiviMedical', 'alerte'];
  const schema = {
    type: 'object', additionalProperties: false,
    properties: {
      answer: { type: 'string' },
      page: { type: 'string', enum: pageIds },
      searchQuery: { type: 'string' }
    }, required: ['answer', 'page', 'searchQuery']
  };
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5',
        max_tokens: 420,
        system: 'Tu es Relai, l’assistante vocale de l’application Relai Santé. Réponds en français dans un style naturel, chaleureux et concis, adapté à une réponse prononcée à voix haute. Tu connais les pages de l’application : centres (recherche de centres et horaires), services, rendezvous, suivi (orientation générale sur les symptômes), suiviMedical et alerte. Si la personne demande explicitement d’ouvrir ou d’utiliser une fonctionnalité, choisis son identifiant dans page et réponds brièvement pendant que la page s’ouvre. Pour une question simple, réponds sans changer de page et mets page à none. searchQuery peut contenir la ville ou le service demandé pour filtrer les centres. Tu ne poses pas de diagnostic et tu ne prétends pas effectuer d’appel ou de réservation. En cas de danger immédiat, conseille d’appeler les urgences locales.',
        messages: [...history, { role: 'user', content: message }],
        output_config: { format: { type: 'json_schema', schema } }
      })
    });
    const payload = await response.json();
    if (!response.ok) {
      console.error('Erreur API Anthropic:', payload.error?.type || response.status);
      return res.status(502).json({ message: 'L’assistante IA est momentanément indisponible.' });
    }
    const output = payload.content?.find((block) => block.type === 'text')?.text;
    const result = JSON.parse(output || '{}');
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
