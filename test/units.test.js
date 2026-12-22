import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findBrowser } from '../src/browser.js';
import { loadEnvFile } from '../src/config.js';
import { openSettings, validate } from '../src/settings.js';
import { openStore } from '../src/store.js';
import { checkoutLink, looksFree, parseFeed, userLink } from '../src/stores/epic.js';
import { findLicence, parseCatalog, parseSearch } from '../src/stores/steam.js';

const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'egc-test-'));
const now = new Date('2026-12-10T18:00:00Z');
const promo = (start, end, percent = 0) => ({ promotionalOffers: [{ startDate: start, endDate: end, discountSetting: { discountPercentage: percent } }] });

test('epic feed: free giveaways now, next start, never a mere discount', () => {
    const feed = { data: { Catalog: { searchStore: { elements: [
        { title: 'Gratuit', id: 'offer1', namespace: 'ns1', offerType: 'BASE_GAME', price: { totalPrice: { discountPrice: 0 } },
            offerMappings: [{ pageSlug: 'gratuit-0a1b2c', pageType: 'productHome' }], keyImages: [{ type: 'OfferImageTall', url: 'https://img/tall.jpg' }],
            promotions: { promotionalOffers: [promo('2026-12-10T16:00:00Z', '2026-12-17T16:00:00Z')], upcomingPromotionalOffers: [] } },
        { title: 'Remise', id: 'offer2', namespace: 'ns2', price: { totalPrice: { discountPrice: 359 } }, productSlug: 'remise',
            promotions: { promotionalOffers: [promo('2026-12-10T16:00:00Z', '2026-12-17T16:00:00Z', 20)] } },
        { title: 'Mystery Game', id: 'offer3', namespace: 'ns3', price: { totalPrice: { discountPrice: 1999 } }, productSlug: '[]',
            promotions: { promotionalOffers: [], upcomingPromotionalOffers: [promo('2026-12-11T16:00:00Z', '2026-12-12T16:00:00Z')] } },
    ] } } } };
    const { offers, nextStart } = parseFeed(feed, now);
    assert.deepEqual(offers.map((o) => [o.id, o.title, o.namespace, o.offerId, o.cover]), [['gratuit-0a1b2c', 'Gratuit', 'ns1', 'offer1', 'https://img/tall.jpg']]);
    assert.equal(offers[0].url, 'https://store.epicgames.com/en-US/p/gratuit-0a1b2c');
    assert.equal(nextStart.toISOString(), '2026-12-11T16:00:00.000Z');
    assert.equal(checkoutLink(offers[0]), 'https://store.epicgames.com/purchase?offers=1-ns1-offer1');
    assert.equal(checkoutLink({ url: 'https://store.epicgames.com/en-US/p/x' }), 'https://store.epicgames.com/en-US/p/x');
    const link = new URL(userLink(offers[0])); // sign-in first: the bare checkout fails in a browser that is not signed in
    assert.equal(link.origin + link.pathname, 'https://www.epicgames.com/id/login');
    assert.equal(link.searchParams.get('redirectUrl'), checkoutLink(offers[0]));
});

test('epic feed: the next giveaways are announced by name, mystery games are not', () => {
    const element = (title, slug, more = {}) => ({ title, id: `id-${slug}`, namespace: 'ns', productSlug: slug, price: { totalPrice: { discountPrice: 1999 } }, ...more });
    const next = { promotionalOffers: [], upcomingPromotionalOffers: [promo('2026-12-17T16:00:00Z', '2026-12-24T16:00:00Z')] };
    const { offers, upcoming, nextStart } = parseFeed({ data: { Catalog: { searchStore: { elements: [
        element('Bientôt', 'bientot-1a2b3c', { promotions: next }),
        element('Mystery Game 7 - Holiday Sale 2026', '[]', { promotions: next }),
        element('Bientôt en remise', 'remise-1a2b3c', { promotions: { upcomingPromotionalOffers: [promo('2026-12-17T16:00:00Z', '2026-12-24T16:00:00Z', 50)] } }),
    ] } } } }, now);
    assert.deepEqual(offers, []);
    assert.deepEqual(upcoming.map((o) => [o.id, o.title, o.starts, o.ends]), [['bientot-1a2b3c', 'Bientôt', '2026-12-17T16:00:00.000Z', '2026-12-24T16:00:00.000Z']]);
    assert.equal(nextStart.toISOString(), '2026-12-17T16:00:00.000Z');
});

test('steam licences: the exact game or none', () => {
    const licences = [{ id: 1, name: 'World of Tanks Blitz' }, { id: 2, name: 'Marvel Rivals™' }, { id: 3, name: 'Double' }, { id: 4, name: 'double' }];
    assert.equal(findLicence(licences, { title: 'Marvel Rivals' }).id, 2);
    assert.equal(findLicence(licences, { title: 'World of Tanks' }), null, 'a longer name is another game');
    assert.equal(findLicence(licences, { title: 'Double' }), null, 'two candidates');
    assert.equal(findLicence(licences, { title: 'Double', licence: 4 }).id, 4);
    assert.equal(findLicence(licences, { title: 'Marvel Rivals', licence: 99 }), null, 'the noted licence is gone: no guess');
    assert.equal(findLicence([{ id: 5, name: '™' }], { title: '' }), null);
});

test('epic checkout safeguard: the total must be zero, a struck-through price is ignored', () => {
    assert.equal(looksFree('Checkout Jeu -100% €29.99* Subtotal €0.00 VAT included (20%) €0.00 Total €0.00 Place Order'), true);
    assert.equal(looksFree('Checkout Jeu -80% €17.99* Subtotal €3.59 VAT included (20%) €0.60 Total €3.59'), false);
    assert.equal(looksFree('Total $0.00 Tax $0.99'), false);
    assert.equal(looksFree('Total\n0,00 €'), true);
    assert.equal(looksFree('Total 1 299,00 ₽'), false);
    assert.equal(looksFree('Prix 0,00 € TVA incluse'), true, 'no English label: every amount must be zero');
    assert.equal(looksFree('Prix 19,99 €'), false);
    assert.equal(looksFree('This is free. Add it to your library'), true);
    assert.equal(looksFree('Order summary'), false, 'no price at all: refused');
});

test('steam search: keeps only -100% offers', () => {
    const row = (id, title, discount) => `<a href="https://store.steampowered.com/app/${id}/X/?snr=1" data-ds-appid="${id}" class="search_result_row">`
        + `<div class="search_capsule"><img src="https://cdn/steam/apps/${id}/capsule_231x87.jpg?t=1"></div><span class="title">${title}</span>`
        + `<div class="discount_block" data-discount="${discount}"><div class="discount_pct">-${discount}%</div></div></a>`;
    const offers = parseSearch({ results_html: row(204450, 'Call of Juarez: Gunslinger', 100) + row(1, 'Remise &amp; co', 60) });
    assert.deepEqual(offers.map((o) => [o.id, o.title, o.url, o.kind]), [['204450', 'Call of Juarez: Gunslinger', 'https://store.steampowered.com/app/204450/', 'promo']]);
    assert.equal(offers[0].cover, 'https://cdn/steam/apps/204450/header.jpg');
});

test('steam catalog: free games not owned, without adult content nor what the user hides', () => {
    const row = (id, descriptors = '') => `<a href="https://store.steampowered.com/app/${id}/X/?snr=1" data-ds-appid="${id}" ${descriptors && `data-ds-descids="[${descriptors}]" `}class="search_result_row">`
        + `<div class="search_capsule"><img src="https://cdn/steam/apps/${id}/0a1b2c/capsule_231x87.jpg?t=1"></div><span class="title">Jeu ${id}</span></a>`;
    const pack = '<a href="https://store.steampowered.com/bundle/9/" data-ds-bundleid="9" data-ds-appid="10,11" class="search_result_row"><span class="title">Lot</span></a>';
    const json = { results_html: row(1) + row(2) + row(3) + pack + row(4, '2,5') + row(5, '1,3,5') + row(6, '4') + row(7, '2') };
    assert.deepEqual(parseCatalog(json, { owned: [2], ignored: ['3'] }).map((o) => o.id), ['1', '4', '7']);
    assert.deepEqual(parseCatalog(json, { excluded: [2] }).map((o) => o.id), ['1', '2', '3']);
    const [offer] = parseCatalog(json);
    assert.deepEqual([offer.store, offer.kind, offer.title, offer.url], ['steam', 'catalog', 'Jeu 1', 'https://store.steampowered.com/app/1/']);
    assert.equal(offer.cover, 'https://cdn/steam/apps/1/0a1b2c/capsule_231x87.jpg', 'the large picture is not under the same hash');
});

test('settings: validated, saved, defaults kept', async () => {
    const dir = await tempDir();
    const settings = await openSettings(dir);
    assert.equal(settings.get().epicCatalog, true);
    assert.throws(() => validate({ discordWebhook: 'https://evil.example/hook' }), /Discord/);
    assert.throws(() => validate({ catalogPerDay: 0 }), /entre 1 et 100/);
    await settings.update({ steam: false, ntfyUrl: 'https://ntfy.sh/mon-sujet', unknown: 1 });
    const again = await openSettings(dir);
    assert.deepEqual([again.get().steam, again.get().ntfyUrl, again.get().unknown], [false, 'https://ntfy.sh/mon-sujet', undefined]);
});

test('store: reads version 1, keeps items per account, hands early offers to the first account', async () => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({
        user: 'Palany69',
        games: {
            'Palany69|skull': { title: 'Skull', url: 'https://x/skull', status: 'claimed', attempts: 1, date: '2026-12-10T16:00:00Z' },
            'Palany69|raté': { title: 'Raté', url: 'https://x/rate', status: 'failed', attempts: 2, date: '2026-12-10T16:00:00Z' },
        },
    }));
    const store = await openStore(dir);
    assert.equal(store.account('epic'), 'Palany69');
    assert.equal(store.get('epic', 'skull').status, 'claimed');
    assert.equal(store.priority('epic', 'skull'), null);
    assert.equal(store.get('epic', 'raté').status, 'pending', 'old failures are tried again');

    await store.upsert({ store: 'steam', id: '1', title: 'Promo', kind: 'promo' });
    assert.equal(store.get('steam', '1').account, null);
    await store.setAccount('steam', 'Joueur');
    assert.equal(store.get('steam', '1').account, 'Joueur');
    await store.setAccount('epic', 'Autre');
    assert.equal(store.get('epic', 'skull'), null, 'another Epic account starts afresh');
    for (let i = 0; i < 4; i++) await store.record({ store: 'steam', id: '1' }, 'failed');
    assert.equal(store.get('steam', '1').status, 'given-up');
});

test('config: .env values do not override the environment', async () => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, '.env'), 'PORT=9000\nDRY_RUN="1"\n# comment\n');
    const env = { PORT: '8081' };
    loadEnvFile(path.join(dir, '.env'), env);
    assert.deepEqual(env, { PORT: '8081', DRY_RUN: '1' });
});

test('browser: the default one when Chromium-based, else Brave, Chrome or Edge', () => {
    const env = { ProgramFiles: 'C:\\PF' };
    const brave = path.join('C:\\PF', 'BraveSoftware/Brave-Browser/Application/brave.exe');
    const exists = (file) => [brave, 'C:\\Vivaldi\\vivaldi.exe', 'C:\\Firefox\\firefox.exe'].includes(file);
    assert.equal(findBrowser({ env, exists, preferred: 'C:\\Vivaldi\\vivaldi.exe' }), 'C:\\Vivaldi\\vivaldi.exe');
    assert.equal(findBrowser({ env, exists, preferred: 'C:\\Firefox\\firefox.exe' }), brave);
    assert.equal(findBrowser({ env: { ...env, CHROMIUM_PATH: 'C:\\absent.exe' }, exists }), undefined);
});

test('store: games found in the same millisecond keep the order they were found in', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'egc-order-'));
    const store = await openStore(dir);
    const realNow = Date.now;
    Date.now = () => 1_800_000_000_000;
    try {
        for (const id of ['a', 'b', 'c']) await store.upsert({ store: 'epic', id, title: id, kind: 'giveaway', url: 'x' });
    } finally { Date.now = realNow; }
    const seen = ['a', 'b', 'c'].map((id) => store.get('epic', id).seen);
    assert.deepEqual([...seen].sort(), seen);
    assert.equal(new Set(seen).size, 3);
});
