const config = require('../config');

function getBotPic(conn) {
  if (config.BOT_PIC && config.BOT_PIC.startsWith('http')) {
    return { url: config.BOT_PIC };
  }
  return { url: config.BOT_PIC || './public/images/logo.png' };
}

module.exports = { getBotPic };