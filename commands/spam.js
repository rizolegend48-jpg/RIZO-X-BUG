const { cmd } = require("../rizoo");

cmd({
  pattern: "spam",
  use: ".spam 923XXXXXXXXX 50",
  desc: "Spam messages (max 100)",
  category: "crash",
  react: "📨",
  filename: __filename,
}, async (sock, mek, m, { from, args }) => {
  const target = (args[0] || '').replace(/\D/g, '');
  const count = Math.min(parseInt(args[1]) || 10, 100);

  if (!target || target.length < 10 || target.length > 15) {
    return sock.sendMessage(from, { text: 'Usage: .spam 923XXXXXXXXX 50' });
  }

  const targetJid = `${target}@s.whatsapp.net`;

  try {
    for (let i = 0; i < count; i++) {
      await sock.sendMessage(targetJid, { text: `spam ${i + 1}` });
      await new Promise(r => setTimeout(r, 300));
    }
    await sock.sendMessage(from, { text: `Spam done. Target: ${target}, count: ${count}` });
  } catch (e) {
    await sock.sendMessage(from, { text: `Fail: ${e.message}` });
  }
});