import fs from 'node:fs/promises';
import path from 'node:path';

// Statuses for which an offer never needs to be opened again.
const DONE = new Set(['claimed', 'owned', 'unavailable']);

async function readJson(file, fallback) {
    try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT') return fallback;
        // Keep the broken file for inspection and start over instead of crashing forever.
        await fs.rename(file, `${file}.corrupt`).catch(() => {});
        return fallback;
    }
}

async function writeJson(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
}

export async function openStore(dataDir) {
    const stateFile = path.join(dataDir, 'state.json');
    const cookieFile = path.join(dataDir, 'cookies.json');
    const state = await readJson(stateFile, { user: null, games: {} });
    const key = (id) => `${state.user}|${id}`;

    return {
        get user() { return state.user; },
        async setUser(user) {
            state.user = user;
            await writeJson(stateFile, state);
        },
        isDone(id) {
            return DONE.has(state.games[key(id)]?.status);
        },
        async record(offer, status) {
            const previous = state.games[key(offer.id)];
            // A later "owned" must not hide that the tool itself claimed the game.
            if (previous?.status === 'claimed' && status === 'owned') return;
            state.games[key(offer.id)] = {
                title: offer.title, url: offer.url, coverUrl: offer.coverUrl,
                user: state.user, status, date: new Date().toISOString(),
            };
            await writeJson(stateFile, state);
        },
        history() {
            return Object.values(state.games).sort((a, b) => b.date.localeCompare(a.date));
        },
        loadCookies: () => readJson(cookieFile, []),
        saveCookies: (cookies) => writeJson(cookieFile, cookies),
    };
}
