import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lockVersions, pinArguments } from '../../scripts/locks.js';

const lock = (packages, dev = []) => ({
    packages: Object.entries(packages).map(([name, version]) => ({ name, version })),
    'packages-dev': Object.entries(dev).map(([name, version]) => ({ name, version })),
});

test('lockVersions marks packages-dev as dev', () => {
    const versions = lockVersions(lock({ 'acme/app': '1.0.0' }, { 'acme/test': '2.0.0' }));

    assert.deepEqual(versions.get('acme/app'), { version: '1.0.0', dev: false });
    assert.deepEqual(versions.get('acme/test'), { version: '2.0.0', dev: true });
});

test('pinArguments pins every locked package so a sibling kit resolves the same versions', () => {
    assert.deepEqual(pinArguments(lock({ a: '1.0.0' }, { b: 'v2.1.0' })), ['--with', 'a:1.0.0', '--with', 'b:v2.1.0']);
});
