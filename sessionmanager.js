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
    this.sessions = new Map();       // number -> session object
    this.connected = new Set();      // connected numbers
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
      logger: pino({ level: 'silent' }),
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
        QRCode.toDataURL(update.qr, { width: 280, margin: 2 })
          .then(url => { session.qr = url; })
          .catch(() => {});
      }
    });

    return { session, sock, number };
  }

  async createPairingCode(number) {
    const { session, sock } = await this.createSession(number);

    await new Promise(r => setTimeout(r, 1500));

    try {
      const code = await sock.requestPairingCode(number);
      session.code = code;
      session.status = 'code_ready';
      return { code, number };
    } catch (e) {
      this.destroySession(number);
      throw e;
    }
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