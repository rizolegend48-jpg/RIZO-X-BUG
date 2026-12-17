const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const EventEmitter = require('events');
const config = require('./config');

class SessionManager extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    this.connected = new Set();
    this.maxSessions = config.MAX_SESSIONS;
    this.cleanupInterval = setInterval(() => this.cleanup(), 5 * 60 * 1000);
  }

  cleanup() {
    const now = Date.now();
    for (const [number, session] of this.sessions) {
      const age = now - session.createdAt;
      if (session.status === 'pending' && age > 10 * 60 * 1000) {
        this.destroySession(number);
      }
    }
  }

  async createSession(number) {
    if (this.connected.has(number)) {
      return { alreadyConnected: true, number };
    }

    if (this.sessions.size >= this.maxSessions) {
      throw new Error('Server full — thodi der baad try karo');
    }

    if (this.sessions.has(number)) {
      this.destroySession(number);
    }

    const sessionPath = path.join(config.SESSION_DIR, number);
    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

    const sock = makeWASocket({
      logger: pino({ level: 'error' }),
      auth: state,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      connectTimeoutMs: 30000,
    });

    sock.ev.on('creds.update', saveCreds);

    const session = {
      sock,
      state,
      status: 'pending',
      code: null,
      qr: null,
      createdAt: Date.now(),
      number,
      handlerAttached: false,
      qrSeen: false,
      pairingRequested: false,
    };

    this.sessions.set(number, session);

    sock.ev.on('connection.update', (update) => {
      if (update.connection === 'close') {
        const reason = update.lastDisconnect?.error?.output?.statusCode;
        if (reason === DisconnectReason.loggedOut) {
          this.destroySession(number);
        } else if (session.status === 'connected') {
          session.status = 'disconnected';
          this.connected.delete(number);
        }
      }

      if (update.connection === 'open') {
        session.status = 'connected';
        this.connected.add(number);
        this.emit('connected', number, sock);
        console.log(`[${number}] connected`);
      }

      if (update.qr) {
        session.qrSeen = true;
        QRCode.toDataURL(update.qr, { width: 280, margin: 2 })
          .then(url => { session.qr = url; })
          .catch(() => {});
      }
    });

    return { session, sock, number };
  }

  async createPairingCode(number) {
    // WhatsApp expects digits only, including the country calling code.
    number = String(number || '').replace(/\D/g, '');
    if (!number || number.length < 10 || number.length > 15) {
      throw new Error('Invalid phone number. Country code ke saath digits only do.');
    }

    const { session, sock } = await this.createSession(number);

    if (session.state.creds.registered) {
      throw new Error('This number already has a saved linked session. Reuse that session or unlink it from WhatsApp before pairing again.');
    }

    // Baileys emits a QR update when the socket is ready for pairing.
    // Requesting the code immediately after socket creation can be too early.
    const code = await new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => finish(new Error('WhatsApp connection timed out while preparing the pairing code. Try again shortly.')), 30000);

      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        sock.ev.off('connection.update', onUpdate);
        if (error) reject(error);
        else resolve(value);
      };

      const requestCode = async () => {
        if (settled || session.pairingRequested) return;
        session.pairingRequested = true;
        try {
          if (session.state.creds.registered) {
            throw new Error('This WhatsApp session is already registered.');
          }
          const value = await sock.requestPairingCode(number);
          session.code = value;
          session.status = 'code_ready';
          finish(null, value);
        } catch (error) {
          finish(error);
        }
      };

      const onUpdate = (update) => {
        if (update.qr) requestCode();
        if (update.connection === 'close' && !settled) {
          const reason = update.lastDisconnect?.error?.output?.statusCode;
          finish(new Error(`WhatsApp connection closed before pairing code was ready (code: ${reason || 'unknown'}).`));
        }
      };

      sock.ev.on('connection.update', onUpdate);
      // Handle the rare case where the first QR update arrived just before
      // this listener was attached.
      if (session.qrSeen) requestCode();
    });

    return { code, number };
  }

  async createQR(number) {
    const { session, sock } = await this.createSession(number);

    return new Promise((resolve, reject) => {
      let resolved = false;

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          reject(new Error('QR timeout'));
        }
      }, 30000);

      const handler = async (update) => {
        if (update.connection === 'open' && !resolved) {
          resolved = true;
          clearTimeout(timeout);
          resolve({ connected: true, number });
        }
        if (update.qr && !resolved) {
          resolved = true;
          clearTimeout(timeout);
          try {
            const url = await QRCode.toDataURL(update.qr, { width: 280, margin: 2 });
            session.qr = url;
            session.status = 'qr_ready';
            resolve({ qr: url, number });
          } catch (e) {
            reject(e);
          }
        }
        if (update.connection === 'close' && !resolved) {
          resolved = true;
          clearTimeout(timeout);
          reject(new Error('Connection closed before QR'));
        }
      };

      sock.ev.on('connection.update', handler);
    });
  }

  getStatus(number) {
    const session = this.sessions.get(number);
    const sessionPath = path.join(config.SESSION_DIR, number);
    return {
      paired: fs.existsSync(sessionPath),
      connected: this.connected.has(number),
      status: session?.status || 'none',
      number,
    };
  }

  destroySession(number) {
    const session = this.sessions.get(number);
    if (session) {
      try { session.sock?.end?.(); } catch {}
      this.sessions.delete(number);
      this.connected.delete(number);
      console.log(`[${number}] session destroyed`);
    }
  }

  getStats() {
    return {
      totalSessions: this.sessions.size,
      connected: this.connected.size,
      maxSessions: this.maxSessions,
    };
  }
}

module.exports = new SessionManager();