// The real store code in a real browser, against fake Epic and Steam pages that copy the
// structure of the live ones (December 2026). No request ever reaches the real stores.
// Needs a Chromium-based browser: CHROMIUM_PATH, else the one found on this computer.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { findBrowser, isWindowClosed, openBrowser, showBanner } from '../src/browser.js';
import * as epic from '../src/stores/epic.js';
import * as steam from '../src/stores/steam.js';

const executable = findBrowser();
const srcdoc = (html) => JSON.stringify(html).replaceAll('</', '<\\/');
const challenge = (id, top = '-10000px') => `<div id="${id}" style="position:fixed;top:${top};left:0;width:400px;height:400px">`
    + '<iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=challenge" style="width:400px;height:400px"></iframe></div>';

// Checkout inside the product page (iframe): EU checkbox, order, "I Accept", confirmation.
const frameCheckout = ({ price = '€0.00', button = 'Add to library', silent = false }) => `
    <h2>Checkout</h2><p>Jeu de test</p><p>${price}</p><p>This is free. Add it to your library to get started.</p>
    <label class="payment-checkbox"><input type="checkbox">EU</label>
    <button id="order">${button}</button><button id="agree" hidden>I Accept</button>
    <script>
        const $ = (id) => document.getElementById(id);
        $('order').onclick = () => { parent.ordered = true; $('order').hidden = true; $('agree').hidden = false; };
        $('agree').onclick = () => {
            if (!${silent}) return parent.document.body.append('Thanks for your order!');
            parent.document.querySelector('[class*="BuyButton"]').textContent = 'In Library';
            frameElement.remove();
        };
    </script>`;

/** December 2026 age gate: three drop-down lists in a dialog; the page behind it is inert. */
const AGE_DIALOG = `<div role="dialog" id="gate"><h2>Enter your date of birth to continue</h2>
    <div role="combobox" aria-label="Month" aria-haspopup="listbox" tabindex="0">MM</div>
    <div role="combobox" aria-label="Day" aria-haspopup="listbox" tabindex="0">DD</div>
    <div role="combobox" aria-label="Year" aria-haspopup="listbox" tabindex="0">YYYY</div>
    <button>Back to Store</button><button id="gate-continue" disabled>Continue</button></div>
    <script>
        const pad = (n) => String(n).padStart(2, '0');
        const values = { Month: Array.from({ length: 12 }, (_, i) => pad(i + 1)), Day: Array.from({ length: 31 }, (_, i) => pad(i + 1)), Year: Array.from({ length: 121 }, (_, i) => String(2026 - i)) };
        for (const box of document.querySelectorAll('#gate [role="combobox"]')) box.onclick = () => {
            document.querySelector('[role="listbox"]')?.remove();
            const list = document.createElement('div');
            list.setAttribute('role', 'listbox');
            list.style.cssText = 'max-height:120px;overflow:auto';
            for (const value of values[box.getAttribute('aria-label')]) {
                const option = document.createElement('div');
                option.setAttribute('role', 'option');
                option.textContent = value;
                option.onclick = () => {
                    box.textContent = value;
                    box.dataset.set = value;
                    list.remove();
                    document.getElementById('gate-continue').disabled = document.querySelectorAll('#gate [data-set]').length < 3;
                };
                list.append(option);
            }
            document.body.append(list);
        };
        document.getElementById('gate-continue').onclick = () => {
            window.birth = [...document.querySelectorAll('#gate [data-set]')].map((box) => box.dataset.set).join('/');
            document.getElementById('gate').remove();
            document.getElementById('main').removeAttribute('inert');
        };
    </script>`;

/** Product page: hashed class names, "Get" brings Epic's security check on some accounts. */
const product = ({ label = 'Get', captcha = false, ageGate = false, newGate = false, legacy = false, instant = false, signedOut = false, checkout = {} }) => `
    ${ageGate ? '<button id="age">Continue</button>' : ''}
    ${newGate ? AGE_DIALOG : ''}
    <div id="main" ${newGate ? 'inert' : ''}>
    <h1>Jeu de test</h1>
    <button ${legacy ? 'data-testid="purchase-cta-button"' : 'class="eds_370_3ezmi30 _sidebarBuyButton_i0oc6_33"'} ${ageGate ? 'hidden' : ''}>Loading</button>
    <button class="eds_1">Add to Cart</button>
    </div>
    ${challenge('talon_container_egs_quick_purchase_prod')}
    <script>
        const cta = document.querySelector('[class*="BuyButton"], [data-testid="purchase-cta-button"]');
        const age = document.getElementById('age');
        const talon = document.getElementById('talon_container_egs_quick_purchase_prod');
        if (age) age.onclick = () => { age.remove(); cta.hidden = false; };
        setTimeout(() => { cta.textContent = ${JSON.stringify(label)}; }, 100);
        function openCheckout() {
            const frame = document.createElement('iframe');
            frame.style.cssText = 'width:900px;height:600px';
            frame.srcdoc = ${srcdoc(frameCheckout(checkout))};
            document.body.append(frame);
        }
        window.solve = () => { talon.style.top = '-10000px'; openCheckout(); };
        cta.onclick = () => {
            window.clicked = true;
            // Expired session: Epic's "Welcome back" page. Free game: added at once, no checkout.
            if (${signedOut}) return void (location.href = 'https://www.epicgames.com/id/login/switch-account?lang=en-US');
            if (${instant}) {
                cta.textContent = 'In Library';
                return void document.body.insertAdjacentHTML('beforeend', '<div role="dialog"><p>FINAL STEP</p><h2>Is Epic Games Launcher installed?</h2><button>Yes, it is installed</button></div>');
            }
            if (${captcha}) talon.style.top = '50px'; else openCheckout();
        };
    </script>`;

/** Checkout page opened by the direct link: full page, a struck-through original price. */
const purchase = ({ total = '€0.00', captcha = false, owned = false, empty = false }) => (empty ? '<p>Loading…</p>' : owned
    ? '<h1>Checkout</h1><p>You already own this item.</p>' : `
    <h1>Checkout</h1><p>Jeu de test -100% <s>€29.99</s>*</p><p>Subtotal ${total}</p><p>Total ${total}</p>
    <label class="payment-checkbox"><input type="checkbox">EU</label><button id="order">Place Order</button>
    ${challenge('talon_container_checkout_free_prod')}
    <script>
        const talon = document.getElementById('talon_container_checkout_free_prod');
        const done = () => document.body.append('Thanks for your order!');
        window.solve = () => { talon.style.top = '-10000px'; done(); };
        document.getElementById('order').onclick = (event) => {
            window.ordered = true; event.target.remove();
            if (${captcha}) talon.style.top = '50px'; else done();
        };
    </script>`);

/**
 * Checkout as Epic shows it in the EU (December 2026): the button stays active all along, a
 * withdrawal notice comes first, then the captcha. A second order cancels the one under way.
 */
const withdrawal = ({ error = '' } = {}) => `
    <h1>Checkout</h1><p>Jeu de test</p><p>Total €0.00</p><button id="order">Add to library</button><p class="payment__errors" id="error" hidden></p>
    <div id="notice" hidden><p>Right of Withdrawal Information</p><button>Cancel</button><button id="accept">I accept</button></div>
    ${challenge('talon_container_checkout_free_prod')}
    <script>
        const $ = (id) => document.getElementById(id);
        const talon = $('talon_container_checkout_free_prod');
        let timer;
        window.orders = 0;
        $('order').onclick = () => { window.orders++; clearTimeout(timer); $('notice').hidden = false; };
        $('accept').onclick = () => { $('notice').hidden = true; setTimeout(() => { talon.style.top = '50px'; }, 200); };
        window.solve = () => {
            talon.style.top = '-10000px';
            timer = setTimeout(() => {
                if (!${JSON.stringify(error)}) document.body.append('Thanks for your order!');
                else { $('error').textContent = ${JSON.stringify(error)}; $('error').hidden = false; }
            }, 1500);
        };
    </script>`;

const EPIC = {
    normal: product({}), legacy: product({ legacy: true }), owned: product({ label: 'In Library' }), paid: product({ label: 'Buy Now' }),
    age: product({ ageGate: true }), gate: product({ newGate: true }), instant: product({ instant: true }), signedout: product({ signedOut: true }), captcha: product({ captcha: true }), silent: product({ checkout: { silent: true } }),
    'not-free': product({ checkout: { price: '€19.99', button: 'Place Order' } }),
};
const PURCHASE = {
    direct: purchase({}), 'direct-paid': purchase({ total: '€3.59' }), 'direct-owned': purchase({ owned: true }),
    'direct-captcha': purchase({ captcha: true }), withdrawal: withdrawal(), refused: withdrawal({ error: 'Failed to challenge captcha, please try again later.' }),
    'signed-out': '<h1>400</h1><p>An unexpected error has occurred.</p><p>Account id is missing</p>', normal: purchase({ empty: true }),
};
const CATALOG = [[...Array.from({ length: 24 }, (_, i) => `jeu-${i}`), 'un', 'deux-0a1b2c', 'trois'], ['quatre', 'cinq']];

const steamPage = (body, loggedIn) => `<div id="global_actions">${loggedIn ? '<span id="account_pulldown">Joueur</span>' : '<a class="global_action_link" href="/login/">login</a>'}</div>
    <div class="page_content_ctn"><div id="appHubAppName">Jeu Steam</div>${body}</div>`;
const STEAM = {
    1: `<div class="game_area_purchase_game"><form action="https://store.steampowered.com/freelicense/addfreelicense/" method="POST"></form>
        <h2>Get Jeu Steam</h2><p>Free to keep when you get it before 11 Dec @ 10:00am.</p>
        <div class="discount_pct">-100%</div><a class="btn_green_steamui" href="#" onclick="window.clicked = true; document.body.insertAdjacentHTML('beforeend', '<div class=newmodal>Jeu Steam has been added to your account.</div>'); return false;"><span>Add to Account</span></a></div>`,
    2: '<div class="game_area_already_owned">Jeu Steam is already in your Steam library</div>',
    3: `<div class="game_area_purchase_game"><form action="https://store.steampowered.com/cart/" method="POST"></form>
        <div class="discount_pct">-60%</div><a class="btn_green_steamui" href="#" onclick="window.clicked = true; return false;"><span>Add to Cart</span></a></div>`,
};
// Add-ons (DLC): the "requires the base game" notice, then the same free section as app 1.
const dlcNotice = (app, title) => `<div class="game_area_bubble game_area_dlc_bubble"><h1>Downloadable Content</h1>
    <p>This content requires the base game <a href="https://store.steampowered.com/app/${app}/?snr=1_5_9__403">${title}</a> on Steam in order to play.</p></div>`;
STEAM[4] = dlcNotice(2, 'Jeu possédé') + STEAM[1];
STEAM[5] = dlcNotice(3, 'Jeu de base') + STEAM[1];
// Steam shows a waiting dialog, then the reason it refused.
STEAM[6] = STEAM[1].replace(/onclick="[^"]*"/, `onclick="window.clicked = true; document.body.insertAdjacentHTML('beforeend', '<div class=newmodal>Working...</div>'); setTimeout(() => { document.querySelector('.newmodal').outerHTML = '<div class=newmodal><div class=newmodal_header>Error</div><div class=newmodal_content>There was a problem adding this product to your account.</div></div>'; }, 800); return false;"`);

// Permanently free games: "Play Game" starts Steam, the small "Add to Library" adds the game.
const freeGame = (message) => `<div class="game_area_purchase_game"><h2>Play Jeu Steam</h2><div class="game_purchase_price price">Free To Play</div>
    <div id="freeGameBtn" class="btn_addtocart"><a class="btn_green_steamui" href="#" onclick="window.wrong = true; return false;"><span>Play Game</span></a></div>
    <div class="btn_addtocart btn_packageinfo"><span role="button" class="btn_blue_steamui" onclick="AddFreeLicense( 77, &quot;Jeu Steam&quot; );"><span>Add to Library</span></span></div></div>
    <script>function AddFreeLicense(id) { window.licence = id; document.body.insertAdjacentHTML('beforeend', '<div class=newmodal>${message}</div>'); }</script>`;
STEAM[11] = freeGame('Jeu Steam has been added to your account.  It is now available in your Steam Library.');
STEAM[12] = freeGame('This product is already available in your Steam library.');
STEAM[13] = freeGame('Before you can add this product to your Steam account, you must own the base product.');
STEAM[14] = STEAM[11].replace('btn_packageinfo"', 'btn_packageinfo" style="display:none"');
const steamRow = (id, descriptors) => `<a href="https://store.steampowered.com/app/${id}/X/?snr=1" data-ds-appid="${id}" data-ds-descids="[${descriptors}]" class="search_result_row"><span class="title">Jeu ${id}</span></a>`;
const STEAM_CATALOG = { 0: [steamRow(1, '2'), steamRow(2, ''), steamRow(3, '3')], 100: [steamRow(4, ''), steamRow(5, '')], 200: [steamRow(6, '')] };

describe('store pages', { skip: !executable && 'aucun navigateur Chromium' }, () => {
    let context;
    let page;
    let epicLoggedIn = true;
    let loginPage = 'auto'; // Epic's sign-in page: comes back by itself, or "Welcome back"
    let steamLoggedIn = true;
    let steamLicences = [];
    let removals = [];
    const asked = [];
    const cfg = {
        pollInterval: 50, catalogMaxPages: 10, listTimeout: 1500,
        // Generous: a busy PC makes the browser slow, and only failure cases wait this long.
        pageTimeout: 10000, loginTimeout: 10000, orderTimeout: 10000, captchaTimeout: 6000, resendAfter: 500,
    };
    const deps = { cfg, log: () => {}, askHuman: async (message) => { asked.push(message); }, interactive: true };
    const background = { ...deps, interactive: false };
    const offer = (id, extra = {}) => ({ store: 'epic', id, kind: 'catalog', title: id, url: `https://store.epicgames.com/en-US/p/${id}`, ...extra });
    const giveaway = (id) => offer(id, { kind: 'giveaway', namespace: 'ns', offerId: id });
    const solveSoon = () => ({ ...deps, askHuman: async () => { setTimeout(() => page.evaluate(() => window.solve()).catch(() => {}), 300); } });

    const EG1 = { name: 'EPIC_EG1', value: 'token', domain: '.store.epicgames.com', path: '/', expires: -1 };
    before(async () => {
        const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'egc-pages-'));
        context = await openBrowser({
            executable, profileDir, timeout: cfg.pageTimeout, headless: process.env.HEADED !== '1',
            cookies: [{ name: 'session', value: 'kept', domain: '.epicgames.com', path: '/', expires: -1 }, EG1],
            extraCookies: [...epic.cookies, ...steam.cookies],
        });
        await context.route('**/*', async (route) => {
            const url = new URL(route.request().url());
            const html = (body) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><body>${body}</body>` });
            if (url.hostname.endsWith('hcaptcha.com')) return html('captcha');
            if (url.hostname === 'store.steampowered.com') {
                if (url.pathname.startsWith('/login')) return html('<script>setTimeout(() => location.href = "/?l=english&logged=1", 300)</script>');
                if (url.pathname === '/dynamicstore/userdata/') return route.fulfill({ json: { rgOwnedApps: [2], rgIgnoredApps: [], rgExcludedContentDescriptorIDs: [] } });
                if (url.pathname === '/search/results/') {
                    const rows = STEAM_CATALOG[url.searchParams.get('start')];
                    return rows ? route.fulfill({ json: { total_count: 300, results_html: rows.join('') } }) : route.fulfill({ status: 429, body: '' });
                }
                if (url.pathname === '/app/404/') return route.fulfill({ status: 302, headers: { location: 'https://store.steampowered.com/' } });
                if (url.searchParams.has('logged')) steamLoggedIn = true;
                // Same markup as the real page: only free games have a "Remove" link.
                if (url.pathname === '/account/licenses/') {
                    const rows = steamLicences.map(({ id, name }) => `<tr><td>22 Dec, 2026</td><td><div class="free_license_remove_link"><a href="javascript:RemoveFreeLicense( ${id}, '${Buffer.from(name).toString('base64')}' );">Remove</a></div> ${name}</td><td>Complimentary</td></tr>`);
                    return html(steamPage(`<script>g_sessionID = 'session';</script><table class="account_table">${rows.join('')}<tr><td>1 Dec, 2026</td><td>Jeu acheté</td><td>Steam Store</td></tr></table>`, steamLoggedIn));
                }
                if (url.pathname === '/account/removelicense') {
                    const form = new URLSearchParams(route.request().postData());
                    removals.push([route.request().method(), form.get('sessionid'), form.get('packageid')]);
                    if (form.get('packageid') === '901') return route.fulfill({ json: { success: 2 } });
                    steamLicences = steamLicences.filter((licence) => String(licence.id) !== form.get('packageid'));
                    return route.fulfill({ json: { success: 1 } });
                }
                const app = /^\/app\/(\d+)/.exec(url.pathname)?.[1];
                return html(steamPage(app ? STEAM[app] ?? '' : '', steamLoggedIn));
            }
            if (url.pathname === '/id/login/password') return html('<p>Password</p><input type="password" name="password">');
            if (url.pathname.startsWith('/id/login/')) return html('<h1>Welcome back</h1>');
            if (url.pathname === '/id/login') {
                if (loginPage === 'auto') return html('<script>setTimeout(() => location.href = "https://store.epicgames.com/en-US/free-games?done=1", 300)</script>');
                const next = loginPage === 'chooser' ? 'https://store.epicgames.com/en-US/free-games?renewed=1' : 'https://www.epicgames.com/id/login/password';
                return html(`<h1>Welcome back</h1><div role="button" id="account-0a1b" onclick="location.href = '${next}'">T Testeur t***@example.com</div>
                    <button data-testid="use-different-account">Use another account</button><button data-testid="manage-accounts">Manage accounts</button>`);
            }
            if (url.pathname === '/en-US/free-games') {
                if (url.searchParams.has('renewed')) await context.addCookies([EG1]);
                if (url.searchParams.has('done')) epicLoggedIn = true;
                return html(`<egs-navigation isloggedin="${epicLoggedIn}" displayname="Testeur"></egs-navigation>`);
            }
            if (url.pathname === '/purchase') {
                const id = url.searchParams.get('offers').replace(/^1-ns-/, '');
                return html(PURCHASE[id] ?? '<p>Not found</p>');
            }
            if (url.pathname === '/en-US/browse') {
                const slugs = CATALOG[Number(url.searchParams.get('start')) / 40] ?? [];
                // Laid out with zero height, as a headless browser shows the real listing.
                return html(slugs.map((slug) => `<a href="/p/${slug}?lang=en-US" style="display:block;height:0;overflow:hidden"><img src="https://cdn.example/${slug}.jpg"></a>`).join(''));
            }
            const body = EPIC[url.pathname.split('/').pop()];
            return body ? html(body) : route.abort();
        });
        page = context.pages()[0] ?? await context.newPage();
    });
    after(async () => { await context?.close(); });

    test('restores saved cookies', async () => {
        assert.ok((await context.cookies()).some((cookie) => cookie.name === 'session'));
    });

    test('Epic: signed in, signed out, then signing in', async () => {
        assert.equal(await epic.checkLogin(page, deps), 'Testeur');
        epicLoggedIn = false;
        assert.equal(await epic.checkLogin(page, deps), null);
        assert.equal(await epic.waitForLogin(page, deps), 'Testeur');
        assert.equal(asked.length, 1);
    });

    test('Epic: an expired session is renewed from "remember me", without asking anything', async () => {
        epicLoggedIn = false;
        await context.addCookies([{ name: 'EPIC_SSO_RM', value: 'x', domain: '.epicgames.com', path: '/' }]);
        const before = asked.length;
        assert.equal(await epic.checkLogin(page, deps), 'Testeur');
        assert.equal(asked.length, before);
        await context.clearCookies({ name: 'EPIC_SSO_RM' });
    });

    test('Epic: the store shows the account but its token expired: the remembered account is picked, never a password', async () => {
        await context.addCookies([{ name: 'EPIC_SSO_RM', value: 'x', domain: '.epicgames.com', path: '/' }]);
        const before = asked.length;
        try {
            loginPage = 'chooser';
            await context.clearCookies({ name: 'EPIC_EG1' });
            assert.equal(await epic.checkLogin(page, deps), 'Testeur');
            assert.ok((await context.cookies('https://store.epicgames.com')).some((c) => c.name === 'EPIC_EG1'), 'session renewed');

            loginPage = 'password';
            await context.clearCookies({ name: 'EPIC_EG1' });
            assert.equal(await epic.checkLogin(page, deps), null, 'a password is left to the user');
            assert.equal(await page.locator('input[type="password"]').inputValue(), '', 'nothing typed');
            assert.equal(asked.length, before);
        } finally {
            loginPage = 'auto';
            await context.clearCookies({ name: 'EPIC_SSO_RM' });
            await context.addCookies([EG1]);
        }
    });

    test('Epic product page: December 2026 age gate over an inert page, and games added at once', async () => {
        assert.deepEqual(await epic.claim(page, offer('gate'), background), { status: 'claimed' });
        const started = Date.now();
        assert.deepEqual(await epic.claim(page, offer('instant'), background), { status: 'claimed' });
        assert.ok(Date.now() - started < 4000, `no waiting for an order page (${Date.now() - started} ms)`);
    });

    test('Epic product page: "Get" leading to the sign-in page is a session problem, not a failed game', async () => {
        const result = await epic.claim(page, offer('signedout'), background);
        assert.equal(result.login, true);
        assert.equal(result.status, 'failed');
    });

    test('Epic giveaway: straight to the checkout, the struck-through price does not matter', async () => {
        assert.deepEqual(await epic.claim(page, giveaway('direct'), background), { status: 'claimed' });
    });

    test('Epic giveaway: a checkout that is not free is never ordered', async () => {
        const result = await epic.claim(page, giveaway('direct-paid'), background);
        assert.match(result.detail, /ne semble pas gratuite/);
        assert.equal(await page.evaluate(() => window.ordered), undefined);
    });

    test('Epic giveaway: already owned, and the product page when the checkout does not show', async () => {
        assert.deepEqual(await epic.claim(page, giveaway('direct-owned'), background), { status: 'owned' });
        assert.deepEqual(await epic.claim(page, giveaway('normal'), background), { status: 'claimed' });
    });

    test('Epic captcha: ends a background attempt at once, waits for the user in a window', async () => {
        const started = Date.now();
        const result = await epic.claim(page, giveaway('direct-captcha'), background);
        assert.deepEqual([result.status, result.blocked], ['failed', true]);
        assert.ok(Date.now() - started < 4000);
        assert.deepEqual(await epic.claim(page, giveaway('direct-captcha'), solveSoon()), { status: 'claimed' });
        const product = await epic.claim(page, offer('captcha'), background);
        assert.deepEqual([product.status, product.blocked], ['failed', true]);
        assert.deepEqual(await epic.claim(page, offer('captcha'), solveSoon()), { status: 'claimed' });
    });

    test('Epic captcha: once solved, the order is left alone until Epic answers', async () => {
        assert.deepEqual(await epic.claim(page, giveaway('withdrawal'), solveSoon()), { status: 'claimed' });
        assert.equal(await page.evaluate(() => window.orders), 1, 'sent once, though its button stays active');
    });

    test('Epic captcha: what Epic answers is logged and shown to the user', async () => {
        const messages = [];
        const solve = solveSoon();
        const quick = { ...solve, cfg: { ...cfg, orderTimeout: 2500, captchaTimeout: 5000 }, log: (level, message) => messages.push(message),
            askHuman: async (message) => { messages.push(message); if (/captcha\)/.test(message)) await solve.askHuman(); } };
        const result = await epic.claim(page, giveaway('refused'), quick);
        assert.equal(result.status, 'failed');
        assert.match(result.detail, /Failed to challenge captcha/);
        assert.ok(messages.some((m) => /^Réponse d’Epic : Failed to challenge captcha/.test(m)), messages.join(' | '));
        assert.ok(messages.some((m) => /Réessayez dans la fenêtre/.test(m)));
        assert.ok(messages.some((m) => /cliquez de nouveau sur « Add to library »/.test(m)), 'the window waits for the user');
        assert.equal(await page.evaluate(() => window.orders), 1, 'the app itself does not order again');
    });

    test('Epic giveaway: a checkout without an account is a session problem', async () => {
        const result = await epic.claim(page, giveaway('signed-out'), background);
        assert.deepEqual([result.status, result.login], ['failed', true]);
    });

    test('Epic product page: current and previous layouts, age gate, silent confirmation', async () => {
        for (const id of ['normal', 'legacy', 'age', 'silent']) {
            const t0 = Date.now(); // on failure: the page's buttons, to see what was on screen
            const outcome = await epic.claim(page, offer(id), background).catch(async (error) => ({ error: error.message, url: page.url(), ms: Date.now() - t0,
                body: (await page.evaluate(() => [...document.querySelectorAll('button')].map((b) => `${b.outerHTML.slice(0, 120)} visible=${b.checkVisibility()}`).join(' | ')).catch((e) => 'eval: ' + e.message)) }));
            assert.deepEqual(outcome, { status: 'claimed' }, id);
        }
    });

    test('Epic product page: owned, paid button never clicked, paid checkout never ordered', async () => {
        assert.deepEqual(await epic.claim(page, offer('owned'), background), { status: 'owned' });
        assert.equal((await epic.claim(page, offer('paid'), background)).status, 'failed');
        assert.equal(await page.evaluate(() => window.clicked), undefined);
        assert.equal((await epic.claim(page, offer('not-free'), background)).status, 'failed');
        assert.equal(await page.evaluate(() => window.ordered), undefined);
    });

    test('Epic catalog: cards without height are read, untried games first', async () => {
        const ranks = { un: null, 'deux-0a1b2c': 1 };
        const priority = (id) => (id.startsWith('jeu-') ? null : id in ranks ? ranks[id] : 0);
        const { items } = await epic.discoverCatalog(page, { cfg, limit: 10, priority });
        assert.deepEqual(items.map((o) => o.id), ['trois', 'quatre', 'cinq', 'deux-0a1b2c']);
        assert.deepEqual([items.at(-1).title, items[0].cover], ['deux', 'https://cdn.example/trois.jpg']);
    });

    test('Steam: claims a free-to-keep game, knows owned games, never adds to cart', async () => {
        const item = (id) => ({ store: 'steam', id, title: id, url: `https://store.steampowered.com/app/${id}/` });
        assert.deepEqual(await steam.claim(page, item('1'), { cfg, log: () => {} }), { status: 'claimed' });
        assert.deepEqual(await steam.claim(page, item('2'), { cfg, log: () => {} }), { status: 'owned' });
        assert.equal((await steam.claim(page, item('3'), { cfg, log: () => {} })).status, 'failed');
        assert.equal(await page.evaluate(() => window.clicked), undefined);
    });

    test('Steam: add-ons need their game, and a refusal from Steam is reported at once', async () => {
        const item = (id) => ({ store: 'steam', id, title: id, url: `https://store.steampowered.com/app/${id}/` });
        const deps = { cfg, log: () => {} };
        assert.deepEqual(await steam.claim(page, item('4'), deps), { status: 'claimed' }, 'game owned: the add-on is claimed');
        assert.deepEqual(await steam.claim(page, item('5'), deps), { status: 'unavailable', detail: 'contenu additionnel : il faut posséder le jeu « Jeu de base »' });
        assert.equal(await page.evaluate(() => window.clicked), undefined, 'nothing clicked without the game');
        const started = Date.now();
        const refused = await steam.claim(page, item('6'), deps);
        assert.deepEqual(refused, { status: 'failed', detail: 'Steam a refusé : Error There was a problem adding this product to your account.' });
        assert.ok(Date.now() - started < 15_000, `no waiting for the full delay (${Date.now() - started} ms)`);
    });

    test('Steam: removes the named free game only, and trusts the licences page rather than the answer', async () => {
        const item = (title, extra = {}) => ({ store: 'steam', id: '3', kind: 'catalog', title, url: 'https://store.steampowered.com/app/3/', ...extra });
        const quick = { cfg, log: () => {} };
        steamLicences = [{ id: 900, name: 'World of Tanks Blitz' }, { id: 741333, name: 'Élan : The First Descendant™' }, { id: 901, name: 'Têtu' }];
        removals = [];
        steamLoggedIn = false;
        assert.equal((await steam.remove(page, item('Têtu'), quick)).login, true);
        steamLoggedIn = true;
        assert.deepEqual(await steam.remove(page, item('Élan : The First Descendant'), { ...quick, cfg: { ...cfg, dryRun: true } }), { status: 'skipped' });
        assert.match((await steam.remove(page, item('World of Tanks'), quick)).detail, /rien n’a été retiré/);
        assert.match((await steam.remove(page, item('Jeu acheté'), quick)).detail, /rien n’a été retiré/);
        assert.deepEqual(removals, [], 'nothing sent so far');

        assert.deepEqual(await steam.remove(page, item('Élan : The First Descendant'), quick), { status: 'removed', detail: undefined });
        assert.deepEqual(removals, [['POST', 'session', '741333']]);
        assert.deepEqual(steamLicences.map((licence) => licence.id), [900, 901]);

        const refused = await steam.remove(page, item('Autre nom', { licence: 901 }), quick);
        assert.deepEqual(refused, { status: 'failed', detail: 'Steam n’a pas confirmé le retrait (réponse : 2)' });
    });

    test('the line at the top of the window survives page changes and never takes a click', async () => {
        await page.goto('https://store.steampowered.com/app/3/');
        await showBanner(page, 'Ne fermez pas cette fenêtre');
        await page.goto('https://store.steampowered.com/app/2/');
        const banner = page.locator('#egc-banner');
        await banner.waitFor();
        await showBanner(page, 'Terminé');
        assert.deepEqual([await banner.count(), await banner.innerText()], [1, 'Terminé']);
        assert.notEqual(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, 10)?.id), 'egc-banner');
    });

    test('Steam: adds permanently free games with "Add to Library", and nothing else', async () => {
        const item = (id, kind = 'catalog') => ({ store: 'steam', id, kind, title: id, url: `https://store.steampowered.com/app/${id}/` });
        const quick = { cfg, log: () => {} };
        assert.deepEqual(await steam.claim(page, item('11'), { ...quick, cfg: { ...cfg, dryRun: true } }), { status: 'skipped' });
        assert.deepEqual(await page.evaluate(() => [window.licence, window.wrong]), [undefined, undefined]);
        assert.deepEqual(await steam.claim(page, item('11'), quick), { status: 'claimed' });
        assert.deepEqual(await page.evaluate(() => [window.licence, window.wrong]), [77, undefined]);
        assert.deepEqual(await steam.claim(page, item('12'), quick), { status: 'owned' });
        assert.deepEqual(await steam.claim(page, item('13'), quick), { status: 'unavailable', detail: 'il faut posséder le jeu de base' });
        for (const id of ['3', '14']) assert.equal((await steam.claim(page, item(id), quick)).status, 'unavailable', 'no visible button');
        assert.deepEqual(await steam.claim(page, item('404'), quick), { status: 'unavailable', detail: 'pas de page sur le magasin Steam de votre pays' });
        assert.equal((await steam.claim(page, item('11', 'promo'), quick)).status, 'failed', 'a promotion is only taken with its own button');
    });

    test('Steam: lists the free catalog page after page, without owned nor adult games', async () => {
        await page.goto('about:blank');
        const list = async (limit, priority = () => 0) => (await steam.discoverCatalog(page, { cfg, limit, priority })).items.map((item) => item.id);
        assert.deepEqual(await list(2), ['1', '4']);
        assert.deepEqual(await list(5), ['1', '4', '5', '6'], 'stops at the end of the list');
        assert.deepEqual(await list(3, (id) => ({ 1: null, 4: 1 })[id] ?? (id === '1' ? null : 0)), ['5', '6', '4'], 'done: skipped, to retry: last');
    });

    test('Steam: signed out is reported, then signing in', async () => {
        steamLoggedIn = false;
        const result = await steam.claim(page, { store: 'steam', id: '1', url: 'https://store.steampowered.com/app/1/' }, { cfg, log: () => {} });
        assert.equal(result.login, true);
        assert.equal(await steam.checkLogin(page), null);
        assert.equal(await steam.waitForLogin(page, deps), 'Joueur');
    });

    test('a closed window is reported as such', async () => {
        const extra = await context.newPage();
        const pending = epic.checkLogin(extra, deps);
        await extra.close();
        await assert.rejects(pending, (error) => isWindowClosed(error));
    });
});
