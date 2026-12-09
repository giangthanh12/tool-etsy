'use strict';

const webMessages = require('../../public/i18n-catalog');

const DEFAULT_LANGUAGE = 'vi';
const LANGUAGES = Object.freeze({ vi: 'Tiếng Việt', en: 'English' });
const messages = {
    "menu": ["Chọn chức năng.","Choose an option."],
    "services": ["🔎 Dịch vụ","🔎 Services"],
    "deposit": ["💳 Nạp USDT","💳 Add funds"],
    "wallet": ["💰 Số dư","💰 Balance"],
    "orders": ["📋 Giao dịch","📋 Transactions"],
    "faq": ["❔ FAQ","❔ FAQ"],
    "language": ["🌐 Ngôn ngữ","🌐 Language"],
    "back": ["⬅️ Về menu chính","⬅️ Back to Main Menu"],
    "pickLanguage": ["Chọn ngôn ngữ · Choose your language","Choose your language · Chọn ngôn ngữ"],
    "faqPending": ["FAQ đang cập nhật.","The FAQ is coming soon."],
    "startCommand": ["Mở bot và menu chính","Start the bot and show the main menu"],
    "menuCommand": ["Về menu chính","Open the main menu"],
    "ordersCommand": ["Xem lịch sử nạp","View deposit history"],
    "idCommand": ["Xem Telegram ID","Show your Telegram user ID"],
    "languageCommand": ["Chọn ngôn ngữ","Choose your language"],
    "chatId": ["Telegram User ID: {id}","Telegram User ID: {id}"],
    "inactive": ["Tài khoản đang tạm ngưng. Bạn vẫn có thể xem số dư và lịch sử.","Your account is suspended. You can still view your balance and history."],
    "notAllowed": ["Tài khoản chưa được cấp quyền sử dụng bot.","Your account is not authorized to use this bot."],
    "pickService": ["Chọn dịch vụ tra cứu.","Choose a lookup service."],
    "noPrice": ["Chưa mở dịch vụ.","This service is not available."],
    "servicePrice": ["{amount} USDT/lượt","{amount} USDT per lookup"],
    "perLineFormat": ["Định dạng mỗi dòng:","Format for each line:"],
    "perLineHelp": ["Mỗi dòng là một lượt, tối đa {max} dòng.","One lookup per line, up to {max} lines."],
    "fieldSeparator": ["Dùng dấu | để ngăn cách các trường.","Separate fields with |."],
    "dobInputFormat": ["Nhập ngày sinh theo định dạng **YYYY-MM-DD**.","Enter the date of birth as **YYYY-MM-DD**."],
    "pickNetwork": ["Chọn mạng USDT dùng để nạp.","Choose the USDT network for your deposit."],
    "noNetworks": ["Nạp tiền đang tạm dừng.","Deposits are temporarily paused."],
    "networkDisabled": ["Mạng này đang tạm dừng nhận nạp. Hãy chọn lại mạng.","This network has deposits paused. Choose another network."],
    "wrongNetwork": ["Mạng nạp không hợp lệ.","Invalid deposit network."],
    "unsupportedNetwork": ["Mạng nạp không còn được hỗ trợ.","This deposit network is no longer supported."],
    "pickAmount": ["Chọn số USDT muốn nạp qua {network}.","Choose how much USDT to deposit on {network}."],
    "otherAmount": ["Số khác","Other amount"],
    "changeNetwork": ["Đổi mạng","Change network"],
    "customAmount": ["Nhập số USDT nguyên từ 10 trở lên cho {network}.","Enter a whole USDT amount of at least 10 for {network}."],
    "invalidAmount": ["Nhập số USDT nguyên từ 10 đến 999999.","Enter a whole USDT amount between 10 and 999999."],
    "chainUnavailable": ["Chưa đọc được dữ liệu {network}. Vui lòng thử lại sau.","Could not read {network} data. Try again later."],
    "orderLimit": ["Bạn đã có ba đơn nạp đang chờ.","You already have three pending deposits."],
    "amountBusy": ["Mức nạp này đang bận. Vui lòng chọn số tiền khác.","This deposit amount is busy. Choose another amount."],
    "qrTitle": ["Nạp USDT · {network}","USDT deposit · {network}"],
    "orderId": ["Mã giao dịch: {id}","Order ID: {id}"],
    "exactAmount": ["Chuyển chính xác: {amount} USDT","Send exactly: {amount} USDT"],
    "recipient": ["Ví nhận: {address}","Receiving wallet: {address}"],
    "deadline": ["Hạn kiểm tra: {time}","Verification deadline: {time}"],
    "vietnamTime": ["(giờ Việt Nam)","(Vietnam time)"],
    "qrHint": ["QR chỉ chứa địa chỉ nhận. Chọn đúng mạng và số USDT thực nhận khi chuyển.","The QR contains the receiving address. Use the specified network and make sure the exact USDT amount is received."],
    "copyAddress": ["Sao chép ví","Copy address"],
    "checkOrder": ["Kiểm tra trạng thái","Check status"],
    "openQr": ["Xem QR","View QR"],
    "orderHistory": ["Giao dịch nạp gần đây","Recent deposits"],
    "noOrders": ["Chưa có giao dịch nạp.","No deposits yet."],
    "orderNotFound": ["Không tìm thấy giao dịch.","Deposit not found."],
    "transferNetwork": ["Mạng: {network}","Network: {network}"],
    "orderAmount": ["Số tiền cần chuyển: {amount} USDT","Amount due: {amount} USDT"],
    "orderStatus": ["Trạng thái: {status}","Status: {status}"],
    "paidAmount": ["Đã cộng: {amount} USDT","Credited: {amount} USDT"],
    "expiredHelp": ["Đã quá 30 phút. Bot đã dừng kiểm tra giao dịch này.","The 30-minute window has closed. Automatic verification has stopped."],
    "newOrder": ["Tạo giao dịch mới","Create new deposit"],
    "claimOrder": ["Gửi TxID đối soát","Submit TxID"],
    "claimPrompt": ["Gửi mã TxID bắt đầu bằng 0x để đối soát đơn này.","Send the TxID beginning with 0x for this deposit."],
    "invalidHash": ["TxID không hợp lệ.","Invalid TxID."],
    "claimReceived": ["Đã ghi nhận TxID. Bot sẽ báo khi đơn được đối soát.","TxID received. The bot will notify you when this deposit is reconciled."],
    "claimClosed": ["Giao dịch không còn chờ đối soát.","This deposit is no longer awaiting reconciliation."],
    "orderExpired": ["Giao dịch đã hết hạn kiểm tra.","This deposit has expired."],
    "depositStatus.paid": ["Đã cộng","Credited"],
    "depositStatus.pending": ["Đang chờ","Pending"],
    "depositStatus.expired": ["Hết hạn","Expired"],
    "depositStatus.review": ["Đang đối soát","Under review"],
    "walletEntry.deposit": ["Nạp: +{amount} USDT","Deposit: +{amount} USDT"],
    "walletEntry.manual_credit": ["Quản trị viên cộng: +{amount} USDT","Admin credit: +{amount} USDT"],
    "walletEntry.lookup": ["Tra cứu: {amount} USDT","Lookup fee: {amount} USDT"],
    "balance": ["Số dư khả dụng: {amount} USDT","Available balance: {amount} USDT"],
    "held": ["Đang giữ cho tra cứu: {amount} USDT","On hold for lookups: {amount} USDT"],
    "walletHistory": ["Giao dịch gần đây:","Recent activity:"],
    "batchCount": ["{service} · {count} dòng","{service} · Rows: {count}"],
    "batchMaximum": ["Tối đa: {amount} USDT","Maximum: {amount} USDT"],
    "batchFeeRule": ["Chỉ thu phí cho lượt có kết quả.","Only successful results are charged."],
    "consent": ["Xác nhận bạn có quyền tra cứu và có sự đồng ý cần thiết đối với dữ liệu đã gửi.","Confirm you are authorized to look up this data and have any required consent."],
    "confirmBatch": ["Xác nhận và tra cứu","Confirm and run"],
    "batchDone": ["Lô này đã được xử lý.","This batch has already been processed."],
    "batchExpired": ["Lô tra cứu đã hết hạn. Vui lòng gửi lại.","This lookup batch has expired. Submit it again."],
    "batchBusy": ["Bạn đang có một lô chạy. Hãy đợi lô đó hoàn tất.","You already have a batch running. Wait for it to finish."],
    "batchFunds": ["Số dư khả dụng không đủ. Bạn có thể nạp thêm và xác nhận lại.","Your available balance is too low. Add funds and confirm again."],
    "batchLimit": ["Tối đa {max} dòng mỗi lần.","Maximum of {max} lines per batch."],
    "batchFields": ["Dòng {line} cần {count} trường.","Line {line} requires {count} fields."],
    "batchLineError": ["Dòng {line}: {error}","Line {line}: {error}"],
    "batchEmpty": ["Gửi ít nhất một dòng tra cứu.","Send at least one line to look up."],
    "progress": ["Đã xử lý {processed}/{total} · Có kết quả {matched} · Không tìm thấy {missing} · Lỗi/cần kiểm tra {other}","Processed {processed}/{total} · Matches {matched} · No match {missing} · Failed/review {other}"],
    "resultRow": ["Dòng {line}","Line {line}"],
    "result.no_match": ["Không tìm thấy","No match"],
    "result.failed": ["Không hoàn thành","Failed"],
    "result.review": ["Cần kiểm tra","Needs review"],
    "paymentNotice": ["Đã cộng {amount} USDT.","Credited {amount} USDT."],
    "paymentLink": ["Xem giao dịch: {url}","View transaction: {url}"],
};

function telegramLanguage(value) {
    return Object.hasOwn(LANGUAGES, value) ? value : DEFAULT_LANGUAGE;
}

function translate(language, key, params = {}, fallback = key) {
    const pair = Object.hasOwn(messages, key) ? messages[key]
        : Object.hasOwn(webMessages, key) ? webMessages[key] : null;
    const template = pair?.[telegramLanguage(language) === 'en' ? 1 : 0] ?? fallback;
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) => String(params[name] ?? ''));
}

function errorText(error, language) {
    if (!error.messageKey) return error.message;
    const params = { ...error.messageParams };
    if (error.field) params.field = translate(language, 'fields.' + error.field, {}, error.field);
    return translate(language, error.messageKey, params, error.message);
}

module.exports = { DEFAULT_LANGUAGE, LANGUAGES, telegramLanguage, translate, errorText };
