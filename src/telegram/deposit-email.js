'use strict';

const { createTransport } = require('nodemailer');
const { formatUnits } = require('./domain');
const { getNetwork } = require('./networks');

const MAILBOX = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const RETRY_SECONDS = [60, 300, 900, 3600];
const ERROR_CODES = new Set([
    'EAUTH', 'EDNS', 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ETLS', 'EENVELOPE', 'EMESSAGE',
    'SMTP_CONFIG_INVALID', 'SMTP_NOT_ACCEPTED',
]);
const vietnamTime = new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Ho_Chi_Minh',
});

function readDepositEmailConfig(env = process.env) {
    return {
        enabled: /^true$/i.test(env.DEPOSIT_EMAIL_ENABLED?.trim() ?? ''),
        to: env.DEPOSIT_EMAIL_TO?.trim() ?? '',
        user: env.GMAIL_SMTP_USER?.trim() ?? '',
        appPassword: env.GMAIL_SMTP_APP_PASSWORD?.replace(/\s/g, '') ?? '',
    };
}

function depositEmailErrorCode(error) {
    if (ERROR_CODES.has(error?.code)) return error.code;
    const responseCode = error?.responseCode;
    if (Number.isInteger(responseCode) && responseCode >= 400 && responseCode <= 599) return `SMTP_${responseCode}`;
    return 'SMTP_FAILED';
}

function createDepositEmailSender({ user, to, appPassword }, makeTransport = createTransport) {
    if (!MAILBOX.test(user) || !MAILBOX.test(to) || !/^[a-z0-9]{16}$/i.test(appPassword)) {
        throw Object.assign(new Error('Cần địa chỉ Gmail gửi, địa chỉ nhận và App Password 16 ký tự.'), { code: 'SMTP_CONFIG_INVALID' });
    }
    const transport = makeTransport({
        host: 'smtp.gmail.com', port: 587, secure: false, requireTLS: true,
        auth: { user, pass: appPassword }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    });

    async function sendMail(message) {
        const result = await transport.sendMail({ from: { name: 'Tool Etsy', address: user }, to, ...message });
        if (!result.accepted?.length) {
            throw Object.assign(new Error('SMTP chưa chấp nhận người nhận.'), { code: 'SMTP_NOT_ACCEPTED' });
        }
    }

    return {
        verify: () => transport.verify(),
        sendTest: () => sendMail({
            subject: '[Tool Etsy] Kiểm tra SMTP Gmail',
            text: 'Đây là email mẫu để xác nhận cấu hình thông báo nạp USDT.',
        }),
        sendDeposit: (deposit) => {
            const network = getNetwork(deposit.chain_id);
            const amount = formatUnits(deposit.paid_units);
            const networkName = network ? network.name + ' (' + network.standard + ')' : 'Chain ' + deposit.chain_id;
            return sendMail({
                messageId: `<deposit-${deposit.id}@${user.split('@')[1].toLowerCase()}>`,
                subject: `[Tool Etsy] Đã nhận ${amount} USDT · ${network?.standard ?? networkName}`,
                text: [
                    'Tool Etsy đã tự động ghi có một đơn nạp USDT.',
                    '',
                    `Số tiền thực nhận: ${amount} USDT`,
                    `Mạng: ${networkName}`,
                    `Mã đơn: ${deposit.id}`,
                    `TxID: ${deposit.tx_hash}`,
                    `Thời gian ghi có: ${vietnamTime.format(Number(deposit.paid_at) * 1000)} (giờ Việt Nam)`,
                ].join('\n'),
            });
        },
    };
}

function createDepositEmailJob({ repository, sender, signal, onError }) {
    let startAt;
    return async function deliverDepositEmails() {
        if (signal.aborted) return;
        startAt ??= await repository.startDepositEmails();
        for (const deposit of await repository.pendingDepositEmails(startAt)) {
            if (signal.aborted) break;
            const delay = RETRY_SECONDS[Math.min(deposit.attempts, RETRY_SECONDS.length - 1)];
            if (!await repository.claimDepositEmail(deposit.id, deposit.attempts, delay)) continue;
            if (signal.aborted) break;
            try {
                await sender.sendDeposit(deposit);
            } catch (error) {
                onError(depositEmailErrorCode(error), deposit.id);
                continue;
            }
            await repository.markDepositEmailSent(deposit.id);
        }
    };
}

module.exports = { readDepositEmailConfig, depositEmailErrorCode, createDepositEmailSender, createDepositEmailJob };
