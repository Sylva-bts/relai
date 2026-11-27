const mongoose = require('mongoose');
const express = require('express');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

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

const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/RelaiSanté';
const jwtSecret = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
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
const appointmentSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  patientName: { type: String, required: true, trim: true, maxlength: 120 },
  center: { type: String, required: true, trim: true, maxlength: 160 },
  service: { type: String, required: true, trim: true, maxlength: 80 },
  date: { type: Date, required: true },
  slot: { type: String, required: true, enum: ['08:00', '09:30', '11:00', '14:00', '15:30'] },
  status: { type: String, enum: ['pending', 'confirmed', 'cancelled'], default: 'pending' }
}, { timestamps: true });
const Appointment = mongoose.model('Appointment', appointmentSchema);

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
const hasUniquePhones = (contacts, ownPhone = '') => new Set(contacts.map((contact) => contact.phone)).size === contacts.length && (!ownPhone || !contacts.some((contact) => contact.phone === ownPhone));
const assistantUsage = new Map();
function limitAssistantRequests(req, res, next) {
  const now = Date.now();
  if (assistantUsage.size > 1000) {
    for (const [address, usage] of assistantUsage) if (usage.resetAt <= now) assistantUsage.delete(address);
  }
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const entry = assistantUsage.get(key) || { count: 0, resetAt: now + 10 * 60 * 1000 };
  if (now >= entry.resetAt) { entry.count = 0; entry.resetAt = now + 10 * 60 * 1000; }
  if (entry.count >= 40) {
    res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
    return res.status(429).json({ message: 'Trop de demandes vocales. Réessayez un peu plus tard.' });
  }
  entry.count += 1;
  assistantUsage.set(key, entry);
  next();
}

app.post('/api/transcribe', limitAssistantRequests, express.raw({ type: '*/*', limit: '15mb' }), async (req, res) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(503).json({ message: 'La transcription vocale nécessite OPENAI_API_KEY.' });
  const mimeType = String(req.headers['content-type'] || '').split(';')[0].toLowerCase();
  const extensions = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/mpeg': 'mp3' };
  if (!extensions[mimeType] || !Buffer.isBuffer(req.body) || req.body.length < 512) return res.status(400).json({ message: 'Aucun son exploitable reçu. Maintenez le micro et réessayez.' });
  try {
    const form = new FormData();
    form.set('file', new Blob([req.body], { type: mimeType }), `demande.${extensions[mimeType]}`);
    form.set('model', process.env.OPENAI_TRANSCRIPTION_MODEL || 'gpt-transcribe');
    if ((process.env.OPENAI_TRANSCRIPTION_MODEL || 'gpt-transcribe') === 'gpt-transcribe') form.append('languages[]', 'fr');
    else form.set('language', 'fr');
    form.set('prompt', 'Relai Santé, centre de santé, maternité, pédiatrie, vaccination, consultation, rendez-vous.');
    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(30000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = payload.error?.code || payload.error?.type || `http_${response.status}`;
      console.error('Erreur transcription OpenAI:', code);
      const message = response.status === 401 ? 'La clé OpenAI est refusée. Vérifiez OPENAI_API_KEY dans .env puis redémarrez le serveur.'
        : response.status === 429 ? 'Le quota ou la limite de requêtes OpenAI est atteint. Vérifiez la facturation et les limites du projet.'
          : response.status === 400 ? 'Le format audio ou les paramètres de transcription ont été refusés. Réessayez en parlant quelques secondes.'
            : 'La transcription OpenAI est temporairement indisponible. Réessayez.';
      return res.status(502).json({ message, code });
    }
    const transcript = String(payload.text || '').trim().slice(0, 1200);
    if (!transcript) return res.status(422).json({ message: 'Je n’ai pas compris la demande. Parlez un peu plus près du micro.' });
    res.json({ text: transcript });
  } catch (error) {
    console.error('Erreur transcription OpenAI:', error.cause?.code || error.name || 'unknown');
    const message = error.name === 'TypeError'
      ? 'Le serveur ne parvient pas à joindre OpenAI. Vérifiez la connexion Internet ou le pare-feu du serveur, puis réessayez.'
      : 'Impossible de transcrire la demande vocale pour le moment.';
    res.status(502).json({ message });
  }
});

app.post('/api/auth/register', requireDatabase, async (req, res) => {
  try {
    const { nom, prenom, contact, password, confirmation } = req.body;
    const emergencyContacts = normalizeContacts(req.body.emergencyContacts);
    if (![nom, prenom, contact, password, confirmation].every((v) => typeof v === 'string' && v.trim())) return res.status(400).json({ message: 'Veuillez remplir tous les champs.' });
    if (!/^\+[1-9]\d{7,14}$/.test(contact.trim())) return res.status(400).json({ message: 'Le contact doit être au format international, par exemple +2250700000000.' });
    if (password.length < 8) return res.status(400).json({ message: 'Le mot de passe doit contenir au moins 8 caractères.' });
    if (password !== confirmation) return res.status(400).json({ message: 'Les mots de passe ne correspondent pas.' });
    if (emergencyContacts.length !== 3 || emergencyContacts.some((c) => !c.name || !/^\+[1-9]\d{7,14}$/.test(c.phone))) return res.status(400).json({ message: 'Renseignez les trois contacts avec un numéro international, par exemple +2250700000000.' });
    if (!hasUniquePhones(emergencyContacts, contact.trim())) return res.status(400).json({ message: 'Chaque numéro doit être différent, y compris de votre propre numéro.' });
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
app.get('/api/centres', async (req, res) => {
  const query = String(req.query.q || '').trim().slice(0, 100);
  const lat = Number(req.query.lat), lon = Number(req.query.lon);
  if (!query && (!Number.isFinite(lat) || !Number.isFinite(lon))) return res.status(400).json({ message: 'Indiquez une ville ou une position.' });
  try {
    let centerLat = lat, centerLon = lon;
    if (query) {
      const geo = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`, { headers: { 'User-Agent': 'RelaiSante/1.0 (health-center search)' }, signal: AbortSignal.timeout(12000) });
      const places = await geo.json();
      if (!places.length) return res.json({ centers: [] });
      centerLat = Number(places[0].lat); centerLon = Number(places[0].lon);
    }
    const overpassQuery = `[out:json];(node[amenity~"^(hospital|clinic|doctors|pharmacy)$"](around:12000,${centerLat},${centerLon});way[amenity~"^(hospital|clinic|doctors|pharmacy)$"](around:12000,${centerLat},${centerLon}););out center tags 40;`;
    const response = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(overpassQuery)}`, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Overpass ${response.status}`);
    const payload = await response.json();
    const centers = (payload.elements || []).map((item) => {
      const tags = item.tags || {};
      return { name: tags.name || tags['name:fr'] || 'Centre de santé', area: [tags['addr:suburb'], tags['addr:city'] || tags['addr:town'] || query || 'À proximité'].filter(Boolean).join(', '), distance: 'À proximité', services: [tags.amenity === 'pharmacy' ? 'Pharmacie' : 'Soins de santé'], hours: tags.opening_hours || 'Horaires non renseignés', phone: tags.phone || tags['contact:phone'] || 'Non renseigné', open: false, lat: item.lat || item.center?.lat, lon: item.lon || item.center?.lon };
    });
    res.json({ centers });
  } catch (error) {
    console.error('Recherche OpenStreetMap:', error.message);
    res.status(502).json({ message: 'La recherche des centres locaux est temporairement indisponible.' });
  }
});
app.get('/api/appointments', requireDatabase, requireAuth, async (req, res) => {
  const appointments = await Appointment.find({ user: req.userId }).sort({ createdAt: -1 }).limit(20).lean();
  res.json({ appointments });
});
app.post('/api/appointments', requireDatabase, requireAuth, async (req, res) => {
  const center = String(req.body.center || '').trim();
  const patientName = String(req.body.patientName || '').trim();
  const service = String(req.body.service || '').trim();
  const slot = String(req.body.slot || '').trim();
  const date = new Date(`${req.body.date || ''}T00:00:00`);
  const validServices = ['Consultation générale', 'Pédiatrie', 'Maternité', 'Vaccination', 'Soins infirmiers'];
  if (!center || center.length > 160 || !patientName || patientName.length > 120 || !validServices.includes(service) || !['08:00', '09:30', '11:00', '14:00', '15:30'].includes(slot) || Number.isNaN(date.getTime())) {
    return res.status(400).json({ message: 'Vérifiez le centre, le service, la date et le créneau choisis.' });
  }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (date < today) return res.status(400).json({ message: 'La date du rendez-vous ne peut pas être passée.' });
  const appointment = await Appointment.create({ user: req.userId, patientName, center, service, date, slot });
  res.status(201).json({ appointment, message: 'Votre demande de rendez-vous est enregistrée. Contactez le centre pour confirmer sa disponibilité.' });
});
app.put('/api/me/contacts', requireDatabase, requireAuth, async (req, res) => {
  const emergencyContacts = normalizeContacts(req.body.emergencyContacts);
  if (emergencyContacts.length !== 3 || emergencyContacts.some((c) => !c.name || !/^\+[1-9]\d{7,14}$/.test(c.phone))) return res.status(400).json({ message: 'Renseignez les trois contacts avec un numéro international, par exemple +2250700000000.' });
  const account = await User.findById(req.userId).select('contact');
  if (!hasUniquePhones(emergencyContacts, account?.contact)) return res.status(400).json({ message: 'Chaque numéro doit être différent, y compris de votre propre numéro.' });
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
  if (!accountSid || !authToken || !from) {
    return res.status(503).json({ message: 'Configurez TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN et un numéro Twilio TWILIO_FROM_NUMBER autorisé pour les SMS et les appels.' });
  }
  try {
    const user = await User.findById(req.userId).select('nom prenom contact emergencyContacts');
    if (!user) return res.status(404).json({ message: 'Compte introuvable.' });
    const contacts = user.emergencyContacts || [];
    if (contacts.length !== 3 || contacts.some((contact) => !/^\+[1-9]\d{7,14}$/.test(contact.phone || ''))) {
      return res.status(400).json({ message: 'Enregistrez trois numéros au format international, par exemple +2250700000000.' });
    }
    if (!hasUniquePhones(contacts, user.contact)) return res.status(400).json({ message: 'Les numéros d’urgence doivent être uniques et différents de votre numéro.' });
    const displayName = user.prenom || user.nom;
    const body = `${displayName}-Relais Santé : ${displayName} (${user.prenom} ${user.nom}) a de sérieux problèmes de santé. Veuillez contacter un centre de santé à proximité. Appelez-la au ${user.contact}.`;
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
    const authorization = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;
    const results = await Promise.allSettled(contacts.map(async (contact) => {
      const form = new URLSearchParams({ To: contact.phone, Body: body });
      form.set('From', from);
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
    let calls = 0;
    const callFailures = [];
    if (from) {
      const spokenName = displayName.replace(/[<&>"']/g, ' ');
      const safeName = user.nom.replace(/[<&>"']/g, ' ');
      const speakNumber = user.contact.replace(/\D/g, '').split('').join(' ');
      const twiml = `<Response><Say language="fr-FR">Alerte Relais Santé. ${spokenName} ${safeName} a de sérieux problèmes de santé. Veuillez contacter un centre de santé à proximité et rappeler au ${speakNumber}.</Say></Response>`;
      const callResults = await Promise.allSettled(contacts.map(async (contact) => {
        const form = new URLSearchParams({ To: contact.phone, From: from, Twiml: twiml });
        const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls.json`, { method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
        if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(String(error.code || response.status)); }
      }));
      calls = callResults.filter((result) => result.status === 'fulfilled').length;
      callResults.forEach((result, index) => { if (result.status === 'rejected') callFailures.push(contacts[index].name); });
    }
    if (sent.length || calls) alertCooldowns.set(req.userId, now);
    const result = { sent: sent.length, calls, total: contacts.length, contacts: sent, failedContacts: [...failedContacts, ...callFailures] };
    const callSummary = from ? ` et ${calls}/3 appels` : '';
    if (failed === contacts.length && calls === 0) return res.status(502).json({ ...result, message: `Aucun SMS${from ? ' ni appel' : ''} n’a été accepté. Contactez les secours directement.` });
    if (failed || callFailures.length) return res.status(207).json({ ...result, message: `${sent.length}/3 SMS${callSummary} acceptés.` });
    res.json({ ...result, message: `${sent.length}/3 SMS${callSummary} acceptés.` });
  } catch (error) {
    console.error('Erreur envoi alerte SMS:', error.message);
    res.status(502).json({ message: 'Impossible de transmettre l’alerte SMS. Contactez les secours directement.' });
  }
});

app.post('/api/assistant', limitAssistantRequests, async (req, res) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(503).json({ message: 'L’assistante IA doit être configurée avec OPENAI_API_KEY.' });
  const message = typeof req.body.message === 'string' ? req.body.message.trim().slice(0, 1200) : '';
  if (!message) return res.status(400).json({ message: 'Écrivez ou dictez une question.' });
  const normalizedMessage = message.toLocaleLowerCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const requestsNearbyCenter = /centre|hopital|dispensaire|clinique/.test(normalizedMessage) && /proximite|pr[o]?ximite|pres de moi|pres d'ici|autour de moi|a cote de moi/.test(normalizedMessage);
  const history = Array.isArray(req.body.history) ? req.body.history.slice(-8).filter((item) => ['user', 'assistant'].includes(item.role) && typeof item.content === 'string').map((item) => ({ role: item.role, content: item.content.slice(0, 800) })) : [];
  const pageIds = ['none', 'home', 'centres', 'services', 'rendezvous', 'suivi', 'assistant', 'suiviMedical', 'alerte'];
  const schema = {
    type: 'object', additionalProperties: false,
    properties: {
      answer: { type: 'string' },
      page: { type: 'string', enum: pageIds },
      searchQuery: { type: 'string' },
      useLocation: { type: 'boolean' }
    }, required: ['answer', 'page', 'searchQuery', 'useLocation']
  };
  const instructions = 'Tu es Relai, l’assistante de Relai Santé. Réponds en français, naturellement et brièvement. Tu réponds uniquement aux questions de santé générale et à l’utilisation de ce site. Pour une question hors sujet, refuse avec tact et recentre. Ne poses jamais de diagnostic, ne remplaces pas un professionnel. En cas de détresse immédiate, conseille les urgences locales. Pages disponibles : centres, services, rendezvous, suivi, suiviMedical, alerte, assistant. Navigue dès que l’utilisateur demande une rubrique ou une action du site : recherche de centre => centres; « près de moi », « à proximité », « autour de moi » => centres et useLocation=true; service de santé => services, sauf si la personne cherche un établissement pour ce service; rendez-vous => rendezvous; symptômes => suivi; dossier => suiviMedical; alerte et contacts => alerte. Quand l’utilisateur donne une ville pour les centres, place uniquement la ville dans searchQuery. N’affirme pas qu’une action est faite si le site ne l’a pas exécutée.';
  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        max_output_tokens: 420,
        instructions,
        input: [...history, { role: 'user', content: message }],
        text: { format: { type: 'json_schema', name: 'relai_response', strict: true, schema } },
        store: false
      }),
      signal: AbortSignal.timeout(20000)
    });
    const payload = await response.json();
    if (!response.ok) {
      console.error('Erreur API OpenAI:', payload.error?.type || response.status);
      return res.status(502).json({ message: 'L’assistante IA est momentanément indisponible.' });
    }
    const output = payload.output?.flatMap((item) => item.content || []).find((item) => item.type === 'output_text')?.text;
    const result = JSON.parse(output || '{}');
    if (!pageIds.includes(result.page)) result.page = 'none';
    if (requestsNearbyCenter) {
      result.page = 'centres';
      result.searchQuery = '';
      result.useLocation = true;
      result.answer = 'J’ouvre la recherche des centres et je cherche ceux qui sont près de vous. Autorisez la localisation si votre navigateur le demande.';
    }
    res.json({ answer: String(result.answer || 'Je n’ai pas compris, pouvez-vous reformuler ?'), page: result.page, searchQuery: String(result.searchQuery || '').slice(0, 100), useLocation: result.useLocation === true });
  } catch (error) {
    console.error('Erreur assistante IA:', error.message);
    res.status(502).json({ message: 'Impossible de joindre l’assistante IA pour le moment.' });
  }
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
const port = process.env.PORT || 2000;
app.listen(port, () => console.log(`Serveur lancé sur http://localhost:${port}`));
