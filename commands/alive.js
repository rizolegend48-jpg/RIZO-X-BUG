const { cmd } = require("../rizoo");
const config = require("../config");
const { runtime } = require("../lib/functions");

cmd({
  pattern: "alive",
  desc: "Bot status",
  category: "system",
  react: "💚",
  filename: __filename,
}, async (sock, mek, m, { from, senderNumber }) => {
  const text = `*${config.BOT_NAME}* is alive.

╭┈───〔 💚 *STATUS* 〕┈───⊷
┋⋄ ➠ *Session:* ${senderNumber}
┋⋄ ➠ *Uptime:* ${runtime(process.uptime())}
┋⋄ ➠ *Node:* ${process.version}
┋⋄ ➠ *Mode:* ${config.WORK_TYPE}
╰─────────────────────⊷`;
  await sock.sendMessage(from, { text });
});