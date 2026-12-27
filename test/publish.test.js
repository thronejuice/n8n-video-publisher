const test = require("node:test");
const assert = require("node:assert/strict");
const p = require("../src/lib/publish.js");

const NOW = Date.UTC(2026, 11, 25, 12, 0); // 2026-12-25 19:00 เวลาไทย

function readyRow(overrides) {
  return {
    id: "VID-1",
    drive_file_id: "file1",
    file_name: "a.mp4",
    publish_at: "2026-12-25 18:00",
    yt: true,
    ig: "TRUE",
    tt: true,
    fb: true,
    status: "ready",
    yt_title: "t",
    yt_description: "d",
    ig_caption: "i",
    tt_caption: "k",
    fb_caption: "f",
    yt_url: "",
    ig_url: "",
    tt_url: "",
    fb_url: "",
    attempts: 0,
    ...overrides,
  };
}

test("findDueRow เลือกแถว ready ที่ถึงเวลาเร็วที่สุด", () => {
  const rows = [
    readyRow({ id: "late", publish_at: "2026-12-25 18:30" }),
    readyRow({ id: "early", publish_at: "2026-12-25 17:00" }),
    readyRow({ id: "future", publish_at: "2026-12-26 09:00" }),
    readyRow({ id: "review", status: "review" }),
    readyRow({ id: "noTime", publish_at: "" }),
  ];
  const { row, invalid } = p.findDueRow(rows, NOW);
  assert.equal(row.id, "early");
  assert.equal(invalid.length, 0);
});

test("findDueRow แยกแถวที่ publish_at อ่านไม่ออก", () => {
  const { row, invalid } = p.findDueRow([readyRow({ publish_at: "เย็นนี้" })], NOW);
  assert.equal(row, null);
  assert.equal(invalid.length, 1);
});

test("findStuckRows หาแถว posting ที่ค้างเกินกำหนด", () => {
  const rows = [
    readyRow({ id: "old", status: "posting", updated_at: "2026-12-25 17:30" }),
    readyRow({ id: "fresh", status: "posting", updated_at: "2026-12-25 18:45" }),
  ];
  assert.deepEqual(
    p.findStuckRows(rows, NOW, 60).map((r) => r.id),
    ["old"],
  );
});

test("platformsToPost ข้ามแพลตฟอร์มที่ไม่ได้ติ๊กหรือมีลิงก์แล้ว", () => {
  const row = readyRow({ ig: false, yt_url: "https://youtu.be/x" });
  assert.deepEqual(p.platformsToPost(row), ["tt", "fb"]);
});

test("validateForPublish ตรวจไฟล์ แพลตฟอร์ม และแคปชันที่ต้องใช้", () => {
  assert.equal(p.validateForPublish(readyRow(), ["yt", "ig", "tt", "fb"]), "");
  assert.match(p.validateForPublish(readyRow({ drive_file_id: "" }), ["yt"]), /drive_file_id/);
  assert.match(p.validateForPublish(readyRow({ yt: false, ig: false, tt: false, fb: false }), []), /ไม่ได้ติ๊ก/);
  assert.match(p.validateForPublish(readyRow({ tt_caption: "" }), ["tt"]), /tt_caption/);
  assert.match(p.validateForPublish(readyRow({ fb_caption: "" }), ["fb"]), /fb_caption/);
});

test("lockRowUpdate เพิ่ม attempts และตั้ง posting", () => {
  const lock = p.lockRowUpdate(readyRow({ attempts: "1" }), NOW);
  assert.equal(lock.status, "posting");
  assert.equal(lock.attempts, 2);
});

test("problemRowUpdates ตั้ง failed พร้อมเหตุผล", () => {
  const updates = p.problemRowUpdates([readyRow({ id: "a" })], [readyRow({ id: "b" })], NOW);
  assert.deepEqual(
    updates.map((u) => [u.id, u.status]),
    [
      ["a", "failed"],
      ["b", "failed"],
    ],
  );
});

test("buildUploadJob ใช้ชื่อฟิลด์ของ Upload-Post และค่าจาก settings", () => {
  const settings = { yt_privacy: "unlisted", tt_disable_duet: "TRUE" };
  const yt = p.buildUploadJob("yt", readyRow({ attempts: 2 }), settings);
  assert.equal(yt.platform, "youtube");
  assert.equal(yt.idempotency_key, "VID-1-yt-2");
  assert.deepEqual(yt.fields, {
    title: "t",
    description: "d",
    privacyStatus: "unlisted",
    selfDeclaredMadeForKids: "false",
    categoryId: "22",
  });
  const ig = p.buildUploadJob("ig", readyRow(), settings);
  assert.deepEqual(ig.fields, { title: "i", media_type: "REELS", share_to_feed: "true" });
  const tt = p.buildUploadJob("tt", readyRow(), settings);
  assert.equal(tt.fields.privacy_level, "PUBLIC_TO_EVERYONE");
  assert.equal(tt.fields.disable_duet, "true");
});

test("findPlatformResult หาผลได้ทั้งแบบ object และ array", () => {
  const keyed = { results: { tiktok: { success: true, url: "https://tiktok.com/1" } } };
  assert.equal(p.findPlatformResult(keyed, "tiktok").url, "https://tiktok.com/1");
  const listed = { data: { platforms: [{ name: "youtube", url: "https://youtu.be/2" }] } };
  assert.equal(p.findPlatformResult(listed, "youtube").url, "https://youtu.be/2");
  assert.equal(p.findPlatformResult({}, "youtube"), null);
});

test("interpretUploadResponse: ได้ request_id ให้รอผล, ได้ error ให้ล้มเหลว", () => {
  const waiting = p.interpretUploadResponse({ success: true, request_id: "r1" }, "youtube");
  assert.equal(waiting.finished, false);
  assert.equal(waiting.requestId, "r1");
  const failed = p.interpretUploadResponse({ error: { message: "401" } }, "youtube");
  assert.equal(failed.finished, true);
  assert.equal(failed.ok, false);
  const immediate = p.interpretUploadResponse(
    { request_id: "r2", results: { youtube: { success: true, url: "https://youtu.be/3" } } },
    "youtube",
  );
  assert.deepEqual([immediate.finished, immediate.ok, immediate.url], [true, true, "https://youtu.be/3"]);
});

test("evaluateStatus: completed, failed, ยังไม่จบ และหมดเวลา", () => {
  const done = p.evaluateStatus(
    { status: "completed", results: { instagram: { success: true, url: "https://ig/p/1" } } },
    "instagram",
    "r1",
    0,
    20,
  );
  assert.equal(done.url, "https://ig/p/1");

  const noUrl = p.evaluateStatus({ status: "completed" }, "instagram", "r1", 0, 20);
  assert.equal(noUrl.ok, true);
  assert.equal(noUrl.url, `${p.PLACEHOLDER_URL_PREFIX}r1`);

  const failed = p.evaluateStatus(
    { status: "failed", results: { instagram: { success: false, error: "ไฟล์ยาวเกิน" } } },
    "instagram",
    "r1",
    0,
    20,
  );
  assert.deepEqual([failed.finished, failed.ok, failed.error], [true, false, "ไฟล์ยาวเกิน"]);

  const pending = p.evaluateStatus({ status: "pending" }, "instagram", "r1", 60000, 20);
  assert.equal(pending.finished, false);

  const timeout = p.evaluateStatus({ status: "processing" }, "instagram", "r1", 21 * 60000, 20);
  assert.equal(timeout.finished, true);
  assert.equal(timeout.ok, true, "หมดเวลาให้ถือว่าอาจโพสต์แล้ว เพื่อกันโพสต์ซ้ำ");
  assert.match(timeout.error, /หมดเวลา/);
});

test("computeFinalState: ครบทุกแพลตฟอร์ม = done", () => {
  const row = readyRow({ attempts: 1 });
  const state = p.computeFinalState(
    row,
    [
      { key: "yt", ok: true, url: "y", error: "" },
      { key: "ig", ok: true, url: "i", error: "" },
      { key: "tt", ok: true, url: "t", error: "" },
      { key: "fb", ok: true, url: "f", error: "" },
    ],
    3,
    NOW,
  );
  assert.equal(state.update.status, "done");
  assert.equal(state.update.tt_url, "t");
});

test("computeFinalState: ขาดบางแพลตฟอร์มและยังลองได้ = ready", () => {
  const state = p.computeFinalState(
    readyRow({ attempts: 1 }),
    [
      { key: "yt", ok: true, url: "y", error: "" },
      { key: "ig", ok: false, url: "", error: "token หมดอายุ" },
      { key: "tt", ok: true, url: "t", error: "" },
      { key: "fb", ok: true, url: "f", error: "" },
    ],
    3,
    NOW,
  );
  assert.equal(state.update.status, "ready");
  assert.deepEqual(state.remaining, ["ig"]);
  assert.match(state.update.error, /Instagram: token หมดอายุ/);
});

test("computeFinalState: ลองครบแล้ว = partial ถ้ามีลิงก์, failed ถ้าไม่มีเลย", () => {
  const partial = p.computeFinalState(
    readyRow({ attempts: 3, yt_url: "y" }),
    [{ key: "ig", ok: false, url: "", error: "x" }],
    3,
    NOW,
  );
  assert.equal(partial.update.status, "partial");
  const failed = p.computeFinalState(
    readyRow({ attempts: 3 }),
    [{ key: "yt", ok: false, url: "", error: "x" }],
    3,
    NOW,
  );
  assert.equal(failed.update.status, "failed");
});

test("buildUploadJob: Facebook ส่งเป็น Reels ตัด title แต่เก็บแคปชันเต็ม และตั้งฉบับร่างได้", () => {
  const caption = "ก".repeat(300);
  const { platform, fields } = p.buildUploadJob("fb", readyRow({ fb_caption: caption }), {});
  assert.equal(platform, "facebook");
  assert.equal(fields.title.length, 255);
  assert.equal(fields.facebook_description, caption);
  assert.equal(fields.facebook_media_type, "REELS");
  assert.equal(fields.video_state, "PUBLISHED");
  assert.equal(p.buildUploadJob("fb", readyRow(), { fb_video_state: "DRAFT" }).fields.video_state, "DRAFT");
});
