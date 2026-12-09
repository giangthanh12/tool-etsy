'use strict';

const { createDepositEmailSender, depositEmailErrorCode, readDepositEmailConfig } = require('../src/telegram/deposit-email');

async function main(args) {
    if (args.length > 1 || (args.length === 1 && args[0] !== '--send')) {
        console.error('Cách dùng: npm run telegram:email:test [-- --send]');
        process.exitCode = 2;
        return;
    }
    const sender = createDepositEmailSender(readDepositEmailConfig());
    await sender.verify();
    console.log('Đã kết nối và xác thực Gmail SMTP.');
    if (args[0] === '--send') {
        await sender.sendTest();
        console.log('Gmail đã chấp nhận email mẫu gửi đến địa chỉ đã cấu hình.');
    }
}

main(process.argv.slice(2)).catch((error) => {
    const code = depositEmailErrorCode(error);
    if (code === 'SMTP_CONFIG_INVALID') console.error('Kiểm tra DEPOSIT_EMAIL_TO, GMAIL_SMTP_USER và GMAIL_SMTP_APP_PASSWORD trong cấu hình máy chủ.');
    else console.error('Kiểm tra Gmail SMTP thất bại:', code);
    process.exitCode = 1;
});
