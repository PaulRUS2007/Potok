import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.js';
import { createApplication } from './app.js';
import { closeDatabase } from './db.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envPath = path.join(rootDir, '.env');
if (fs.existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    console.warn(`[potok] Не удалось прочитать .env: ${error.message}`);
  }
}

const config = loadConfig(process.env, rootDir);
for (const warning of config.warnings) console.warn(`[potok] Внимание: ${warning}`);

const app = createApplication({ config });
const { server, db, authInfo } = app;

server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    console.error(`[potok] Порт ${config.port} уже занят. Укажите другой PORT в .env или запустите другой экземпляр.`);
  } else {
    console.error('[potok] Ошибка сервера:', error);
  }
  closeDatabase(db);
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  const shownHost = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;

  const localBase = `http://${shownHost}:${port}${config.basePath || ''}`;
  console.log('');
  console.log('  Potok — панель управления трафиком');
  console.log('  ─────────────────────────────────────────────');
  console.log(`  Панель:        ${localBase}/`);
  console.log(`  Проверка:      ${localBase}/health`);
  if (config.basePath) console.log(`  BASE_PATH:     ${config.basePath}`);
  console.log(`  Часовой пояс:  ${config.timeZone}`);
  console.log(`  TRUST_PROXY:   ${config.trustProxy ? 'включён' : 'выключен'}`);
  if (config.publicBaseUrl) console.log(`  Ссылки:        ${config.publicBaseUrl}/c/<id>`);
  else console.log(`  Ссылки:        ${localBase}/c/<id>`);
  console.log('');
  if (authInfo.generatedPassword) {
    console.log('  Пароль администратора создан автоматически (показывается один раз):');
    console.log('');
    console.log(`      ${authInfo.generatedPassword}`);
    console.log('');
    console.log('  Сохраните его. Сменить пароль: npm run set-password -- <новый пароль>');
    console.log('');
  }
  if (config.dbPath !== ':memory:') {
    console.log(`  База данных:   ${config.dbPath}`);
    console.log('');
  }
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[potok] Получен ${signal}, останавливаю сервер…`);
  server.close(() => {
    closeDatabase(db);
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
