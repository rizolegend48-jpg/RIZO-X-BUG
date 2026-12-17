const express = require('express');
const path = require('path');
const sessionManager = require('./sessionmanager');
const config = require('./config');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// Small in-memory limiter: protects the pairing endpoints from accidental abuse.
const attempts = new Map();
function rateLimit(req, res, next) {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const record = attempts.get(key) || { count: 0, resetAt: now + 60_000 };
  if (now > record.resetAt) {
    record.count = 0;
    record.resetAt = now + 60_000;
  }
  record.count += 1;
  attempts.set(key, record);
  if (record.count > 8) {
    return res.status(429).json({ error: 'Too many requests. Please wait one minute.' });
  }
  next();
}

function readNumber(value) {
  const number = String(value || '').replace(/\D/g, '');
  if (number.length < 10 || number.length > 15) return null;
  return number;
}

app.get('/health', (_req, res) => res.json({ ok: true, service: 'rizo-pairing-portal' }));

app.post('/api/pair', rateLimit, async (req, res) => {
  const number = readNumber(req.body.number);
  if (!number) return res.status(400).json({ error: 'Enter a valid number with country code (10–15 digits).' });
  try {
    const result = await sessionManager.createPairingCode(number);
    return res.json(result);
  } catch (error) {
    console.error(`[pair ${number}]`, error.stack || error);
    return res.status(500).json({ error: error.message || 'Pairing code could not be created.' });
  }
});

app.post('/api/qr', rateLimit, async (req, res) => {
  const number = readNumber(req.body.number);
  if (!number) return res.status(400).json({ error: 'Enter a valid number with country code (10–15 digits).' });
  try {
    const result = await sessionManager.createQR(number);
    return res.json(result);
  } catch (error) {
    console.error(`[qr ${number}]`, error.stack || error);
    return res.status(500).json({ error: error.message || 'QR code could not be created.' });
  }
});

app.get('/api/status/:number', (req, res) => {
  const number = readNumber(req.params.number);
  if (!number) return res.status(400).json({ error: 'Invalid number.' });
  return res.json(sessionManager.getStatus(number));
});

app.get('/api/stats', (_req, res) => res.json(sessionManager.getStats()));

app.post('/api/disconnect', rateLimit, (req, res) => {
  const number = readNumber(req.body.number);
  if (!number) return res.status(400).json({ error: 'Invalid number.' });
  sessionManager.destroySession(number);
  return res.json({ ok: true, number });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));

module.exports = app;
