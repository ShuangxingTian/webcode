import * as assert from 'assert';
import { readFileSync } from 'fs';
import * as path from 'path';

interface PackageManifest {
    contributes: {
        commands: { title: string }[];
        configuration: {
            title: string;
            properties: Record<string, unknown>;
        };
    };
}

const extensionRoot = path.resolve(__dirname, '../..');
const manifest = readJson<PackageManifest>('package.json');
const english = readJson<Record<string, string>>('package.nls.json');
const chinese = readJson<Record<string, string>>('package.nls.zh-cn.json');

suite('Extension package localization', () => {
    test('uses defined localization keys for every command title', () => {
        for (const command of manifest.contributes.commands) {
            assertLocalized(command.title, english, chinese);
        }
    });

    test('uses defined localization keys for every configuration label', () => {
        assertLocalized(manifest.contributes.configuration.title, english, chinese);
        visitConfiguration(manifest.contributes.configuration.properties);
    });

    test('keeps English and Chinese localization keys in sync', () => {
        assert.deepStrictEqual(Object.keys(chinese).sort(), Object.keys(english).sort());
        for (const [key, value] of Object.entries(english)) {
            assert.ok(value.trim(), `English localization ${key} must not be empty`);
            assert.ok(chinese[key].trim(), `Chinese localization ${key} must not be empty`);
        }
    });
});

function visitConfiguration(value: Record<string, unknown>): void {
    for (const [key, child] of Object.entries(value)) {
        if ((key === 'description' || key === 'markdownDescription') && typeof child === 'string') {
            assertLocalized(child, english, chinese);
        }
        if (child && typeof child === 'object' && !Array.isArray(child)) {
            visitConfiguration(child as Record<string, unknown>);
        }
    }
}

function assertLocalized(
    value: string,
    englishMessages: Record<string, string>,
    chineseMessages: Record<string, string>
): void {
    const match = /^%([^%]+)%$/.exec(value);
    assert.ok(match, `Expected a localization placeholder: ${value}`);
    const key = match[1];
    assert.ok(englishMessages[key], `Missing English localization: ${key}`);
    assert.ok(chineseMessages[key], `Missing Chinese localization: ${key}`);
}

function readJson<T>(name: string): T {
    return JSON.parse(readFileSync(path.join(extensionRoot, name), 'utf8')) as T;
}
