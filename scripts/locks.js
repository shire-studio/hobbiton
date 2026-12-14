/**
 * Composer locks, for harvest.
 */

import fs from 'fs';

export function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

export function lockVersions(lock) {
    const versions = new Map();

    for (const [key, dev] of [['packages', false], ['packages-dev', true]]) {
        for (const { name, version } of lock[key] ?? []) {
            versions.set(name, { version, dev });
        }
    }

    return versions;
}

/**
 * Pin every locked package, so a sibling kit with the same composer.json resolves exactly the same versions.
 */
export function pinArguments(lock) {
    return [...lockVersions(lock)].flatMap(([name, { version }]) => ['--with', `${name}:${version}`]);
}
