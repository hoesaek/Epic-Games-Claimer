// Everything that drives the Epic Games Store pages.
// Selectors follow https://github.com/vogler/free-games-claimer (maintained upstream).
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

export const FREE_GAMES_URL = 'https://store.epicgames.com/en-US/free-games';
const LOGIN_URL = 'https://www.epicgames.com/id/login?lang=en-US&noHostRedirect=true&redirectUrl='
    + encodeURIComponent(FREE_GAMES_URL);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const visible = (locator) => locator.first().isVisible().catch(() => false);

export async function openBrowser(cfg, savedCookies = []) {
    await fs.mkdir(cfg.profileDir, { recursive: true });
    // Left behind when the container is killed; Chromium would refuse to start.
    for (const lock of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        await fs.rm(path.join(cfg.profileDir, lock), { force: true });
    }

    const context = await chromium.launchPersistentContext(cfg.profileDir, {
        executablePath: cfg.chromiumPath,
        headless: cfg.headless === true, // false in production: rendered in Xvfb, usable through noVNC
        viewport: null,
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

/** Returns the display name when signed in, null otherwise. */
async function readUser(page, timeout) {
    const nav = page.locator('egs-navigation');
    await nav.waitFor({ state: 'attached', timeout });
    if (await nav.getAttribute('isloggedin') !== 'true') return null;
    return await nav.getAttribute('displayname') || 'Compte Epic';
}

async function openFreeGames(page, { cfg, askHuman }) {
    await page.goto(FREE_GAMES_URL, { waitUntil: 'domcontentloaded' });
    try {
        return await readUser(page, cfg.pageTimeout);
    } catch {
        // Usually Epic's anti-bot interstitial: only a human may answer it.
        await askHuman('La boutique Epic ne s’affiche pas (vérification de sécurité ?). Ouvrez le navigateur pour la valider.');
        return await readUser(page, cfg.captchaTimeout);
    }
}

export async function ensureLogin(page, deps) {
    const { cfg, log, askHuman } = deps;
    let user = await openFreeGames(page, deps);
    if (user) return user;

    await askHuman('Connexion Epic Games requise : ouvrez le navigateur et connectez-vous.');
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });
    const deadline = Date.now() + cfg.loginTimeout;
    while (Date.now() < deadline) {
        await sleep(cfg.pollInterval);
        const url = new URL(page.url());
        if (url.hostname === 'store.epicgames.com') {
            user = await readUser(page, cfg.pageTimeout).catch(() => null);
            if (user) {
                log('SUCCESS', `Connexion réussie (${user}).`);
                return user;
            }
        } else if (url.hostname === 'www.epicgames.com' && !url.pathname.startsWith('/id/')) {
            // Epic sometimes lands on the account pages after login.
            await page.goto(FREE_GAMES_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});
        }
    }
    throw new Error('Délai de connexion dépassé. Cliquez sur « Se connecter » pour réessayer.');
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

/** Opens a product page and returns the lower-cased label of its main button. */
async function openProduct(page, url, cfg) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const cta = page.locator('button[data-testid="purchase-cta-button"]').first();
    const ageButton = page.locator('button:has-text("Continue")').first();
    await cta.or(ageButton).first().waitFor();
    if (!await visible(cta)) await passAgeGate(page);
    await cta.waitFor();

    let label = '';
    const deadline = Date.now() + cfg.pageTimeout;
    while (Date.now() < deadline) {
        label = (await cta.innerText()).trim().toLowerCase();
        if (label && !label.startsWith('loading')) break;
        await sleep(cfg.pollInterval);
    }
    return { cta, label };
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
 * Drives the checkout iframe until Epic confirms, refuses, or the time runs out.
 * The deadline is extended when something needs a human (captcha, parental PIN).
 */
async function checkout(page, deps) {
    const { cfg, log, askHuman } = deps;
    const frame = page.frameLocator('#webPurchaseContainer iframe');
    // Checked separately: Playwright cannot combine locators from two different frames.
    const thanks = [page.locator('text=Thanks for your order'), frame.locator('text=Thanks for your order')];
    const orderButton = frame.locator(
        'button:has-text("Place Order"):not(:has(.payment-loading--loading)), '
        + 'button:has-text("Add to library"):not(:has(.payment-loading--loading))');
    const agreeButton = frame.locator('button:has-text("I Accept")');
    const checkbox = frame.locator('.payment-checkbox input[type="checkbox"], input[type="checkbox"]');
    const needsHuman = frame.locator('#h_captcha_challenge_checkout_free_prod iframe, .payment-pin-code');
    const unavailable = frame.locator('text=unavailable in your region');
    const errors = frame.locator('.payment__errors, .payment-alert--error');

    let deadline = Date.now() + cfg.orderTimeout;
    let asked = false;
    let lastOrderClick = 0;
    let lastError = '';

    while (Date.now() < deadline) {
        for (const locator of thanks) {
            if (await locator.count().catch(() => 0)) return { status: 'claimed' };
        }
        if (await visible(unavailable)) return { status: 'unavailable' };
        if (await visible(errors)) lastError = (await errors.first().innerText().catch(() => '')).trim();

        if (await visible(needsHuman)) {
            if (!asked) {
                asked = true;
                deadline = Date.now() + cfg.captchaTimeout;
                await askHuman('Captcha ou code demandé par Epic : ouvrez le navigateur et validez-le.');
            }
        } else if (await visible(agreeButton)) {
            await sleep(cfg.pollInterval); // let Epic's animation finish
            await agreeButton.first().click().catch(() => {});
        } else if (Date.now() - lastOrderClick > 20_000 && await visible(orderButton)
            && await orderButton.first().isEnabled().catch(() => false)) {
            if (await checkbox.count().catch(() => 0)) await checkbox.first().check({ force: true }).catch(() => {});
            await orderButton.first().click({ delay: 20 }).catch(() => {});
            lastOrderClick = Date.now();
            log('DEBUG', 'Commande gratuite envoyée.');
        }
        await sleep(cfg.pollInterval);
    }
    return { status: 'failed', detail: lastError || (asked ? 'validation manuelle non effectuée' : 'pas de confirmation'), blocked: asked };
}

export async function claimOffer(page, offer, deps) {
    const { cfg, log } = deps;
    const { cta, label } = await openProduct(page, offer.url, cfg);
    await describeOffer(page, offer);

    if (label.includes('in library')) return { status: 'owned' };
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

    await page.locator('#webPurchaseContainer iframe').waitFor();
    const result = await checkout(page, deps);
    if (result.status !== 'failed') return result;

    // The confirmation text can be missed: trust the product page over it.
    const after = await openProduct(page, offer.url, cfg).catch(() => null);
    return after?.label.includes('in library') ? { status: 'claimed' } : result;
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
        await page.goto(browseUrl(index * PAGE_SIZE), { waitUntil: 'domcontentloaded' });
        const links = page.locator('a[href*="/p/"]');
        const loaded = await links.first().waitFor({ timeout: cfg.listTimeout }).then(() => true, () => false);
        if (!loaded) {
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
