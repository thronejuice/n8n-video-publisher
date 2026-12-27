// Publisher: เลือกคลิปที่ถึงเวลา เตรียมข้อมูลส่ง Upload-Post อ่านผล และสรุปสถานะสุดท้ายของแถว
if (typeof module !== "undefined" && typeof STATUS === "undefined") {
  Object.assign(globalThis, require("./common.js"));
}

const DEFAULT_MAX_ATTEMPTS = 3;
// ต้องนานกว่าเวลาส่งไฟล์และรอผลของทั้ง 4 แพลตฟอร์มรวมกัน (4 × (10 + poll_timeout_minutes)) ไม่งั้นจะจับแถวที่ยังทำงานอยู่
const DEFAULT_STUCK_MINUTES = 150;
const DEFAULT_POLL_TIMEOUT_MINUTES = 20;
// url ที่ขึ้นต้นด้วยค่านี้ = โพสต์แล้วแต่ Upload-Post ไม่ส่งลิงก์กลับมา (ใส่ไว้กันการโพสต์ซ้ำ)
const PLACEHOLDER_URL_PREFIX = "upload-post:";

// สถานะสุดท้ายของงานอัปโหลด อ้างอิงจาก n8n-nodes-upload-post (TERMINAL_UPLOAD_STATUSES)
const UPLOAD_SUCCESS_STATUSES = ["completed"];
const UPLOAD_FAILURE_STATUSES = ["failed", "error", "retryable", "not_found", "rejected", "withdrawn", "expired"];
const UPLOAD_OTHER_FINAL_STATUSES = ["scheduled", "pending_approval", "draft"];

// ---------- เลือกแถว ----------

function isDue(row, nowMs) {
  const publishAt = parseBangkokTime(row.publish_at);
  return Number.isFinite(publishAt) && publishAt <= nowMs;
}

// คืนแถว ready ที่ถึงเวลาเร็วที่สุด 1 แถว และรายการแถว ready ที่กรอก publish_at ผิดรูปแบบ
function findDueRow(rows, nowMs) {
  const readyRows = (rows || []).filter((row) => text(row.status) === STATUS.READY);
  const invalid = readyRows.filter(
    (row) => !isBlank(row.publish_at) && !Number.isFinite(parseBangkokTime(row.publish_at)),
  );
  const due = readyRows
    .filter((row) => isDue(row, nowMs))
    .sort((a, b) => parseBangkokTime(a.publish_at) - parseBangkokTime(b.publish_at));
  return { row: due[0] || null, invalid };
}

// แถวที่ค้างสถานะ posting นานผิดปกติ (เช่น เครื่องดับกลางคัน) ต้องให้คนตรวจ ไม่โพสต์ซ้ำอัตโนมัติ
function findStuckRows(rows, nowMs, stuckMinutes) {
  const limitMs = (stuckMinutes || DEFAULT_STUCK_MINUTES) * MINUTE_MS;
  return (rows || []).filter((row) => {
    if (text(row.status) !== STATUS.POSTING) return false;
    const updatedAt = parseBangkokTime(row.updated_at);
    return Number.isFinite(updatedAt) && nowMs - updatedAt > limitMs;
  });
}

// แพลตฟอร์มที่ติ๊กไว้และยังไม่มีลิงก์ (ข้ามแพลตฟอร์มที่โพสต์สำเร็จแล้วเสมอ)
function platformsToPost(row) {
  return PLATFORM_KEYS.filter((key) => toBool(row[key]) && isBlank(row[`${key}_url`]));
}

const REQUIRED_TEXT_BY_PLATFORM = {
  yt: ["yt_title", "yt_description"],
  ig: ["ig_caption"],
  tt: ["tt_caption"],
  fb: ["fb_caption"],
};

function validateForPublish(row, platformKeys) {
  if (isBlank(row.drive_file_id)) return "ไม่มี drive_file_id";
  if (!PLATFORM_KEYS.some((key) => toBool(row[key]))) return "ไม่ได้ติ๊กแพลตฟอร์มใดเลย";
  for (const key of platformKeys) {
    const missing = REQUIRED_TEXT_BY_PLATFORM[key].filter((column) => isBlank(row[column]));
    if (missing.length) return `ช่อง ${missing.join(", ")} ว่าง`;
  }
  return "";
}

// ตั้งแถวที่มีปัญหาเป็น failed ครั้งเดียว เพื่อไม่ให้แจ้งเตือนซ้ำทุก 15 นาที
function problemRowUpdates(invalidRows, stuckRows, nowMs) {
  const updatedAt = formatBangkok(nowMs);
  const invalid = invalidRows.map((row) => ({
    id: row.id,
    status: STATUS.FAILED,
    error: "publish_at อ่านไม่ออก ใช้รูปแบบ YYYY-MM-DD HH:mm แล้วตั้ง status เป็น ready ใหม่",
    updated_at: updatedAt,
  }));
  const stuck = stuckRows.map((row) => ({
    id: row.id,
    status: STATUS.FAILED,
    error: "ค้างสถานะ posting ตรวจใน Upload-Post ก่อน แล้วค่อยตั้ง ready ใหม่ (แพลตฟอร์มที่มีลิงก์แล้วจะไม่ถูกโพสต์ซ้ำ)",
    updated_at: updatedAt,
  }));
  return invalid.concat(stuck);
}

function lockRowUpdate(row, nowMs) {
  return {
    id: row.id,
    status: STATUS.POSTING,
    attempts: toInt(row.attempts) + 1,
    updated_at: formatBangkok(nowMs),
  };
}

// ---------- ข้อมูลที่ส่งให้ Upload-Post ----------
// ชื่อฟิลด์อ้างอิงจาก SDK ทางการ (npm: upload-post) ฟังก์ชัน upload() และ _addXxxParams()

function youtubeFields(row, settings) {
  return {
    title: text(row.yt_title),
    description: text(row.yt_description),
    privacyStatus: settings.yt_privacy || "public",
    selfDeclaredMadeForKids: String(settingBool(settings, "yt_made_for_kids", false)),
    categoryId: settings.yt_category_id || "22",
  };
}

function instagramFields(row, settings) {
  return {
    title: text(row.ig_caption),
    media_type: "REELS",
    share_to_feed: String(settingBool(settings, "ig_share_to_feed", true)),
  };
}

function tiktokFields(row, settings) {
  return {
    title: text(row.tt_caption),
    privacy_level: settings.tt_privacy || "PUBLIC_TO_EVERYONE",
    disable_comment: String(settingBool(settings, "tt_disable_comment", false)),
    disable_duet: String(settingBool(settings, "tt_disable_duet", false)),
    disable_stitch: String(settingBool(settings, "tt_disable_stitch", false)),
  };
}

// ชื่อ Reel บน Facebook ยาวได้ไม่เกิน 255 ตัวอักษร ส่วนแคปชันเต็มอยู่ใน facebook_description
const FACEBOOK_TITLE_MAX = 255;

function facebookFields(row, settings) {
  return {
    title: truncateChars(row.fb_caption, FACEBOOK_TITLE_MAX),
    facebook_description: text(row.fb_caption),
    facebook_media_type: "REELS",
    video_state: settings.fb_video_state || "PUBLISHED",
  };
}

const FIELD_BUILDERS = { yt: youtubeFields, ig: instagramFields, tt: tiktokFields, fb: facebookFields };

// 1 item ต่อ 1 แพลตฟอร์ม เพื่อให้แต่ละแพลตฟอร์มสำเร็จหรือล้มเหลวแยกกันได้
function buildUploadJob(key, row, settings) {
  return {
    key,
    platform: PLATFORMS[key].name,
    label: PLATFORMS[key].label,
    // attempts ทำให้ key เปลี่ยนเมื่อเราตั้งใจลองใหม่ แต่ซ้ำกันถ้า n8n ส่ง request เดิมซ้ำ
    idempotency_key: `${row.id}-${key}-${toInt(row.attempts)}`,
    fields: FIELD_BUILDERS[key](row, settings),
  };
}

// ---------- อ่านผลจาก Upload-Post ----------

function pickFirst(...values) {
  return values.find((value) => !isBlank(value)) || "";
}

// รูปแบบผลรายแพลตฟอร์มในคำตอบของ Upload-Post ยังไม่มีเอกสารยืนยัน จึงหาหลายตำแหน่งที่เป็นไปได้
function findPlatformResult(response, platformName) {
  if (!response || typeof response !== "object") return null;
  const data = response.data && typeof response.data === "object" ? response.data : {};
  const keyed = [response.results, data.results, response.result, data.result];
  for (const container of keyed) {
    if (container && !Array.isArray(container) && container[platformName]) return container[platformName];
  }
  const lists = [data.platforms, response.platforms, response.results, data.results];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    const match = list.find((item) => item && (item.name === platformName || item.platform === platformName));
    if (match) return match;
  }
  return null;
}

function resultUrl(result) {
  if (!result) return "";
  return pickFirst(result.url, result.post_url, result.platform_post_url, result.permalink);
}

function resultError(result) {
  if (!result) return "";
  return pickFirst(result.error, result.error_message, result.success === false ? result.message : "");
}

function uploadStatus(response) {
  const data = response && response.data && typeof response.data === "object" ? response.data : {};
  return text(pickFirst(response && response.status, data.status)).toLowerCase();
}

function placeholderUrl(requestId) {
  return `${PLACEHOLDER_URL_PREFIX}${text(requestId) || "unknown"}`;
}

function success(url, requestId) {
  return { finished: true, ok: true, url: url || placeholderUrl(requestId), error: "" };
}

function failure(message) {
  return { finished: true, ok: false, url: "", error: message };
}

// ตีความคำตอบแรกตอนส่งไฟล์: ได้ request_id ไปรอผล หรือรู้ผลทันที
function interpretUploadResponse(response, platformName) {
  if (!response || response.error) {
    const message = response && response.error && (response.error.message || response.error);
    return { ...failure(`ส่งไฟล์ไม่สำเร็จ: ${text(message) || "ไม่ทราบสาเหตุ"}`), requestId: "" };
  }
  const requestId = text(response.request_id);
  const immediate = findPlatformResult(response, platformName);
  if (immediate) return { ...evaluateResult(immediate, requestId), requestId };
  if (requestId) return { finished: false, ok: false, url: "", error: "", requestId };
  if (response.success === false) {
    return { ...failure(`Upload-Post ตอบว่าไม่สำเร็จ: ${text(response.message)}`), requestId: "" };
  }
  return { ...failure("Upload-Post ไม่ส่ง request_id กลับมา"), requestId: "" };
}

function evaluateResult(result, requestId) {
  const error = resultError(result);
  if (result.success === false || error) return failure(error || "แพลตฟอร์มปฏิเสธโพสต์");
  return success(resultUrl(result), requestId);
}

// ตีความผลการเช็กสถานะแต่ละรอบ; finished=false หมายถึงให้รอแล้วถามใหม่
function evaluateStatus(response, platformName, requestId, elapsedMs, timeoutMinutes) {
  const status = uploadStatus(response);
  const result = findPlatformResult(response, platformName);

  if (UPLOAD_SUCCESS_STATUSES.includes(status)) {
    return result ? evaluateResult(result, requestId) : success("", requestId);
  }
  if (UPLOAD_FAILURE_STATUSES.includes(status)) {
    return failure(resultError(result) || `Upload-Post รายงานสถานะ ${status}`);
  }
  if (UPLOAD_OTHER_FINAL_STATUSES.includes(status)) {
    // ไม่ควรเกิดเพราะเราไม่ได้ตั้งเวลาใน Upload-Post; ใส่ลิงก์สำรองไว้กันโพสต์ซ้ำ แล้วแจ้งให้คนตรวจ
    return { ...success("", requestId), error: `สถานะไม่คาดคิด: ${status} ตรวจใน Upload-Post` };
  }
  const timeoutMs = (timeoutMinutes || DEFAULT_POLL_TIMEOUT_MINUTES) * MINUTE_MS;
  if (elapsedMs >= timeoutMs) {
    // ไม่รู้ผลแน่ชัด: ถือว่าอาจโพสต์ไปแล้ว เพื่อไม่ให้ระบบโพสต์ซ้ำเอง
    return { ...success("", requestId), error: "หมดเวลารอผล ตรวจใน Upload-Post ด้วยตัวเอง" };
  }
  return { finished: false, ok: false, url: "", error: "" };
}

// ---------- สรุปผลทั้งแถว ----------

function outcomeFor(remaining, hasAnyUrl, attempts, maxAttempts) {
  if (remaining.length === 0) return STATUS.DONE;
  if (attempts < maxAttempts) return STATUS.READY;
  return hasAnyUrl ? STATUS.PARTIAL : STATUS.FAILED;
}

// results: [{ key, ok, url, error }] ของรอบนี้; คืนข้อมูลที่จะเขียนลงชีตและผลสรุป
function computeFinalState(row, results, maxAttempts, nowMs) {
  const update = { id: row.id, updated_at: formatBangkok(nowMs) };
  const merged = { ...row };
  const errors = [];

  for (const result of results || []) {
    if (result.ok) {
      update[`${result.key}_url`] = result.url;
      merged[`${result.key}_url`] = result.url;
    }
    if (result.error) errors.push(`${PLATFORMS[result.key].label}: ${result.error}`);
  }

  const remaining = platformsToPost(merged);
  const hasAnyUrl = PLATFORM_KEYS.some((key) => !isBlank(merged[`${key}_url`]));
  const attempts = toInt(row.attempts);
  const limit = maxAttempts || DEFAULT_MAX_ATTEMPTS;

  update.status = outcomeFor(remaining, hasAnyUrl, attempts, limit);
  update.error = errors.join(" | ");
  return { update, remaining, attempts, maxAttempts: limit };
}

if (typeof module !== "undefined") {
  module.exports = {
    PLACEHOLDER_URL_PREFIX,
    findDueRow,
    findStuckRows,
    platformsToPost,
    validateForPublish,
    problemRowUpdates,
    lockRowUpdate,
    buildUploadJob,
    findPlatformResult,
    interpretUploadResponse,
    evaluateStatus,
    computeFinalState,
  };
}
