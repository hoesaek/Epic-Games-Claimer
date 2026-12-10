// Everything that drives the Epic Games Store pages.
// Checked against the live store in December 2026; older selectors are kept as fallbacks.
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

export const FREE_GAMES_URL = 'https://store.epicgames.com/en-US/free-games';
const LOGIN_URL = 'https://www.epicgames.com/id/login?lang=en-US&noHostRedirect=true&redirectUrl='
    + encodeURIComponent(FREE_GAMES_URL);

// Main button of a product page ("Get", "In Library"...). Class names are hashed: match a part.
const CTA = 'button[data-testid="purchase-cta-button"], button[class*="BuyButton"]';
// Anything only a human may answer: Epic's hCaptcha ("talon") challenge, a parental PIN.
const HUMAN_CHECK = '[id^="talon_container"], iframe[src*="hcaptcha.com"][src*="frame=challenge"], .payment-pin-code';
const ORDER = ['Place Order', 'Add to library']
    .map((text) => `button:has-text("${text}"):not(:has(.payment-loading--loading))`).join(', ');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const visible = (locator) => locator.first().isVisible().catch(() => false);

export class WindowClosed extends Error {
    constructor() {
        super('La fenêtre du navigateur a été fermée.');
        this.name = 'WindowClosed';
    }
}
export const isWindowClosed = (error) => error instanceof WindowClosed
    || /Target page, context or browser has been closed|Target closed/.test(error?.message ?? '');

// Headless Chromium says so in its user agent; reuse the real one of the same browser.
const realUserAgents = new Map();
async function realUserAgent(cfg) {
    if (!realUserAgents.has(cfg.chromiumPath)) {
        const probe = await chromium.launch({ executablePath: cfg.chromiumPath, headless: true, chromiumSandbox: cfg.sandbox === true });
        try {
            const agent = await (await probe.newPage()).evaluate(() => navigator.userAgent);
            realUserAgents.set(cfg.chromiumPath, agent.replace('HeadlessChrome', 'Chrome'));
        } finally {
            await probe.close();
        }
    }
    return realUserAgents.get(cfg.chromiumPath);
}

/** `headless`: invisible browser (desktop background runs); otherwise a real window. */
export async function openBrowser(cfg, savedCookies = [], { headless = cfg.headless === true } = {}) {
    await fs.mkdir(cfg.profileDir, { recursive: true });
    // Left behind when the container is killed; Chromium would refuse to start.
    for (const lock of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        await fs.rm(path.join(cfg.profileDir, lock), { force: true });
    }

    const context = await chromium.launchPersistentContext(cfg.profileDir, {
        executablePath: cfg.chromiumPath,
        headless,
        userAgent: headless ? await realUserAgent(cfg) : undefined,
        viewport: headless ? { width: 1280, height: 800 } : null,
        chromiumSandbox: cfg.sandbox === true,
        // Shutdown is handled by the app, which closes the browser cleanly to keep the login.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        locale: 'en-US', // the selectors below rely on English labels
        args: [
            '--disable-dev-shm-usage',
            '--password-store=basic',
            '--disable-blink-features=AutomationControlled',
            '--no-first-run',
            '--window-position=0,0',
            '--window-size=1280,800',
        ],
    });
    context.setDefaultTimeout(cfg.pageTimeout);

    // Restore what the profile no longer has: Chromium drops session cookies on exit, and
    // cannot decrypt the others once a portable folder moved to another computer.
    const identity = (cookie) => `${cookie.name}|${cookie.domain}|${cookie.path}`;
    const present = new Set((await context.cookies()).map(identity));
    const missing = savedCookies.filter((cookie) => !present.has(identity(cookie))
        && (cookie.expires === -1 || cookie.expires === undefined || cookie.expires > Date.now() / 1000));
    if (missing.length) await context.addCookies(missing).catch(() => {});
    await context.addCookies([
        { name: 'OptanonAlertBoxClosed', value: new Date(Date.now() - 5 * 86_400_000).toISOString(), domain: '.epicgames.com', path: '/' },
        { name: 'HasAcceptedAgeGates', value: 'USK:9007199254740991,general:18,EPIC SUGGESTED RATING:18', domain: 'store.epicgames.com', path: '/' },
    ]);
    return context;
}

/** A browser that just started may abort the first navigation (welcome tab, restore). */
async function goto(page, url) {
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

/** Display name when signed in, null when signed out. Throws if the store does not show up. */
async function readUser(page, timeout) {
    const nav = page.locator('egs-navigation');
    await nav.waitFor({ state: 'attached', timeout });
    // The attribute is filled in by a script shortly after the element appears.
    for (let i = 0; i < 10; i++) {
        if (await nav.getAttribute('isloggedin') === 'true') return await nav.getAttribute('displayname') || 'Compte Epic';
        await sleep(500);
    }
    return null;
}

/** User name, null when signed out, undefined when Epic shows a security check instead of the store. */
export async function checkLogin(page, { cfg }) {
    await goto(page, FREE_GAMES_URL);
    try {
        return await readUser(page, cfg.pageTimeout);
    } catch {
        if (page.isClosed()) throw new WindowClosed();
        return undefined;
    }
}

/** In a window the user can see: waits for them to get past a security check and to sign in. */
export async function waitForLogin(page, deps) {
    const { cfg, log, askHuman } = deps;
    let user = await checkLogin(page, deps);
    if (user === undefined) {
        await askHuman('Epic affiche une vérification de sécurité : validez-la dans la fenêtre ouverte.');
        user = await readUser(page, cfg.captchaTimeout).catch(() => {
            if (page.isClosed()) throw new WindowClosed();
            throw new Error('La boutique Epic reste inaccessible (vérification de sécurité non validée).');
        });
    }
    if (user) return user;

    await askHuman('Connexion Epic Games requise : connectez-vous dans la fenêtre ouverte.');
    await goto(page, LOGIN_URL);
    const deadline = Date.now() + cfg.loginTimeout;
    while (Date.now() < deadline) {
        await sleep(cfg.pollInterval);
        if (page.isClosed()) throw new WindowClosed();
        const url = new URL(page.url());
        if (url.hostname === 'store.epicgames.com') {
            user = await readUser(page, cfg.pageTimeout).catch(() => null);
            if (user) {
                log('SUCCESS', `Connexion réussie (${user}).`);
                return user;
            }
        } else if (url.hostname === 'www.epicgames.com' && !url.pathname.startsWith('/id/')) {
            // Epic sometimes lands on the account pages after login.
            await goto(page, FREE_GAMES_URL).catch(() => {});
        }
    }
    throw new Error('Délai de connexion dépassé : la fenêtre se rouvrira au prochain passage.');
}

async function passAgeGate(page) {
    if (await page.locator('[data-testid="AgeSelect"]').count()) {
        for (const [field, value] of [['month', '01'], ['day', '01'], ['year', '1987']]) {
            await page.locator(`#${field}_toggle`).click();
            await page.locator(`#${field}_menu li:has-text("${value}")`).click();
        }
    }
    await page.locator('button:has-text("Continue")').first().click({ delay: 100 });
}

/** Opens a product page and returns its main button with its lower-cased label. */
async function openProduct(page, url, cfg) {
    await goto(page, url);
    const cta = page.locator(CTA).first();
    let triedAgeGate = false;
    const deadline = Date.now() + cfg.pageTimeout;
    while (Date.now() < deadline) {
        if (page.isClosed()) throw new WindowClosed();
        if (await visible(cta)) {
            const label = (await cta.innerText().catch(() => '')).trim().toLowerCase();
            if (label && !label.startsWith('loading')) return { cta, label };
        } else if (!triedAgeGate && await visible(page.locator('button:has-text("Continue")'))) {
            triedAgeGate = true;
            await passAgeGate(page).catch(() => {});
        }
        await sleep(cfg.pollInterval);
    }
    throw new Error('bouton « Get » introuvable sur la page du jeu');
}

/** Catalog entries only come with a URL: take the real title and cover from the page. */
async function describeOffer(page, offer) {
    if (offer.coverUrl) return;
    const found = await page.evaluate(() => ({
        title: document.querySelector('h1')?.textContent.trim(),
        coverUrl: document.querySelector('meta[property="og:image"]')?.content,
    })).catch(() => ({}));
    offer.title = found.title || offer.title;
    offer.coverUrl = found.coverUrl || null;
}

/**
 * Last safeguard before ordering: every amount on the checkout must be zero. Amounts are
 * read whatever the currency; anything else that looks like a non-zero price refuses.
 */
export function looksFree(text) {
    const amounts = [...text.matchAll(/(\d[\d\s.,]*?)[.,](\d{2})(?!\d)/g)]
        .map(([, units, cents]) => Number(units.replace(/\D/g, '')) + Number(cents));
    return amounts.length ? amounts.every((amount) => amount === 0) : /this is free/i.test(text);
}

/** True when a match is really on screen: hidden challenges are parked outside the page. */
async function onScreen(locator, [width, height]) {
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
        const item = locator.nth(i);
        const box = await item.boundingBox().catch(() => null);
        if (box && box.width > 10 && box.height > 10 && box.x < width && box.y < height
            && box.x + box.width > 0 && box.y + box.height > 0 && await item.isVisible().catch(() => false)) return true;
    }
    return false;
}

/**
 * Drives the checkout until Epic confirms, refuses, or the time runs out. The checkout is
 * looked for in every frame, so it does not depend on the container Epic puts it in.
 * Without a human at hand (`interactive` false) a captcha ends the attempt at once.
 */
async function checkout(page, deps) {
    const { cfg, log, askHuman, interactive } = deps;
    let deadline = Date.now() + cfg.orderTimeout;
    let asked = false;
    let lastOrderClick = 0;
    let lastError = '';

    while (Date.now() < deadline) {
        if (page.isClosed()) throw new WindowClosed();
        const size = await page.evaluate(() => [innerWidth, innerHeight]).catch(() => [1280, 800]);
        let human = false;
        let agree = null;
        let order = null;

        for (const frame of page.frames()) {
            if (frame.url().includes('hcaptcha.com')) continue;
            if (await frame.locator('text=Thanks for your order').count().catch(() => 0)) return { status: 'claimed' };
            if (await visible(frame.locator('text=unavailable in your region'))) return { status: 'unavailable' };
            const errors = frame.locator('.payment__errors, .payment-alert--error');
            if (await visible(errors)) lastError = (await errors.first().innerText().catch(() => '')).trim();
            if (await onScreen(frame.locator(HUMAN_CHECK), size)) human = true;
            const accept = frame.locator('button:has-text("I Accept")');
            if (!agree && await visible(accept)) agree = accept.first();
            const button = frame.locator(ORDER);
            if (!order && await visible(button) && await button.first().isEnabled().catch(() => false)) {
                order = { button: button.first(), frame };
            }
        }

        if (human) {
            if (!interactive) return { status: 'failed', detail: 'captcha demandé par Epic', blocked: true };
            if (!asked) {
                asked = true;
                deadline = Date.now() + cfg.captchaTimeout;
                await askHuman('Epic demande une vérification (captcha) : faites-la dans la fenêtre ouverte.');
            }
        } else if (agree) {
            await sleep(cfg.pollInterval); // let Epic's animation finish
            await agree.click().catch(() => {});
        } else if (order && Date.now() - lastOrderClick > 20_000) {
            if (!looksFree(await order.frame.locator('body').innerText().catch(() => ''))) {
                return { status: 'failed', detail: 'la commande ne semble pas gratuite : rien n’a été validé' };
            }
            const checkbox = order.frame.locator('.payment-checkbox input[type="checkbox"], input[type="checkbox"]');
            if (await checkbox.count().catch(() => 0)) await checkbox.first().check({ force: true }).catch(() => {});
            await order.button.click({ delay: 20 }).catch(() => {});
            lastOrderClick = Date.now();
            log('DEBUG', 'Commande gratuite envoyée.');
        }
        await sleep(cfg.pollInterval);
    }
    return { status: 'failed', detail: lastError || (asked ? 'vérification non effectuée' : 'pas de confirmation'), blocked: asked };
}

const owned = (label) => /in library|owned/.test(label);

export async function claimOffer(page, offer, deps) {
    const { cfg, log } = deps;
    const { cta, label } = await openProduct(page, offer.url, cfg);
    await describeOffer(page, offer);

    if (owned(label)) return { status: 'owned' };
    if (label.includes('requires base game')) return { status: 'requires-base-game' };
    // Only "Get" is ever clicked, so a paid item can never be ordered.
    if (label !== 'get') return { status: 'failed', detail: `bouton inattendu « ${label} »` };
    if (cfg.dryRun) return { status: 'skipped' };

    await cta.click({ delay: 20 });
    const optional = (locator, action) => locator.first().waitFor({ timeout: 8000 }).then(action).catch(() => {});
    // Fire-and-forget: each of these dialogs only shows up in some cases.
    optional(page.locator('button:has-text("Continue")'), () => page.locator('button:has-text("Continue")').first().click());
    optional(page.locator('button:has-text("Yes, buy now")'), () => page.locator('button:has-text("Yes, buy now")').click());
    optional(page.locator('input#agree'), async () => {
        log('DEBUG', 'Acceptation du contrat de licence.');
        await page.locator('input#agree').check();
        await page.locator('button:has-text("Accept")').click();
    });

    const result = await checkout(page, deps);
    if (result.status !== 'failed' || result.blocked) return result;

    // The confirmation text can be missed: trust the product page over it.
    const after = await openProduct(page, offer.url, cfg).catch(() => null);
    return after && owned(after.label) ? { status: 'claimed' } : result;
}

const PAGE_SIZE = 40;
const browseUrl = (start) => 'https://store.epicgames.com/en-US/browse?sortBy=releaseDate&sortDir=DESC'
    + `&priceTier=tierFree&category=Game&count=${PAGE_SIZE}&start=${start}`;

/**
 * Walks the store's "free" listing until `limit` games still to claim are found.
 * `priority(id)` returns 0 (never tried), 1 (retry later) or null (nothing to do).
 */
export async function discoverCatalog(page, { cfg, limit, priority }) {
    const seen = new Set();
    const untried = [];
    const retries = [];

    for (let index = 0; index < cfg.catalogMaxPages && untried.length < limit; index++) {
        await goto(page, browseUrl(index * PAGE_SIZE));
        const links = page.locator('a[href*="/p/"]');
        const loaded = await links.first().waitFor({ timeout: cfg.listTimeout }).then(() => true, () => false);
        if (!loaded) {
            if (page.isClosed()) throw new WindowClosed();
            if (index === 0) throw new Error('Catalogue gratuit illisible (page vide ou vérification de sécurité).');
            break;
        }
        for (let i = 0; i < 5; i++) { // cards load while scrolling
            await page.mouse.wheel(0, 2000);
            await page.waitForTimeout(cfg.pollInterval / 2);
        }
        const urls = await links.evaluateAll((anchors) => anchors.map((a) => a.href.split('?')[0]));

        let added = 0;
        for (const url of urls) {
            const id = url.split('/').filter(Boolean).pop();
            if (seen.has(id)) continue;
            seen.add(id);
            added++;
            const rank = priority(id);
            if (rank === null) continue;
            const title = id.replace(/-[0-9a-f]{6}$/, '').replaceAll('-', ' ');
            (rank === 0 ? untried : retries).push({ id, title, url, coverUrl: null });
        }
        if (!added) break; // past the last page
    }
    return [...untried, ...retries].slice(0, limit);
}
