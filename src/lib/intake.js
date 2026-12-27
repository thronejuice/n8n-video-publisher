// Intake: เปลี่ยนไฟล์วิดีโอใหม่ในโฟลเดอร์ inbox ให้เป็นแถวในชีต queue
// ตอนรันเทสต์ใน Node ต้องโหลด common.js เอง ส่วนใน n8n ไฟล์ถูกต่อกันใน Code node เดียวอยู่แล้ว
if (typeof module !== "undefined" && typeof STATUS === "undefined") {
  Object.assign(globalThis, require("./common.js"));
}

const VIDEO_MIME_PREFIX = "video/";
const ROW_ID_SUFFIX_LENGTH = 6;

function isVideoFile(file) {
  return text(file.mimeType).startsWith(VIDEO_MIME_PREFIX);
}

// id อ่านง่ายสำหรับคน เช่น VID-20261221-a1B2c3 (ท้ายมาจาก Drive file id กันชนกันในวันเดียวกัน)
function makeRowId(driveFileId, nowMs) {
  const datePart = formatBangkok(nowMs).slice(0, 10).replace(/-/g, "");
  return `VID-${datePart}-${text(driveFileId).slice(-ROW_ID_SUFFIX_LENGTH)}`;
}

function emptyQueueRow() {
  const row = {};
  for (const column of QUEUE_COLUMNS) row[column] = "";
  return row;
}

function newQueueRow(file, nowMs) {
  const row = emptyQueueRow();
  row.id = makeRowId(file.id, nowMs);
  row.drive_file_id = file.id;
  row.file_name = text(file.name);
  for (const key of PLATFORM_KEYS) row[key] = true;
  row.status = STATUS.NEW;
  row.attempts = 0;
  row.updated_at = formatBangkok(nowMs);
  return row;
}

// คืนเฉพาะไฟล์วิดีโอที่ยังไม่มีแถวในชีต เพื่อให้รันซ้ำกี่รอบก็ไม่สร้างแถวซ้ำ
function buildNewRows(files, existingRows, nowMs) {
  const knownFileIds = new Set((existingRows || []).map((row) => text(row.drive_file_id)));
  return (files || [])
    .filter((file) => file && file.id && isVideoFile(file))
    .filter((file) => !knownFileIds.has(file.id))
    .map((file) => newQueueRow(file, nowMs));
}

if (typeof module !== "undefined") {
  module.exports = { buildNewRows, makeRowId };
}
