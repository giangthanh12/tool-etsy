#!/usr/bin/env node
'use strict';

const readline = require('node:readline/promises');

const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/database');
const { hashPassword } = require('../src/security');

function readSecret(label) {
    if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== 'function') {
        throw new Error('Lệnh này cần chạy trong terminal tương tác để mật khẩu không bị hiển thị.');
    }

    return new Promise((resolve, reject) => {
        let value = '';
        process.stdout.write(label);
        process.stdin.setEncoding('utf8');
        process.stdin.setRawMode(true);
        process.stdin.resume();

        function cleanup() {
            process.stdin.setRawMode(false);
            process.stdin.pause();
            process.stdin.removeListener('data', onData);
            process.stdout.write('\n');
        }

        function onData(character) {
            if (character === '\u0003') {
                cleanup();
                reject(new Error('Đã hủy.'));
                return;
            }
            if (character === '\r' || character === '\n') {
                cleanup();
                resolve(value);
                return;
            }
            if (character === '\u007f' || character === '\b') {
                value = value.slice(0, -1);
                return;
            }
            if (character >= ' ') value += character;
        }

        process.stdin.on('data', onData);
    });
}

async function main() {
    const config = loadConfig();
    const database = await openDatabase(config);
    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });

    try {
        const username = (await prompt.question('Tên đăng nhập: ')).trim();
        const roleInput = (await prompt.question('Vai trò [admin/operator] (mặc định admin): ')).trim().toLowerCase();
        prompt.close();

        const role = roleInput || 'admin';
        if (!/^[A-Za-z0-9._-]{3,64}$/.test(username)) {
            throw new Error('Tên đăng nhập cần 3-64 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.');
        }
        if (!['admin', 'operator'].includes(role)) throw new Error('Vai trò chỉ có thể là admin hoặc operator.');
        if (await database.getUserByUsername(username)) throw new Error('Tên đăng nhập đã tồn tại.');

        const password = await readSecret('Mật khẩu (tối thiểu 12 ký tự): ');
        const confirmation = await readSecret('Nhập lại mật khẩu: ');
        if (password !== confirmation) throw new Error('Hai mật khẩu không khớp.');

        const user = await database.createUser({
            passwordHash: await hashPassword(password),
            role,
            username,
        });
        process.stdout.write(`Đã tạo ${user.role} “${user.username}”.\n`);
    } finally {
        prompt.close();
        await database.close();
    }
}

main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
});
