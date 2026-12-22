// Finds and drives the browser: the user's own Chromium-based one (Brave, Chrome, Edge...),
// with a profile of its own so the user's tabs and logins are never touched.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

// Playwright can only drive Chromium-based browsers.
const CHROMIUM_BASED = /(^|[\\/])(brave|chrome|chromium|msedge|vivaldi|opera|thorium)(\.exe)?$/i;
const run = (command, args) => execFileSync(command, args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, windowsHide: true,
});

/** Executable of the default web browser on Windows, or undefined. */
export function defaultBrowser(env = process.env, exec = run) {
    try {
        const value = (key, ...name) => /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(exec('reg', ['query', key, ...name]))?.[1].trim();
        const id = value('HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId');
        const command = id && value(`HKCR\\${id}\\shell\\open\\command`, '/ve');
        const file = command && /^"([^"]+)"|^(.+?\.exe)/i.exec(command);
        return file ? (file[1] ?? file[2]).replace(/%([^%]+)%/g, (match, name) => env[name] ?? match) : undefined;
    } catch {
        return undefined;
    }
}

/** The browser to drive: the default one if it can be, else Brave, Chrome or Edge. */
export function findBrowser({ env = process.env, exists = fs.existsSync, preferred = defaultBrowser(env) } = {}) {
    if (env.CHROMIUM_PATH) return exists(env.CHROMIUM_PATH) ? env.CHROMIUM_PATH : undefined;
    if (preferred && CHROMIUM_BASED.test(preferred) && exists(preferred)) return preferred;
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    return ['BraveSoftware/Brave-Browser/Application/brave.exe', 'Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
        .flatMap((relative) => roots.map((root) => path.join(root, relative)))
        .find((file) => exists(file));
}

export const browserName = (executable) => path.basename(executable).replace(/\.exe$/i, '').toLowerCase();

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const visible = (locator) => locator.first().isVisible().catch(() => false);

export class WindowClosed extends Error {
    constructor() {
        super('La fenêtre du navigateur a été fermée.');
        this.name = 'WindowClosed';
    }
}
export const isWindowClosed = (error) => error instanceof WindowClosed
    || /Target page, context or browser has been closed|Target closed|Browser has been closed/.test(error?.message ?? '');

// Headless Chromium says so in its user agent: reuse the real one of the same browser.
const userAgents = new Map();
async function realUserAgent(executable) {
    if (!userAgents.has(executable)) {
        const probe = await chromium.launch({ executablePath: executable, headless: true });
        try {
            const agent = await (await probe.newPage()).evaluate(() => navigator.userAgent);
            userAgents.set(executable, agent.replace('HeadlessChrome', 'Chrome'));
        } finally {
            await probe.close();
        }
    }
    return userAgents.get(executable);
}

const identity = (cookie) => `${cookie.name}|${cookie.domain}|${cookie.path}`;

/**
 * Opens the app's browser profile. `headless`: invisible (background passes); otherwise a
 * real window. Saved cookies fill in what the profile lost (session cookies, or a profile
 * that cannot be decrypted after the folder moved to another computer).
 */
export async function openBrowser({ executable, profileDir, timeout, headless = true, cookies = [], extraCookies = [] }) {
    await fsp.mkdir(profileDir, { recursive: true });
    for (const lock of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        await fsp.rm(path.join(profileDir, lock), { force: true });
    }
    const context = await chromium.launchPersistentContext(profileDir, {
        executablePath: executable,
        headless,
        userAgent: headless ? await realUserAgent(executable) : undefined,
        viewport: headless ? { width: 1280, height: 800 } : null,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        locale: 'en-US', // the selectors rely on English labels
        args: [
            '--no-first-run',
            '--no-default-browser-check',
            '--password-store=basic',
            '--disable-blink-features=AutomationControlled',
            '--window-size=1280,860',
        ],
    });
    context.setDefaultTimeout(timeout);
    const present = new Set((await context.cookies()).map(identity));
    const now = Date.now() / 1000;
    const missing = cookies.filter((c) => !present.has(identity(c)) && (c.expires === undefined || c.expires === -1 || c.expires > now));
    if (missing.length) await context.addCookies(missing).catch(() => {});
    if (extraCookies.length) await context.addCookies(extraCookies).catch(() => {});
    return context;
}

/** A browser that just started may abort the first navigation (restore, welcome tab). */
export async function goto(page, url) {
    for (let attempt = 1; ; attempt++) {
        if (page.isClosed()) throw new WindowClosed();
        try {
            return await page.goto(url, { waitUntil: 'domcontentloaded' });
        } catch (error) {
            if (page.isClosed()) throw new WindowClosed();
            if (attempt >= 3 || !/ERR_ABORTED|frame was detached|interrupted by another navigation/.test(error.message)) throw error;
            await sleep(2000);
        }
    }
}

const banners = new WeakMap();
/**
 * A line at the top of a window, saying what the app is doing: without it people close the
 * window during the silent moments, before the store has confirmed anything. It never takes a
 * click, and comes back after each page change.
 */
export async function showBanner(page, text) {
    if (!banners.has(page)) page.on('load', () => paint(page));
    banners.set(page, text);
    await paint(page);
}
const paint = (page) => page.evaluate((text) => {
    const id = 'egc-banner';
    const box = document.getElementById(id) ?? document.createElement('div');
    box.id = id;
    box.textContent = text;
    Object.assign(box.style, {
        position: 'fixed', left: '0', right: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none', padding: '12px 20px',
        background: '#ff7a18', color: '#111', font: '600 15px/1.4 "Segoe UI", system-ui, sans-serif', textAlign: 'center', boxShadow: '0 2px 12px rgba(0,0,0,.4)',
    });
    if (!box.isConnected) document.documentElement.append(box);
}, banners.get(page)).catch(() => {}); // between two pages: the next one gets it

/** True when a match is really on screen: hidden challenges are parked outside the page. */
export async function onScreen(locator, [width, height]) {
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
        const item = locator.nth(i);
        const box = await item.boundingBox().catch(() => null);
        if (box && box.width > 10 && box.height > 10 && box.x < width && box.y < height
            && box.x + box.width > 0 && box.y + box.height > 0 && await item.isVisible().catch(() => false)) return true;
    }
    return false;
}
