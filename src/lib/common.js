// ค่าคงที่และฟังก์ชันพื้นฐานที่ทุก workflow ใช้ร่วมกัน
// ไฟล์นี้ถูกฝังลงใน Code node ตอน build (scripts/build-workflows.mjs) จึงห้าม require อะไรเพิ่ม

const STATUS = {
  NEW: "new",
  REVIEW: "review",
  READY: "ready",
  POSTING: "posting",
  DONE: "done",
  PARTIAL: "partial",
  FAILED: "failed",
};

// key ในชีต → ชื่อแพลตฟอร์มที่ Upload-Post ใช้ใน platform[]
const PLATFORMS = {
  yt: { name: "youtube", label: "YouTube" },
  ig: { name: "instagram", label: "Instagram" },
  tt: { name: "tiktok", label: "TikTok" },
  fb: { name: "facebook", label: "Facebook" },
};
const PLATFORM_KEYS = Object.keys(PLATFORMS);

// ลำดับคอลัมน์ของชีต queue (ต้องตรงกับ sheets/queue-header.csv)
const QUEUE_COLUMNS = [
  "id",
  "drive_file_id",
  "file_name",
  "brief",
  "publish_at",
  "yt",
  "ig",
  "tt",
  "fb",
  "status",
  "yt_title",
  "yt_description",
  "ig_caption",
  "tt_caption",
  "fb_caption",
  "yt_url",
  "ig_url",
  "tt_url",
  "fb_url",
  "attempts",
  "error",
  "updated_at",
];

// ประเทศไทยไม่มี daylight saving จึงใช้ offset คงที่ได้
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Google Sheets นับวันที่เป็นจำนวนวันนับจาก 1899-12-30 (ตามเวลาของชีต)
const SHEETS_EPOCH_OFFSET_DAYS = 25569;
const BUDDHIST_YEAR_OFFSET = 543;

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

function text(value) {
  return isBlank(value) ? "" : String(value).trim();
}

// ช่องติ๊กของ Google Sheets อาจมาเป็น boolean หรือข้อความ "TRUE"
function toBool(value) {
  if (value === true) return true;
  if (value === false || isBlank(value)) return false;
  const normalized = String(value).trim().toLowerCase();
  return ["true", "1", "yes", "y", "x", "✓", "ใช่"].includes(normalized);
}

function toInt(value) {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function countChars(value) {
  return Array.from(text(value)).length;
}

// ตัดตามจำนวนตัวอักษรจริง ไม่ใช่ UTF-16 code unit เพื่อไม่ให้อีโมจิขาดครึ่ง
function truncateChars(value, maxChars) {
  const chars = Array.from(text(value));
  if (chars.length <= maxChars) return chars.join("");
  return chars.slice(0, maxChars).join("").trim();
}

function bangkokWallClockToMs(year, month, day, hour, minute, second) {
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  return utcMs - BANGKOK_OFFSET_MS;
}

function normalizeYear(year) {
  return year > 2400 ? year - BUDDHIST_YEAR_OFFSET : year;
}

// รับเวลาจากชีตได้ 4 แบบ: serial number, "YYYY-MM-DD HH:mm", "DD/MM/YYYY HH:mm", ISO ที่มี timezone
// คืนค่า NaN ถ้าอ่านไม่ออก
function parseBangkokTime(value) {
  if (isBlank(value)) return NaN;
  if (typeof value === "number") {
    const localMs = (value - SHEETS_EPOCH_OFFSET_DAYS) * DAY_MS;
    return Math.round(localMs - BANGKOK_OFFSET_MS);
  }
  const raw = String(value).trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(raw)) return Date.parse(raw);

  const isoLike = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (isoLike) {
    const [, y, mo, d, h, mi, s] = isoLike;
    return bangkokWallClockToMs(normalizeYear(+y), +mo, +d, +h, +mi, +(s || 0));
  }
  const thaiLike = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (thaiLike) {
    const [, d, mo, y, h, mi, s] = thaiLike;
    return bangkokWallClockToMs(normalizeYear(+y), +mo, +d, +h, +mi, +(s || 0));
  }
  return NaN;
}

function pad2(number) {
  return String(number).padStart(2, "0");
}

// แสดงเวลาเป็นเวลาไทยแบบ "YYYY-MM-DD HH:mm" ให้คนอ่านในชีตได้ตรงกับที่กรอก
function formatBangkok(ms) {
  const local = new Date(ms + BANGKOK_OFFSET_MS);
  const date = `${local.getUTCFullYear()}-${pad2(local.getUTCMonth() + 1)}-${pad2(local.getUTCDate())}`;
  return `${date} ${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())}`;
}

function bangkokMonthFolderName(ms) {
  const local = new Date(ms + BANGKOK_OFFSET_MS);
  return `${local.getUTCFullYear()}-${pad2(local.getUTCMonth() + 1)}`;
}

// ชีต settings มีคอลัมน์ key | value | note
function parseSettings(rows) {
  const settings = {};
  for (const row of rows || []) {
    const key = text(row.key);
    if (key) settings[key] = text(row.value);
  }
  return settings;
}

function settingNumber(settings, key, fallback) {
  const parsed = Number(settings[key]);
  return isBlank(settings[key]) || !Number.isFinite(parsed) ? fallback : parsed;
}

function settingBool(settings, key, fallback) {
  return isBlank(settings[key]) ? fallback : toBool(settings[key]);
}

if (typeof module !== "undefined") {
  module.exports = {
    STATUS,
    PLATFORMS,
    PLATFORM_KEYS,
    QUEUE_COLUMNS,
    MINUTE_MS,
    isBlank,
    text,
    toBool,
    toInt,
    countChars,
    truncateChars,
    parseBangkokTime,
    formatBangkok,
    bangkokMonthFolderName,
    parseSettings,
    settingNumber,
    settingBool,
  };
}
