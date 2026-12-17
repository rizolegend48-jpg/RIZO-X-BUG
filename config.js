const path = require('path');

module.exports = {
  BOT_NAME: process.env.BOT_NAME || 'RIZO X MUBASHIR MD',
  OWNER_NAME: process.env.OWNER_NAME || 'RIZO',
  OWNER_NUMBER: process.env.OWNER_NUMBER || '923XXXXXXXXX',
  PREFIX: process.env.PREFIX || '.',
  BOT_FOOTER: process.env.BOT_FOOTER || '© Powered by RIZO X MUBASHIR MD',
  WORK_TYPE: process.env.WORK_TYPE || 'public',
  CHANNEL_LINK: process.env.CHANNEL_LINK || 'https://whatsapp.com/channel/0029Vb8Hsxs72WU1Dx57eu1q',
  FALLBACK_CHANNEL_JID: process.env.FALLBACK_CHANNEL_JID || '120363415257798894@newsletter',
  PORT: Number(process.env.PORT) || 3000,
  PUBLIC_URL: process.env.PUBLIC_URL || '',
  SESSION_DIR: process.env.SESSION_DIR || path.join(__dirname, 'sessions'),
  MAX_SESSIONS: Math.max(1, Number(process.env.MAX_SESSIONS) || 10),
  BOT_PIC: path.join(__dirname, 'public', 'images', 'logo.png'),
};
