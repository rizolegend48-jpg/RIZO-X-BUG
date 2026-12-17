const { cmd } = require("../rizoo");

cmd({
  pattern: "ping",
  desc: "Latency check",
  category: "system",
  react: "🏓",
  filename: __filename,
}, async (sock, mek, m, { from }) => {
  const start = Date.now();
  const sent = await sock.sendMessage(from, { text: 'Pinging...' });
  const end = Date.now();
  await sock.sendMessage(from, {
    text: `Pong!\nLatency: ${end - start}ms`
  });
});