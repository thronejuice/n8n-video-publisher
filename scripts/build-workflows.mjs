// สร้างไฟล์ workflows/*.json จากโค้ดใน src/lib และ prompts/
// แก้ตรรกะที่ src/lib แล้วรัน `npm run build` อย่าแก้ JSON ใน workflows/ ด้วยมือ
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(ROOT, "workflows");

// id คงที่ เพื่อให้ workflow อื่นอ้าง Error handler ได้ และ import ซ้ำแล้วทับตัวเดิม
const WORKFLOW_IDS = {
  intake: "vpIntake00000001",
  caption: "vpCaption0000001",
  publisher: "vpPublisher00001",
  errorHandler: "vpErrorHandler01",
  backup: "vpBackup00000001",
};

const UPLOAD_POST_API = "https://api.upload-post.com/api";
const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2026-10-21";
const ANTHROPIC_FALLBACK_BETA = "server-side-fallback-2026-07-01";
const POLL_INTERVAL_SECONDS = 30;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const CLAUDE_TIMEOUT_MS = 2 * 60 * 1000;

const CREDENTIALS = {
  sheets: { googleSheetsOAuth2Api: { id: "", name: "Google Sheets account" } },
  drive: { googleDriveOAuth2Api: { id: "", name: "Google Drive account" } },
  telegram: { telegramApi: { id: "", name: "Telegram account" } },
  anthropic: { httpHeaderAuth: { id: "", name: "Anthropic API key" } },
  uploadPost: { httpHeaderAuth: { id: "", name: "Upload-Post API key" } },
  n8nApi: { n8nApi: { id: "", name: "n8n account" } },
};

// ---------- ตัวช่วยสร้าง node ----------

function readSource(relativePath) {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

function nodeId(workflowKey, name) {
  const hex = createHash("sha256").update(`${workflowKey}:${name}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

class WorkflowBuilder {
  constructor(key, name) {
    this.key = key;
    this.name = name;
    this.nodes = [];
    this.connections = {};
  }

  add(name, type, typeVersion, parameters, position, extra = {}) {
    this.nodes.push({
      id: nodeId(this.key, name),
      name,
      type,
      typeVersion,
      position,
      parameters,
      ...extra,
    });
    return name;
  }

  connect(from, to, fromOutput = 0) {
    const outputs = (this.connections[from] ||= { main: [] }).main;
    while (outputs.length <= fromOutput) outputs.push([]);
    outputs[fromOutput].push({ node: to, type: "main", index: 0 });
  }

  chain(...names) {
    for (let i = 0; i < names.length - 1; i++) this.connect(names[i], names[i + 1]);
  }

  toJSON(settings = {}) {
    return {
      id: WORKFLOW_IDS[this.key],
      name: this.name,
      nodes: this.nodes,
      connections: this.connections,
      active: false,
      settings: { executionOrder: "v1", timezone: "Asia/Bangkok", ...settings },
      pinData: {},
      tags: [],
    };
  }
}

// โค้ดใน Code node = ไฟล์ใน src/lib ที่ต้องใช้ + โค้ดเฉพาะ node
function codeParams(libFiles, body) {
  const libs = libFiles.map((file) => `// ===== ${file} =====\n${readSource(`src/lib/${file}`)}`);
  return { jsCode: `${libs.join("\n")}\n// ===== node =====\n${body.trim()}\n` };
}

const ENV = (name) => `={{ $env.${name} }}`;

function sheetParams(sheetName, operation, extra) {
  return {
    resource: "sheet",
    operation,
    documentId: { __rl: true, mode: "id", value: ENV("SHEET_ID") },
    sheetName: { __rl: true, mode: "name", value: sheetName },
    ...extra,
  };
}

// วันที่อ่านเป็น serial number เสมอ จะได้ไม่ขึ้นกับ locale ของชีต (src/lib/common.js รองรับ)
const READ_OPTIONS = {
  options: { outputFormatting: { values: { general: "UNFORMATTED_VALUE", date: "SERIAL_NUMBER" } } },
};

function addReadSheet(wf, name, sheetName, position) {
  return wf.add(name, "n8n-nodes-base.googleSheets", 4.7, sheetParams(sheetName, "read", READ_OPTIONS), position, {
    credentials: CREDENTIALS.sheets,
    alwaysOutputData: true,
    executeOnce: true,
  });
}

function addUpdateSheet(wf, name, position) {
  const params = sheetParams("queue", "update", {
    columns: { mappingMode: "autoMapInputData", value: {}, matchingColumns: ["id"], schema: [] },
    options: {},
  });
  return wf.add(name, "n8n-nodes-base.googleSheets", 4.7, params, position, { credentials: CREDENTIALS.sheets });
}

function addTelegram(wf, name, position) {
  return wf.add(
    name,
    "n8n-nodes-base.telegram",
    1.2,
    {
      chatId: ENV("TELEGRAM_CHAT_ID"),
      text: "={{ $json.text }}",
      additionalFields: { appendAttribution: false, parse_mode: "HTML", disable_web_page_preview: true },
    },
    position,
    { credentials: CREDENTIALS.telegram },
  );
}

function addCode(wf, name, libFiles, body, position, extra = {}) {
  return wf.add(name, "n8n-nodes-base.code", 2, codeParams(libFiles, body), position, extra);
}

function addSchedule(wf, name, interval, position) {
  return wf.add(name, "n8n-nodes-base.scheduleTrigger", 1.2, { rule: { interval: [interval] } }, position);
}

// Switch แบบ expression: ค่าที่คืนคือหมายเลข output ที่จะส่งต่อ
function addSwitch(wf, name, numberOutputs, outputExpression, position) {
  return wf.add(
    name,
    "n8n-nodes-base.switch",
    3.2,
    { mode: "expression", numberOutputs, output: `={{ ${outputExpression} }}` },
    position,
  );
}

function telegramText(expression) {
  return `return [{ json: { text: escapeHtml(${expression}) } }];`;
}

const ROWS_FROM = (nodeName) => `$('${nodeName}').all().map((item) => item.json).filter((row) => row && row.id)`;
const SETTINGS_FROM = (nodeName) => `parseSettings($('${nodeName}').all().map((item) => item.json))`;

// ---------- 1. Intake ----------

function buildIntake() {
  const wf = new WorkflowBuilder("intake", "1 · Intake: คลิปใหม่ใน Drive → ชีต");
  const trigger = addSchedule(wf, "ทุก 5 นาที", { field: "minutes", minutesInterval: 5 }, [0, 0]);
  const list = wf.add(
    "ไฟล์ในโฟลเดอร์ inbox",
    "n8n-nodes-base.googleDrive",
    3,
    {
      resource: "fileFolder",
      operation: "search",
      searchMethod: "name",
      queryString: "",
      returnAll: true,
      filter: {
        folderId: { __rl: true, mode: "id", value: ENV("DRIVE_INBOX_FOLDER_ID") },
        whatToSearch: "files",
      },
      options: { fields: ["id", "name", "mimeType"] },
    },
    [220, 0],
    { credentials: CREDENTIALS.drive },
  );
  const read = addReadSheet(wf, "อ่านชีต queue", "queue", [440, 0]);
  const build = addCode(
    wf,
    "สร้างแถวใหม่",
    ["common.js", "intake.js"],
    `
const files = $('ไฟล์ในโฟลเดอร์ inbox').all().map((item) => item.json);
const existing = ${ROWS_FROM("อ่านชีต queue")};
return buildNewRows(files, existing, Date.now()).map((row) => ({ json: row }));
`,
    [660, 0],
  );
  const append = wf.add(
    "เพิ่มแถวในชีต",
    "n8n-nodes-base.googleSheets",
    4.7,
    sheetParams("queue", "append", {
      columns: { mappingMode: "autoMapInputData", value: {}, matchingColumns: [], schema: [] },
      options: {},
    }),
    [880, 0],
    { credentials: CREDENTIALS.sheets },
  );
  const message = addCode(
    wf,
    "เขียนข้อความแจ้ง",
    ["common.js", "notify.js"],
    telegramText("intakeMessage($('สร้างแถวใหม่').all().map((item) => item.json))"),
    [1100, 0],
  );
  const notify = addTelegram(wf, "แจ้ง Telegram", [1320, 0]);
  wf.chain(trigger, list, read, build, append, message, notify);
  return wf.toJSON({ errorWorkflow: WORKFLOW_IDS.errorHandler });
}

// ---------- 2. Caption ----------

function buildCaption() {
  const wf = new WorkflowBuilder("caption", "2 · Caption: Claude เขียนแคปชัน");
  const systemPrompt = readSource("prompts/caption-system.md").trim();
  const trigger = addSchedule(wf, "ทุก 5 นาที", { field: "minutes", minutesInterval: 5 }, [0, 0]);
  const settings = addReadSheet(wf, "อ่านชีต settings", "settings", [220, 0]);
  const queue = addReadSheet(wf, "อ่านชีต queue", "queue", [440, 0]);
  const select = addCode(
    wf,
    "เลือกแถวและเตรียม request",
    ["common.js", "caption.js"],
    `
const SYSTEM_PROMPT = ${JSON.stringify(systemPrompt)};
const settings = ${SETTINGS_FROM("อ่านชีต settings")};
const rows = selectRowsForCaption(${ROWS_FROM("อ่านชีต queue")}, settingNumber(settings, "caption_batch_size", 5));
return rows.map((row) => ({ json: { row, settings, body: buildCaptionRequest(row, settings, SYSTEM_PROMPT) } }));
`,
    [660, 0],
  );
  const claude = wf.add(
    "เรียก Claude",
    "n8n-nodes-base.httpRequest",
    4.2,
    {
      method: "POST",
      url: ANTHROPIC_MESSAGES_URL,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendHeaders: true,
      headerParameters: {
        parameters: [
          { name: "anthropic-version", value: ANTHROPIC_VERSION },
          { name: "anthropic-beta", value: ANTHROPIC_FALLBACK_BETA },
        ],
      },
      sendBody: true,
      contentType: "json",
      specifyBody: "json",
      jsonBody: "={{ JSON.stringify($json.body) }}",
      options: { timeout: CLAUDE_TIMEOUT_MS, response: { response: { neverError: true } } },
    },
    [880, 0],
    { credentials: CREDENTIALS.anthropic, onError: "continueRegularOutput" },
  );
  const parse = addCode(
    wf,
    "อ่านผลแคปชัน",
    ["common.js", "caption.js"],
    `
// HTTP node คืนผลตามลำดับ item ที่ส่งเข้า จึงจับคู่ด้วย index
const requests = $('เลือกแถวและเตรียม request').all();
const now = Date.now();
return $input.all().map((item, index) => {
  const { row, settings } = requests[index].json;
  return { json: captionRowUpdate(row, parseCaptionResponse(item.json), settings, now) };
});
`,
    [1100, 0],
  );
  const update = addUpdateSheet(wf, "บันทึกแคปชันลงชีต", [1320, 0]);
  const message = addCode(
    wf,
    "เขียนข้อความแจ้ง",
    ["common.js", "notify.js"],
    telegramText("captionMessage($('อ่านผลแคปชัน').all().map((item) => item.json))"),
    [1540, 0],
  );
  const notify = addTelegram(wf, "แจ้ง Telegram", [1760, 0]);
  wf.chain(trigger, settings, queue, select, claude, parse, update, message, notify);
  return wf.toJSON({ errorWorkflow: WORKFLOW_IDS.errorHandler });
}

// ---------- 3. Publisher ----------

function uploadNode(wf, name, platform, fieldNames, position) {
  const formFields = fieldNames.map((field) => ({
    parameterType: "formData",
    name: field,
    value: `={{ $json.fields.${field} }}`,
  }));
  return wf.add(
    name,
    "n8n-nodes-base.httpRequest",
    4.2,
    {
      method: "POST",
      url: `${UPLOAD_POST_API}/upload`,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendHeaders: true,
      headerParameters: { parameters: [{ name: "Idempotency-Key", value: "={{ $json.idempotency_key }}" }] },
      sendBody: true,
      contentType: "multipart-form-data",
      bodyParameters: {
        parameters: [
          { parameterType: "formBinaryData", name: "video", inputDataFieldName: "data" },
          { parameterType: "formData", name: "user", value: ENV("UPLOAD_POST_USER") },
          { parameterType: "formData", name: "platform[]", value: platform },
          { parameterType: "formData", name: "async_upload", value: "true" },
          ...formFields,
        ],
      },
      options: { timeout: UPLOAD_TIMEOUT_MS, response: { response: { neverError: true } } },
    },
    position,
    { credentials: CREDENTIALS.uploadPost, onError: "continueRegularOutput" },
  );
}

function buildPublisher() {
  const wf = new WorkflowBuilder("publisher", "3 · Publisher: โพสต์คลิปที่ถึงเวลา");
  const trigger = addSchedule(wf, "ทุก 15 นาที", { field: "minutes", minutesInterval: 15 }, [0, 200]);
  const settings = addReadSheet(wf, "อ่านชีต settings", "settings", [220, 200]);
  const queue = addReadSheet(wf, "อ่านชีต queue", "queue", [440, 200]);

  // --- แถวที่มีปัญหา (publish_at ผิด หรือค้าง posting) ---
  const problems = addCode(
    wf,
    "หาแถวที่มีปัญหา",
    ["common.js", "publish.js"],
    `
const settings = ${SETTINGS_FROM("อ่านชีต settings")};
const rows = ${ROWS_FROM("อ่านชีต queue")};
const now = Date.now();
const { invalid } = findDueRow(rows, now);
const stuck = findStuckRows(rows, now, settingNumber(settings, "stuck_minutes", 120));
return problemRowUpdates(invalid, stuck, now).map((update) => ({ json: update }));
`,
    [660, 0],
  );
  const saveProblems = addUpdateSheet(wf, "ตั้งแถวมีปัญหาเป็น failed", [880, 0]);
  const problemText = addCode(
    wf,
    "ข้อความแถวมีปัญหา",
    ["common.js", "notify.js"],
    telegramText("problemRowsMessage($('หาแถวที่มีปัญหา').all().map((item) => item.json))"),
    [1100, 0],
  );
  const notifyProblems = addTelegram(wf, "แจ้งแถวมีปัญหา", [1320, 0]);
  wf.chain(queue, problems, saveProblems, problemText, notifyProblems);

  // --- เลือกแถวที่ถึงเวลา ---
  const pick = addCode(
    wf,
    "เลือกคลิปที่ถึงเวลา",
    ["common.js", "publish.js"],
    `
const rows = ${ROWS_FROM("อ่านชีต queue")};
const { row } = findDueRow(rows, Date.now());
if (!row) return [];
const platforms = platformsToPost(row);
const reason = validateForPublish(row, platforms);
// ทุกแพลตฟอร์มที่ติ๊กไว้มีลิงก์แล้ว (เช่น ตั้ง ready ซ้ำหลังโพสต์ครบ) ไม่ต้องโพสต์อีก
const alreadyDone = !reason && platforms.length === 0;
return [{ json: { row, platforms, reason, alreadyDone } }];
`,
    [660, 300],
  );
  // output 0 = โพสต์ได้, 1 = ข้อมูลไม่ครบ, 2 = โพสต์ครบอยู่แล้ว
  const valid = addSwitch(wf, "ข้อมูลครบไหม", 3, "$json.reason ? 1 : ($json.alreadyDone ? 2 : 0)", [880, 300]);
  const markDone = addCode(
    wf,
    "เตรียม done",
    ["common.js"],
    `
const { row } = $input.first().json;
return [{ json: { id: row.id, status: STATUS.DONE, error: "", updated_at: formatBangkok(Date.now()) } }];
`,
    [1100, 700],
  );
  const saveDone = addUpdateSheet(wf, "บันทึก done", [1320, 700]);
  wf.connect(valid, markDone, 2);
  wf.connect(markDone, saveDone);
  wf.chain(trigger, settings, queue);
  wf.connect(queue, pick);
  wf.connect(pick, valid);

  // ข้อมูลไม่ครบ: ตั้ง failed แล้วแจ้ง
  const invalidUpdate = addCode(
    wf,
    "เตรียม failed",
    ["common.js"],
    `
const { row, reason } = $input.first().json;
return [{ json: { id: row.id, status: STATUS.FAILED, error: reason, updated_at: formatBangkok(Date.now()) } }];
`,
    [1100, 500],
  );
  const saveInvalid = addUpdateSheet(wf, "บันทึก failed", [1320, 500]);
  const invalidText = addCode(
    wf,
    "ข้อความข้อมูลไม่ครบ",
    ["common.js", "notify.js"],
    telegramText("invalidRowMessage($('เลือกคลิปที่ถึงเวลา').first().json.row, $('เลือกคลิปที่ถึงเวลา').first().json.reason)"),
    [1540, 500],
  );
  const notifyInvalid = addTelegram(wf, "แจ้งข้อมูลไม่ครบ", [1760, 500]);
  wf.connect(valid, invalidUpdate, 1);
  wf.chain(invalidUpdate, saveInvalid, invalidText, notifyInvalid);

  // ข้อมูลครบ: ล็อกแถว → โหลดไฟล์ → แยกงานรายแพลตฟอร์ม
  const lock = addCode(
    wf,
    "เตรียมล็อกแถว",
    ["common.js", "publish.js"],
    `return [{ json: lockRowUpdate($input.first().json.row, Date.now()) }];`,
    [1100, 300],
  );
  const saveLock = addUpdateSheet(wf, "ล็อกแถว (posting)", [1320, 300]);
  const download = wf.add(
    "โหลดวิดีโอจาก Drive",
    "n8n-nodes-base.googleDrive",
    3,
    {
      resource: "file",
      operation: "download",
      fileId: { __rl: true, mode: "id", value: "={{ $('เลือกคลิปที่ถึงเวลา').first().json.row.drive_file_id }}" },
      options: {},
    },
    [1540, 300],
    { credentials: CREDENTIALS.drive },
  );
  const jobs = addCode(
    wf,
    "แยกงานรายแพลตฟอร์ม",
    ["common.js", "publish.js"],
    `
const settings = ${SETTINGS_FROM("อ่านชีต settings")};
const { row, platforms } = $('เลือกคลิปที่ถึงเวลา').first().json;
// ใช้ attempts หลังล็อก เพื่อให้ Idempotency-Key เปลี่ยนเมื่อเป็นการลองใหม่
const lockedRow = { ...row, ...$('เตรียมล็อกแถว').first().json };
const binary = $input.first().binary;
return platforms.map((key) => ({ json: buildUploadJob(key, lockedRow, settings), binary }));
`,
    [1760, 300],
  );
  wf.connect(valid, lock, 0);
  wf.chain(lock, saveLock, download, jobs);

  // --- วนทีละแพลตฟอร์ม ---
  const loop = wf.add("ทีละแพลตฟอร์ม", "n8n-nodes-base.splitInBatches", 3, { options: {} }, [1980, 300]);
  const route = addSwitch(wf, "แพลตฟอร์มไหน", 3, '({ yt: 0, ig: 1, tt: 2 })[$json.key]', [2200, 400]);
  const uploadYt = uploadNode(wf, "ส่ง YouTube", "youtube", ["title", "description", "privacyStatus", "selfDeclaredMadeForKids", "categoryId"], [2420, 250]);
  const uploadIg = uploadNode(wf, "ส่ง Instagram", "instagram", ["title", "media_type", "share_to_feed"], [2420, 400]);
  const uploadTt = uploadNode(wf, "ส่ง TikTok", "tiktok", ["title", "privacy_level", "disable_comment", "disable_duet", "disable_stitch"], [2420, 550]);
  const checkUpload = addCode(
    wf,
    "อ่านผลการส่ง",
    ["common.js", "publish.js"],
    `
// งานของแพลตฟอร์มที่กำลังทำ = item ล่าสุดที่ออกจาก output "loop" (หมายเลข 1) ของ node วนรอบ
const job = $('ทีละแพลตฟอร์ม').first(1).json;
const result = interpretUploadResponse($input.first().json, job.platform);
return [{ json: { key: job.key, platform: job.platform, startedAt: Date.now(), ...result } }];
`,
    [2640, 400],
  );
  const finished = addSwitch(wf, "รู้ผลแล้วหรือยัง", 2, "$json.finished ? 0 : 1", [2860, 400]);
  const wait = wf.add(
    "รอ 30 วินาที",
    "n8n-nodes-base.wait",
    1.1,
    { resume: "timeInterval", amount: POLL_INTERVAL_SECONDS, unit: "seconds" },
    [3080, 550],
    { webhookId: nodeId("publisher", "wait-webhook") },
  );
  const status = wf.add(
    "ถามสถานะ Upload-Post",
    "n8n-nodes-base.httpRequest",
    4.2,
    {
      method: "GET",
      url: `${UPLOAD_POST_API}/uploadposts/status`,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendQuery: true,
      queryParameters: { parameters: [{ name: "request_id", value: "={{ $json.requestId }}" }] },
      options: { response: { response: { neverError: true } } },
    },
    [3300, 550],
    { credentials: CREDENTIALS.uploadPost, onError: "continueRegularOutput" },
  );
  const evaluate = addCode(
    wf,
    "อ่านสถานะ",
    ["common.js", "publish.js"],
    `
const settings = ${SETTINGS_FROM("อ่านชีต settings")};
const started = $('อ่านผลการส่ง').first().json;
const elapsed = Date.now() - started.startedAt;
const timeout = settingNumber(settings, "poll_timeout_minutes", 20);
const result = evaluateStatus($input.first().json, started.platform, started.requestId, elapsed, timeout);
return [{ json: { key: started.key, platform: started.platform, startedAt: started.startedAt, requestId: started.requestId, ...result } }];
`,
    [3520, 550],
  );
  wf.connect(jobs, loop);
  wf.connect(loop, route, 1);
  wf.connect(route, uploadYt, 0);
  wf.connect(route, uploadIg, 1);
  wf.connect(route, uploadTt, 2);
  for (const upload of [uploadYt, uploadIg, uploadTt]) wf.connect(upload, checkUpload);
  wf.connect(checkUpload, finished);
  wf.connect(finished, loop, 0);
  wf.connect(finished, wait, 1);
  wf.chain(wait, status, evaluate);
  wf.connect(evaluate, finished);

  // --- สรุปผลเมื่อครบทุกแพลตฟอร์ม ---
  const final = addCode(
    wf,
    "สรุปผลทั้งคลิป",
    ["common.js", "publish.js", "notify.js"],
    `
const settings = ${SETTINGS_FROM("อ่านชีต settings")};
const row = { ...$('เลือกคลิปที่ถึงเวลา').first().json.row, ...$('เตรียมล็อกแถว').first().json };
const results = $input.all().map((item) => item.json);
const state = computeFinalState(row, results, settingNumber(settings, "max_attempts", 3), Date.now());
return [{ json: { update: state.update, text: escapeHtml(publishMessage(row, state)), done: state.update.status === STATUS.DONE, monthFolder: bangkokMonthFolderName(Date.now()), fileId: row.drive_file_id } }];
`,
    [2200, -100],
  );
  const toUpdate = addCode(wf, "เตรียมบันทึกผล", [], "return [{ json: $input.first().json.update }];", [2420, -250]);
  const saveResult = addUpdateSheet(wf, "บันทึกผลลงชีต", [2640, -250]);
  const resultText = addCode(wf, "ข้อความผลโพสต์", [], "return [{ json: { text: $('สรุปผลทั้งคลิป').first().json.text } }];", [2860, -250]);
  const notifyResult = addTelegram(wf, "แจ้งผลโพสต์", [3080, -250]);
  wf.connect(loop, final, 0);
  wf.chain(final, toUpdate, saveResult, resultText, notifyResult);

  // --- ย้ายไฟล์ไป posted/YYYY-MM เมื่อโพสต์ครบ ---
  const isDone = addSwitch(wf, "โพสต์ครบไหม", 2, "$json.done ? 0 : 1", [2420, -100]);
  const findFolder = wf.add(
    "หาโฟลเดอร์เดือนนี้",
    "n8n-nodes-base.googleDrive",
    3,
    {
      resource: "fileFolder",
      operation: "search",
      searchMethod: "name",
      queryString: "={{ $json.monthFolder }}",
      returnAll: true,
      filter: {
        folderId: { __rl: true, mode: "id", value: ENV("DRIVE_POSTED_FOLDER_ID") },
        whatToSearch: "folders",
      },
      options: { fields: ["id", "name"] },
    },
    [2640, -100],
    { credentials: CREDENTIALS.drive, alwaysOutputData: true },
  );
  const pickFolder = addCode(
    wf,
    "มีโฟลเดอร์แล้วไหม",
    [],
    `
// ค้นหาด้วยชื่อเป็นแบบ "มีคำนี้" จึงต้องเช็กชื่อตรงตัวอีกชั้น
const name = $('สรุปผลทั้งคลิป').first().json.monthFolder;
const match = $input.all().map((item) => item.json).find((folder) => folder.name === name);
return [{ json: { folderId: match ? match.id : "", name } }];
`,
    [2860, -100],
  );
  const hasFolder = addSwitch(wf, "ต้องสร้างโฟลเดอร์ไหม", 2, "$json.folderId ? 0 : 1", [3080, -100]);
  const createFolder = wf.add(
    "สร้างโฟลเดอร์เดือน",
    "n8n-nodes-base.googleDrive",
    3,
    {
      resource: "folder",
      operation: "create",
      name: "={{ $json.name }}",
      driveId: { __rl: true, mode: "list", value: "My Drive" },
      folderId: { __rl: true, mode: "id", value: ENV("DRIVE_POSTED_FOLDER_ID") },
      options: {},
    },
    [3300, 0],
    { credentials: CREDENTIALS.drive },
  );
  const move = wf.add(
    "ย้ายไฟล์ไป posted",
    "n8n-nodes-base.googleDrive",
    3,
    {
      resource: "file",
      operation: "move",
      fileId: { __rl: true, mode: "id", value: "={{ $('สรุปผลทั้งคลิป').first().json.fileId }}" },
      driveId: { __rl: true, mode: "list", value: "My Drive" },
      folderId: { __rl: true, mode: "id", value: "={{ $json.folderId || $json.id }}" },
    },
    [3520, -100],
    { credentials: CREDENTIALS.drive },
  );
  wf.connect(final, isDone);
  wf.connect(isDone, findFolder, 0);
  wf.chain(findFolder, pickFolder, hasFolder);
  wf.connect(hasFolder, move, 0);
  wf.connect(hasFolder, createFolder, 1);
  wf.connect(createFolder, move);

  return wf.toJSON({ errorWorkflow: WORKFLOW_IDS.errorHandler });
}

// ---------- 4. Error handler ----------

function buildErrorHandler() {
  const wf = new WorkflowBuilder("errorHandler", "4 · Error handler: แจ้งเมื่อ workflow พัง");
  const trigger = wf.add("เมื่อ workflow พัง", "n8n-nodes-base.errorTrigger", 1, {}, [0, 0]);
  const message = addCode(
    wf,
    "เขียนข้อความแจ้ง",
    ["common.js", "notify.js"],
    `
const { execution = {}, workflow = {} } = $input.first().json;
const error = execution.error || {};
const lines = [
  "🚨 workflow ทำงานผิดพลาด",
  \`workflow: \${workflow.name || "-"}\`,
  \`node: \${execution.lastNodeExecuted || "-"}\`,
  \`ข้อความ: \${error.message || "-"}\`,
  execution.url ? \`ดูรายละเอียด: \${execution.url}\` : "",
].filter(Boolean);
${telegramText('lines.join("\\n")')}
`,
    [220, 0],
  );
  const notify = addTelegram(wf, "แจ้ง Telegram", [440, 0]);
  wf.chain(trigger, message, notify);
  return wf.toJSON();
}

// ---------- 5. Backup ----------

function buildBackup() {
  const wf = new WorkflowBuilder("backup", "5 · Backup: สำรอง workflow ขึ้น Drive");
  const trigger = addSchedule(
    wf,
    "ทุกวันอาทิตย์ 03:00",
    { field: "weeks", weeksInterval: 1, triggerAtDay: [0], triggerAtHour: 3, triggerAtMinute: 0 },
    [0, 0],
  );
  const list = wf.add(
    "ดึง workflow ทั้งหมด",
    "n8n-nodes-base.n8n",
    1,
    { resource: "workflow", operation: "getAll", returnAll: true, filters: {}, requestOptions: {} },
    [220, 0],
    { credentials: CREDENTIALS.n8nApi },
  );
  const toFile = wf.add(
    "รวมเป็นไฟล์ JSON",
    "n8n-nodes-base.convertToFile",
    1.1,
    {
      operation: "toJson",
      mode: "once",
      options: { format: true, fileName: "={{ 'n8n-workflows-' + $now.setZone('Asia/Bangkok').toFormat('yyyy-MM-dd') + '.json' }}" },
    },
    [440, 0],
  );
  const upload = wf.add(
    "อัปขึ้น Drive",
    "n8n-nodes-base.googleDrive",
    3,
    {
      resource: "file",
      operation: "upload",
      name: "={{ $binary.data.fileName }}",
      driveId: { __rl: true, mode: "list", value: "My Drive" },
      folderId: { __rl: true, mode: "id", value: ENV("DRIVE_BACKUP_FOLDER_ID") },
      options: {},
    },
    [660, 0],
    { credentials: CREDENTIALS.drive },
  );
  wf.chain(trigger, list, toFile, upload);
  return wf.toJSON({ errorWorkflow: WORKFLOW_IDS.errorHandler });
}

// ---------- เขียนไฟล์ ----------

const outputs = {
  "1-intake.json": buildIntake(),
  "2-caption.json": buildCaption(),
  "3-publisher.json": buildPublisher(),
  "4-error-handler.json": buildErrorHandler(),
  "5-backup.json": buildBackup(),
};

mkdirSync(OUT_DIR, { recursive: true });
for (const [file, workflow] of Object.entries(outputs)) {
  writeFileSync(join(OUT_DIR, file), `${JSON.stringify(workflow, null, 2)}\n`);
  console.log(`เขียน workflows/${file} (${workflow.nodes.length} nodes)`);
}
