const { cmd, commands } = require("../rizoo");
const config = require("../config");
const { runtime, toSmallCaps } = require("../lib/functions");
const { getBotPic } = require("../lib/botpic");

let resolvedChannel = null;

async function getChannelInfo(conn, botName) {
  if (resolvedChannel) return resolvedChannel;
  try {
    const link = config.CHANNEL_LINK;
    const code = new URL(String(link)).pathname.split("/").filter(Boolean)[1];
    if (code && typeof conn.newsletterMetadata === "function") {
      const meta = await Promise.race([
        conn.newsletterMetadata("invite", code),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 3000))
      ]);
      const jid = meta && (meta.id || meta.jid);
      if (jid && String(jid).endsWith("@newsletter")) {
        resolvedChannel = { jid, name: (meta.name || botName) };
        return resolvedChannel;
      }
    }
  } catch (_) { /* use fallback */ }
  return { jid: config.FALLBACK_CHANNEL_JID, name: botName };
}

const getCategoryEmoji = (category) => {
  const cat = category.toLowerCase();
  if (cat.includes("audio") || cat.includes("voice") || cat.includes("sound") || cat.includes("music")) return "🎵";
  if (cat.includes("download") || cat.includes("dl")) return "📥";
  if (cat.includes("group") || cat.includes("gc")) return "👥";
  if (cat.includes("owner") || cat.includes("admin")) return "👑";
  if (cat.includes("anime")) return "✨";
  if (cat.includes("islam")) return "🕌";
  if (cat.includes("ai")) return "🤖";
  if (cat.includes("crash") || cat.includes("bug")) return "💥";
  if (cat.includes("system")) return "⚙️";
  if (cat.includes("fun") || cat.includes("game")) return "🎮";
  if (cat.includes("search")) return "🔍";
  return "⚡";
};

const formatCategory = (category, names, prefix) => {
  if (!names.length) return "";
  const title = `\n╭┈───〔 ${getCategoryEmoji(category)} *${toSmallCaps(category.toUpperCase())}* 〕┈───⊷\n`;
  const body = names.map(n => `┋⋄ ➠ *${prefix}${n}*`).join("\n");
  return `${title}${body}\n╰─────────────────────⊷`;
};

const ORDER = [
  "crash", "system", "general", "owner", "group", "admin", "download", "music", "tools", "search", "misc"
];

cmd({
  pattern: "menu",
  alias: ["m", "help", "allmenu", "fullmenu", "commandlist"],
  use: ".menu",
  desc: "Show all bot commands",
  category: "system",
  react: "⚡",
  filename: __filename,
}, async (conn, mek, m, ctx) => {
  const from = ctx.from || m.chat;
  try {
    try { Promise.resolve(conn.sendPresenceUpdate("composing", from)).catch(() => {}); } catch (_) {}

    const grouped = {};
    let totalCommands = 0;
    const seen = new Set();

    for (const c of commands) {
      if (!c.pattern || !c.category || c.dontAddCommandList) continue;
      let cat = c.category.toLowerCase();
      const key = `${cat}:${c.pattern}`;
      if (seen.has(key)) continue;
      seen.add(key);
      totalCommands++;
      (grouped[cat] = grouped[cat] || []).push(c.pattern);
    }

    const PREFIX = config.PREFIX || ".";
    const BOT_NAME = config.BOT_NAME || "RIZO-MD";
    const OWNER_NAME = config.OWNER_NAME || "Owner";
    const MODE = config.WORK_TYPE || "public";

    let menuSections = "";
    const cats = [
      ...ORDER.filter(c => grouped[c]),
      ...Object.keys(grouped).filter(c => !ORDER.includes(c)).sort()
    ];
    for (const cat of cats) {
      menuSections += formatCategory(cat, [...new Set(grouped[cat])].sort(), PREFIX);
    }

    const dec = `╭┈───〔 🌟 ${BOT_NAME.toUpperCase()} 🌟 〕┈───⊷
┋⋄ ➠ 𝗢𝗪𝗡𝗘𝗥: ${OWNER_NAME}
┋⋄ ➠ 𝗣𝗥𝗘𝗙𝗜𝗫: ${PREFIX}
┋⋄ ➠ 𝗨𝗣𝗧𝗜𝗠𝗘: ${runtime(process.uptime())}
┋⋄ ➠ 𝗖𝗢𝗠𝗠𝗔𝗡𝗗𝗦: ${totalCommands}
┋⋄ ➠ 𝗠𝗢𝗗𝗘: ${MODE}
┋⋄ ➠ 𝗩𝗘𝗥𝗦𝗜𝗢𝗡: 1.0.0
╰─────────────────────⊷
${menuSections}

> ${config.BOT_FOOTER}`;

    const channel = await getChannelInfo(conn, BOT_NAME);
    const newsletterContext = {
      mentionedJid: [m.sender].filter(Boolean),
      forwardingScore: 999,
      isForwarded: true,
      forwardedNewsletterMessageInfo: {
        newsletterJid: channel.jid,
        newsletterName: channel.name,
        serverMessageId: 143
      }
    };

    try {
      await conn.sendMessage(from, {
        image: getBotPic(conn),
        caption: dec,
        contextInfo: newsletterContext
      }, { quoted: mek });
    } catch (e) {
      await conn.sendMessage(from, { text: dec, contextInfo: newsletterContext }, { quoted: mek });
    }
  } catch (e) {
    console.error("Menu Error:", e);
    try { await ctx.reply("❌ Menu error: " + e.message); } catch (_) {}
  }
});