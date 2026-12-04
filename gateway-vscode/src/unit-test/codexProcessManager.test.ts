import * as assert from 'assert';

import { cleanEnvironment, CodexProcessManager, executableCommand, quoteCmdArgument } from '../tools/codex-subagent/process-manager';

suite('Codex Process Manager', () => {
    test('strips unrelated credentials and preserves required runtime variables', () => {
        const secretKey = 'WEBCODE_TEST_UNRELATED_SECRET';
        const previousSecret = process.env[secretKey];
        const previousKey = process.env.OPENAI_API_KEY;
        const previousBaseUrl = process.env.OPENAI_BASE_URL;
        process.env[secretKey] = 'must-not-leak';
        process.env.OPENAI_API_KEY = 'allowed-key';
        process.env.OPENAI_BASE_URL = 'https://example.test/v1';
        try {
            const env = cleanEnvironment();
            assert.strictEqual(env[secretKey], undefined);
            assert.strictEqual(env.OPENAI_API_KEY, 'allowed-key');
            assert.strictEqual(env.OPENAI_BASE_URL, 'https://example.test/v1');
            assert.strictEqual(env.PYTHONIOENCODING, 'utf-8');
        } finally {
            restore(secretKey, previousSecret);
            restore('OPENAI_API_KEY', previousKey);
            restore('OPENAI_BASE_URL', previousBaseUrl);
        }
    });

    test('only merges explicitly named valid extra environment variables', () => {
        const env = cleanEnvironment({ WEBCODE_TEST_EXTRA: 'yes', 'BAD-NAME': 'no' });
        assert.strictEqual(env.WEBCODE_TEST_EXTRA, 'yes');
        assert.strictEqual(env['BAD-NAME'], undefined);
    });

    test('disposeAll is safe with no active or queued processes', async () => {
        const manager = new CodexProcessManager();
        await manager.disposeAll(0);
        assert.strictEqual(manager.activeCount, 0);
    });

    test('executableCommand appends app-server args exactly once for a non-shim executable', () => {
        const command = executableCommand('C:\\tools\\codex.exe', ['app-server', '--listen', 'stdio://']);
        assert.strictEqual(command.file, 'C:\\tools\\codex.exe');
        assert.deepStrictEqual(command.args, ['app-server', '--listen', 'stdio://']);
        assert.strictEqual(command.windowsVerbatimArguments, undefined);
        // The app-server marker must appear exactly once and only in args.
        assert.strictEqual(command.args.filter(arg => arg === 'app-server').length, 1);
        assert.strictEqual(command.file.includes('app-server'), false);
    });

    test('executableCommand routes .cmd/.bat shims through cmd.exe with a single quoted path', () => {
        const command = executableCommand('C:\\Program Files\\codex\\codex.cmd', ['app-server', '--listen', 'stdio://']);
        assert.strictEqual(command.args[0], '/d');
        assert.strictEqual(command.args[1], '/s');
        assert.strictEqual(command.args[2], '/c');
        assert.strictEqual(command.windowsVerbatimArguments, true);
        const commandLine = command.args[3];
        // Path with spaces is quoted exactly once (no doubled outer quotes).
        assert.ok(commandLine.startsWith('"C:\\Program Files\\codex\\codex.cmd" app-server --listen stdio://'), commandLine);
        assert.strictEqual(commandLine.includes('""'), false, 'path must not be double quoted');
        // app-server appears once and the shim path is not duplicated.
        assert.strictEqual(commandLine.split('app-server').length - 1, 1);
        assert.strictEqual(commandLine.split('codex.cmd').length - 1, 1);
    });

    test('executableCommand keeps .bat shims on cmd.exe and quotes each token once', () => {
        const command = executableCommand('C:\\Users\\me\\AppData\\Roaming\\npm\\codex.bat', ['app-server', '--listen', 'stdio://']);
        assert.strictEqual(command.windowsVerbatimArguments, true);
        const commandLine = command.args[3];
        // A path without spaces stays bare; tokens are joined once.
        assert.strictEqual(commandLine, 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.bat app-server --listen stdio://');
        assert.strictEqual(commandLine.split('codex.bat').length - 1, 1);
        assert.strictEqual(commandLine.split('app-server').length - 1, 1);
    });

    test('quoteCmdArgument quotes only when necessary and never double-quotes', () => {
        assert.strictEqual(quoteCmdArgument('codex'), 'codex');
        assert.strictEqual(quoteCmdArgument('--listen'), '--listen');
        assert.strictEqual(quoteCmdArgument('C:\\Program Files\\codex.cmd'), '"C:\\Program Files\\codex.cmd"');
        // A single wrapping, embedded quotes doubled.
        assert.strictEqual(quoteCmdArgument('a"b'), '"a""b"');
        assert.strictEqual(quoteCmdArgument(''), '""');
    });
});

function restore(key: string, value: string | undefined): void {
    if (value === undefined) {
        delete process.env[key];
    } else {
        process.env[key] = value;
    }
}
