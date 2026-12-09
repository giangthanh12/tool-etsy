# Tool Etsy

Ứng dụng Node.js nội bộ gồm hai công cụ:

- **Chụp hình:** tải một hoặc tối đa 10 ảnh, dựng lại đúng kích thước/tỉ lệ và xuất vào thư mục tùy chọn ngay trên trình duyệt.
- **Tra cứu SSN:** gateway server-side cho sáu dịch vụ ssLOOKUP, có đăng nhập, RBAC, rate limit, audit và lưu response đầy đủ bằng MySQL.

Runtime tối thiểu là **Node.js 24**. MySQL được kết nối qua `mysql2`.

## Chuẩn bị MySQL

Tạo database và user riêng cho ứng dụng. Ví dụ chạy bằng tài khoản quản trị MySQL:

```sql
CREATE DATABASE tool_etsy CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'tool_etsy'@'127.0.0.1' IDENTIFIED BY 'replace-with-a-strong-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES
    ON tool_etsy.* TO 'tool_etsy'@'127.0.0.1';
FLUSH PRIVILEGES;
```

Ứng dụng tự tạo các bảng `users`, `sessions`, `lookups` và `audit_events` khi khởi động. Tài khoản MySQL production nên giới hạn theo đúng host chạy Node.js.

## Cài đặt lần đầu

```bash
npm ci
```

Tạo `.env` từ `.env.example` nếu dự án chưa có file này. Điền thông tin kết nối MySQL và `SSLOOKUP_API_KEY`.

```dotenv
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_USER=tool_etsy
MYSQL_PASSWORD=replace-with-a-strong-password
MYSQL_DATABASE=tool_etsy
```

Tạo admin đầu tiên bằng CLI tương tác:

```bash
npm run user:create
```

Khởi động ứng dụng:

```bash
npm start
```

Mặc định ứng dụng chỉ nghe tại `http://127.0.0.1:3000`.

## Lưu response ssLOOKUP

- MySQL lưu nguyên JSON của `create_task`, lần `check_task` gần nhất và `stop_task` nếu đã hủy, dưới dạng JSON đọc trực tiếp trong database.
- `GET /api/lookups/:id` trả dữ liệu trong `create_response`, `check_response` và `stop_response`. Chọn tác vụ trong lịch sử để xem lại.
- Response HTTP luôn có `Cache-Control: no-store` và chỉ operator sở hữu lookup hoặc admin mới truy cập được.
- Audit lưu metadata. Response, API key và mật khẩu MySQL không xuất hiện trong log ứng dụng.
- Session và CSRF dùng token ngẫu nhiên. MySQL chỉ lưu giá trị băm SHA-256 của token.

## Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---:|---|
| `SSLOOKUP_BASE_URL` | `https://sslookup.online` | Origin của ssLOOKUP API |
| `SSLOOKUP_API_KEY` | trống | API key chỉ dùng ở backend |
| `MYSQL_HOST` | `127.0.0.1` | MySQL host |
| `MYSQL_PORT` | `3306` | MySQL port |
| `MYSQL_USER` | `tool_etsy` | MySQL user |
| `MYSQL_PASSWORD` | trống | MySQL password |
| `MYSQL_DATABASE` | `tool_etsy` | MySQL database |
| `MYSQL_CONNECTION_LIMIT` | `10` | Kích thước connection pool |
| `MYSQL_SSL` | `false` | Bật TLS cho MySQL |
| `MYSQL_SSL_REJECT_UNAUTHORIZED` | `true` | Kiểm tra chứng chỉ MySQL |
| `SESSION_IDLE_MINUTES` | `15` | Hết hạn do không hoạt động |
| `SESSION_ABSOLUTE_HOURS` | `8` | Tuổi thọ tối đa session |
| `LOOKUP_RATE_PER_MINUTE` | `5` | Lookup/phút/user |
| `LOOKUP_RATE_PER_DAY` | `100` | Lookup/24 giờ/user |
| `AUDIT_RETENTION_DAYS` | `90` | Thời hạn audit |

## Production

```dotenv
NODE_ENV=production
HOST=127.0.0.1
COOKIE_SECURE=true
TRUST_PROXY=true
MYSQL_SSL=true
```

Production yêu cầu bind localhost, bật secure cookie và dùng upstream HTTPS. Chạy Node.js sau reverse proxy HTTPS và giới hạn quyền truy cập MySQL bằng firewall hoặc mạng riêng.

## Production với Docker Compose

Compose chạy hai container từ cùng image Node.js 24: `web` cho quản trị và `telegram` cho bot cùng job đối soát blockchain. Docker tự khởi động lại chúng, trừ khi đã bị dừng thủ công. Không cần Supervisor, PM2 hay cron.

### Dùng MySQL có sẵn

```bash
cp -n .env.docker.example .env.docker
chmod 600 .env.docker
```

Điền thông tin database, API key và token trong `.env.docker`. Nếu MySQL chạy trên máy host, dùng `MYSQL_HOST=host.docker.internal` và port MySQL thực tế (ví dụ `33062`). MySQL phải chấp nhận kết nối từ mạng Docker; nếu chỉ nghe trên loopback của host thì container không kết nối được. Không mở cổng database ra Internet để xử lý việc này. Với MySQL từ xa, dùng mạng riêng và cấu hình TLS phù hợp.

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f web telegram
```

Nếu chỉ cần web, dùng `docker compose up -d --build web`. Dừng worker cũ trước khi chạy container Telegram với cùng token.

### Dùng MySQL 8.4 do Compose quản lý

Ngoài `.env.docker`, tạo `.env.mysql`:

```bash
cp -n .env.mysql.example .env.mysql
chmod 600 .env.mysql
```

Điền `MYSQL_ROOT_PASSWORD` riêng trong `.env.mysql`. Đặt `MYSQL_DATABASE`, `MYSQL_USER` và `MYSQL_PASSWORD` giống nhau ở hai file. Compose tự đặt host và port MySQL nội bộ.

```bash
docker compose -f compose.yaml -f compose.mysql.yaml up -d --build
docker compose -f compose.yaml -f compose.mysql.yaml ps
```

MySQL không mở port ra host và dữ liệu nằm trong volume `mysql-data`. Không dùng `down -v` nếu cần giữ dữ liệu. Volume trống sẽ có database mới, không tự chuyển dữ liệu từ MySQL cũ. Dùng cùng cặp `-f` cho các lệnh quản trị stack này.

### Reverse proxy và quản trị

- Web chỉ xuất cổng trên VPS tại `127.0.0.1:3000`. Trỏ Nginx hoặc Caddy trên VPS đến địa chỉ này và bật HTTPS. Nếu cổng 3000 bận, ví dụ đặt `TOOL_ETSY_WEB_PORT=3080` khi chạy Compose rồi đổi upstream proxy sang cổng 3080. Giữ cùng giá trị cổng khi chạy lại Compose.
- Chỉ bật `TRUST_PROXY=true` trong `.env.docker` nếu proxy ghi đè `X-Forwarded-For` từ client bằng IP do proxy xác định (ví dụ Nginx một lớp: `proxy_set_header X-Forwarded-For $remote_addr;`).
- Nếu database chưa có admin, chạy `docker compose exec web npm run user:create`. Nếu đăng ký lệnh bot lần đầu, chạy `docker compose exec telegram npm run telegram:commands`.
- Các file cấu hình thật không được đưa vào image. Sau khi sửa `.env.docker`, chạy lại `docker compose up -d` để Compose áp dụng cấu hình mới; dùng `up -d --build` khi cập nhật code.

## API nội bộ

- Auth: `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- Catalog: `GET /api/lookup/services`
- Số dư API ssLOOKUP: `GET /api/lookup/balance` (chỉ admin), trả `balance` dạng chuỗi thập phân, `active` và `checked_at` theo UTC. Nguồn số dư là tài khoản ssLOOKUP của `SSLOOKUP_API_KEY`, độc lập với ví USDT của khách hàng.
- Lookup: `GET/POST /api/lookups`, `GET /api/lookups/:id`, `POST /api/lookups/:id/cancel`
- Admin: `GET/POST /api/admin/users`, `PATCH /api/admin/users/:id`, `GET /api/admin/audit`

## Kiểm thử

```bash
npm test
```

Bộ test sử dụng repository giả lập và response mẫu để kiểm tra luồng đăng nhập, phân quyền, lưu JSON và mở lại tác vụ.

Sau khi sửa sidebar dùng chung trong `public/sidebar.html` hoặc danh sách icon/font, chạy `npm run assets:ui` để cập nhật các trang và tài nguyên tương ứng. Các tài nguyên được phục vụ cục bộ và nằm sẵn trong dự án để chạy web bằng `npm start`.

Giao diện web hỗ trợ Tiếng Việt và English. Trình duyệt lưu riêng lựa chọn này với khóa `tool-etsy-language`. Khi thêm nhãn mới, khai báo hai bản dịch trong `public/i18n-catalog.js` và dùng `data-l10n` cho HTML hoặc `ToolI18n.bind` cho nội dung động. Dữ liệu nghiệp vụ và nội dung Telegram dùng giá trị gốc.

Nếu đã từng dùng SQLite, file SQLite cũ vẫn nằm ở đường dẫn đã cấu hình trước đó. Ứng dụng khởi tạo bảng MySQL mới. Tạo tài khoản admin trong MySQL trước khi đăng nhập.

## Bot Telegram và nạp USDT

Bot chạy trong một tiến trình riêng, mặc định dành cho tài khoản được duyệt. Thêm các biến sau vào file .env hiện tại:

| Biến | Giá trị |
|---|---|
| TELEGRAM_BOT_TOKEN | Token bot do BotFather cấp |
| TELEGRAM_ALLOWED_USER_IDS | Danh sách Telegram User ID, phân cách bằng dấu phẩy |
| TELEGRAM_ALLOW_PUBLIC | Mặc định false. Chỉ bật khi đã hoàn tất kiểm tra quyền truy cập và quyền cung cấp dữ liệu |
| ETHERSCAN_API_KEY | Key Etherscan V2. Ethereum Mainnet (1) có gói Free, BNB Smart Chain Mainnet (56) cần gói hỗ trợ BSC |
| BSC_CONFIRMATIONS | Số xác nhận tối thiểu trên BNB Smart Chain, mặc định 15 |
| ETH_CONFIRMATIONS | Số xác nhận tối thiểu trên Ethereum, mặc định 15 |

Chạy web nội bộ bằng npm start. Trong Quản trị → Bot Telegram, nhập địa chỉ nhận USDT riêng cho Ethereum Mainnet (ERC-20) và BNB Smart Chain Mainnet (BEP-20). Sau khi lưu, mỗi mạng có QR và công tắc nhận nạp riêng. Khách chọn mạng trên Telegram trước khi tạo đơn. Ethereum dùng hợp đồng Tether chuẩn 6 chữ số thập phân, BSC dùng hợp đồng Binance-Peg được khai báo trong danh mục mạng với 18 chữ số thập phân. Ví nội bộ lưu chung một đơn vị USDT. Menu Transaction hỗ trợ lọc và đối soát theo mạng.

Khi nâng cấp từ bản BSC cũ, dừng worker Telegram và web cũ trước khi chạy bản mới. MySQL tự bổ sung mã mạng cho đơn và giao dịch cũ, đồng thời giữ lại cấu hình ví BSC và giá dịch vụ. Cấu hình Ethereum mặc định tắt. Nếu cấu hình BSC cũ dùng hợp đồng token khác với hợp đồng chuẩn trong danh mục mạng, hệ thống giữ ví nhận và thông tin các đơn đã tạo, nhưng cần kiểm tra và bật lại BSC để tạo đơn mới.

Chạy worker bằng:

    npm run telegram

Chỉ chạy một worker cho mỗi bot và database. Worker sử dụng getUpdates nên bot không được có webhook đang bật. Menu khách, QR, số dư và kết quả đều hiển thị trong chat riêng Telegram.
Khách có thể gõ /id trong chat riêng để lấy Telegram User ID và gửi cho quản trị viên cấp quyền.

### Báo đơn nạp thành công qua Gmail

Worker có thể gửi email về một địa chỉ quản trị khi giao dịch USDT qua Telegram đã được hệ thống xác nhận và tự động ghi có. Email gồm số tiền thực nhận, mạng, mã đơn, TxID và giờ ghi có tại Việt Nam. Tính năng dành cho đơn tự động ghi có kể từ mốc bật lần đầu. Tắt tạm thời sẽ dừng gửi, và khi bật lại worker xử lý tiếp các đơn đủ điều kiện đang chờ.

1. Bật [Xác minh 2 bước](https://support.google.com/accounts/answer/185839) trên tài khoản Gmail gửi thư. Tạo [Mật khẩu ứng dụng](https://myaccount.google.com/apppasswords) tên `Tool Etsy SMTP`. Nếu tùy chọn này không có sẵn, xem [điều kiện của Google](https://support.google.com/accounts/answer/185833).
2. Thêm cấu hình sau vào `.env` khi chạy trực tiếp hoặc `.env.docker` khi chạy Compose. Điền địa chỉ Gmail đầy đủ và dán App Password 16 ký tự vào file riêng trên máy chủ. Giữ file cấu hình thật ngoài Git.

   ```dotenv
   DEPOSIT_EMAIL_ENABLED=false
   DEPOSIT_EMAIL_TO=admin@example.com
   GMAIL_SMTP_USER=sender@gmail.com
   GMAIL_SMTP_APP_PASSWORD=
   ```

3. Cho phép kết nối TCP đi ra `smtp.gmail.com:587`. Worker bắt buộc STARTTLS. Chạy `npm run telegram:email:test` để xác thực SMTP. Để chủ động gửi một thư mẫu, chạy `npm run telegram:email:test -- --send`. Lệnh thử dùng cấu hình Gmail ngay cả khi job đang tắt và hoạt động độc lập với MySQL, Etherscan và Telegram.
4. Với Docker, build image bằng `docker compose build telegram`, rồi dùng `docker compose run --rm --no-deps telegram npm run telegram:email:test` để thử, thêm `-- --send` khi muốn gửi một thư mẫu. Giữ các tùy chọn `-f` của cấu hình Compose đang dùng.
5. Khi đã kiểm tra hộp thư, đặt `DEPOSIT_EMAIL_ENABLED=true` và khởi động lại worker. Với Docker, dùng `docker compose up -d --build telegram`. Kiểm tra log của worker và đối chiếu email đầu tiên với trang Giao dịch.

Khi SMTP lỗi, worker lưu lịch thử lại sau 1, 5, 15 rồi tối đa 60 phút giữa các lần. Thư chỉ được đánh dấu đã gửi khi SMTP chấp nhận địa chỉ nhận. Nếu tiến trình gián đoạn giữa lúc Gmail chấp nhận thư và lúc MySQL lưu trạng thái, lần thử lại có thể tạo thư trùng với cùng `Message-ID`.

### Menu và sử dụng dịch vụ

Menu chính xuất hiện dưới ô nhập khi khách dùng `/start` hoặc `/menu`. Khi đang nhập yêu cầu, khách có nút **Về menu chính**. Lệnh `/language` mở bộ chọn Tiếng Việt và English ngay cả khi khách đang nhập. Lựa chọn được lưu theo tài khoản Telegram và áp dụng cả cho thông báo gửi sau.

Sau khi cập nhật worker, chạy `npm run telegram:commands` một lần để đăng ký lệnh trong chat riêng cho bot được cấu hình. Lệnh đăng ký không gửi tin nhắn. Telegram chọn ngôn ngữ mô tả lệnh theo cài đặt ứng dụng Telegram, còn lời nhắc của bot dùng ngôn ngữ khách đã chọn trong bot.

Trong **Khách hàng**, admin có thể tìm tài khoản Telegram, xem số dư khả dụng và đang giữ, cộng USDT có lý do và đổi trạng thái Active/Inactive. Mức cộng nhập bằng USDT, ví dụ `10.00`. Mỗi lần cộng thủ công có mục riêng trong lịch sử ví và audit. Khách Inactive vẫn xem được số dư và lịch sử nếu có quyền dùng bot. Bot chặn nạp và tra cứu mới, đồng thời tiếp tục xử lý các đơn nạp và lượt tra cứu đã xác nhận. Sau khi nâng cấp, khởi động lại cả web và worker để áp dụng schema và quy tắc trạng thái mới.

- Đơn nạp có thời hạn kiểm tra 30 phút. Số tiền cần nhận đã gồm hai chữ số lẻ. Khách cần tính phí rút sao cho số **thực nhận** đến đúng ví đúng số tiền. Menu Transaction trên Telegram hiển thị lịch sử và trạng thái từng đơn. Khi hết hạn, bot dừng tự kiểm tra, không hiển thị lại QR và không nhận TxID mới cho đơn đó. Admin vẫn có thể đối soát thủ công các giao dịch đã được ghi nhận.
- Mỗi mạng có mốc quét độc lập. Hệ thống đối chiếu mã mạng, hợp đồng USDT, địa chỉ, số tiền và thời hạn của đơn. Khóa chống ghi nhận trùng bao gồm mã mạng, TxID và chỉ số sự kiện. Một chuyển khoản on-chain được xác nhận không thay thế việc kiểm tra số dư Binance trong trường hợp Binance vẫn hiển thị chờ.
- Mỗi khách chạy một lô tra cứu tại một thời điểm, tối đa 20 dòng. Hệ thống giữ số dư trước, trừ phí từng dòng có kết quả hợp lệ và hoàn phần giữ của các dòng còn lại. Phản hồi không nhận dạng được hoặc yêu cầu upstream không rõ đã được nhận hay chưa được đánh dấu cần kiểm tra, không tính phí khách và không tự tạo lại.
- Dữ liệu đầu vào chỉ duy trì cho đến khi đã gửi upstream hoặc tác vụ kết thúc. Kết quả được xóa sau khi bot gửi thành công hoặc hết thời gian chờ gửi. Khi vận hành với dữ liệu thật, đặt MySQL và bản sao lưu của bot trên kho lưu trữ mã hóa, lưu khóa hạ tầng riêng và chỉ cho phép khách đã được cấp quyền tra cứu.
- Luồng QR USDT trong bot nằm ngoài phương thức thanh toán Telegram quy định cho dịch vụ số. Mặc định giữ nạp tiền tắt trong giai đoạn kiểm thử.

Test MySQL tùy chọn sử dụng MySQL 8 tạm với database tool_etsy_telegram_test, tài khoản root trống mật khẩu chỉ dành cho container cô lập, và biến TELEGRAM_TEST_MYSQL_SOCKET trỏ đến socket của container thử nghiệm.
