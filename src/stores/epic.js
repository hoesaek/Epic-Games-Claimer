// Epic Games Store: weekly and mystery giveaways (public feed), the free catalog, and the
// claim itself. Checked against the live store in December 2026.
import { goto, onScreen, sleep, visible, WindowClosed } from '../browser.js';

export const name = 'epic';
export const label = 'Epic Games';
const FREE_GAMES_URL = 'https://store.epicgames.com/en-US/free-games';
const LOGIN_URL = `https://www.epicgames.com/id/login?lang=en-US&noHostRedirect=true&redirectUrl=${encodeURIComponent(FREE_GAMES_URL)}`;
const FEED_URL = 'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions';

// Main button of a product page ("Get", "In Library"). Class names are hashed: match a part.
const CTA = 'button[data-testid="purchase-cta-button"], button[class*="BuyButton"]';
// What only a human may answer: hCaptcha ("talon") challenges and the parental PIN.
const HUMAN_CHECK = '[id^="talon_container"], iframe[src*="hcaptcha.com"][src*="frame=challenge"], .payment-pin-code';
const ORDER = ['Place Order', 'Add to library']
    .map((text) => `button:has-text("${text}"):not(:has(.payment-loading--loading))`).join(', ');
const owned = (text) => /in library|owned/i.test(text);

export const cookies = [
    { name: 'OptanonAlertBoxClosed', value: new Date(Date.now() - 5 * 86_400_000).toISOString(), domain: '.epicgames.com', path: '/' },
    { name: 'HasAcceptedAgeGates', value: 'USK:9007199254740991,general:18,EPIC SUGGESTED RATING:18', domain: 'store.epicgames.com', path: '/' },
];

/** The checkout of an offer. Needs a browser signed in to the store, else "400 Account id is missing". */
export const checkoutLink = (item) => (item.namespace && item.offerId
    ? `https://store.epicgames.com/purchase?offers=1-${item.namespace}-${item.offerId}`
    : item.url);

/**
 * The link given to the user, for their own browser. It goes through Epic's sign-in page, which
 * comes back to the checkout: already signed in, they only confirm their account.
 */
export const userLink = (item) => `https://www.epicgames.com/id/login?redirectUrl=${encodeURIComponent(checkoutLink(item))}`;

/** Epic never takes a game back: at most, its launcher hides it. */
export const removalHelp = () => 'https://www.epicgames.com/help/c-32735058/c-36403860/can-i-remove-a-game-from-my-epic-games-library-a25983709';

/** Giveaways free right now, those announced by name, and when the next ones start (mystery games included). */
export function parseFeed(feed, now = new Date()) {
    const elements = feed?.data?.Catalog?.searchStore?.elements ?? [];
    const free = (groups) => (groups ?? []).flatMap((group) => group.promotionalOffers ?? [])
        .filter((offer) => offer.discountSetting?.discountPercentage === 0);
    const offers = [];
    const upcoming = [];
    const starts = [];
    for (const element of elements) {
        const next = free(element.promotions?.upcomingPromotionalOffers).find((offer) => new Date(offer.startDate) > now);
        if (next) starts.push(new Date(next.startDate));
        const active = element.price?.totalPrice?.discountPrice === 0 && free(element.promotions?.promotionalOffers)
            .find((offer) => new Date(offer.startDate) <= now && now < new Date(offer.endDate));
        const period = active || next;
        // The name and address of a mystery game only mean something once it is out.
        if (!period || (!active && /^mystery game/i.test(element.title))) continue;
        const slug = element.offerMappings?.find((m) => m.pageType === 'productHome')?.pageSlug
            || element.offerMappings?.[0]?.pageSlug
            || element.catalogNs?.mappings?.[0]?.pageSlug
            || element.productSlug?.replace(/\/home$/, '')
            || element.urlSlug;
        if (!slug || slug === '[]') continue;
        const image = (type) => element.keyImages?.find((key) => key.type === type)?.url;
        (active ? offers : upcoming).push({
            store: name,
            id: slug.split('/').pop(), // same id as in the catalog
            kind: 'giveaway',
            title: element.title,
            url: `https://store.epicgames.com/en-US/${element.offerType === 'BUNDLE' ? 'bundles' : 'p'}/${slug}`,
            cover: image('OfferImageTall') || image('Thumbnail') || image('OfferImageWide') || null,
            namespace: element.namespace,
            offerId: element.id,
            starts: new Date(period.startDate).toISOString(),
            ends: new Date(period.endDate).toISOString(),
        });
    }
    starts.sort((a, b) => a - b);
    return { offers, upcoming, nextStart: starts[0] ?? null };
}

export async function discover(settings, { fetchImpl = fetch } = {}) {
    const url = `${FEED_URL}?locale=en-US&country=${settings.country}&allowCountries=${settings.country}`;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`liste des jeux offerts inaccessible (HTTP ${response.status})`);
    return parseFeed(await response.json());
}

/**
 * Display name when signed in, null when signed out. Throws if the store does not show. The
 * attribute is filled in by a script, and the page may still be renewing the session.
 */
async function readUser(page, timeout, settle = 8000) {
    const nav = page.locator('egs-navigation');
    await nav.waitFor({ state: 'attached', timeout });
    const deadline = Date.now() + settle;
    while (Date.now() < deadline) {
        if (await nav.getAttribute('isloggedin', { timeout: 1000 }).catch(() => null) === 'true') {
            return await nav.getAttribute('displayname', { timeout: 1000 }).catch(() => null) || 'Compte Epic';
        }
        if (page.isClosed()) throw new WindowClosed();
        await sleep(500);
    }
    return null;
}

/**
 * Whether the store's access token is there and not about to expire. Since December 2026 the
 * store keeps showing the account once it has expired, and "Get" then leads to the sign-in page.
 */
async function sessionValid(page) {
    const token = (await page.context().cookies('https://store.epicgames.com')).find((cookie) => cookie.name === 'EPIC_EG1');
    return Boolean(token) && (token.expires === -1 || token.expires * 1000 > Date.now() + 10 * 60_000);
}

/**
 * Renews an expired session from Epic's "remember me" (tokens only last 8 hours). Epic's
 * sign-in page either comes back by itself, or shows "Welcome back" with the remembered
 * account, which is picked. No password is ever typed: a password, a code or a security check
 * is left to the user.
 */
async function renewSession(page, { cfg, account }) {
    const remembered = (await page.context().cookies('https://www.epicgames.com')).some((cookie) => cookie.name === 'EPIC_SSO_RM');
    if (!remembered) return false;
    await goto(page, LOGIN_URL);
    let picked = false;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
        await sleep(cfg.pollInterval);
        if (page.isClosed()) throw new WindowClosed();
        if (new URL(page.url()).hostname === 'store.epicgames.com') {
            if (await sessionValid(page)) return true;
            continue; // the token is set at the end of the way back
        }
        if (await visible(page.locator(`input[type="password"], input[name="code"], ${HUMAN_CHECK}`))) return false;
        if (picked) continue;
        // December 2026: <div role="button" id="account-<account id>">, one per remembered account.
        const tiles = page.locator('[role="button"][id^="account-"], [data-testid^="account-"]');
        const count = await tiles.count().catch(() => 0);
        const named = account ? page.locator('[role="button"]').filter({ hasText: account }) : null;
        let tile = null;
        if (count === 1) tile = tiles.first();
        else if (named && await named.count().catch(() => 0)) tile = named.last(); // the innermost one
        else if (count > 1) return false; // several accounts, none known: the user chooses
        if (!tile) continue;
        await tile.click({ timeout: 10_000, noWaitAfter: true }).catch(() => {});
        picked = true;
    }
    return false;
}

/**
 * User name, null when signed out, undefined when Epic shows a security check instead.
 * `renew`: renew even if the token looks valid (a claim was just sent to the sign-in page).
 */
export async function checkLogin(page, deps) {
    const { cfg } = deps;
    await goto(page, FREE_GAMES_URL);
    let user;
    try {
        user = await readUser(page, cfg.pageTimeout);
    } catch {
        if (page.isClosed()) throw new WindowClosed();
        return undefined;
    }
    if (user && !deps.renew && await sessionValid(page)) return user;
    if (!await renewSession(page, deps)) return null;
    await goto(page, FREE_GAMES_URL);
    return readUser(page, cfg.pageTimeout).catch(() => null);
}

/** In a visible window: waits for the user to pass a security check and to sign in. */
export async function waitForLogin(page, deps) {
    const { cfg, log, askHuman } = deps;
    let user = await checkLogin(page, deps);
    if (user === undefined) {
        await askHuman('Epic affiche une vérification de sécurité : validez-la dans la fenêtre.');
        user = await readUser(page, cfg.captchaTimeout).catch(() => {
            if (page.isClosed()) throw new WindowClosed();
            throw new Error('la boutique Epic reste inaccessible (vérification non validée)');
        });
    }
    if (user) return user;
    await askHuman('Connectez-vous à Epic Games dans la fenêtre ouverte.');
    await goto(page, LOGIN_URL);
    const deadline = Date.now() + cfg.loginTimeout;
    while (Date.now() < deadline) {
        await sleep(cfg.pollInterval);
        if (page.isClosed()) throw new WindowClosed();
        const url = new URL(page.url());
        if (url.hostname === 'store.epicgames.com') {
            user = await readUser(page, cfg.pageTimeout).catch(() => null);
            if (user) {
                log('SUCCESS', `Connecté à Epic Games (${user}).`);
                return user;
            }
        } else if (url.hostname === 'www.epicgames.com' && !url.pathname.startsWith('/id/')) {
            await goto(page, FREE_GAMES_URL).catch(() => {}); // Epic sometimes lands on account pages
        }
    }
    throw new Error('délai de connexion à Epic dépassé');
}

async function passAgeGate(page) {
    // Since December 2026: a dialog with three drop-down lists (month, day, year).
    const fields = page.locator('[role="dialog"] [role="combobox"]');
    const count = await fields.count();
    for (let i = 0; i < count; i++) {
        const field = fields.nth(i);
        const year = /year/i.test(await field.getAttribute('aria-label') ?? '');
        await field.click({ timeout: 5000 });
        const options = page.locator('[role="option"]');
        await options.first().waitFor({ timeout: 5000 });
        const option = year ? options.filter({ hasText: /^1987$/ }).first() : options.first();
        await option.scrollIntoViewIfNeeded().catch(() => {});
        await option.click({ timeout: 5000 });
    }
    if (!count && await page.locator('[data-testid="AgeSelect"]').count()) {
        for (const [field, value] of [['month', '01'], ['day', '01'], ['year', '1987']]) {
            await page.locator(`#${field}_toggle`).click();
            await page.locator(`#${field}_menu li:has-text("${value}")`).click();
        }
    }
    await page.locator('[role="dialog"] button:has-text("Continue"), button:has-text("Continue")').first().click({ delay: 100, timeout: 5000 });
}

const AGE_GATE = '[role="dialog"]:has([role="combobox"]), [data-testid="AgeSelect"], button:has-text("Continue")';
/** The button is there but unusable while a dialog (the age gate) makes the page inert. */
const inert = (cta) => cta.evaluate((button) => Boolean(button.closest('[inert]'))).catch(() => false);

/** Opens a product page and returns its main button with its lower-cased label. */
async function openProduct(page, url, cfg) {
    await goto(page, url);
    const cta = page.locator(CTA).first();
    let ageGateTries = 0;
    let lastAgeGate = 0;
    const deadline = Date.now() + cfg.pageTimeout;
    while (Date.now() < deadline) {
        if (page.isClosed()) throw new WindowClosed();
        if (await visible(cta) && !await inert(cta)) {
            const text = (await cta.innerText().catch(() => '')).trim().toLowerCase();
            if (text && !text.startsWith('loading')) return { cta, label: text };
        } else if (ageGateTries < 3 && Date.now() - lastAgeGate > 2000 && await visible(page.locator(AGE_GATE))) {
            ageGateTries++;
            lastAgeGate = Date.now();
            await passAgeGate(page).catch(() => {});
        }
        await sleep(cfg.pollInterval);
    }
    throw new Error(await inert(cta) ? 'la page du jeu reste masquée par une fenêtre (âge…)' : 'bouton « Get » introuvable sur la page du jeu');
}

async function describe(page, item) {
    if (item.cover && item.title && item.kind === 'giveaway') return;
    const found = await page.evaluate(() => ({
        title: document.querySelector('h1')?.textContent.trim(),
        cover: document.querySelector('meta[property="og:image"]')?.content,
    })).catch(() => ({}));
    if (found.title) item.title = found.title;
    if (found.cover) item.cover = found.cover;
}

const amount = (text) => Number(text.replace(/[.,]\d{2}$/, '').replace(/\D/g, '')) + Number(text.slice(-2));
/**
 * Last safeguard before ordering. When the checkout states a total (and maybe a subtotal
 * or a tax), each must be zero; a struck-through original price is ignored. Without any
 * label, every amount on it must be zero.
 */
export function looksFree(text) {
    const labelled = [...text.matchAll(/\b(?:sub)?total\b|\bvat\b|\btax(?:es)?\b/gi)].flatMap((match) => {
        const after = text.slice(match.index + match[0].length).replace(/^[^\d]*?\(\d+(?:[.,]\d+)?\s?%\)/, '');
        const found = /^[^\d\n]{0,20}(\d[\d\s.,]*?[.,]\d{2})(?!\d)/.exec(after);
        return found ? [amount(found[1])] : [];
    });
    if (labelled.length) return labelled.every((value) => value === 0);
    const all = [...text.matchAll(/(\d[\d\s.,]*?[.,]\d{2})(?!\d)/g)].map((m) => amount(m[1]));
    return all.length ? all.every((value) => value === 0) : /this is free/i.test(text);
}

/**
 * Drives a checkout (in a frame of the product page, or the checkout page itself) until
 * Epic confirms, refuses, or time runs out. Without a human at hand (`interactive` false)
 * a captcha ends the attempt at once. Once a captcha has shown, the order is never sent again:
 * the button stays active behind it, and a second order may undo the one just validated.
 */
async function checkout(page, deps, isOwnedNow = async () => false) {
    const { cfg, log, askHuman, interactive, humanDone = () => {}, say = () => {} } = deps;
    let deadline = Date.now() + cfg.orderTimeout;
    let asked = false;
    let challenged = false; // the captcha is on screen right now
    let solved = 0; // when it went away, until the user is told to order again
    let ordered = 0;
    let lastError = '';
    let actionable = false;

    while (Date.now() < deadline) {
        if (page.isClosed()) throw new WindowClosed();
        const at = new URL(page.url());
        if (at.hostname === 'www.epicgames.com' && at.pathname.startsWith('/id/')) return { status: 'failed', detail: 'la session Epic a expiré', login: true };
        const size = await page.evaluate(() => [innerWidth, innerHeight]).catch(() => [1280, 800]);
        let human = false;
        let agree = null;
        let order = null;
        for (const frame of page.frames()) {
            if (frame.url().includes('hcaptcha.com')) continue;
            if (await frame.locator('text=/Thanks for your order|Thank you for your order/i').count().catch(() => 0)) return { status: 'claimed' };
            if (await visible(frame.locator('text=/already own|already in your library/i'))) return { status: 'owned' };
            if (await visible(frame.locator('text=unavailable in your region'))) return { status: 'unavailable' };
            if (await visible(frame.locator('text=/Account id is missing/i'))) return { status: 'failed', detail: 'la session Epic a expiré', login: true };
            const errors = frame.locator('.payment__errors, .payment-alert--error');
            const error = await visible(errors) ? (await errors.first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim() : '';
            if (error && error !== lastError) {
                lastError = error;
                log('WARNING', `Réponse d’Epic : ${error}`);
                if (asked) await askHuman(`Epic répond « ${error} ». Réessayez dans la fenêtre.`);
            }
            if (await onScreen(frame.locator(HUMAN_CHECK), size)) human = true;
            const accept = frame.locator('button:has-text("I Accept"), button:has-text("I Agree")');
            if (!agree && await visible(accept)) agree = accept.first();
            const button = frame.locator(ORDER);
            if (!order && await visible(button) && await button.first().isEnabled().catch(() => false)) order = { button: button.first(), frame };
        }
        if (human || agree || order) actionable = true;
        // Free games are now often added at once: "In Library", then "Is Epic Games Launcher installed?".
        if (!human && (await isOwnedNow() || await visible(page.locator('text=/Is Epic Games Launcher installed/i')))) return { status: 'claimed' };

        if (human) {
            if (!interactive) return { status: 'failed', detail: 'captcha demandé par Epic', blocked: true };
            if (!challenged) {
                asked = challenged = true;
                solved = 0;
                deadline = Date.now() + cfg.captchaTimeout;
                await askHuman('Epic demande une vérification (captcha) : faites-la dans la fenêtre.');
            }
        } else if (challenged) { // just gone: Epic now confirms the order, or shows an error
            challenged = false;
            solved = Date.now();
            humanDone();
            await say('Merci ! Epic traite la commande : ne fermez pas encore, une deuxième vérification peut arriver.');
            log('DEBUG', 'Vérification terminée : en attente de la réponse d’Epic.');
        } else if (agree) {
            humanDone();
            await sleep(cfg.pollInterval); // let the animation end
            await agree.click().catch(() => {});
        } else if (order && (!ordered || (!asked && Date.now() - ordered > cfg.resendAfter))) {
            humanDone();
            if (!looksFree(await order.frame.locator('body').innerText().catch(() => ''))) {
                return { status: 'failed', detail: 'la commande ne semble pas gratuite : rien n’a été validé', refused: true };
            }
            const checkbox = order.frame.locator('.payment-checkbox input[type="checkbox"], input[type="checkbox"]');
            if (await checkbox.count().catch(() => 0)) await checkbox.first().check({ force: true }).catch(() => {});
            await order.button.click({ delay: 20 }).catch(() => {});
            ordered = Date.now();
            deadline = Math.min(deadline, ordered + cfg.orderTimeout);
            log('DEBUG', 'Commande gratuite envoyée.');
        } else if (order && solved && Date.now() - solved > cfg.resendAfter) {
            solved = 0; // the window stays open, the user decides
            await askHuman('Epic n’a pas encore confirmé : si rien ne bouge, cliquez de nouveau sur « Add to library » dans la fenêtre.');
        } else if (!actionable && Date.now() > deadline - cfg.orderTimeout + cfg.pageTimeout / 2) {
            break; // nothing to act on: not a checkout
        }
        await sleep(cfg.pollInterval);
    }
    return { status: 'failed', detail: lastError || (asked ? 'vérification non effectuée' : ordered ? 'pas de confirmation' : 'commande introuvable'), blocked: asked, ordered: Boolean(ordered), actionable };
}

/** Whether the account owns the item, read on its product page. */
export async function isOwned(page, item, { cfg }) {
    const { label: text } = await openProduct(page, item.url, cfg);
    return owned(text);
}

async function claimFromProductPage(page, item, deps) {
    const { cfg, log } = deps;
    const { cta, label: text } = await openProduct(page, item.url, cfg);
    await describe(page, item);
    if (owned(text)) return { status: 'owned' };
    if (text.includes('requires base game')) return { status: 'unavailable', detail: 'jeu de base requis' };
    // Only "Get" is ever clicked, so a paid item can never be ordered.
    if (text !== 'get') return { status: 'failed', detail: `bouton inattendu « ${text} »` };
    if (cfg.dryRun) return { status: 'skipped' };
    await cta.click({ delay: 20, timeout: 15_000 });
    const optional = (selector, action) => page.locator(selector).first().waitFor({ timeout: 8000 }).then(action).catch(() => {});
    optional('button:has-text("Continue")', () => page.locator('button:has-text("Continue")').first().click());
    optional('button:has-text("Yes, buy now")', () => page.locator('button:has-text("Yes, buy now")').click());
    optional('input#agree', async () => {
        log('DEBUG', 'Acceptation du contrat de licence.');
        await page.locator('input#agree').check();
        await page.locator('button:has-text("Accept")').click();
    });
    const readLabel = async () => owned((await cta.innerText({ timeout: 1000 }).catch(() => '')).trim());
    return checkout(page, deps, readLabel);
}

/**
 * Claims an item. Giveaways go straight to their checkout (no "Get" button, which brings
 * its own security check); anything else, or a checkout that does not show, goes through
 * the product page. A result in doubt is settled by the product page.
 */
export async function claim(page, item, deps) {
    const { cfg } = deps;
    let result = null;
    if (item.namespace && item.offerId && !cfg.dryRun) {
        await goto(page, checkoutLink(item));
        result = await checkout(page, deps);
        if (result.actionable === false) result = null; // no checkout on that page
    }
    result ??= await claimFromProductPage(page, item, deps);
    if (result.status !== 'failed' || result.blocked || result.refused) return result;
    const nowOwned = await isOwned(page, item, deps).catch(() => false);
    return nowOwned ? { status: 'claimed' } : result;
}

const PAGE_SIZE = 40;
const browseUrl = (start) => 'https://store.epicgames.com/en-US/browse?sortBy=releaseDate&sortDir=DESC'
    + `&priceTier=tierFree&category=Game&count=${PAGE_SIZE}&start=${start}`;

/**
 * Walks the store's "free" listing until `limit` games still to claim are found.
 * `priority(id)`: 0 never tried, 1 retry later, null nothing to do.
 */
export async function discoverCatalog(page, { cfg, limit, priority }) {
    const seen = new Set();
    const untried = [];
    const retries = [];
    let total = 0;
    for (let index = 0; index < cfg.catalogMaxPages && untried.length < limit; index++) {
        await goto(page, browseUrl(index * PAGE_SIZE));
        const links = page.locator('a[href*="/p/"]');
        // The cards exist before they are laid out (zero height in a headless browser).
        const loaded = await links.first().waitFor({ state: 'attached', timeout: cfg.listTimeout }).then(() => true, () => false);
        if (!loaded) {
            if (page.isClosed()) throw new WindowClosed();
            if (index === 0) throw new Error('catalogue gratuit illisible (page vide ou vérification de sécurité)');
            break;
        }
        await sleep(cfg.pollInterval);
        const cards = await links.evaluateAll((anchors) => anchors.map((a) => ({
            url: a.href.split('?')[0], cover: a.querySelector('img')?.src ?? null,
        })));
        let added = 0;
        for (const card of cards) {
            const id = card.url.split('/').filter(Boolean).pop();
            if (!id || seen.has(id)) continue;
            seen.add(id);
            added++;
            const rank = priority(id);
            if (rank === null) continue;
            const item = {
                store: name, id, kind: 'catalog', url: `https://store.epicgames.com/en-US/p/${id}`,
                title: id.replace(/-[0-9a-f]{6}$/, '').replaceAll('-', ' '), cover: card.cover,
            };
            (rank === 0 ? untried : retries).push(item);
        }
        total += added;
        if (added < PAGE_SIZE / 2) break; // last page
    }
    return { items: [...untried, ...retries].slice(0, limit), seen: total };
}
