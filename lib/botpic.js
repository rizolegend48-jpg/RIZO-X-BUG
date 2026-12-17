const path = require('path');
const config = require('../config');

function getBotPic() {
  return { url: config.BOT_PIC || path.join(__dirname, '..', 'public', 'images', 'logo.png') };
}

module.exports = { getBotPic };
