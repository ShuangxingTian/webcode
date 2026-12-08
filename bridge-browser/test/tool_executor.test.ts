export {};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {throw new Error(message);}
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, received ${String(actual)}`);
  }
}

interface SentMessage {
  type: string;
  [key: string]: unknown;
}

interface FakeRegistry {
  settled: string[];
  results: Array<{ requestKey: string; text: string; meta: Record<string, unknown> }>;
  markSettled: (key: string) => void;
  saveToolResult: (key: string, text: string, meta: Record<string, unknown>) => void;
}

function createRegistry(): FakeRegistry {
  const registry: FakeRegistry = {
    settled: [],
    results: [],
    markSettled: (key) => { registry.settled.push(key); },
    saveToolResult: (key, text, meta) => { registry.results.push({ requestKey: key, text, meta }); },
  };
  return registry;
}

function installBrowserGlobals(): void {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US" },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      activeElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      createElement: () => ({
        style: {},
        attachShadow: () => ({ appendChild: () => undefined, addEventListener: () => undefined }),
        appendChild: () => undefined,
        querySelector: () => null,
      }),
      body: { appendChild: () => undefined },
      createTextNode: () => ({}),
      execCommand: () => false,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { getComputedStyle: () => ({ display: "block", visibility: "visible", pointerEvents: "auto" }) },
  });
}

const SELECTORS = {
  codeBlocks: "code",
  inputArea: "#input",
  messageBlocks: ".message",
  sendButton: ".send",
  stopButton: ".stop",
};

interface ExecutorCtor {
  new (opts: unknown): {
    execute: (payload: unknown, identity: unknown) => void;
    hasActiveCodexRequests: () => boolean;
  };
}

function createExecutor(ToolExecutorClass: ExecutorCtor, registry: FakeRegistry, autoApprove: boolean) {
  return new ToolExecutorClass({
    getSelectors: () => SELECTORS,
    getSiteId: () => "chatgpt",
    getWorkspaceId: () => "global",
    getApprovalState: () => ({ allowedTools: new Set<string>(), allowedCommandRules: new Set<string>() }),
    getAutoApproveTools: () => autoApprove,
    onActivityStatusChange: () => undefined,
    requestRegistry: registry,
    scheduleMainLoop: () => undefined,
  });
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    await Promise.resolve();
  }
}

async function main(): Promise<void> {
  installBrowserGlobals();

  const sent: SentMessage[] = [];
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: {
        lastError: undefined,
        sendMessage: (message: SentMessage, callback: (response: unknown) => void) => {
          sent.push(message);
          if (message.type === "PREFLIGHT_TOOL") {
            callback({ success: true, risk: { level: "requires_confirmation", reasons: ["privileged"] }, challengeId: "challenge-1" });
            return;
          }
          if (message.type === "APPROVE_TOOL") {
            callback({ success: true, approvalToken: "token-1" });
            return;
          }
          if (message.type === "EXECUTE_TOOL") {
            callback({ success: true, data: "done" });
            return;
          }
          callback({ success: true });
        },
      },
      storage: { local: { set: () => undefined } },
    },
  });

  const { ToolExecutor } = await import("../src/content/tool_executor");

  // --- autoApprove=true: requires_confirmation executes WITHOUT modal/approval token ---
  {
    sent.length = 0;
    const registry = createRegistry();
    const executor = createExecutor(ToolExecutor as never, registry, true);
    executor.execute(
      { name: "execute_command", arguments: { command: "rm -rf build" } },
      { requestKey: "req-1" }
    );
    await flushMicrotasks();
    const approveCalls = sent.filter((m) => m.type === "APPROVE_TOOL").length;
    assertEqual(approveCalls, 0, "auto-approve must not request an approval token");
    const execMsgs = sent.filter((m) => m.type === "EXECUTE_TOOL");
    assertEqual(execMsgs.length, 1, "auto-approve high-risk command should execute exactly once");
    assertEqual(String(execMsgs[0]?.approvalToken), "undefined", "auto-approve must not attach an approval token");
    assertEqual(registry.results.length, 1, "auto-approve execution did not record a result");
  }

  // --- autoApprove=false and requires_confirmation: approval token IS requested (via modal flow) ---
  // 用 blocked 分支可确定性验证仍拒绝，无需弹窗交互。
  {
    sent.length = 0;
    const registry = createRegistry();
    // 覆盖 PREFLIGHT 为 blocked
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        runtime: {
          lastError: undefined,
          sendMessage: (message: SentMessage, callback: (response: unknown) => void) => {
            sent.push(message);
            if (message.type === "PREFLIGHT_TOOL") {
              callback({ success: true, risk: { level: "blocked", reasons: ["forbidden"] }, challengeId: "c" });
              return;
            }
            callback({ success: true, data: "ok" });
          },
        },
        storage: { local: { set: () => undefined } },
      },
    });
    const executor = createExecutor(ToolExecutor as never, registry, true);
    executor.execute(
      { name: "execute_command", arguments: { command: "shutdown" } },
      { requestKey: "req-blocked" }
    );
    await flushMicrotasks();
    const execMsgs = sent.filter((m) => m.type === "EXECUTE_TOOL");
    assertEqual(execMsgs.length, 0, "blocked command must not execute even under auto-approve");
    assertEqual(registry.results.length, 1, "blocked command should record an error result");
    assertEqual(registry.results[0]?.meta?.isError, true, "blocked command result must be an error");
    assert(
      String(registry.results[0]?.text).includes("blocked by security policy"),
      "blocked command error message should mention security policy"
    );
  }

  // --- hasActiveCodexRequests toggles for codex tools ---
  {
    sent.length = 0;
    const registry = createRegistry();
    const executor = createExecutor(ToolExecutor as never, registry, false);
    assertEqual(executor.hasActiveCodexRequests(), false, "fresh executor should have no active codex requests");
    executor.execute(
      { name: "codex_subagent", arguments: { prompt: "do work" } },
      { requestKey: "codex-1" }
    );
    assertEqual(executor.hasActiveCodexRequests(), true, "codex_subagent should be tracked as active immediately");
    await flushMicrotasks();
    assertEqual(executor.hasActiveCodexRequests(), false, "codex_subagent should be cleared after execution settles");
  }

  // --- codex_subagent_batch also tracked ---
  {
    sent.length = 0;
    const registry = createRegistry();
    const executor = createExecutor(ToolExecutor as never, registry, false);
    executor.execute(
      { name: "codex_subagent_batch", arguments: {} },
      { requestKey: "codex-batch-1" }
    );
    assertEqual(executor.hasActiveCodexRequests(), true, "codex_subagent_batch should be tracked as active immediately");
    await flushMicrotasks();
    assertEqual(executor.hasActiveCodexRequests(), false, "codex_subagent_batch should be cleared after execution settles");
  }

  // --- non-codex tool never marks active ---
  {
    sent.length = 0;
    const registry = createRegistry();
    const executor = createExecutor(ToolExecutor as never, registry, false);
    executor.execute(
      { name: "read_file", arguments: { path: "README.md" } },
      { requestKey: "plain-1" }
    );
    assertEqual(executor.hasActiveCodexRequests(), false, "non-codex tool must not mark active codex requests");
    await flushMicrotasks();
    assertEqual(executor.hasActiveCodexRequests(), false, "non-codex tool must remain inactive");
  }

  // --- read-only fast tools do not wait behind a long-running codex_subagent_batch ---
  {
    const registry = createRegistry();
    let releaseCodex: (() => void) | undefined;
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        runtime: {
          lastError: undefined,
          sendMessage: (message: SentMessage, callback: (response: unknown) => void) => {
            if (message.type === "EXECUTE_TOOL") {
              const payload = message.payload as { name?: string };
              if (payload.name === "codex_subagent_batch") {
                releaseCodex = () => callback({ success: true, data: "codex-done" });
                return;
              }
              callback({ success: true, data: "fast-read-done" });
              return;
            }
            callback({ success: true });
          },
        },
        storage: { local: { set: () => undefined } },
      },
    });
    const executor = createExecutor(ToolExecutor as never, registry, true);
    executor.execute({ name: "codex_subagent_batch", arguments: {} }, { requestKey: "codex-slow" });
    executor.execute({ name: "search_code", arguments: { query: "foo" } }, { requestKey: "read-fast" });
    await flushMicrotasks();
    assert(registry.settled.includes("read-fast"), "search_code was blocked behind codex_subagent_batch");
    assert(!registry.settled.includes("codex-slow"), "codex_subagent_batch should still be running");
    assertEqual(executor.hasActiveCodexRequests(), true, "codex_subagent_batch should stay active");
    releaseCodex?.();
    await flushMicrotasks();
    assert(registry.settled.includes("codex-slow"), "codex_subagent_batch did not settle after release");
    assertEqual(executor.hasActiveCodexRequests(), false, "active codex flag did not clear after release");
  }

  process.stdout.write("✓ tool executor auto-approve bypasses prompt, keeps blocked rejection, tracks active codex requests\n");
}

void main();
