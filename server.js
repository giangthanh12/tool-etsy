'use strict';

const http = require('node:http');
const path = require('node:path');

const { createApplication } = require('./src/application');
const { loadConfig } = require('./src/config');
const { openDatabase } = require('./src/database');
const { createSslookupClient } = require('./src/sslookup-client');

const PUBLIC_DIRECTORY = path.join(__dirname, 'public');

async function createServer(options = {}) {
    const config = options.config || loadConfig();
    const ownsDatabase = !options.database;
    const database = options.database || await openDatabase(config);
    const sslookupClient = options.sslookupClient || createSslookupClient(config);
    const application = createApplication({
        config,
        database,
        publicDirectory: options.publicDirectory || PUBLIC_DIRECTORY,
        rateLimiter: options.rateLimiter,
        sslookupClient,
    });
    const server = http.createServer(application.handler);

    server.on('close', () => {
        application.dispose();
        if (ownsDatabase) database.close().catch(() => {});
    });
    server.context = { application, config, database, sslookupClient };
    return server;
}

async function start() {
    const config = loadConfig();
    const server = await createServer({ config });
    server.listen(config.port, config.host, () => {
        console.log(`Tool Etsy đang chạy tại http://${config.host}:${config.port}`);
    });

    function shutdown() {
        server.close((error) => {
            if (error) {
                console.error('Không thể dừng máy chủ an toàn.');
                process.exitCode = 1;
            }
        });
    }
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
}

if (require.main === module) {
    start().catch(() => {
        console.error('Không thể khởi động Tool Etsy. Kiểm tra cấu hình MySQL và biến môi trường.');
        process.exitCode = 1;
    });
}

module.exports = { createServer };
