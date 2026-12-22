const test = require("node:test");
const assert = require("node:assert/strict");
const n = require("../src/lib/notify.js");

test("errorMessage: node พัง ใช้ข้อมูลจาก execution", () => {
  const message = n.errorMessage({
    execution: { url: "http://localhost:5678/e/1", lastNodeExecuted: "อ่านชีต queue", error: { message: "token expired" } },
    workflow: { name: "Intake" },
  });
  assert.match(message, /workflow: Intake\nnode: อ่านชีต queue\nข้อความ: token expired\nดูรายละเอียด: http:\/\/localhost:5678\/e\/1$/);
});

test("errorMessage: trigger พังเอง ใช้ข้อมูลจาก trigger", () => {
  const message = n.errorMessage({
    trigger: { error: { message: "activation failed", node: { name: "ทุก 5 นาที" } } },
    workflow: { name: "Intake" },
  });
  assert.match(message, /node: ทุก 5 นาที\nข้อความ: activation failed$/);
});

test("errorMessage: ไม่มีรายละเอียดก็ไม่พัง และข้อความยาวไม่เกินที่ Telegram รับ", () => {
  assert.match(n.errorMessage({}), /ข้อความ: -/);
  assert.ok(n.errorMessage({ execution: { error: { message: "x".repeat(9000) } } }).length < 4096);
});
