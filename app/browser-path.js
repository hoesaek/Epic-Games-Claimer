import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function candidates(platform, env) {
    if (platform === 'win32') {
        const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
        return ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
            .flatMap((relative) => roots.map((root) => path.join(root, relative)));
    }
    if (platform === 'darwin') {
        return ['Google Chrome', 'Chromium', 'Microsoft Edge'].flatMap((name) => ['/Applications', path.join(os.homedir(), 'Applications')]
            .map((root) => `${root}/${name}.app/Contents/MacOS/${name}`));
    }
    return ['chromium', 'google-chrome-stable', 'google-chrome', 'chromium-browser', 'microsoft-edge']
        .map((name) => `/usr/bin/${name}`);
}

/** Path of an installed Chrome, Edge or Chromium, or undefined. */
export function findBrowser(platform = process.platform, env = process.env, exists = fs.existsSync) {
    return candidates(platform, env).find((file) => exists(file));
}
