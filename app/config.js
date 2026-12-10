import path from 'node:path';
import { parseTimes } from './schedule.js';

const env = process.env;
const dataDir = env.DATA_DIR || '/data';
const minutes = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback) * 60_000;

export const cfg = {
    dataDir,
    profileDir: path.join(dataDir, 'profile'),
    screenshotDir: path.join(dataDir, 'screenshots'),
    chromiumPath: env.CHROMIUM_PATH || '/usr/bin/chromium',
    port: Number(env.PORT) || 8080,
    novncPort: Number(env.NOVNC_PORT) || 6080,
    checkTimes: parseTimes(env.CHECK_TIMES || '17:05,23:05'),
    country: (env.COUNTRY || 'FR').toUpperCase(),
    dashboardPassword: env.DASHBOARD_PASSWORD || '',
    notifyUrl: env.NOTIFY_URL || '',
    loginTimeout: minutes(env.LOGIN_TIMEOUT_MIN, 15),
    captchaTimeout: minutes(env.CAPTCHA_TIMEOUT_MIN, 10),
    orderTimeout: 90_000,
    pageTimeout: 60_000,
    pollInterval: 1000,
    f2pLimit: Number(env.F2P_LIMIT) || 20,
    dryRun: env.DRY_RUN === '1',
};
