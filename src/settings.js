// Options the user changes from the dashboard, saved in data/settings.json.
import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULTS = Object.freeze({
    epicGiveaways: true, // weekly and mystery games
    epicCatalog: true, // the permanently free catalog, a little at a time
    steam: true, // free-to-keep Steam promotions
    steamCatalog: true, // permanently free Steam games, a little at a time
    catalogPerDay: 10, // for each store
    catalogAsk: false, // propose the catalog games, claim only the ones the user picks
    windowsNotifications: true,
    discordWebhook: '',
    ntfyUrl: '',
    autostart: true,
    country: 'FR',
});

const RULES = {
    epicGiveaways: 'boolean',
    epicCatalog: 'boolean',
    steam: 'boolean',
    steamCatalog: 'boolean',
    catalogAsk: 'boolean',
    windowsNotifications: 'boolean',
    autostart: 'boolean',
    catalogPerDay: (v) => Number.isInteger(v) && v >= 1 && v <= 100,
    discordWebhook: (v) => v === '' || /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(v),
    ntfyUrl: (v) => v === '' || /^https:\/\/[^\s/]+\/[\w-]+$/.test(v),
    country: (v) => /^[A-Z]{2}$/.test(v),
};

const MESSAGES = {
    catalogPerDay: 'Le nombre de jeux du catalogue par jour doit être entre 1 et 100.',
    discordWebhook: 'Adresse de webhook Discord invalide (https://discord.com/api/webhooks/…).',
    ntfyUrl: 'Adresse ntfy invalide (exemple : https://ntfy.sh/mon-sujet-secret).',
    country: 'Code pays sur deux lettres (FR, BE, CH…).',
};

/** Returns the cleaned changes, or throws an Error with a message for the user. */
export function validate(changes) {
    const clean = {};
    for (const [key, raw] of Object.entries(changes)) {
        const rule = RULES[key];
        if (!rule) continue;
        const value = typeof raw === 'string' ? raw.trim() : raw;
        const ok = rule === 'boolean' ? typeof value === 'boolean' : rule(value);
        if (!ok) throw new Error(MESSAGES[key] ?? `Valeur invalide pour ${key}.`);
        clean[key] = value;
    }
    return clean;
}

export async function openSettings(dataDir) {
    const file = path.join(dataDir, 'settings.json');
    let saved = {};
    try { saved = JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* first launch */ }
    let current = { ...DEFAULTS };
    try { current = { ...DEFAULTS, ...validate(saved) }; } catch { /* keep defaults for a damaged file */ }
    const listeners = [];
    return {
        get: () => ({ ...current }),
        async update(changes) {
            const clean = validate(changes);
            current = { ...current, ...clean };
            await fs.mkdir(dataDir, { recursive: true });
            await fs.writeFile(file, JSON.stringify(current, null, 2));
            for (const listener of listeners) listener(clean, current);
            return { ...current };
        },
        onChange: (listener) => listeners.push(listener),
    };
}
