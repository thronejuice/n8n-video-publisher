// ข้อความแจ้งเตือนทาง Telegram (ข้อความล้วน ไม่ใช้ Markdown เพื่อไม่ให้อักขระพิเศษในแคปชันทำให้ส่งพัง)
if (typeof module !== "undefined" && typeof STATUS === "undefined") {
  Object.assign(globalThis, require("./common.js"));
}

// Telegram node ส่งแบบ HTML จึงต้อง escape อักขระพิเศษจากแคปชันและชื่อไฟล์
function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function intakeMessage(rows) {
  const lines = rows.map((row) => `• ${row.id}  ${row.file_name}`);
  return [
    `📥 พบคลิปใหม่ ${rows.length} คลิป`,
    ...lines,
    "",
    "กรอก brief และ publish_at ในชีต queue แล้ว AI จะเขียนแคปชันให้",
  ].join("\n");
}

function captionMessage(updates) {
  const ready = updates.filter((update) => update.status === STATUS.REVIEW);
  const failed = updates.filter((update) => update.status === STATUS.FAILED);
  const lines = [];
  if (ready.length) {
    lines.push(`✍️ แคปชันพร้อมตรวจ ${ready.length} คลิป: ${ready.map((u) => u.id).join(", ")}`);
    lines.push("ตรวจและแก้ในชีต แล้วเปลี่ยน status เป็น ready");
  }
  for (const update of failed) lines.push(`⚠️ ${update.id} เขียนแคปชันไม่สำเร็จ: ${update.error}`);
  return lines.join("\n");
}

const OUTCOME_HEADERS = {
  [STATUS.DONE]: "✅ โพสต์ครบแล้ว",
  [STATUS.READY]: "🔁 โพสต์ยังไม่ครบ ระบบจะลองใหม่รอบถัดไป",
  [STATUS.PARTIAL]: "⚠️ โพสต์ได้บางแพลตฟอร์ม (ลองครบจำนวนครั้งแล้ว)",
  [STATUS.FAILED]: "❌ โพสต์ไม่สำเร็จ (ลองครบจำนวนครั้งแล้ว)",
};

function publishMessage(row, finalState) {
  const { update, attempts, maxAttempts } = finalState;
  const lines = [`${OUTCOME_HEADERS[update.status]}`, `${row.id}  ${text(row.file_name)}`];
  for (const key of PLATFORM_KEYS) {
    const url = update[`${key}_url`] || row[`${key}_url`];
    if (!isBlank(url)) lines.push(`${PLATFORMS[key].label}: ${url}`);
  }
  if (update.error) lines.push(`ปัญหา: ${update.error}`);
  if (update.status !== STATUS.DONE) lines.push(`ครั้งที่ ${attempts}/${maxAttempts}`);
  return lines.join("\n");
}

function problemRowsMessage(updates) {
  return updates.map((update) => `⚠️ ${update.id} ถูกตั้งเป็น failed: ${update.error}`).join("\n");
}

function invalidRowMessage(row, reason) {
  return `⚠️ ${row.id} โพสต์ไม่ได้: ${reason} (ตั้งเป็น failed แล้ว แก้ในชีตแล้วตั้ง ready ใหม่)`;
}

const MAX_ERROR_CHARS = 1000;

// n8n ส่งรายละเอียดมาใน execution เมื่อ node พัง แต่ส่งมาใน trigger เมื่อตัว trigger เองพัง
function errorMessage({ execution, trigger, workflow }) {
  const error = (execution && execution.error) || (trigger && trigger.error) || {};
  const lines = [
    "🚨 workflow ทำงานผิดพลาด",
    `workflow: ${(workflow && workflow.name) || "-"}`,
    `node: ${(execution && execution.lastNodeExecuted) || (error.node && error.node.name) || "-"}`,
    // ตัดความยาว เพราะ Telegram ไม่รับข้อความเกิน 4096 ตัวอักษร
    `ข้อความ: ${truncateChars(error.message || "-", MAX_ERROR_CHARS)}`,
  ];
  if (execution && execution.url) lines.push(`ดูรายละเอียด: ${execution.url}`);
  return lines.join("\n");
}

if (typeof module !== "undefined") {
  module.exports = {
    escapeHtml,
    intakeMessage,
    captionMessage,
    publishMessage,
    problemRowsMessage,
    invalidRowMessage,
    errorMessage,
  };
}
