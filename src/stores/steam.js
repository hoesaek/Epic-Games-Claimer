// Steam: paid games made free to keep for a limited time ("-100%", "Add to Account"), and the
// permanently free games ("Add to Library"), a few at a time.
// Only the free-licence buttons are ever clicked, so nothing can be bought by mistake.
import { goto, sleep, visible, WindowClosed } from '../browser.js';

export const name = 'steam';
export const label = 'Steam';
const STORE = 'https://store.steampowered.com';
const SEARCH_URL = `${STORE}/search/results/?query&start=0&count=50&maxprice=free&specials=1&infinite=1&l=english`;
const CATALOG_PAGE = 100;
const catalogUrl = (start) => `/search/results/?query&start=${start}&count=${CATALOG_PAGE}&maxprice=free&category1=998&infinite=1&l=english`;
// Steam's content descriptors for sexual content: never added on the user's behalf.
const ADULT = [3, 4];

export const cookies = [
    { name: 'birthtime', value: '536457601', domain: 'store.steampowered.com', path: '/' },
    { name: 'lastagecheckage', value: '1-0-1987', domain: 'store.steampowered.com', path: '/' },
    { name: 'wants_mature_content', value: '1', domain: 'store.steampowered.com', path: '/' },
    { name: 'Steam_Language', value: 'english', domain: 'store.steampowered.com', path: '/' },
];

const decode = (text) => text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

/** The games in Steam's search results (packs of several games are left out). */
function searchRows(json, kind) {
    const html = json?.results_html ?? '';
    const rows = [];
    for (const [, href, attributes, appId, more, inner] of html.matchAll(/<a href="([^"]+)"([^>]*?)data-ds-appid="(\d+)"([^>]*)>([\s\S]*?)<\/a>/g)) {
        const discount = /data-discount="(\d+)"/.exec(inner)?.[1] ?? /discount_pct">\s*-(\d+)%/.exec(inner)?.[1];
        const descriptors = /data-ds-descids="\[([\d,]*)\]"/.exec(attributes + more)?.[1] ?? '';
        rows.push({ discount, descriptors: descriptors.split(',').filter(Boolean).map(Number), offer: {
            store: name,
            id: appId,
            kind,
            title: decode(/<span class="title">([^<]*)<\/span>/.exec(inner)?.[1] ?? `App ${appId}`),
            url: `${STORE}/app/${appId}/`,
            // Recent games keep each picture under its own hash: there, only the small one is known.
            cover: /<img src="([^"?]+)/.exec(inner)?.[1]?.replace(/(\/apps\/\d+\/)capsule_(?:sm_120|231x87)/, '$1header') ?? null,
            detailUrl: href.split('?')[0],
        } });
    }
    return rows;
}

/** Games and add-ons at -100% in Steam's search results. */
export const parseSearch = (json) => searchRows(json, 'promo').filter((row) => row.discount === '100').map((row) => row.offer);

/** Permanently free games in Steam's search results, without adult content nor what the user hides. */
export function parseCatalog(json, { owned = [], ignored = [], excluded = [] } = {}) {
    const skip = new Set([...owned, ...ignored].map(String));
    const unwanted = new Set([...ADULT, ...excluded]);
    return searchRows(json, 'catalog').filter((row) => !skip.has(row.offer.id) && !row.descriptors.some((id) => unwanted.has(id))).map((row) => row.offer);
}

export async function discover(settings, { fetchImpl = fetch } = {}) {
    const response = await fetchImpl(`${SEARCH_URL}&cc=${settings.country.toLowerCase()}`, {
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36' },
        signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`promotions Steam inaccessibles (HTTP ${response.status})`);
    return { offers: parseSearch(await response.json()), nextStart: null };
}

/** Permanently free games not owned yet, most popular first. Reads Steam's search from the signed-in page. */
export async function discoverCatalog(page, { cfg, limit, priority }) {
    if (!page.url().startsWith(`${STORE}/`)) await goto(page, `${STORE}/?l=english`);
    const getJson = (url) => page.evaluate(async (address) => {
        const response = await fetch(address);
        if (!response.ok) throw new Error(`catalogue Steam inaccessible (HTTP ${response.status})`);
        return response.json();
    }, url);
    const user = await getJson('/dynamicstore/userdata/');
    const mine = { owned: user.rgOwnedApps ?? [], ignored: Object.keys(user.rgIgnoredApps ?? {}), excluded: user.rgExcludedContentDescriptorIDs ?? [] };
    const found = new Map();
    const retries = new Map();
    let start = 0;
    for (let index = 0; index < cfg.catalogMaxPages && found.size < limit; index++) {
        if (index > 0) await sleep(cfg.pollInterval);
        const json = await getJson(catalogUrl(start));
        if (index === 0 && !json?.results_html) throw new Error('catalogue Steam illisible (réponse vide)');
        for (const item of parseCatalog(json, mine)) {
            const rank = priority(item.id);
            if (rank !== null) (rank === 0 ? found : retries).set(item.id, item);
        }
        start += CATALOG_PAGE;
        if (start >= (json.total_count ?? 0)) break;
    }
    return { items: [...found.values(), ...retries.values()].slice(0, limit), seen: start };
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

/** False when Steam has no page for this app in the user's country (it shows its home page instead). */
async function openApp(page, item, cfg) {
    await goto(page, `${item.url}?l=english`);
    if (!page.url().includes('/app/')) return false;
    if (page.url().includes('/agecheck')) { // when the cookies were not enough
        await page.locator('#ageYear').selectOption('1987').catch(() => {});
        await page.locator('#view_product_page_btn, a:has-text("View Page")').first().click().catch(() => {});
        await page.waitForLoadState('domcontentloaded').catch(() => {});
    }
    await page.locator('.page_content_ctn, #game_area_purchase').first().waitFor({ state: 'attached', timeout: cfg.pageTimeout });
    const title = await page.locator('#appHubAppName, .apphub_AppName').first().innerText({ timeout: 2000 }).catch(() => '');
    if (title.trim()) item.title = title.trim();
    return true;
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
const ALREADY = /already available in your Steam library/i;
const NEEDS_BASE = /must own the base product/i;
const WAITING = /working|please wait|loading/i;

/** The free licence form that "free to keep" offers use; paid ones add to the cart. */
async function promoButton(page) {
    const section = page.locator('.game_area_purchase_game:has(form[action*="freelicense/addfreelicense"])').first();
    if (!await section.count()) return { status: 'failed', detail: 'pas de bouton « Add to Account » (offre terminée ?)' };
    if (!/-100%|free to keep|\bfree\b/i.test(await section.innerText())) return { status: 'failed', detail: 'l’offre ne semble pas gratuite : rien n’a été validé' };
    return { button: section.locator('a.btn_green_steamui:has-text("Add to Account"), a:has-text("Add to Account")').first() };
}

/** "Add to Library", next to "Play Game" on permanently free games. It only ever asks for a free licence. */
async function libraryButton(page) {
    const button = page.locator('.game_area_purchase_game [onclick*="AddFreeLicense("]:visible').first();
    if (!await button.count()) return { status: 'unavailable', detail: 'Steam ne propose pas de l’ajouter à la bibliothèque' };
    return { button, licence: Number(/AddFreeLicense\(\s*(\d+)/.exec(await button.getAttribute('onclick') ?? '')?.[1]) || undefined };
}

export async function claim(page, item, { cfg, log }) {
    if (!await openApp(page, item, cfg)) return { status: 'unavailable', detail: 'pas de page sur le magasin Steam de votre pays' };
    if (!await readUser(page)) return { status: 'failed', detail: 'non connecté à Steam', login: true };
    if (await ownedOnPage(page)) return { status: 'owned' };
    // Steam only adds an add-on to accounts that own its game: no point clicking otherwise.
    const base = await baseGame(page);
    if (base) {
        await openApp(page, { url: base.url }, cfg);
        if (!await ownedOnPage(page)) return { status: 'unavailable', detail: `contenu additionnel : il faut posséder le jeu « ${base.title} »` };
        await openApp(page, item, cfg);
    }
    const { button, licence, ...refused } = await (item.kind === 'catalog' ? libraryButton(page) : promoButton(page));
    if (!button) return refused;
    if (cfg.dryRun) return { status: 'skipped' };
    if (licence) item.licence = licence; // what a removal will need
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
        if (ALREADY.test(message)) return { status: 'owned' };
        if (NEEDS_BASE.test(message)) return { status: 'unavailable', detail: 'il faut posséder le jeu de base' };
        if (!message || SUCCESS.test(message) || WAITING.test(message)) refusal = null;
        else if (refusal?.message !== message) refusal = { message, since: Date.now() };
        else if (Date.now() - refusal.since >= 2000) return { status: 'failed', detail: `Steam a refusé : ${message.slice(0, 160)}` };
    }
    return await isOwned(page, item, { cfg }).catch(() => false)
        ? { status: 'claimed' }
        : { status: 'failed', detail: 'pas de confirmation de Steam' };
}

const LICENCES = `${STORE}/account/licenses/?l=english`;
const plain = (text) => text.replace(/[™®©]/g, '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * The licence of a game among those Steam lets the user remove: the one noted when the game was
 * added, else the only one with exactly the same name. Null in any doubt ("World of Tanks" is
 * not "World of Tanks Blitz"): removing the wrong game would be worse than removing none.
 */
export function findLicence(licences, item) {
    if (item.licence) return licences.find((licence) => licence.id === item.licence) ?? null;
    const same = licences.filter((licence) => plain(licence.name) === plain(item.title ?? ''));
    return same.length === 1 && plain(item.title) ? same[0] : null;
}

/** The licences with a "Remove" link (free games only), or null when signed out. */
async function removableLicences(page) {
    await goto(page, LICENCES);
    if (page.isClosed()) throw new WindowClosed();
    if (!await readUser(page) || !page.url().includes('/account/licenses')) return null;
    return page.locator('a[href*="RemoveFreeLicense("]').evaluateAll((links) => links.flatMap((link) => {
        const [, id, name] = /RemoveFreeLicense\(\s*(\d+)\s*,\s*'([^']*)'/.exec(decodeURIComponent(link.getAttribute('href'))) ?? [];
        if (!id) return [];
        return [{ id: Number(id), name: new TextDecoder().decode(Uint8Array.from(atob(name), (c) => c.charCodeAt(0))) }];
    }));
}

/** Steam's licences page only offers it for the permanently free games. */
export const removable = (item) => item.kind === 'catalog';
/** Where the user can do it by hand when the app cannot: the game's page on Steam Support. */
export const removalHelp = (item) => `https://help.steampowered.com/fr/wizard/HelpWithGame/?appid=${item.id}`;

/** Removes a free game from the account, as the "Remove" link of Steam's licences page does. */
export async function remove(page, item, { cfg, log }) {
    const licences = await removableLicences(page);
    if (!licences) return { status: 'failed', detail: 'non connecté à Steam', login: true };
    const licence = findLicence(licences, item);
    if (!licence) return { status: 'failed', detail: 'Steam ne propose pas de retirer ce jeu, ou sous un autre nom : rien n’a été retiré' };
    if (cfg.dryRun) return { status: 'skipped' };
    log('DEBUG', `Retrait de la licence Steam ${licence.id} (${licence.name}).`);
    const answer = await page.evaluate(async (packageid) => {
        const response = await fetch('/account/removelicense', { method: 'POST', body: new URLSearchParams({ sessionid: window.g_sessionID, packageid }) });
        return response.ok ? (await response.json().catch(() => null))?.success ?? null : `HTTP ${response.status}`;
    }, licence.id).catch((error) => error.message.split('\n')[0]);
    // The page has the last word, whatever the answer was.
    const left = await removableLicences(page);
    if (!left || left.some((other) => other.id === licence.id)) return { status: 'failed', detail: `Steam n’a pas confirmé le retrait (réponse : ${answer ?? 'illisible'})` };
    const still = await isOwned(page, { ...item }, { cfg }).catch(() => false);
    return { status: 'removed', detail: still ? 'Steam l’affiche encore dans votre bibliothèque : une autre licence le contient' : undefined };
}
