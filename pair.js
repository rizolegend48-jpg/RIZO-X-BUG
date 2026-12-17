const express = require('express');
const bodyParser = require('body-parser');
const path = require('path');
const sessionManager = require('./sessionmanager');
const config = require('./config');

const app = express();
app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/pair', async (req, res) => {
  const number = (req.body.number || '').replace(/\D/g, '');
  if (!number || number.length < 10) {
    return res.status(400).json({ error: 'Invalid number — country code ke saath do' });
  }

  try {
    const result = await sessionManager.createPairingCode(number);
    res.json(result);
  } catch (e) {
    console.error(`[pair ${number}]`, e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/qr', async (req, res) => {
  const number = (req.body.number || '').replace(/\D/g, '');
  if (!number || number.length < 10) {
    return res.status(400).json({ error: 'Invalid number' });
  }

  try {
    const result = await sessionManager.createQR(number);
    res.json(result);
  } catch (e) {
    console.error(`[qr ${number}]`, e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/status/:number', (req, res) => {
  const number = req.params.number.replace(/\D/g, '');
  res.json(sessionManager.getStatus(number));
});

app.get('/api/stats', (req, res) => {
  res.json(sessionManager.getStats());
});

app.post('/api/disconnect', (req, res) => {
  const number = (req.body.number || '').replace(/\D/g, '');
  sessionManager.destroySession(number);
  res.json({ ok: true, number });
});

app.listen(config.PORT, () => {
  console.log(`Pair site: ${config.PUBLIC_URL}`);
  console.log(`Local: http://localhost:${config.PORT}`);
});