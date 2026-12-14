#!/usr/bin/env node

/**
 * Harvest: the weekly dependency update for every kit, and for Hobbiton itself on a full run.
 *
 * Phase 1 updates each kit in raised/<kit> and tends it back. Composer's cooldown policy (policy.cooldown in each
 * composer.json) and taze's maturity period keep out releases younger than two days. Phase 2 surveys every updated
 * kit and its team kit. Team kits are never updated, since they share their base kit's lock files. Majors and
 * deliberate holds are never applied, only reported.
 *
 * The Inertia kits share composer.json, so selecting one harvests all three, and the second and third resolve
 * exactly the versions the first one locked.
 *
 * Usage: node scripts/harvest.js [--vue] [--react] [--svelte] [--livewire] [--api] [--blade]
 */

import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { baseKitNames, loadManifest, log, parseArgs, raisedDir, rootDir, run, smialsDir, teamKitsFor } from './helpers.js';
import { pinArguments, readJson } from './locks.js';
import {
    bumpablePackages,
    catalogEntries,
    composerFindings,
    formatFindings,
    formatHolds,
    groupFindings,
    isHold,
    lockMismatches,
    npmMajors,
    npmZeroMinors,
    staleExcludes,
    withCatalogEntry,
    withSiblings,
} from './outdated.js';

const TAZE = path.join(rootDir, 'node_modules', '.bin', 'taze');
const TAZE_FLAGS = ['--no-github-actions', '--no-node-version', '--maturity-period', '2'];
const INERTIA = ['vue', 'react', 'svelte'];
const VITE_CORE = '@voidzero-dev/vite-plus-core';
const ROOT_FILES = ['composer.json', 'composer.lock', 'package.json', 'pnpm-lock.yaml'];

const manifest = loadManifest();
const bases = baseKitNames(manifest);
const { kits: selected, named } = parseArgs(process.argv.slice(2), [], manifest);
const asked = named.filter(name => manifest.kits[name].base);

if (asked.length > 0) {
    log(`${asked.join(', ')} shares its base kit's dependencies. Harvest the base kit instead.`, 'red');
    process.exit(1);
}

const chosen = selected.filter(name => bases.includes(name));
const kits = withSiblings(chosen, bases, INERTIA);
const fullRun = named.length === 0;

const majors = [];
const holds = [];
const stale = [];
const failures = [];
const findingErrors = [];
const updated = [];
let inertiaLock = null;

const capture = async (command, commandArgs, cwd) =>
    (await promisify(execFile)(command, commandArgs, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;

async function guard() {
    const untended = [];

    for (const name of [...kits, ...teamKitsFor(kits, manifest)]) {
        if (!fs.existsSync(path.join(raisedDir, name, 'composer.json'))) {
            continue;
        }

        await run('node', [path.join(rootDir, 'scripts', 'tend.js'), `--${name}`, '--once', '--check'], { cwd: rootDir }).catch(() => untended.push(name));
    }

    if (untended.length > 0) {
        log(
            `Untended changes in raised/ for: ${untended.join(', ')}. Tend your own edits (composer tend -- --<kit> --once). If they are left over from an interrupted harvest, raise the kit again (php artisan raise --kit=<kit>) instead.`,
            'red',
        );
        process.exit(1);
    }

    if ((await capture('git', ['status', '--porcelain'], rootDir)).trim() !== '') {
        log('Hobbiton has uncommitted changes. They will mix into what harvest changes.', 'yellow');
    }
}

/**
 * composer update, then a bump of every caret constraint to what was locked. With pins, the update resolves exactly
 * the pinned versions instead.
 */
async function updateComposer(dir, pins = []) {
    await run('composer', ['update', '--no-interaction', '--no-progress', ...pins], { cwd: dir });

    const bumpable = bumpablePackages(readJson(path.join(dir, 'composer.json')));

    if (bumpable.length > 0) {
        await run('composer', ['bump', '--no-scripts', ...bumpable], { cwd: dir });
    }
}

async function updateNpm(dir) {
    const zeroMinors = npmZeroMinors(JSON.parse(await capture(TAZE, ['major', '--json', ...TAZE_FLAGS], dir)));

    await run(TAZE, ['minor', '-w', ...TAZE_FLAGS, ...(zeroMinors.length > 0 ? ['-x', zeroMinors.join(',')] : [])], { cwd: dir });
    await run('pnpm', ['update'], { cwd: dir });
    await pairViteCore(dir);
}

/**
 * vite-plus requires the exact vite-plus-core it was built with, and the catalog's `vite` alias must name the same one.
 * Taze bumps the two separately, and sees a jump in core's version line as a major, so the alias follows vite-plus here.
 */
async function pairViteCore(dir) {
    const vitePlusFile = path.join(dir, 'node_modules', 'vite-plus', 'package.json');
    const workspaceFile = path.join(dir, 'pnpm-workspace.yaml');

    if (!fs.existsSync(vitePlusFile) || !fs.existsSync(workspaceFile)) {
        return;
    }

    const workspace = fs.readFileSync(workspaceFile, 'utf-8');
    const paired = withCatalogEntry(workspace, 'vite', readJson(vitePlusFile).dependencies.vite);

    if (paired !== workspace) {
        fs.writeFileSync(workspaceFile, paired);
        await run('pnpm', ['install'], { cwd: dir });
    }
}

async function collectFindings(dir, label) {
    const composerJson = readJson(path.join(dir, 'composer.json'));
    const composer = composerFindings(composerJson, JSON.parse(await capture('composer', ['outdated', '--direct', '--format=json'], dir)), label);

    majors.push(...composer.majors);
    holds.push(...composer.holds);

    if (!fs.existsSync(path.join(dir, 'package.json'))) {
        return;
    }

    majors.push(...npmMajors(JSON.parse(await capture(TAZE, ['major', '--json', ...TAZE_FLAGS], dir)), label));

    const workspaceFile = path.join(dir, 'pnpm-workspace.yaml');

    if (!fs.existsSync(workspaceFile)) {
        return;
    }

    const workspace = fs.readFileSync(workspaceFile, 'utf-8');

    // The vite-plus-core pin follows vite-plus, so it is never held on purpose.
    for (const { name, version } of catalogEntries(workspace).filter(({ name }) => name !== VITE_CORE)) {
        const latest = (await capture('pnpm', ['view', name, 'version'], dir)).trim();

        isHold(version) && latest !== version && holds.push({ name, from: version, to: latest, kit: label });
    }

    stale.push(...staleExcludes(workspace, fs.readFileSync(path.join(dir, 'pnpm-lock.yaml'), 'utf-8')).map(entry => `${entry} (${label})`));
}

/**
 * The report is only information, so a failure here never marks an updated kit as failed.
 */
async function reportOn(dir, label) {
    try {
        await collectFindings(dir, label);
    } catch (error) {
        findingErrors.push(`${label}: ${error.message}`);
    }
}

async function harvestHobbiton() {
    const snapshot = Object.fromEntries(ROOT_FILES.filter(file => fs.existsSync(path.join(rootDir, file))).map(file => [file, fs.readFileSync(path.join(rootDir, file))]));

    log('Harvesting Hobbiton...', 'blue');

    try {
        await updateComposer(rootDir);
        await updateNpm(rootDir);
    } catch (error) {
        failures.push('Hobbiton');
        log(`Hobbiton failed: ${error.message}. Putting its dependency files back.`, 'red');

        for (const [file, content] of Object.entries(snapshot)) {
            fs.writeFileSync(path.join(rootDir, file), content);
        }

        await run('composer', ['install', '--no-interaction', '--no-progress'], { cwd: rootDir }).catch(installError => log(installError.message, 'red'));
        await run('pnpm', ['install'], { cwd: rootDir }).catch(installError => log(installError.message, 'red'));

        return;
    }

    await reportOn(rootDir, 'hobbiton');
}

/**
 * Raise a kit without installing it. Its old lock may not fit: a sibling Inertia kit's no longer matches the shared
 * composer.json, and a security advisory can rule out a locked version, which only the update can fix.
 */
async function raiseKit(name) {
    const dir = path.join(raisedDir, name);

    await run('php', ['artisan', 'raise', `--kit=${name}`], { cwd: rootDir });

    if (!fs.existsSync(path.join(dir, '.env'))) {
        fs.copyFileSync(path.join(dir, '.env.example'), path.join(dir, '.env'));
    }

    return dir;
}

async function harvestKit(name) {
    const kit = manifest.kits[name];
    const sibling = INERTIA.includes(name) && inertiaLock !== null;

    log(`Harvesting ${kit.label}${sibling ? ' with the versions the first Inertia kit locked' : ''}...`, 'blue');

    let dir;

    try {
        dir = await raiseKit(name);

        await updateComposer(dir, sibling ? pinArguments(inertiaLock) : []);

        if (kit.node) {
            await updateNpm(dir);
        }

        await run('node', [path.join(rootDir, 'scripts', 'tend.js'), `--${name}`, '--once'], { cwd: rootDir });
    } catch (error) {
        failures.push(kit.label);
        log(`${kit.label} failed: ${error.message}. Raising it again so raised/${name} matches smials/.`, 'red');
        await run('php', ['artisan', 'raise', `--kit=${name}`], { cwd: rootDir }).catch(raiseError => log(raiseError.message, 'red'));

        return;
    }

    if (INERTIA.includes(name) && inertiaLock === null) {
        inertiaLock = readJson(path.join(dir, 'composer.lock'));
    }

    updated.push(name);
    await reportOn(dir, name);
}

function report() {
    const section = (heading, lines) => {
        if (lines.length > 0) {
            log(heading, 'blue');
            console.log(`${lines.join('\n')}\n`);
        }
    };

    section('Majors to do by hand', majors.length > 0 ? [formatFindings(groupFindings(majors))] : []);
    section('Held back on purpose', holds.length > 0 ? [formatHolds(groupFindings(holds))] : []);

    if (kits.some(name => INERTIA.includes(name))) {
        const locks = Object.fromEntries(INERTIA.map(name => [name, readJson(path.join(smialsDir, `inertia-${name}`, 'composer.lock'))]));

        section(
            'Inertia kits resolved different PHP versions, so their shared smials are out of step',
            lockMismatches(locks).map(({ name, versions }) => `${name}   ${Object.entries(versions).map(([kit, version]) => `${kit} ${version}`).join(', ')}`),
        );
    }

    section('Stale minimumReleaseAgeExclude entries', stale);
    section('Could not build the report for', findingErrors);

    if (failures.length > 0) {
        log(`Failed: ${failures.join(', ')}`, 'red');
        process.exit(1);
    }

    log('Harvest complete. Review the changes, then commit.', 'green');
}

await guard();

if (kits.length > chosen.length) {
    log(`The Inertia kits share their PHP dependencies, so harvesting ${INERTIA.join(', ')} together.`, 'yellow');
}

if (fullRun) {
    await harvestHobbiton();
}

for (const name of kits) {
    await harvestKit(name);
}

for (const name of [...updated, ...teamKitsFor(updated, manifest)]) {
    await run('node', [path.join(rootDir, 'scripts', 'survey.js'), `--${name}`, '--tend'], { cwd: rootDir }).catch(() => failures.push(manifest.kits[name].label));
}

if (fullRun) {
    await run('composer', ['test'], { cwd: rootDir }).catch(() => failures.push('Hobbiton tests'));
}

report();
