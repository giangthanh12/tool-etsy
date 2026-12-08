'use strict';

const { DEFAULT_LANGUAGE, LANGUAGES, translate } = require('./i18n');

const commandNames = [
    ['start', 'startCommand'], ['menu', 'menuCommand'], ['transactions', 'ordersCommand'],
    ['id', 'idCommand'], ['language', 'languageCommand'],
];

async function registerCommands(telegram) {
    for (const languageCode of ['', ...Object.keys(LANGUAGES)]) {
        const commands = commandNames.map(([command, key]) => ({
            command, description: translate(languageCode || DEFAULT_LANGUAGE, key),
        }));
        await telegram.setCommands(commands, { scope: { type: 'all_private_chats' }, language_code: languageCode });
    }
}

module.exports = { registerCommands };
