// Picks the browser to drive: the user's default one when it is Chromium-based.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Playwright can only drive Chromium-based browsers (not Firefox or Safari).
const CHROMIUM_BASED = /(^|[\\/])(brave|brave-browser|brave browser|chrome|google chrome|google-chrome(-stable)?|chromium(-browser)?|msedge|microsoft edge|microsoft-edge|vivaldi|opera|thorium)(\.exe)?$/i;

const MAC_APPS = {
    'com.brave.browser': 'Brave Browser',
    'com.google.chrome': 'Google Chrome',
    'org.chromium.chromium': 'Chromium',
    'com.microsoft.edgemac': 'Microsoft Edge',
    'com.vivaldi.vivaldi': 'Vivaldi',
    'com.operasoftware.opera': 'Opera',
};
const LINUX_COMMANDS = {
    'brave-browser': ['brave-browser', 'brave'],
    'google-chrome': ['google-chrome-stable', 'google-chrome'],
    chromium: ['chromium', 'chromium-browser'],
    'chromium-browser': ['chromium-browser', 'chromium'],
    'microsoft-edge': ['microsoft-edge'],
    'vivaldi-stable': ['vivaldi'],
    opera: ['opera'],
};

const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
const macPaths = (name) => ['/Applications', path.join(os.homedir(), 'Applications')]
    .map((root) => `${root}/${name}.app/Contents/MacOS/${name}`);

/** Executable of the system's default web browser, or undefined if it cannot be told. */
export function defaultBrowser(platform = process.platform, env = process.env, exec = run, exists = fs.existsSync) {
    try {
        if (platform === 'win32') {
            const value = (key, ...name) => /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(exec('reg', ['query', key, ...name]))?.[1].trim();
            const id = value('HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId');
            const command = id && value(`HKCR\\${id}\\shell\\open\\command`, '/ve');
            const file = command && /^"([^"]+)"|^(.+?\.exe)/i.exec(command);
            return file ? (file[1] ?? file[2]).replace(/%([^%]+)%/g, (match, name) => env[name] ?? match) : undefined;
        }
        if (platform === 'darwin') {
            const plist = path.join(os.homedir(), 'Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist');
            const handler = JSON.parse(exec('plutil', ['-convert', 'json', '-o', '-', plist])).LSHandlers
                ?.find((entry) => entry.LSHandlerURLScheme === 'https');
            const name = MAC_APPS[handler?.LSHandlerRoleAll?.toLowerCase()];
            return name && macPaths(name).find((file) => exists(file));
        }
        const desktopFile = exec('xdg-settings', ['get', 'default-web-browser']).trim().replace(/\.desktop$/, '');
        return LINUX_COMMANDS[desktopFile]?.map((name) => `/usr/bin/${name}`).find((file) => exists(file));
    } catch {
        return undefined;
    }
}

function fallbacks(platform, env) {
    if (platform === 'win32') {
        const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
        return ['BraveSoftware/Brave-Browser/Application/brave.exe', 'Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
            .flatMap((relative) => roots.map((root) => path.join(root, relative)));
    }
    if (platform === 'darwin') return ['Google Chrome', 'Brave Browser', 'Chromium', 'Microsoft Edge'].flatMap(macPaths);
    return ['chromium', 'google-chrome-stable', 'google-chrome', 'brave-browser', 'chromium-browser', 'microsoft-edge']
        .map((name) => `/usr/bin/${name}`);
}

/** Path of the browser to use, or undefined when no Chromium-based one is installed. */
export function findBrowser(platform = process.platform, env = process.env, exists = fs.existsSync, preferred = defaultBrowser(platform, env)) {
    if (preferred && CHROMIUM_BASED.test(preferred) && exists(preferred)) return preferred;
    return fallbacks(platform, env).find((file) => exists(file));
}
