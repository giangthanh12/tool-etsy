'use strict';

const { loadConfig } = require('../src/config');
const { createTelegramClient } = require('../src/telegram/clients');
const { registerCommands } = require('../src/telegram/commands');

async function main() {
    await registerCommands(createTelegramClient(loadConfig().telegram.token));
    console.log('Đã đăng ký menu lệnh Telegram cho Tiếng Việt và English.');
}

main().catch((error) => {
    const status = Number.isInteger(error.status) ? ' (HTTP ' + error.status + ')' : '';
    console.error('Không đăng ký được menu lệnh Telegram' + status + '. Hãy kiểm tra token và kết nối.');
    process.exitCode = 1;
});
