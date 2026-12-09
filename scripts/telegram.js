'use strict';

const mysql = require('mysql2/promise');
const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/database');
const { createSslookupClient } = require('../src/sslookup-client');
const { createBot } = require('../src/telegram/bot');
const { createPaymentClients, createTelegramClient } = require('../src/telegram/clients');
const { createDepositEmailJob, createDepositEmailSender, depositEmailErrorCode, readDepositEmailConfig } = require('../src/telegram/deposit-email');
const { createWorker, runTelegram } = require('../src/telegram/worker');

function configureDepositEmailJob(repository, signal) {
    const config = readDepositEmailConfig();
    if (!config.enabled) return;
    try {
        const sender = createDepositEmailSender(config);
        return createDepositEmailJob({
            repository, sender, signal,
            onError: (code, depositId) => console.warn('Thông báo email nạp USDT:', code, depositId),
        });
    } catch (error) {
        console.warn('Email nạp USDT tạm tắt:', depositEmailErrorCode(error));
    }
}

async function main() {
    const config = loadConfig();
    const { token, etherscanKey, allowedIds, allowPublic, confirmations } = config.telegram;
    if (!token || (!allowPublic && !allowedIds.size) || [...allowedIds].some((id) => !/^\d{1,16}$/.test(id))) {
        throw new Error('Thiếu token hoặc danh sách Telegram User ID hợp lệ.');
    }
    if (!config.sslookupApiKey) throw new Error('Thiếu SSLOOKUP_API_KEY.');

    const telegram = createTelegramClient(token);
    const chainFor = createPaymentClients({ apiKey: etherscanKey, confirmations });
    const instance = await mysql.createConnection(config.mysql);
    let database;
    const controller = new AbortController();
    const stop = () => controller.abort();
    try {
        const [[lock]] = await instance.execute('SELECT GET_LOCK(?, 0) AS acquired', ['etsy-tg:' + config.mysql.database.slice(0, 55)]);
        if (lock.acquired !== 1) throw new Error('Một worker khác đang chạy cho MySQL này.');
        instance.on('error', stop);
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        const heartbeat = setInterval(() => instance.ping().catch(stop), 30_000);
        heartbeat.unref();
        try {
            database = await openDatabase(config);
            const repository = database.telegram;
            const bot = createBot({ telegram, repository, chainFor, allowCustomer: (id) => allowPublic || allowedIds.has(id) });
            const onError = (scope) => console.warn('Bot Telegram gặp lỗi tạm thời:', scope);
            const worker = createWorker({ repository, chainFor, telegram, lookup: createSslookupClient(config), onError });
            const depositEmailJob = configureDepositEmailJob(repository, controller.signal);
            console.log('Worker Telegram đã khởi động.');
            if (!etherscanKey) console.warn('Thiếu ETHERSCAN_API_KEY. Chức năng đối soát blockchain đang tắt.');
            await runTelegram({ bot, repository, telegram, worker, onError, signal: controller.signal, scanEnabled: Boolean(etherscanKey), depositEmailJob });
        } finally {
            clearInterval(heartbeat);
        }
    } finally {
        if (database) await database.close();
        await instance.end().catch(() => {});
    }
}

main().catch(() => {
    console.error('Không khởi động được bot. Kiểm tra MySQL, worker đang chạy và cấu hình TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_USER_IDS, SSLOOKUP_API_KEY.');
    process.exitCode = 1;
});
