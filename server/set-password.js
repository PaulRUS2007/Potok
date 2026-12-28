import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.js';
import { openDatabase, closeDatabase } from './db.js';
import { resetAdminPassword } from './auth.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envPath = path.join(rootDir, '.env');
if (fs.existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    console.warn(`Не удалось прочитать .env: ${error.message}`);
  }
}

const password = process.argv[2];
if (!password) {
  console.error('Использование: npm run set-password -- <новый пароль>');
  console.error('Пароль должен содержать не менее 8 символов.');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Пароль слишком короткий: нужно не менее 8 символов.');
  process.exit(1);
}

const config = loadConfig(process.env, rootDir);
const db = openDatabase(config.dbPath);
try {
  resetAdminPassword(db, password);
  console.log('Пароль администратора обновлён. Все активные сессии завершены.');
  if (process.env.ADMIN_PASSWORD) {
    console.warn('Внимание: переменная ADMIN_PASSWORD задана в окружении или .env.');
    console.warn('При следующем запуске сервера она имеет приоритет и заменит этот пароль.');
  }
} finally {
  closeDatabase(db);
}
