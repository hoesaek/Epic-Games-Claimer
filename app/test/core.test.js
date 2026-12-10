import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { defaultBrowser, findBrowser } from '../browser-path.js';
import { parseFreeOffers } from '../feed.js';
import { createRunner } from '../runner.js';
import { nextRun, parseTimes } from '../schedule.js';
import { notificationCommand, setAutostart } from '../desktop.js';
import { createDashboard } from '../server.js';
import { openStore } from '../store.js';

const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'claimer-'));

const element = (overrides = {}) => ({
    id: 'abc',
    title: 'Jeu',
    offerType: 'BASE_GAME',
    offerMappings: [{ pageSlug: 'jeu-123' }],
    price: { totalPrice: { discountPrice: 0 } },
    promotions: { promotionalOffers: [{ promotionalOffers: [{
        startDate: '2026-12-03T16:00:00Z', endDate: '2026-12-10T16:00:00Z',
        discountSetting: { discountPercentage: 0 },
    }] }] },
    ...overrides,
});
const feed = (...elements) => ({ data: { Catalog: { searchStore: { elements } } } });

test('feed: keeps only offers that are free right now', () => {
    const during = new Date('2026-12-05T00:00:00Z');
    const offers = parseFreeOffers(feed(
        element(),
        element({ id: 'paid', price: { totalPrice: { discountPrice: 999 } } }),
        element({ id: 'upcoming', promotions: { promotionalOffers: [] } }),
        element({ id: 'bundle', offerType: 'BUNDLE', offerMappings: [], productSlug: 'pack/home' }),
    ), during);
    assert.deepEqual(offers.map((o) => o.url), [
        'https://store.epicgames.com/en-US/p/jeu-123',
        'https://store.epicgames.com/en-US/bundles/pack',
    ]);
    assert.equal(parseFreeOffers(feed(element()), new Date('2026-12-11T00:00:00Z')).length, 0);
});

test('browser: uses the default one when it can be driven', () => {
    const env = { ProgramFiles: 'C:/Program Files', 'ProgramFiles(x86)': 'C:/Program Files (x86)' };
    const anything = () => true;
    const brave = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    const registry = (command, args) => args[1].includes('UserChoice')
        ? '    ProgId    REG_SZ    BraveHTML\r\n'
        : `    (par défaut)    REG_SZ    "${brave}" --single-argument %1\r\n`;

    assert.equal(defaultBrowser('win32', env, registry), brave);
    assert.equal(findBrowser('win32', env, anything, brave), brave);
    assert.equal(defaultBrowser('linux', {}, () => 'brave-browser.desktop\n', anything), '/usr/bin/brave-browser');
    const plist = JSON.stringify({ LSHandlers: [{ LSHandlerURLScheme: 'https', LSHandlerRoleAll: 'com.brave.Browser' }] });
    assert.match(defaultBrowser('darwin', {}, () => plist, anything), /MacOS\/Brave Browser$/);
    assert.equal(defaultBrowser('win32', env, () => { throw new Error('no registry'); }), undefined);
});

test('browser: falls back when the default one cannot be driven', () => {
    const only = (wanted) => (file) => file.replaceAll('\\', '/').endsWith(wanted);
    const env = { ProgramFiles: 'C:/Program Files' };
    assert.match(findBrowser('win32', env, only('msedge.exe'), 'C:/Program Files/Mozilla Firefox/firefox.exe'), /msedge\.exe$/);
    assert.equal(findBrowser('linux', {}, only('/usr/bin/chromium'), undefined), '/usr/bin/chromium');
    assert.equal(findBrowser('linux', {}, () => false, undefined), undefined);
});

test('schedule: picks the next time, today or tomorrow', () => {
    const times = parseTimes('23:05, 17:05');
    assert.equal(nextRun(times, new Date(2026, 11, 10, 12, 0)).getTime(), new Date(2026, 11, 10, 17, 5).getTime());
    assert.equal(nextRun(times, new Date(2026, 11, 10, 17, 5)).getTime(), new Date(2026, 11, 10, 23, 5).getTime());
    assert.equal(nextRun(times, new Date(2026, 11, 31, 23, 30)).getTime(), new Date(2027, 0, 1, 17, 5).getTime());
    assert.throws(() => parseTimes('25:00'));
});

test('store: persists claims per account', async () => {
    const dir = await tempDir();
    const store = await openStore(dir);
    await store.setUser('a');
    await store.record({ id: '1', title: 'Jeu' }, 'claimed');
    await store.record({ id: '1', title: 'Jeu' }, 'owned');
    await store.record({ id: '2', title: 'Raté' }, 'failed');

    const reopened = await openStore(dir);
    assert.equal(reopened.isDone('1'), true);
    assert.equal(reopened.isDone('2'), false, 'a failure is retried');
    assert.deepEqual(['1', '2', 'new'].map((id) => reopened.priority(id)), [null, 1, 0]);
    await reopened.record({ id: '2' }, 'failed', { countAttempt: false });
    await reopened.record({ id: '2' }, 'failed');
    await reopened.record({ id: '2' }, 'failed');
    assert.equal(reopened.priority('2'), null, 'given up after three real attempts');
    assert.equal(reopened.history().find((g) => g.title === 'Jeu').status, 'claimed');
    await reopened.setUser('b');
    assert.equal(reopened.isDone('1'), false);
});

async function fakeRunner(overrides = {}) {
    const dir = await tempDir();
    const store = await openStore(dir);
    const calls = { opened: [], claimed: [], saved: 0, notified: [], interactive: [] };
    const state = {
        result: { status: 'claimed' }, offers: [], catalog: [],
        // What checkLogin finds in the profile: a user, null (signed out) or undefined (security check).
        session: 'testeur', login: async () => 'testeur',
    };
    const browser = {
        openBrowser: async (cfg, cookies, { headless }) => (calls.opened.push(headless ? 'invisible' : 'fenêtre'), {
            pages: () => [{ screenshot: async () => {} }],
            cookies: async () => (calls.saved++, []),
            close: async () => {},
        }),
        checkLogin: async () => state.session,
        waitForLogin: async () => { state.session = await state.login(); return state.session; },
        claimOffer: async (page, offer, deps) => (calls.claimed.push(offer.id), calls.interactive.push(deps.interactive), state.result),
        discoverCatalog: async (page, { priority }) => state.catalog.filter((o) => priority(o.id) !== null),
        isWindowClosed: () => false,
    };
    const runner = createRunner({
        cfg: { screenshotDir: path.join(dir, 'shots'), claimCatalog: false, claimPause: 0, background: true, ...overrides },
        store, browser, log: () => {}, onChange: () => {}, fetchOffers: async () => state.offers,
        notifyDesktop: (message, url) => calls.notified.push(url ? `${message} -> ${url}` : message),
    });
    const run = async (mode) => { runner.start(mode); await runner.done; };
    return { runner, run, calls, state, store };
}
const games = (...ids) => ids.map((id) => ({ id, title: id }));

test('runner: no browser when there is nothing new, one run at a time', async () => {
    const { runner, run, calls, state } = await fakeRunner();
    state.offers = games('1', '2');

    assert.equal(runner.start('scheduled'), true);
    assert.equal(runner.start('manual'), false);
    await runner.done;
    assert.deepEqual([calls.opened, calls.claimed], [['invisible'], ['1', '2']]);

    await run('scheduled');
    assert.equal(calls.opened.length, 1, 'already claimed and visited today: browser not started');
});

test('runner: a window only to sign in, then everything else is invisible', async () => {
    const { run, calls, state } = await fakeRunner();
    state.session = null; // first launch
    state.offers = games('offert');

    await run('scheduled');
    assert.deepEqual(calls.opened, ['invisible', 'fenêtre', 'invisible']);
    assert.deepEqual(calls.interactive, [false]);
    assert.ok(calls.notified.includes('Jeu ajouté à votre bibliothèque : offert'));

    state.offers = games('suivant');
    await run('scheduled');
    assert.deepEqual(calls.opened.slice(3), ['invisible'], 'signed in: no window any more');
});

test('runner: after one login, claims the giveaways then the free catalog, once each', async () => {
    const { run, calls, state } = await fakeRunner({ claimCatalog: true });
    state.offers = games('offert');
    state.catalog = games('offert', 'libre-1', 'libre-2');

    await run('scheduled');
    assert.deepEqual(calls.claimed, ['offert', 'libre-1', 'libre-2']);

    state.catalog.push(...games('nouveau'));
    await run('scheduled');
    assert.deepEqual(calls.claimed.slice(3), ['nouveau'], 'only the new game');
});

test('runner: a captcha in the background is notified once and solved later in a window', async () => {
    const { run, calls, state, store } = await fakeRunner({ claimCatalog: true, dashboardUrl: 'http://127.0.0.1:8080' });
    state.offers = games('1', '2');
    state.catalog = games('3');
    state.result = { status: 'failed', detail: 'captcha', blocked: true };

    await run('scheduled');
    await run('scheduled');
    assert.deepEqual(calls.claimed, ['1', '1'], 'one attempt per run, then it stops');
    assert.equal(store.priority('1'), 1, 'not counted against the game');
    assert.equal(calls.notified.filter((n) => n.endsWith('-> http://127.0.0.1:8080')).length, 1, 'notified once');
    assert.ok(store.needsHuman);

    state.result = { status: 'claimed' };
    await run('resolve');
    assert.equal(calls.opened.at(-1), 'fenêtre');
    assert.deepEqual(calls.interactive.slice(2), [true, true, true]);
    assert.equal(store.needsHuman, null);
});

test('runner: in Docker the browser is always shown on the virtual screen', async () => {
    const { run, calls, state } = await fakeRunner({ background: false });
    state.offers = games('1');
    state.session = null;
    await run('scheduled');
    assert.deepEqual(calls.opened, ['fenêtre']);
    assert.deepEqual(calls.interactive, [true]);
});

test('runner: a bulk run stops after three failures in a row', async () => {
    const { run, calls, state } = await fakeRunner({ claimCatalog: true });
    state.catalog = games('a', 'b', 'c', 'd');
    state.result = { status: 'failed', detail: 'refus' };

    await run('catalog');
    assert.deepEqual(calls.claimed, ['a', 'b', 'c']);
});

test('runner: a failed login does not overwrite the saved session', async () => {
    const { run, calls, state, runner } = await fakeRunner();
    state.session = null;
    state.login = async () => { throw new Error('Délai de connexion dépassé.'); };

    await run('resolve');
    assert.equal(calls.saved, 0);
    assert.equal(runner.status.running, false);
});

test('desktop: notification and autostart commands', async () => {
    const [command, args, options] = notificationCommand('Jeu <ajouté> & "prêt"', 'http://127.0.0.1:8080/?a=1&b=2', 'win32');
    assert.equal(command, 'powershell.exe');
    assert.ok(args.includes('-EncodedCommand'));
    assert.match(options.env.EGC_TOAST, /launch="http:\/\/127\.0\.0\.1:8080\/\?a=1&amp;b=2"/);
    assert.match(options.env.EGC_TOAST, /Jeu &lt;ajouté&gt; &amp; &quot;prêt&quot;/);
    assert.equal(notificationCommand('x', null, 'linux')[0], 'notify-send');

    const calls = [];
    const exec = async (...call) => { calls.push(call); };
    await setAutostart(true, 'D:\\Epic Claimer\\EpicGamesClaimer.exe', { platform: 'win32', exec });
    assert.deepEqual(calls[0][1].slice(-5), ['/t', 'REG_SZ', '/d', '"D:\\Epic Claimer\\EpicGamesClaimer.exe"', '/f']);

    const home = await tempDir();
    await setAutostart(true, '/opt/Epic Claimer/EpicGamesClaimer', { platform: 'linux', home });
    const entry = await fs.readFile(path.join(home, '.config/autostart/epic-games-claimer.desktop'), 'utf8');
    assert.match(entry, /^Exec="\/opt\/Epic Claimer\/EpicGamesClaimer" --foreground$/m);
    await setAutostart(false, '', { platform: 'linux', home });
    await assert.rejects(fs.access(path.join(home, '.config/autostart/epic-games-claimer.desktop')));
});

test('dashboard: password, CSRF header and busy state', async (t) => {
    const started = [];
    const dashboard = createDashboard({
        cfg: { dashboardPassword: 'secret:é' },
        getStatus: () => ({}), getHistory: () => [],
        startRun: (mode) => started.push(mode) === 1,
    });
    await new Promise((resolve) => dashboard.server.listen(0, resolve));
    t.after(() => dashboard.server.close());
    const base = `http://127.0.0.1:${dashboard.server.address().port}`;
    const auth = { authorization: `Basic ${Buffer.from('x:secret:é').toString('base64')}` };
    const post = (headers) => fetch(`${base}/api/claim`, { method: 'POST', headers });

    assert.equal((await (await fetch(`${base}/api/health`)).json()).app, 'epic-games-claimer');
    assert.equal((await fetch(`${base}/`)).status, 401);
    assert.equal((await fetch(`${base}/`, { headers: auth })).status, 200);
    assert.equal((await post(auth)).status, 403);
    assert.equal((await post({ ...auth, 'x-requested-with': 'dashboard' })).status, 202);
    assert.equal((await post({ ...auth, 'x-requested-with': 'dashboard' })).status, 409);
    assert.equal((await fetch(`${base}/../package.json`, { headers: auth })).status, 404);
});
