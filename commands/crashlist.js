const { cmd } = require("../rizoo");
const config = require("../config");

cmd({
  pattern: "crashlist",
  alias: ["crashmenu"],
  desc: "Show all crash commands",
  category: "crash",
  react: "📋",
  filename: __filename,
}, async (sock, mek, m, { from }) => {
  const p = config.PREFIX;
  const text = `*💥 Crash Commands*

╭┈───〔 💥 *CRASH* 〕┈───⊷
┋⋄ ➠ *${p}crash* — 8 payloads × 3 rounds
┋⋄ ➠ *${p}bug* — single view-once payload
┋⋄ ➠ *${p}spam* — text spam (max 100)
┋⋄ ➠ *${p}testing6* — original testing6 payload
┋⋄ ➠ *${p}crashlist* — yeh list
╰─────────────────────⊷

*Usage:*
${p}crash 923XXXXXXXXX
${p}bug 923XXXXXXXXX
${p}spam 923XXXXXXXXX 50
${p}testing6 923XXXXXXXXX

*Target validation:*
10-15 digit number only. Kisi aur JID pe attack nahi.`;
  await sock.sendMessage(from, { text });
});