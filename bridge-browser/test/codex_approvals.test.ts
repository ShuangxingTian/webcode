export {};

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, received ${String(actual)}`);
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 极简可注入定时器：手动推进，验证不重叠轮询。 */
class ManualScheduler {
  private handles = new Map<number, () => void>();
  private nextId = 1;
  public setTimer = (callback: () => void, _delayMs: number): unknown => {
    const id = this.nextId++;
    this.handles.set(id, callback);
    return id;
  };
  public clearTimer = (handle: unknown): void => {
    this.handles.delete(handle as number);
  };
  public get pendingCount(): number {
    return this.handles.size;
  }
  public async runNext(): Promise<void> {
    const entry = this.handles.entries().next().value;
    if (!entry) {throw new Error("no scheduled timer to run");}
    this.handles.delete(entry[0]);
    entry[1]();
    await flushMicrotasks();
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

function installBrowserGlobals(): void {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US" },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: () => ({ style: {}, appendChild: () => undefined }),
      body: { appendChild: () => undefined },
    },
  });
}

interface Approval {
  id: string;
  runId: string;
  parentCallId?: string;
  method: string;
  detail: string;
}

async function main(): Promise<void> {
  installBrowserGlobals();
  const mod = await import("../src/content/codex_approvals");
  const { CodexApprovalsController, buildApprovalPayload } = mod;

  // --- pollOnce does not overlap: second call is skipped while first pending ---
  {
    const first = deferred<{ success: boolean; approvals?: Approval[] }>();
    let listCalls = 0;
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => true,
      listApprovals: () => { listCalls += 1; return first.promise; },
      resolveApproval: () => Promise.resolve({ success: true }),
      showApproval: () => Promise.resolve(true),
    });
    const p1 = controller.pollOnce();
    const p2 = controller.pollOnce();
    await flushMicrotasks();
    assertEqual(listCalls, 1, "overlapping pollOnce issued a second list call");
    first.resolve({ success: true, approvals: [] });
    await p1;
    await p2;
    assertEqual(listCalls, 1, "skipped poll unexpectedly issued a list call");
  }

  // --- not connected: pollOnce is a no-op ---
  {
    let listCalls = 0;
    const controller = new CodexApprovalsController({
      isConnected: () => false,
      hasActiveCodexRequests: () => true,
      listApprovals: () => { listCalls += 1; return Promise.resolve({ success: true, approvals: [] }); },
      resolveApproval: () => Promise.resolve({ success: true }),
      showApproval: () => Promise.resolve(true),
    });
    await controller.pollOnce();
    assertEqual(listCalls, 0, "disconnected controller polled the gateway");
  }

  // --- new approvals are shown serially and decisions posted in order ---
  {
    const order: string[] = [];
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => true,
      listApprovals: () => Promise.resolve({
        success: true,
        approvals: [
          { id: "a1", runId: "r1", method: "exec", detail: "one" },
          { id: "a2", runId: "r2", method: "exec", detail: "two" },
        ],
      }),
      showApproval: (payload) => {
        order.push("show:" + String(payload.arguments?.runId));
        return Promise.resolve(payload.arguments?.runId === "r1");
      },
      resolveApproval: (id, approved) => {
        order.push("resolve:" + id + ":" + String(approved));
        return Promise.resolve({ success: true });
      },
    });
    await controller.pollOnce();
    await flushMicrotasks();
    assertEqual(order.join(","), "show:r1,resolve:a1:true,show:r2,resolve:a2:false", "approvals were not processed serially in order");
  }

  // --- duplicate ids across polls are not re-prompted ---
  {
    let showCount = 0;
    let resolveCount = 0;
    const approval: Approval = { id: "dup", runId: "r", method: "exec", detail: "d" };
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => true,
      listApprovals: () => Promise.resolve({ success: true, approvals: [approval] }),
      showApproval: () => { showCount += 1; return Promise.resolve(true); },
      resolveApproval: () => { resolveCount += 1; return Promise.resolve({ success: true }); },
    });
    await controller.pollOnce();
    await flushMicrotasks();
    await controller.pollOnce();
    await flushMicrotasks();
    assertEqual(showCount, 1, "duplicate pending approval was shown twice");
    assertEqual(resolveCount, 1, "duplicate pending approval was resolved twice");
  }

  // --- resolve failure is retried then eventually succeeds ---
  {
    let attempts = 0;
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => true,
      listApprovals: () => Promise.resolve({
        success: true,
        approvals: [{ id: "retry", runId: "r", method: "exec", detail: "d" }],
      }),
      showApproval: () => Promise.resolve(true),
      resolveApproval: () => {
        attempts += 1;
        return Promise.resolve(attempts >= 2 ? { success: true } : { success: false, error: "boom" });
      },
    });
    await controller.pollOnce();
    await flushMicrotasks();
    assertEqual(attempts, 2, "resolve failure was not retried until success");
  }

  // --- start/stop drive the injected timer without overlap ---
  {
    const scheduler = new ManualScheduler();
    let listCalls = 0;
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => true,
      listApprovals: () => { listCalls += 1; return Promise.resolve({ success: true, approvals: [] }); },
      resolveApproval: () => Promise.resolve({ success: true }),
      showApproval: () => Promise.resolve(true),
      setTimer: scheduler.setTimer,
      clearTimer: scheduler.clearTimer,
      pollIntervalMs: 800,
    });
    controller.start();
    assertEqual(scheduler.pendingCount, 1, "start did not schedule the next poll");
    await scheduler.runNext();
    await flushMicrotasks();
    assertEqual(listCalls, 1, "scheduled poll did not list approvals");
    assertEqual(scheduler.pendingCount, 1, "poll did not reschedule itself");
    controller.stop();
    assertEqual(scheduler.pendingCount, 0, "stop did not clear the scheduled timer");
  }

  // --- updateConnection toggles polling ---
  {
    const scheduler = new ManualScheduler();
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => true,
      listApprovals: () => Promise.resolve({ success: true, approvals: [] }),
      resolveApproval: () => Promise.resolve({ success: true }),
      showApproval: () => Promise.resolve(true),
      setTimer: scheduler.setTimer,
      clearTimer: scheduler.clearTimer,
    });
    controller.updateConnection(true);
    assertEqual(controller.isRunning(), true, "updateConnection(true) did not start polling");
    assertEqual(scheduler.pendingCount, 1, "started controller did not schedule a poll");
    controller.updateConnection(false);
    assertEqual(controller.isRunning(), false, "updateConnection(false) did not stop polling");
    assertEqual(scheduler.pendingCount, 0, "stopped controller left a scheduled poll");
  }

  // --- buildApprovalPayload maps to codex_subagent with method/runId/detail ---
  {
    const payload = buildApprovalPayload({
      id: "x",
      runId: "run-9",
      parentCallId: "p-1",
      method: "shell",
      detail: "rm -rf build",
    });
    assertEqual(payload.name, "codex_subagent", "approval payload name should be codex_subagent");
    assertEqual(payload.arguments?.method, "shell", "payload missing method");
    assertEqual(payload.arguments?.runId, "run-9", "payload missing runId");
    assertEqual(payload.arguments?.detail, "rm -rf build", "payload missing detail");
    assertEqual(payload.arguments?.parentCallId, "p-1", "payload missing parentCallId");
  }

  // --- no active codex requests: pollOnce must not call listApprovals (no HTTP) ---
  {
    let listCalls = 0;
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => false,
      listApprovals: () => { listCalls += 1; return Promise.resolve({ success: true, approvals: [] }); },
      resolveApproval: () => Promise.resolve({ success: true }),
      showApproval: () => Promise.resolve(true),
    });
    await controller.pollOnce();
    assertEqual(listCalls, 0, "inactive codex requests must not hit the gateway");
  }

  // --- active codex requests: pollOnce calls listApprovals ---
  {
    let listCalls = 0;
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => true,
      listApprovals: () => { listCalls += 1; return Promise.resolve({ success: true, approvals: [] }); },
      resolveApproval: () => Promise.resolve({ success: true }),
      showApproval: () => Promise.resolve(true),
    });
    await controller.pollOnce();
    assertEqual(listCalls, 1, "active codex requests should trigger a gateway poll");
  }

  // --- active->inactive transition is observed at each poll (gate evaluated per call) ---
  {
    let listCalls = 0;
    let active = true;
    const controller = new CodexApprovalsController({
      isConnected: () => true,
      hasActiveCodexRequests: () => active,
      listApprovals: () => { listCalls += 1; return Promise.resolve({ success: true, approvals: [] }); },
      resolveApproval: () => Promise.resolve({ success: true }),
      showApproval: () => Promise.resolve(true),
    });
    await controller.pollOnce();
    active = false;
    await controller.pollOnce();
    assertEqual(listCalls, 1, "gate must be re-evaluated per poll (active then inactive)");
  }

  process.stdout.write("✓ codex approvals polling, gating, serialization, retry and payload mapping\n");
}

void main();
