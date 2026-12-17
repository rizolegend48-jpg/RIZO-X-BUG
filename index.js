const fs = require('fs');
const path = require('path');
const sessionManager = require('./sessionManager');
const config = require('./config');
const { findCommand } = require('./rizoo');

require('./commands');

const sessionsDir = config.SESSION_DIR;
if (!fs.existsSync(sessionsDir)) {
  fs.mkdirSync(sessionsDir, { recursive: true });
}

// ------------------------------------------------------------
// Command handler — attach karo session connect hone pe
// ------------------------------------------------------------
function attachHandlers(sock, number) {
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;

      const from = msg.key.remoteJid;
      if (!from) continue;

      // body extract — conversation ya extended text
      const body = msg.message.conversation
        || msg.message.extendedTextMessage?.text
        || '';
      if (!body.startsWith(config.PREFIX)) continue;

      const args = body.slice(config.PREFIX.length).trim().split(/ +/);
      const cmdName = (args.shift() || '').toLowerCase();
      if (!cmdName) continue;

      const command = findCommand(cmdName);
      if (!command) continue;

      const senderNumber = number;

      try {
        // react pehle
        if (command.react) {
          try {
            await sock.sendMessage(from, {
              react: { text: command.react, key: msg.key }
            });
          } catch {}
        }

        // execute
        await command.execute(sock, msg, msg, {
          from,
          args,
          senderNumber,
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

// ------------------------------------------------------------
// Session connected — handler attach
// ------------------------------------------------------------
sessionManager.on('connected', (number, sock) => {
  const session = sessionManager.sessions.get(number);
  if (session && !session.handlerAttached) {
    attachHandlers(sock, number);
    session.handlerAttached = true;
    console.log(`[${number}] handler attached`);
  }
});

// ------------------------------------------------------------
// Boot existing sessions
// ------------------------------------------------------------
async function bootExisting() {
  const dirs = fs.readdirSync(sessionsDir).filter(d =>
    fs.statSync(path.join(sessionsDir, d)).isDirectory()
  );

  if (dirs.length === 0) {
    console.log('Koi session nahi. Pehle pair site chalao: npm run pair');
    return;
  }

  console.log(`${dirs.length} sessions mila, boot kar raha hoon...`);

  for (const number of dirs) {
    try {
      console.log(`Starting session: ${number}`);
      await sessionManager.createQR(number).catch(() => {});
      await new Promise(r => setTimeout(r, 2000));
    } catch (e) {
      console.log(`[${number}] boot fail: ${e.message}`);
    }
  }
}

bootExisting();

// ------------------------------------------------------------
// Graceful shutdown
// ------------------------------------------------------------
process.on('SIGINT', () => {
  console.log('\nShutting down...');
  for (const [number] of sessionManager.sessions) {
    sessionManager.destroySession(number);
  }
  process.exit(0);
});

process.on('uncaughtException', (err) => {
  console.log('Uncaught exception:', err.message);
});

process.on('unhandledRejection', (err) => {
  console.log('Unhandled rejection:', err?.message || err);
});