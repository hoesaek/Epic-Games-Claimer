// Runs the real claim code against fake store pages: no request ever reaches Epic.
// The fake pages copy the structure of the live store (December 2026) and of the older one.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { checkLogin, claimOffer, discoverCatalog, isWindowClosed, looksFree, openBrowser, waitForLogin } from '../claimer.js';

const chromiumPath = process.env.CHROMIUM_PATH;

const nav = (loggedIn) => `<egs-navigation isloggedin="${loggedIn}" displayname="Testeur"></egs-navigation>`;

// Checkout iframe: EU checkbox, order button, "I Accept" step, then the confirmation.
const checkoutFrame = ({ legacyCaptcha = false, price = '€0.00', button = 'Add to library' }) => `
    <h2>Checkout</h2><p>Jeu de test</p><p>${price}</p><p>This is free. Add it to your library to get started.</p>
    <label class="payment-checkbox"><input type="checkbox">EU</label>
    <button id="order">${button}</button>
    <div id="h_captcha_challenge_checkout_free_prod" hidden><iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=challenge" style="width:300px;height:300px"></iframe></div>
    <button id="agree" hidden>I Accept</button>
    <script>
        const $ = (id) => document.getElementById(id);
        const next = () => { $('agree').hidden = false; };
        window.solve = () => { $('h_captcha_challenge_checkout_free_prod').hidden = true; next(); };
        $('order').onclick = () => {
            parent.ordered = true;
            $('order').hidden = true;
            if (${legacyCaptcha}) $('h_captcha_challenge_checkout_free_prod').hidden = false; else next();
        };
        $('agree').onclick = () => parent.document.body.append('Thanks for your order!');
    </script>`;

const srcdoc = (html) => JSON.stringify(html).replaceAll('</', '<\\/');

/** Current store: hashed class names, captcha on the page itself right after "Get". */
const product = ({ label = 'Get', captcha = false, ageGate = false, legacy = false, checkout = {} }) => `
    ${ageGate ? '<button id="age">Continue</button>' : ''}
    <button ${legacy ? 'data-testid="purchase-cta-button"' : 'class="eds_1 _sidebarBuyButton_i0oc6_33"'} ${ageGate ? 'hidden' : ''}>Loading</button>
    <button class="eds_1">Add to Cart</button>
    <div id="h_captcha_checkbox_egs_quick_purchase_prod"><iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox-invisible" style="width:1px;height:1px"></iframe></div>
    <div id="talon_container_egs_quick_purchase_prod" style="position:fixed;top:-10000px;width:400px;height:400px">
        <iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=challenge" style="width:400px;height:400px"></iframe>
    </div>
    <script>
        const cta = document.querySelectorAll('button')[${ageGate ? 1 : 0}];
        const age = document.getElementById('age');
        const talon = document.getElementById('talon_container_egs_quick_purchase_prod');
        if (age) age.onclick = () => { age.remove(); cta.hidden = false; };
        setTimeout(() => { cta.textContent = ${JSON.stringify(label)}; }, 100);
        function openCheckout() {
            const box = document.createElement('div');
            box.id = ${JSON.stringify(legacy ? 'webPurchaseContainer' : 'checkout-modal')};
            const frame = document.createElement('iframe');
            frame.style.cssText = 'width:900px;height:600px';
            frame.srcdoc = ${srcdoc(checkoutFrame(checkout))};
            box.append(frame);
            document.body.append(box);
        }
        window.solve = () => { talon.style.top = '-10000px'; openCheckout(); };
        cta.onclick = () => {
            window.clicked = true;
            if (${captcha}) talon.style.top = '50px'; else openCheckout();
        };
    </script>`;

const PAGES = {
    normal: product({}),
    legacy: product({ legacy: true }),
    owned: product({ label: 'In Library' }),
    paid: product({ label: 'Buy Now' }),
    age: product({ ageGate: true }),
    captcha: product({ captcha: true }),
    'legacy-captcha': product({ legacy: true, checkout: { legacyCaptcha: true } }),
    'not-free': product({ checkout: { price: '€19.99', button: 'Place Order' } }),
};

// Two pages of free games, then an empty one.
const CATALOG = [['un', 'deux-0a1b2c', 'trois'], ['quatre', 'cinq']];

test('looksFree: every amount on the checkout must be zero', () => {
    assert.equal(looksFree('Total €0.00'), true);
    assert.equal(looksFree('Prix 0,00 € - TVA incluse'), true);
    assert.equal(looksFree('This is free. Add it to your library'), true);
    assert.equal(looksFree('Total €19.99'), false);
    assert.equal(looksFree('Total $0.00 Tax $0.99'), false);
    assert.equal(looksFree('Total 49,99 zł'), false);
    assert.equal(looksFree('Total 1 299,00 ₽'), false);
    assert.equal(looksFree('Total 19.99 (devise inconnue) This is free'), false, 'any non-zero amount refuses');
    assert.equal(looksFree('â‚¬0.00 This is free'), true, 'unknown symbol, zero amount');
    assert.equal(looksFree('Order summary'), false, 'no price at all: refused');
});

describe('claim flow', { skip: !chromiumPath && 'CHROMIUM_PATH non défini' }, () => {
    let context;
    let page;
    let loggedIn = true;
    const asked = [];
    const cfg = {
        chromiumPath, headless: process.env.HEADED !== '1', pollInterval: 50,
        catalogMaxPages: 10, listTimeout: 1500,
        pageTimeout: 8000, loginTimeout: 8000, orderTimeout: 6000, captchaTimeout: 6000,
    };
    const deps = { cfg, log: () => {}, askHuman: async (message) => { asked.push(message); }, interactive: true };
    const background = { ...deps, interactive: false };
    const offer = (slug) => ({ id: slug, title: slug, url: `https://store.epicgames.com/en-US/p/${slug}` });
    const solveSoon = (frameOf) => ({ ...deps, askHuman: async () => {
        setTimeout(() => frameOf().evaluate(() => window.solve()).catch(() => {}), 300);
    } });

    before(async () => {
        cfg.profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claimer-profile-'));
        context = await openBrowser(cfg, [
            { name: 'session', value: 'kept', domain: '.epicgames.com', path: '/', expires: -1 },
        ]);
        await context.route('**/*', (route) => {
            const url = new URL(route.request().url());
            const html = (body) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><body>${body}</body>` });
            if (url.hostname.endsWith('hcaptcha.com')) return html('captcha');
            if (url.pathname === '/id/login') {
                // The "user" signs in after a moment and is sent back to the store.
                return html(`<script>setTimeout(() => location.href = 'https://store.epicgames.com/en-US/free-games?done=1', 300)</script>`);
            }
            if (url.pathname === '/en-US/free-games') {
                if (url.searchParams.has('done')) loggedIn = true;
                return html(nav(loggedIn));
            }
            if (url.pathname === '/en-US/browse') {
                const slugs = CATALOG[Number(url.searchParams.get('start')) / 40] ?? [];
                return html(slugs.map((slug) => `<a href="/p/${slug}?lang=en-US">${slug}</a>`).join(''));
            }
            const body = PAGES[url.pathname.split('/').pop()];
            return body ? html(body) : route.abort();
        });
        page = context.pages()[0] ?? await context.newPage();
    });

    after(async () => { await context?.close(); });

    test('restores saved session cookies', async () => {
        assert.ok((await context.cookies()).some((cookie) => cookie.name === 'session'));
    });

    test('detects an existing login without asking anything', async () => {
        assert.equal(await checkLogin(page, deps), 'Testeur');
        assert.equal(asked.length, 0);
    });

    test('reports a signed-out session, then waits for the user to sign in', async () => {
        loggedIn = false;
        assert.equal(await checkLogin(page, deps), null);
        assert.equal(await waitForLogin(page, deps), 'Testeur');
        assert.equal(asked.length, 1);
    });

    test('claims a free game on the current store (checkbox, order, EU confirmation)', async () => {
        assert.deepEqual(await claimOffer(page, offer('normal'), background), { status: 'claimed' });
    });

    test('still works with the previous store layout', async () => {
        assert.deepEqual(await claimOffer(page, offer('legacy'), background), { status: 'claimed' });
    });

    test('passes the age gate', async () => {
        assert.deepEqual(await claimOffer(page, offer('age'), background), { status: 'claimed' });
    });

    test('walks the free catalog, untried games first', async () => {
        const ranks = { un: null, 'deux-0a1b2c': 1 };
        const priority = (id) => (id in ranks ? ranks[id] : 0);
        const all = await discoverCatalog(page, { cfg, limit: 10, priority });
        assert.deepEqual(all.map((o) => o.id), ['trois', 'quatre', 'cinq', 'deux-0a1b2c']);
        assert.equal(all.at(-1).title, 'deux');
        const first = await discoverCatalog(page, { cfg, limit: 1, priority });
        assert.deepEqual(first.map((o) => o.id), ['trois']);
    });

    test('recognises an owned game', async () => {
        assert.deepEqual(await claimOffer(page, offer('owned'), background), { status: 'owned' });
    });

    test('never clicks a paid button', async () => {
        assert.equal((await claimOffer(page, offer('paid'), background)).status, 'failed');
        assert.equal(await page.evaluate(() => window.clicked), undefined);
    });

    test('never confirms a checkout that is not free', async () => {
        const result = await claimOffer(page, offer('not-free'), background);
        assert.equal(result.status, 'failed');
        assert.equal(await page.evaluate(() => window.ordered), undefined);
    });

    test('in the background, a captcha ends the attempt at once', async () => {
        const started = Date.now();
        const result = await claimOffer(page, offer('captcha'), background);
        assert.deepEqual([result.status, result.blocked], ['failed', true]);
        assert.ok(Date.now() - started < 5000, 'no waiting for a human who is not there');
    });

    test('in a window, waits for the user to solve the captcha', async () => {
        assert.deepEqual(await claimOffer(page, offer('captcha'), solveSoon(() => page.mainFrame())), { status: 'claimed' });
        const legacyFrame = () => page.frames().find((frame) => frame.url() === 'about:srcdoc');
        assert.deepEqual(await claimOffer(page, offer('legacy-captcha'), solveSoon(legacyFrame)), { status: 'claimed' });
    });

    test('in a window, reports a captcha nobody solved', async () => {
        const result = await claimOffer(page, offer('captcha'), deps);
        assert.deepEqual([result.status, result.blocked], ['failed', true]);
    });

    test('a closed window is reported as such', async () => {
        const extra = await context.newPage();
        const pending = checkLogin(extra, deps);
        await extra.close();
        await assert.rejects(pending, (error) => isWindowClosed(error));
    });
});
