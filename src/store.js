// What has been seen and claimed, per store and per account (data/state.json).
// Also reads the state file of version 1 so nobody has to start over.
import fs from 'node:fs/promises';
import path from 'node:path';

/** In the user's library. */
export const LIBRARY = new Set(['claimed', 'owned']);
/** The user does not want it: never claimed nor mentioned again, until they change their mind. */
export const DECLINED = new Set(['refused', 'removed']);
/** Statuses after which there is nothing more to do for an item. */
export const FINAL = new Set([...LIBRARY, ...DECLINED, 'unavailable']);
const RETRY_LIMIT = 4;

function migrate(old) {
    const state = { version: 2, accounts: {}, items: {}, catalog: {} };
    if (old?.user) state.accounts.epic = old.user;
    for (const [key, game] of Object.entries(old?.games ?? {})) {
        const [account, id] = key.includes('|') ? key.split('|') : [old.user, key];
        state.items[`epic:${id}`] = {
            store: 'epic', id, account, kind: 'giveaway', title: game.title, url: game.url,
            cover: game.coverUrl ?? null, status: game.status === 'failed' ? 'pending' : game.status,
            attempts: game.status === 'failed' ? 0 : game.attempts ?? 0,
            seen: game.date, updated: game.date,
        };
    }
    return state;
}

export async function openStore(dataDir) {
    const file = path.join(dataDir, 'state.json');
    let lastSeen = 0;
    let state;
    try {
        const raw = JSON.parse(await fs.readFile(file, 'utf8'));
        state = raw.version === 2 ? raw : migrate(raw);
    } catch {
        state = migrate(null);
    }
    state.accounts ??= {};
    state.items ??= {};
    state.catalog ??= {};

    let saving = Promise.resolve();
    const save = () => {
        const text = JSON.stringify(state, null, 2);
        saving = saving.then(async () => {
            await fs.mkdir(dataDir, { recursive: true });
            await fs.writeFile(`${file}.tmp`, text);
            await fs.rename(`${file}.tmp`, file);
        }).catch(() => {});
        return saving;
    };

    const key = (store, id) => `${store}:${id}`;
    const mine = (item) => Boolean(item) && (item.account ?? null) === (state.accounts[item.store] ?? null);

    return {
        save,
        account: (store) => state.accounts[store] ?? null,
        /** Offers seen before the first sign-in are given to the account that signs in. */
        async setAccount(store, name) {
            if (state.accounts[store] === name) return;
            const previous = state.accounts[store] ?? null;
            state.accounts[store] = name;
            if (previous === null) {
                for (const item of Object.values(state.items)) if (item.store === store && item.account === null) item.account = name;
            }
            await save();
        },
        get: (store, id) => {
            const item = state.items[key(store, id)];
            return mine(item) ? item : null;
        },
        /** Records a new offer, or refreshes what may have changed (dates, title, link). */
        async upsert(offer) {
            const k = key(offer.store, offer.id);
            // Strictly increasing, so that games found together keep the order they were found in.
            lastSeen = Math.max(Date.now(), lastSeen + 1);
            const now = new Date(lastSeen).toISOString();
            const existing = mine(state.items[k]) ? state.items[k] : null;
            const fields = Object.fromEntries(Object.entries(offer).filter(([, v]) => v !== undefined && v !== null));
            state.items[k] = existing
                ? { ...existing, ...fields, status: existing.status, kind: existing.kind === 'giveaway' ? 'giveaway' : offer.kind ?? existing.kind }
                : { status: 'pending', attempts: 0, ...fields, account: state.accounts[offer.store] ?? null, seen: now, updated: now };
            await save();
            return state.items[k];
        },
        /** `countAttempt` false: the attempt says nothing about the item (captcha, closed window). */
        async record(item, status, { detail, countAttempt = true } = {}) {
            const k = key(item.store, item.id);
            const current = state.items[k] ?? { ...item, account: state.accounts[item.store] ?? null, seen: new Date().toISOString(), attempts: 0 };
            const attempts = (current.attempts ?? 0) + (status === 'failed' && countAttempt ? 1 : 0);
            state.items[k] = {
                ...current, ...item, status: status === 'failed' && attempts >= RETRY_LIMIT ? 'given-up' : status,
                attempts, detail: detail ?? null, updated: new Date().toISOString(),
                ...(FINAL.has(status) && !DECLINED.has(status) && !current.done ? { done: new Date().toISOString() } : {}),
            };
            await save();
            return state.items[k];
        },
        /** The user wants it (after all): claimed again as if it had just been found. */
        async reset(store, id) {
            const k = key(store, id);
            const { done, detail, removal, remoteNotified, ...item } = state.items[k];
            state.items[k] = { ...item, status: 'pending', wanted: true, attempts: 0, updated: new Date().toISOString() };
            await save();
            return state.items[k];
        },
        /** Why a removal could not be done (null: nothing to say). The item itself does not change. */
        async noteRemoval(store, id, message) {
            state.items[key(store, id)].removal = message;
            await save();
        },
        /** Items of the current accounts, newest first. */
        list(filter = () => true) {
            return Object.values(state.items).filter((item) => mine(item) && filter(item))
                .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
        },
        /** Whether a catalog id still needs work: 0 never tried, 1 retry, null done. */
        priority(store, id) {
            const item = state.items[key(store, id)];
            if (!mine(item)) return 0;
            if (FINAL.has(item.status) || ['given-up', 'proposed'].includes(item.status)) return null;
            return item.status === 'pending' && !item.attempts ? 0 : 1;
        },
        catalog: (store) => state.catalog[store] ?? {},
        async setCatalog(store, changes) {
            state.catalog[store] = { ...state.catalog[store], ...changes };
            await save();
        },
        flush: () => saving,
    };
}
