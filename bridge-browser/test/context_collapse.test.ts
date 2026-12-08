import { parseToolResultItems } from "../src/modules/context_collapse";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function runTest(name: string, fn: () => void): void {
  fn();
  console.log(`PASS ${name}`);
}

runTest("parses single edit_file result containing nested diff fences and braces", () => {
  const payload = JSON.stringify({
    mcp_action: "result",
    name: "edit_file",
    status: "success",
    output: "```diff\n--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-const x = { a: 1 };\n+const x = { a: 2 };\n```",
  }, null, 2);
  const text = `\`\`\`json\n${payload}\n\`\`\``;

  const items = parseToolResultItems(text);
  assertEqual(items.length, 1, "single edit_file result should not split on nested diff fence");
  assertEqual(items[0].name, "edit_file", "tool name mismatch");
  assertEqual(items[0].isError, false, "status should not be error");
  assertCondition(items[0].preview.includes("const x = { a: 2 }"), "preview should include diff content");
});

runTest("parses multiple tool results with mixed success and error statuses", () => {
  const first = JSON.stringify({
    mcp_action: "result",
    name: "execute_command",
    status: "error",
    error: "Command exited with code 1",
  });
  const second = JSON.stringify({
    mcp_action: "result",
    name: "read_file",
    status: "success",
    output: "{\"ok\": true}",
  });
  const text = `\`\`\`json\n${first}\n\`\`\`\n\n\`\`\`json\n${second}\n\`\`\``;

  const items = parseToolResultItems(text);
  assertEqual(items.length, 2, "expected two parsed tool results");
  assertEqual(items[0].name, "execute_command", "first tool name mismatch");
  assertEqual(items[0].isError, true, "first result should be error");
  assertEqual(items[1].name, "read_file", "second tool name mismatch");
  assertEqual(items[1].isError, false, "second result should be success");
});

runTest("ignores braces and quotes embedded inside string values", () => {
  const payload = JSON.stringify({
    mcp_action: "result",
    name: "execute_command",
    status: "success",
    output: "unbalanced } brace and \"quoted {\" text",
  });

  const items = parseToolResultItems(payload);
  assertEqual(items.length, 1, "escaped quotes and braces inside strings should be ignored");
  assertEqual(items[0].name, "execute_command", "tool name mismatch");
  assertEqual(items[0].isError, false, "status should not be error");
});
