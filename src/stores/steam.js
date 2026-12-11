// Steam: paid games made free to keep for a limited time ("-100%", "Add to Account").
// Only the free-licence button is ever clicked, so nothing can be bought by mistake.
import { goto, sleep, visible, WindowClosed } from '../browser.js';

export const name = 'steam';
export const label = 'Steam';
const STORE = 'https://store.steampowered.com';
const SEARCH_URL = `${STORE}/search/results/?query&start=0&count=50&maxprice=free&specials=1&infinite=1&l=english`;

export const cookies = [
    { name: 'birthtime', value: '536457601', domain: 'store.steampowered.com', path: '/' },
    { name: 'lastagecheckage', value: '1-0-1987', domain: 'store.steampowered.com', path: '/' },
    { name: 'wants_mature_content', value: '1', domain: 'store.steampowered.com', path: '/' },
    { name: 'Steam_Language', value: 'english', domain: 'store.steampowered.com', path: '/' },
];

const decode = (text) => text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

/** Games and add-ons at -100% in Steam's search results. */
export function parseSearch(json) {
    const html = json?.results_html ?? '';
    const offers = [];
    for (const [, href, appId, inner] of html.matchAll(/<a href="([^"]+)"[^>]*?data-ds-appid="(\d+)"[^>]*>([\s\S]*?)<\/a>/g)) {
        const discount = /data-discount="(\d+)"/.exec(inner)?.[1] ?? /discount_pct">\s*-(\d+)%/.exec(inner)?.[1];
        if (discount !== '100') continue;
        offers.push({
            store: name,
            id: appId,
            kind: 'promo',
            title: decode(/<span class="title">([^<]*)<\/span>/.exec(inner)?.[1] ?? `App ${appId}`),
            url: `${STORE}/app/${appId}/`,
            cover: /<img src="([^"?]+)/.exec(inner)?.[1]?.replace('capsule_sm_120', 'header').replace('capsule_231x87', 'header') ?? null,
            detailUrl: href.split('?')[0],
        });
    }
    return offers;
}

export async function discover(settings, { fetchImpl = fetch } = {}) {
    const response = await fetchImpl(`${SEARCH_URL}&cc=${settings.country.toLowerCase()}`, {
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36' },
        signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`promotions Steam inaccessibles (HTTP ${response.status})`);
    return { offers: parseSearch(await response.json()), nextStart: null };
}

async function readUser(page) {
    const account = page.locator('#account_pulldown');
    if (await account.count().catch(() => 0)) return (await account.innerText().catch(() => '')).trim() || 'Compte Steam';
    return null;
}

export async function checkLogin(page) {
    await goto(page, `${STORE}/?l=english`);
    await page.locator('#global_actions').waitFor({ state: 'attached', timeout: 30_000 }).catch(() => {});
    if (page.isClosed()) throw new WindowClosed();
    return readUser(page);
}

export async function waitForLogin(page, deps) {
    const { cfg, log, askHuman } = deps;
    const user = await checkLogin(page);
    if (user) return user;
    await askHuman('Connectez-vous à Steam dans la fenêtre ouverte (QR code de l’application Steam ou mot de passe).');
    await goto(page, `${STORE}/login/?redir=&l=english`);
    const deadline = Date.now() + cfg.loginTimeout;
    while (Date.now() < deadline) {
        await sleep(cfg.pollInterval);
        if (page.isClosed()) throw new WindowClosed();
        const url = new URL(page.url());
        if (url.hostname === 'store.steampowered.com' && !url.pathname.startsWith('/login')) {
            const name = await readUser(page);
            if (name) {
                log('SUCCESS', `Connecté à Steam (${name}).`);
                return name;
            }
        }
    }
    throw new Error('délai de connexion à Steam dépassé');
}

async function openApp(page, item, cfg) {
    await goto(page, `${item.url}?l=english`);
    if (page.url().includes('/agecheck')) { // when the cookies were not enough
        await page.locator('#ageYear').selectOption('1987').catch(() => {});
        await page.locator('#view_product_page_btn, a:has-text("View Page")').first().click().catch(() => {});
        await page.waitForLoadState('domcontentloaded').catch(() => {});
    }
    await page.locator('.page_content_ctn, #game_area_purchase').first().waitFor({ state: 'attached', timeout: cfg.pageTimeout });
    const title = await page.locator('#appHubAppName, .apphub_AppName').first().innerText({ timeout: 2000 }).catch(() => '');
    if (title.trim()) item.title = title.trim();
}

const ownedOnPage = (page) => visible(page.locator('.game_area_already_owned'));

export async function isOwned(page, item, { cfg }) {
    await openApp(page, item, cfg);
    return ownedOnPage(page);
}

/** For an add-on (DLC): the game it needs, as linked from Steam's "requires the base game" notice. */
async function baseGame(page) {
    const link = page.locator('.game_area_dlc_bubble a[href*="/app/"]').first();
    if (!await link.count()) return null;
    const id = /\/app\/(\d+)/.exec(await link.getAttribute('href') ?? '')?.[1];
    if (!id) return null;
    return { id, title: (await link.innerText().catch(() => '')).trim() || `App ${id}`, url: `${STORE}/app/${id}/` };
}

const SUCCESS = /has been added to your account|now in your Steam library|added to your account/i;
const WAITING = /working|please wait|loading/i;

export async function claim(page, item, { cfg, log }) {
    await openApp(page, item, cfg);
    if (!await readUser(page)) return { status: 'failed', detail: 'non connecté à Steam', login: true };
    if (await ownedOnPage(page)) return { status: 'owned' };
    // Steam only adds an add-on to accounts that own its game: no point clicking otherwise.
    const base = await baseGame(page);
    if (base) {
        await openApp(page, { url: base.url }, cfg);
        if (!await ownedOnPage(page)) return { status: 'unavailable', detail: `contenu additionnel : il faut posséder le jeu « ${base.title} »` };
        await openApp(page, item, cfg);
    }
    // The free licence form is what "free to keep" offers use; paid ones add to the cart.
    const section = page.locator('.game_area_purchase_game:has(form[action*="freelicense/addfreelicense"])').first();
    if (!await section.count()) return { status: 'failed', detail: 'pas de bouton « Add to Account » (offre terminée ?)' };
    const text = await section.innerText();
    if (!/-100%|free to keep|\bfree\b/i.test(text)) return { status: 'failed', detail: 'l’offre ne semble pas gratuite : rien n’a été validé' };
    if (cfg.dryRun) return { status: 'skipped' };
    const button = section.locator('a.btn_green_steamui:has-text("Add to Account"), a:has-text("Add to Account")').first();
    await button.click({ delay: 20 });
    log('DEBUG', 'Licence gratuite Steam demandée.');
    const deadline = Date.now() + cfg.orderTimeout;
    const dialog = page.locator('.newmodal').last();
    let refusal = null; // Steam answers in a dialog: success, or the reason it refused
    while (Date.now() < deadline) {
        await sleep(cfg.pollInterval);
        if (page.isClosed()) throw new WindowClosed();
        if (await visible(page.locator(`text=${SUCCESS}`))) return { status: 'claimed' };
        if (await ownedOnPage(page)) return { status: 'claimed' };
        const message = await visible(dialog) ? (await dialog.innerText().catch(() => '')).replace(/\s+/g, ' ').trim() : '';
        if (!message || SUCCESS.test(message) || WAITING.test(message)) refusal = null;
        else if (refusal?.message !== message) refusal = { message, since: Date.now() };
        else if (Date.now() - refusal.since >= 2000) return { status: 'failed', detail: `Steam a refusé : ${message.slice(0, 160)}` };
    }
    return await isOwned(page, item, { cfg }).catch(() => false)
        ? { status: 'claimed' }
        : { status: 'failed', detail: 'pas de confirmation de Steam' };
}
