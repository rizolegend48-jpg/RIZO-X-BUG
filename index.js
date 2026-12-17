process.on('uncaughtException', (err) => {
  console.error('❌ UNCAUGHT:', err.stack || err);
});
process.on('unhandledRejection', (err) => {
  console.error('❌ UNHANDLED:', err?.stack || err);
});

const fs = require('fs');
const path = require('path');

console.log('▶ Starting bot...');
console.log('▶ CWD:', process.cwd());
console.log('▶ Node:', process.version);

const config = require('./config');
const sessionManager = require('./sessionmanager');
const app = require('./pair');
const server = app.listen(config.PORT, '0.0.0.0', () => {
  console.log(`🌐 Pairing portal listening on port ${config.PORT}`);
});

console.log('▶ config loaded:', JSON.stringify({
  BOT_NAME: config.BOT_NAME,
  SESSION_DIR: config.SESSION_DIR,
  PREFIX: config.PREFIX,
}));

let findCommand;
try {
  const rizoo = require('./rizoo');
  findCommand = rizoo.findCommand;
  console.log('▶ rizoo loaded');
} catch (e) {
  console.error('❌ rizoo.js load fail:', e.message);
  process.exit(1);
}

try {
  require('./commands');
  const { commands } = require('./rizoo');
  console.log('▶ commands/ loaded, total:', commands.length);
} catch (e) {
  console.error('❌ commands/ load fail:', e.message);
  console.error(e.stack);
  process.exit(1);
}

const sessionsDir = config.SESSION_DIR;
try {
  if (!fs.existsSync(sessionsDir)) {
    fs.mkdirSync(sessionsDir, { recursive: true });
    console.log('▶ sessions dir created:', sessionsDir);
  } else {
    console.log('▶ sessions dir exists:', sessionsDir);
  }
} catch (e) {
  console.error('❌ sessions dir fail:', e.message);
  process.exit(1);
}

function attachHandlers(sock, number) {
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;

      const from = msg.key.remoteJid;
      if (!from) continue;

      const body = msg.message.conversation
        || msg.message.extendedTextMessage?.text
        || '';
      if (!body.startsWith(config.PREFIX)) continue;

      const args = body.slice(config.PREFIX.length).trim().split(/ +/);
      const cmdName = (args.shift() || '').toLowerCase();
      if (!cmdName) continue;

      const command = findCommand(cmdName);
      if (!command) continue;

      try {
        if (command.react) {
          try {
            await sock.sendMessage(from, {
              react: { text: command.react, key: msg.key }
            });
          } catch {}
        }

        await command.execute(sock, msg, msg, {
          from,
          args,
          senderNumber: number,
          reply: (text) => sock.sendMessage(from, { text }),
        });
      } catch (e) {
        console.log(`[${number}] cmd ${cmdName} error: ${e.message}`);
        try {
          await sock.sendMessage(from, { text: `Error: ${e.message}` });
        } catch {}
      }
    }
  });
}

sessionManager.on('connected', (number, sock) => {
  const session = sessionManager.sessions.get(number);
  if (session && !session.handlerAttached) {
    attachHandlers(sock, number);
    session.handlerAttached = true;
    console.log(`[${number}] handler attached`);
  }
});

async function bootExisting() {
  let dirs = [];
  try {
    dirs = fs.readdirSync(sessionsDir).filter(d =>
      fs.statSync(path.join(sessionsDir, d)).isDirectory()
    );
  } catch (e) {
    console.error('❌ readdir fail:', e.message);
    return;
  }

  if (dirs.length === 0) {
    console.log('▶ Koi session nahi. Pehle pair site chalao: npm run pair');
    return;
  }

  console.log(`▶ ${dirs.length} sessions mila, boot kar raha hoon...`);

  for (const number of dirs) {
    try {
      console.log(`▶ Starting session: ${number}`);
      await sessionManager.createQR(number).catch((e) => {
        console.log(`[${number}] boot QR fail:`, e.message);
      });
      await new Promise(r => setTimeout(r, 2000));
    } catch (e) {
      console.log(`[${number}] boot fail:`, e.message);
    }
  }
}

bootExisting();

process.on('SIGINT', () => {
  console.log('\n▶ Shutting down...');
  for (const [number] of sessionManager.sessions) {
    sessionManager.destroySession(number);
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
});

console.log('▶ Bot startup complete');