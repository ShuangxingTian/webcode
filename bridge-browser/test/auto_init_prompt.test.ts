import type { SiteSelectors } from "../src/modules/config";

export {};

interface FakeDomNode {
  style: Record<string, string>;
  dataset: Record<string, string>;
  children: FakeDomNode[];
  className: string;
  textContent: string;
  appendChild: (child: FakeDomNode) => FakeDomNode;
  append: (...children: FakeDomNode[]) => void;
  remove: () => void;
  setAttribute: () => void;
  addEventListener: () => void;
  removeEventListener: () => void;
  querySelector: () => FakeDomNode | null;
  querySelectorAll: () => FakeDomNode[];
  getBoundingClientRect: () => DOMRect;
  focus: () => void;
  closest: () => FakeDomNode | null;
  attachShadow: () => FakeDomNode;
}

interface FakeElement {
  innerText: string;
  isConnected: boolean;
  focus: () => void;
  contains: (other: unknown) => boolean;
  dispatchEvent: (event: Event) => boolean;
  getBoundingClientRect: () => DOMRect;
  closest: (selector: string) => FakeElement | null;
}

interface RecordingKeyboardEvent extends Event {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  prevented: boolean;
  stopped: boolean;
  preventDefault: () => void;
  stopImmediatePropagation: () => void;
}

const SELECTORS: SiteSelectors = {
  codeBlocks: "code",
  inputArea: "#input",
  messageBlocks: ".message",
  sendButton: ".send",
  stopButton: ".stop",
};

const listeners = new Map<string, Array<(event: Event) => void>>();
const timers = new Map<number, { callback: () => void; delayMs: number }>();
let nextTimerId = 1;
let now = 0;

function createRect(): DOMRect {
  return {
    bottom: 40,
    height: 40,
    left: 0,
    right: 300,
    top: 0,
    width: 300,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

function createInput(): FakeElement {
  const input: FakeElement = {
    innerText: "",
    isConnected: true,
    focus: () => {fakeDocument.activeElement = input;},
    contains: (other) => other === input,
    dispatchEvent: () => true,
    getBoundingClientRect: createRect,
    closest: () => null,
  };
  return input;
}

let input = createInput();
let messageBlocks: FakeElement[] = [];
let stopButton: FakeElement | null = null;
let sendButton: FakeElement | null = null;

function createDomNode(): FakeDomNode {
  const node: FakeDomNode = {
    style: {},
    dataset: {},
    children: [],
    className: "",
    textContent: "",
    appendChild: (child) => {
      node.children.push(child);
      return child;
    },
    append: (...children) => {
      node.children.push(...children);
    },
    remove: () => {
      node.children.length = 0;
    },
    setAttribute: () => {
      // No-op: fake DOM ignores attribute writes.
    },
    addEventListener: () => {
      // No-op: fake DOM ignores event listener registration.
    },
    removeEventListener: () => {
      // No-op: fake DOM ignores event listener removal.
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: createRect,
    focus: () => {
      // No-op: fake DOM nodes do not track focus.
    },
    closest: () => null,
    attachShadow: () => createDomNode(),
  };
  return node;
}

interface FakeDocument extends Record<string, unknown> {
  createElement: () => FakeDomNode;
  body: FakeDomNode;
  activeElement: FakeElement;
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  removeEventListener: (type: string, listener: (event: Event) => void) => void;
  execCommand: () => boolean;
  querySelector: (selector: string) => FakeElement | null;
  querySelectorAll: (selector: string) => FakeElement[];
}

const fakeDocument = {} as FakeDocument;
Object.assign(fakeDocument, {
  createElement: () => createDomNode(),
  body: createDomNode(),
  activeElement: input,
  addEventListener: (type: string, listener: (event: Event) => void) => {
    const list = listeners.get(type) ?? [];
    list.push(listener);
    listeners.set(type, list);
  },
  removeEventListener: (type: string, listener: (event: Event) => void) => {
    const list = listeners.get(type) ?? [];
    const index = list.indexOf(listener);
    if (index >= 0) {list.splice(index, 1);}
  },
  execCommand: () => false,
  querySelector: (selector: string) => {
    if (selector === SELECTORS.sendButton) {return sendButton;}
    if (selector === SELECTORS.stopButton) {return stopButton;}
    return null;
  },
  querySelectorAll: (selector: string) => {
    if (selector === SELECTORS.inputArea) {return [input];}
    if (selector === SELECTORS.messageBlocks) {return messageBlocks;}
    return [];
  },
});

class FakeKeyboardEvent extends Event {
  public readonly key: string;
  public readonly shiftKey: boolean;
  public readonly isComposing: boolean;
  public prevented = false;
  public stopped = false;

  public constructor(type: string, init: KeyboardEventInit = {}) {
    super(type, init);
    this.key = init.key ?? "";
    this.shiftKey = init.shiftKey ?? false;
    this.isComposing = init.isComposing ?? false;
  }

  public override preventDefault(): void {
    this.prevented = true;
  }

  public override stopImmediatePropagation(): void {
    this.stopped = true;
  }
}

function createKeyboardEvent(init: KeyboardEventInit): RecordingKeyboardEvent {
  return new FakeKeyboardEvent("keydown", init);
}

function installGlobals(): void {
  Date.now = () => now;
  class FakeMouseEvent extends Event {
    public readonly button: number;
    public constructor(type: string, init: MouseEventInit = {}) {
      super(type, init);
      this.button = init.button ?? 0;
    }
  }
  class FakeInputElement {}
  Object.defineProperty(globalThis, "document", { configurable: true, value: fakeDocument });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US" },
  });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    writable: true,
    value: { href: "https://example.test/" },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      getComputedStyle: () => ({ display: "block", pointerEvents: "auto", visibility: "visible" }),
    },
  });
  Object.defineProperty(globalThis, "HTMLInputElement", { configurable: true, value: FakeInputElement });
  Object.defineProperty(globalThis, "HTMLTextAreaElement", { configurable: true, value: FakeInputElement });
  Object.defineProperty(globalThis, "Element", { configurable: true, value: FakeInputElement });
  Object.defineProperty(globalThis, "KeyboardEvent", { configurable: true, value: FakeKeyboardEvent });
  Object.defineProperty(globalThis, "MouseEvent", { configurable: true, value: FakeMouseEvent });
  Object.defineProperty(globalThis, "setTimeout", {
    configurable: true,
    value: (handler: () => void, delayMs: number) => {
      const id = nextTimerId++;
      timers.set(id, { callback: handler, delayMs });
      return id;
    },
  });
  Object.defineProperty(globalThis, "clearTimeout", {
    configurable: true,
    value: (id: number) => {timers.delete(id);},
  });
}

function fire(type: string, event: Event): void {
  for (const listener of listeners.get(type) ?? []) {listener(event);}
}

function lastTimer(): { id: number; delayMs: number; callback: () => void } {
  const entry = Array.from(timers.entries()).at(-1);
  if (!entry) {throw new Error("expected a scheduled timer");}
  return { id: entry[0], delayMs: entry[1].delayMs, callback: entry[1].callback };
}

function runLastTimer(): void {
  const entry = lastTimer();
  timers.delete(entry.id);
  now += entry.delayMs;
  entry.callback();
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {setImmediate(resolve);});
}

function resetState(): void {
  input = createInput();
  fakeDocument.activeElement = input;
  messageBlocks = [];
  stopButton = null;
  sendButton = null;
  listeners.clear();
  timers.clear();
  now = 0;
}

async function main(): Promise<void> {
  installGlobals();
  await testListenerRegistration();
  await testDebounceCollapses();
  await testSingleRoundPerDebounce();
  await testDedup();
  await testSendInterception();
  await testCompositionEndRetriggers();
  console.log("auto_init_prompt tests passed");
}

async function loadController(): Promise<{
  setupTrigger: () => void;
  scheduleCheck: () => void;
}> {
  const module = await import("../src/content/auto_init_prompt");
  return new module.AutoInitPromptController({
    getSelectors: () => SELECTORS,
    getSiteId: () => "test-site",
    isClientConnected: () => true,
    loadPromptsFromStorage: async () => {
      // No-op: tests preload prompts through the i18n resource directly.
    },
  });
}

async function testListenerRegistration(): Promise<void> {
  resetState();
  const controller = await loadController();
  controller.setupTrigger();

  assertEqual(listeners.has("input"), true, "input listener was not registered");
  assertEqual(listeners.has("paste"), true, "paste listener was not registered");
  assertEqual(listeners.has("compositionend"), true, "compositionend listener was not registered");
  assertEqual(listeners.has("change"), true, "change listener was not registered");
  assertEqual(listeners.has("focusin"), true, "focusin listener was not registered");
  assertEqual(listeners.has("keydown"), true, "keydown send listener was not registered");
  assertEqual(listeners.has("click"), true, "click send listener was not registered");

  assertEqual(listeners.has("beforeinput"), false, "redundant beforeinput listener should be removed");
  assertEqual(listeners.has("keyup"), false, "redundant keyup listener should be removed");
  assertEqual((listeners.get("input") ?? []).length, 1, "input listener registered more than once");
  assertEqual((listeners.get("keydown") ?? []).length, 1, "keydown listener registered more than once");

  controller.setupTrigger();
  assertEqual((listeners.get("input") ?? []).length, 1, "setupTrigger registered duplicate listeners");
}

async function testDebounceCollapses(): Promise<void> {
  resetState();
  const controller = await loadController();
  controller.setupTrigger();

  input.innerText = "ab";
  fire("input", new Event("input"));
  assertEqual(timers.size, 1, "single input fired more than one timer");
  assertEqual(lastTimer().delayMs, 80, "debounce delay should be 80ms");

  input.innerText = "abc";
  fire("input", new Event("input"));
  assertEqual(timers.size, 1, "rapid input scheduled duplicate timers under trailing debounce");

  input.innerText = "abcd";
  fire("input", new Event("input"));
  assertEqual(timers.size, 1, "rapid input did not collapse into a single trailing timer");
}

async function testSingleRoundPerDebounce(): Promise<void> {
  resetState();
  const controller = await loadController();
  controller.setupTrigger();

  // No trigger present so the round only refreshes dedup state; we track how many
  // timers remain after the debounce fires to prove only one round was scheduled.
  input.innerText = "hello";
  fire("input", new Event("input"));
  runLastTimer();
  await flushMicrotasks();
  assertEqual(timers.size, 0, "a single debounce left follow-up timers (multi-round scheduling)");

  // A trigger token present triggers the confirm modal path exactly once per debounce.
  resetState();
  const controller2 = await loadController();
  controller2.setupTrigger();
  const ui = await import("../src/modules/ui");
  const originalConfirm = ui.showAutoInitConfirm;
  input.innerText = "please @webcode help";
  fire("input", new Event("input"));
  runLastTimer();
  await flushMicrotasks();
  // Confirm is only invoked when an init prompt is loaded; here it is null so the
  // round returns early. We assert no further timers were queued by the round.
  assertEqual(timers.size, 0, "the async prompt round scheduled extra timers");
  assertEqual(typeof originalConfirm, "function", "ui module did not export showAutoInitConfirm");
}

async function testDedup(): Promise<void> {
  resetState();
  const controller = await loadController();
  controller.setupTrigger();

  // Repeated debounces over the same non-trigger text should not throw and should
  // keep scheduling a single timer each time (dedup state resets on blank input).
  for (let i = 0; i < 3; i++) {
    input.innerText = "same text";
    fire("input", new Event("input"));
    assertEqual(timers.size, 1, "dedup path accumulated timers");
    runLastTimer();
    await flushMicrotasks();
    assertEqual(timers.size, 0, "dedup path left a dangling timer");
  }
}

async function testSendInterception(): Promise<void> {
  resetState();
  const controller = await loadController();
  controller.setupTrigger();

  // Enter keydown with a trigger and a loaded prompt should intercept the send.
  const { i18n } = await import("../src/modules/i18n");
  i18n.resources.init = "INIT PROMPT";
  input.innerText = "@webcode run";
  const keydown = createKeyboardEvent({ key: "Enter" });
  fire("keydown", keydown);
  assertEqual(keydown.prevented, true, "Enter send was not intercepted for the init trigger");
  assertEqual(keydown.stopped, true, "Enter send interception did not stop propagation");
  await flushMicrotasks();
  i18n.resources.init = null;

  // Shift+Enter should not be treated as a send intent.
  resetState();
  const controller2 = await loadController();
  controller2.setupTrigger();
  i18n.resources.init = "INIT PROMPT";
  input.innerText = "@webcode run";
  const shiftEnter = createKeyboardEvent({ key: "Enter", shiftKey: true });
  fire("keydown", shiftEnter);
  assertEqual(shiftEnter.prevented, false, "Shift+Enter was incorrectly intercepted");
  i18n.resources.init = null;
}

async function testCompositionEndRetriggers(): Promise<void> {
  resetState();
  const controller = await loadController();
  controller.setupTrigger();

  input.innerText = "拼";
  fire("input", new Event("input"));
  assertEqual(timers.size, 1, "input event did not schedule a debounce timer");

  input.innerText = "拼音";
  fire("compositionend", new Event("compositionend"));
  assertEqual(timers.size, 1, "compositionend did not collapse into the existing debounce timer");
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, received ${String(actual)}`);
  }
}

void main();
