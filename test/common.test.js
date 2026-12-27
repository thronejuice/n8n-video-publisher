const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const c = require("../src/lib/common.js");

// 2026-12-25 18:00 เวลาไทย = 11:00 UTC
const XMAS_6PM_BKK = Date.UTC(2026, 11, 25, 11, 0, 0);

test("parseBangkokTime อ่านรูปแบบ YYYY-MM-DD HH:mm เป็นเวลาไทย", () => {
  assert.equal(c.parseBangkokTime("2026-12-25 18:00"), XMAS_6PM_BKK);
  assert.equal(c.parseBangkokTime("2026-12-25T18:00"), XMAS_6PM_BKK);
});

test("parseBangkokTime อ่าน DD/MM/YYYY และปี พ.ศ.", () => {
  assert.equal(c.parseBangkokTime("25/12/2026 18:00"), XMAS_6PM_BKK);
  assert.equal(c.parseBangkokTime("25/12/2569 18:00"), XMAS_6PM_BKK);
});

test("parseBangkokTime อ่าน serial number ของ Google Sheets", () => {
  // 46381 = 2026-12-25, .75 = 18:00
  assert.equal(c.parseBangkokTime(46381.75), XMAS_6PM_BKK);
});

test("parseBangkokTime ใช้ timezone ที่ระบุมาถ้ามี", () => {
  assert.equal(c.parseBangkokTime("2026-12-25T11:00:00Z"), XMAS_6PM_BKK);
});

test("parseBangkokTime คืน NaN เมื่ออ่านไม่ออกหรือว่าง", () => {
  assert.ok(Number.isNaN(c.parseBangkokTime("พรุ่งนี้เย็น")));
  assert.ok(Number.isNaN(c.parseBangkokTime("")));
});

test("formatBangkok และชื่อโฟลเดอร์รายเดือนใช้เวลาไทย", () => {
  assert.equal(c.formatBangkok(XMAS_6PM_BKK), "2026-12-25 18:00");
  // 31 ธ.ค. 20:00 UTC = 1 ม.ค. ตามเวลาไทย
  assert.equal(c.bangkokMonthFolderName(Date.UTC(2026, 11, 31, 20, 0)), "2027-01");
});

test("toBool รองรับค่าจากช่องติ๊ก", () => {
  assert.equal(c.toBool(true), true);
  assert.equal(c.toBool("TRUE"), true);
  assert.equal(c.toBool("FALSE"), false);
  assert.equal(c.toBool(""), false);
});

test("truncateChars ไม่ตัดอีโมจิขาดครึ่ง", () => {
  assert.equal(c.truncateChars("ab😀cd", 3), "ab😀");
});

test("parseSettings แปลงแถว key/value และ settingBool มีค่าเริ่มต้น", () => {
  const settings = c.parseSettings([
    { key: "yt_privacy", value: "unlisted" },
    { key: "", value: "ignored" },
  ]);
  assert.deepEqual(settings, { yt_privacy: "unlisted" });
  assert.equal(c.settingBool(settings, "ig_share_to_feed", true), true);
  assert.equal(c.settingNumber({ max_attempts: "5" }, "max_attempts", 3), 5);
  assert.equal(c.settingNumber({ max_attempts: "abc" }, "max_attempts", 3), 3);
});

test("หัวคอลัมน์ใน queue-header.csv ตรงกับ QUEUE_COLUMNS", () => {
  const header = readFileSync(join(__dirname, "../sheets/queue-header.csv"), "utf8").trim();
  assert.deepEqual(header.split(","), c.QUEUE_COLUMNS);
});
