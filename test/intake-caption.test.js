const test = require("node:test");
const assert = require("node:assert/strict");
const intake = require("../src/lib/intake.js");
const caption = require("../src/lib/caption.js");

const NOW = Date.UTC(2026, 11, 21, 3, 0); // 2026-12-21 10:00 เวลาไทย

test("buildNewRows สร้างแถวเฉพาะวิดีโอที่ยังไม่มีในชีต", () => {
  const files = [
    { id: "file-aaa111", name: "a.mp4", mimeType: "video/mp4" },
    { id: "file-bbb222", name: "b.mov", mimeType: "video/quicktime" },
    { id: "file-ccc333", name: "note.txt", mimeType: "text/plain" },
  ];
  const existing = [{ drive_file_id: "file-aaa111" }];
  const rows = intake.buildNewRows(files, existing, NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "VID-20261221-bbb222");
  assert.equal(rows[0].status, "new");
  assert.equal(rows[0].yt, true);
  assert.equal(rows[0].fb, true);
  assert.equal(rows[0].updated_at, "2026-12-21 10:00");
  assert.equal(Object.keys(rows[0]).length, 22);
});

test("selectRowsForCaption เลือกเฉพาะ new ที่มีบรีฟ และจำกัดจำนวน", () => {
  const rows = [
    { id: "1", status: "new", brief: "x" },
    { id: "2", status: "new", brief: "" },
    { id: "3", status: "review", brief: "x" },
    { id: "4", status: "new", brief: "y" },
  ];
  assert.deepEqual(
    caption.selectRowsForCaption(rows, 5).map((r) => r.id),
    ["1", "4"],
  );
  assert.equal(caption.selectRowsForCaption(rows, 1).length, 1);
});

test("buildCaptionRequest ใช้ structured outputs และใส่ข้อกำหนดแบรนด์", () => {
  const body = caption.buildCaptionRequest(
    { file_name: "a.mp4", brief: "รีวิวกาแฟ" },
    { brand_voice: "เป็นกันเอง", fixed_hashtags: "#ร้านเรา" },
    "SYSTEM",
  );
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.equal(body.tool_choice, undefined);
  assert.match(body.messages[0].content, /รีวิวกาแฟ/);
  assert.match(body.messages[0].content, /เป็นกันเอง/);
});

const GOOD_RESPONSE = {
  stop_reason: "end_turn",
  content: [
    {
      type: "text",
      text: JSON.stringify({
        yt_title: "กาแฟแก้วนี้ดีจริง",
        yt_description: "รีวิวกาแฟ",
        ig_caption: "ลองแล้ว #กาแฟ",
        tt_caption: "กาแฟดี #กาแฟ",
        fb_caption: "ใครชอบกาแฟบ้าง #กาแฟ",
      }),
    },
  ],
};

test("parseCaptionResponse อ่าน JSON จาก text block", () => {
  const result = caption.parseCaptionResponse(GOOD_RESPONSE);
  assert.equal(result.ok, true);
  assert.equal(result.captions.yt_title, "กาแฟแก้วนี้ดีจริง");
});

test("parseCaptionResponse จัดการ refusal, max_tokens, error และ JSON เสีย", () => {
  assert.equal(caption.parseCaptionResponse({ stop_reason: "refusal", content: [] }).ok, false);
  assert.equal(caption.parseCaptionResponse({ stop_reason: "max_tokens", content: [] }).ok, false);
  assert.equal(caption.parseCaptionResponse({ error: { message: "401" } }).ok, false);
  const broken = { stop_reason: "end_turn", content: [{ type: "text", text: "{oops" }] };
  assert.match(caption.parseCaptionResponse(broken).error, /JSON/);
  const missing = { stop_reason: "end_turn", content: [{ type: "text", text: '{"yt_title":"a"}' }] };
  assert.match(caption.parseCaptionResponse(missing).error, /yt_description/);
});

test("finalizeCaptions เติม #Shorts และแฮชแท็กประจำโดยไม่ซ้ำ และตัดความยาว", () => {
  const result = caption.finalizeCaptions(
    {
      yt_title: "ก".repeat(150),
      yt_description: "รีวิว",
      ig_caption: "ลอง #กาแฟ",
      tt_caption: "ดี",
    },
    { fixed_hashtags: "#กาแฟ #ร้านเรา" },
  );
  assert.equal(Array.from(result.yt_title).length, 100);
  assert.match(result.yt_description, /#Shorts/);
  assert.equal(result.ig_caption, "ลอง #กาแฟ #ร้านเรา");
  assert.equal(result.tt_caption, "ดี #กาแฟ #ร้านเรา");
});

test("captionRowUpdate ตั้ง review เมื่อสำเร็จ และ failed เมื่อพลาด", () => {
  const ok = caption.captionRowUpdate({ id: "A" }, caption.parseCaptionResponse(GOOD_RESPONSE), {}, NOW);
  assert.equal(ok.status, "review");
  assert.equal(ok.error, "");
  const bad = caption.captionRowUpdate({ id: "A" }, { ok: false, error: "พัง" }, {}, NOW);
  assert.equal(bad.status, "failed");
  assert.equal(bad.error, "พัง");
});
