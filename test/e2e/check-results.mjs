// ตรวจผลการรัน workflow ทดสอบ (ผลจาก `n8n execute --rawOutput` และ log ของ mock-server)
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WORK = process.argv[2];
let failures = 0;

function check(label, condition, detail = "") {
  console.log(`${condition ? "PASS" : "FAIL"}  ${label}${condition || !detail ? "" : `  → ${detail}`}`);
  if (!condition) failures += 1;
}

function loadExecution(file) {
  const raw = readFileSync(join(WORK, file), "utf8");
  const start = raw.indexOf("{");
  if (start < 0) return null;
  // n8n พิมพ์ข้อความ error ต่อท้าย JSON จึงอ่านเฉพาะ object แรก
  let depth = 0;
  let inString = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return JSON.parse(raw.slice(start, i + 1));
  }
  return null;
}

function outputItems(execution, nodeName, outputIndex = 0) {
  const runs = execution.data.resultData.runData[nodeName] || [];
  return runs.flatMap((run) => ((run.data && run.data.main[outputIndex]) || []).map((item) => item.json));
}

function nodeRan(execution, nodeName) {
  return Boolean(execution.data.resultData.runData[nodeName]);
}

function expectSuccess(name, execution) {
  const error = execution && execution.data.resultData.error;
  check(`${name}: รันจบโดยไม่มี error`, execution && execution.status === "success", error && error.message);
}

// ---------- Intake ----------
const intake = loadExecution("vpIntake00000001.json");
expectSuccess("Intake", intake);
if (intake) {
  const rows = outputItems(intake, "สร้างแถวใหม่");
  check("Intake: สร้างแถวเฉพาะวิดีโอใหม่ 1 แถว", rows.length === 1 && rows[0].drive_file_id === "file-brand-new-123456", JSON.stringify(rows));
  check("Intake: แถวใหม่มีสถานะ new และติ๊กครบ 4 แพลตฟอร์ม", rows[0] && rows[0].status === "new" && rows[0].yt && rows[0].ig && rows[0].tt && rows[0].fb);
  check("Intake: ส่งข้อความแจ้ง", outputItems(intake, "แจ้ง Telegram").length === 1);
}

// ---------- Caption ----------
const caption = loadExecution("vpCaption0000001.json");
expectSuccess("Caption", caption);
if (caption) {
  const updates = outputItems(caption, "อ่านผลแคปชัน");
  check("Caption: เขียนแคปชันให้แถว new ที่มีบรีฟ 1 แถว", updates.length === 1 && updates[0].id === "VID-NEW", JSON.stringify(updates));
  const update = updates[0] || {};
  check("Caption: ตั้งสถานะเป็น review", update.status === "review", update.error);
  check("Caption: เติม #Shorts และแฮชแท็กประจำ", /#Shorts/.test(update.yt_description) && /#ร้านเรา/.test(update.ig_caption));
}

// ---------- Publisher ----------
const requests = JSON.parse(readFileSync(join(WORK, "mock-requests.json"), "utf8"));
const claudeCall = requests.find((r) => r.path === "/v1/messages");
check("Caption: เรียก Claude รุ่น claude-sonnet-5-5 พร้อม JSON schema", claudeCall && claudeCall.json.model === "claude-sonnet-5-5" && claudeCall.json.output_config.format.type === "json_schema");
check("Caption: ส่ง header anthropic-version", claudeCall && claudeCall.headers["anthropic-version"] === "2026-10-21");

for (const scenario of ["partial", "done"]) {
  const file = scenario === "partial" ? "vpPublisher00001.json" : "vpPublisher00001-done.json";
  let publisher;
  try {
    publisher = loadExecution(file);
  } catch (error) {
    if (scenario === "done") continue;
    throw error;
  }
  if (!publisher) continue;
  expectSuccess(`Publisher (${scenario})`, publisher);
  const problemUpdates = outputItems(publisher, "หาแถวที่มีปัญหา");
  check(`Publisher (${scenario}): ตั้งแถว publish_at ผิดและแถวค้างเป็น failed`, problemUpdates.map((u) => u.id).sort().join() === "VID-BADTIME,VID-STUCK");
  const lock = outputItems(publisher, "เตรียมล็อกแถว")[0] || {};
  check(`Publisher (${scenario}): ล็อกแถว VID-DUE เป็น posting และเพิ่ม attempts`, lock.id === "VID-DUE" && lock.status === "posting" && lock.attempts === 1);
  const final = (outputItems(publisher, "สรุปผลทั้งคลิป")[0] || {}).update || {};
  if (scenario === "partial") {
    check("Publisher (partial): TikTok พลาดและยังลองได้ จึงกลับเป็น ready", final.status === "ready", JSON.stringify(final));
    check("Publisher (partial): บันทึกลิงก์ YouTube, Instagram และ Facebook", final.yt_url === "https://example.com/youtube/1" && final.ig_url === "https://example.com/instagram/1" && final.fb_url === "https://example.com/facebook/1");
    check("Publisher (partial): บันทึกสาเหตุที่ TikTok พลาด", /TikTok: TikTok token expired/.test(final.error || ""));
    check("Publisher (partial): ไม่ย้ายไฟล์เมื่อยังโพสต์ไม่ครบ", !nodeRan(publisher, "ย้ายไฟล์ไป posted"));
  } else {
    check("Publisher (done): โพสต์ครบทุกแพลตฟอร์ม", final.status === "done", JSON.stringify(final));
    check("Publisher (done): สร้างโฟลเดอร์เดือนแล้วย้ายไฟล์", nodeRan(publisher, "สร้างโฟลเดอร์เดือน") && outputItems(publisher, "ย้ายไฟล์ไป posted").length === 1);
  }
  check(`Publisher (${scenario}): ส่งข้อความผลโพสต์`, outputItems(publisher, "แจ้งผลโพสต์").length === 1);
}

const uploads = requests.filter((r) => r.path === "/api/upload");
const youtube = uploads.find((r) => r.fields["platform[]"] === "youtube");
check("Upload-Post: ส่งไฟล์ 4 แพลตฟอร์มแยกกัน", ["youtube", "instagram", "tiktok", "facebook"].every((p) => uploads.some((r) => r.fields["platform[]"] === p)));
check("Upload-Post: YouTube มี title, privacyStatus, user และไฟล์วิดีโอ", youtube && youtube.fields.title === "ชื่อคลิป" && youtube.fields.privacyStatus === "public" && youtube.fields.user === "test-profile" && /^<file/.test(youtube.fields.video || ""), youtube && JSON.stringify(youtube.fields));
const facebook = (uploads.find((r) => r.fields["platform[]"] === "facebook") || {}).fields || {};
check("Upload-Post: Facebook ส่งเป็น Reels พร้อม page id และแคปชัน", facebook.facebook_page_id === "test-page" && facebook.facebook_media_type === "REELS" && facebook.video_state === "PUBLISHED" && facebook.facebook_description === "แคปชัน FB" && /^<file/.test(facebook.video || ""), JSON.stringify(facebook));
check("Upload-Post: ใส่ Idempotency-Key ตาม attempts", youtube && youtube.headers["idempotency-key"] === "VID-DUE-yt-1");
check("Upload-Post: ถามสถานะซ้ำจนรู้ผล", requests.filter((r) => r.path === "/api/uploadposts/status").length >= 8);

// ---------- Error handler ----------
const errorHandler = loadExecution("vpErrorHandler01.json");
expectSuccess("Error handler", errorHandler);
if (errorHandler) {
  const sent = outputItems(errorHandler, "แจ้ง Telegram");
  const message = sent.length === 1 ? sent[0].text : "";
  check("Error handler: แจ้งชื่อ workflow, node และข้อความที่ escape แล้ว", message.includes("1 · Intake") && message.includes("อ่านชีต queue") && message.includes("token &lt;expired&gt;"), JSON.stringify(sent));
}

// ---------- Backup ----------
const backup = loadExecution("vpBackup00000001.json");
expectSuccess("Backup", backup);
if (backup) {
  const uploaded = outputItems(backup, "อัปขึ้น Drive");
  const { fileName, content = "null" } = uploaded[0] || {};
  check("Backup: อัปโหลดไฟล์เดียวที่มีวันที่ในชื่อ", uploaded.length === 1 && /^n8n-workflows-\d{4}-\d{2}-\d{2}\.json$/.test(fileName), fileName);
  const saved = JSON.parse(content);
  check("Backup: ไฟล์มีครบทุก workflow", Array.isArray(saved) && saved.map((w) => w.id).join() === "wf-a,wf-b", content);
}

console.log(failures ? `\n${failures} รายการไม่ผ่าน` : "\nผ่านทั้งหมด");
process.exit(failures ? 1 : 0);
