// แปลง workflows/*.json ให้เป็นเวอร์ชันทดสอบ: Google และ Telegram ถูกแทนด้วย Code node ที่คืนข้อมูลจำลอง
// และ HTTP ถูกชี้ไปที่ mock-server.mjs  ใช้คู่กับ test/e2e/run.sh
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT_DIR = process.argv[2] || join(ROOT, "test", "e2e", "out");
const MOCK = `http://127.0.0.1:${process.env.MOCK_PORT || 5799}`;

// 2026-01-01 09:00 ตามเวลาไทยเป็น serial number = อดีตแน่นอน
const PAST_SERIAL = 46023.375;

const FIXTURES = {
  settings: [
    { key: "max_attempts", value: "3" },
    { key: "fixed_hashtags", value: "#ร้านเรา" },
    { key: "poll_timeout_minutes", value: "5" },
  ],
  queue: [
    {
      id: "VID-DUE",
      drive_file_id: "file-due",
      file_name: "due.mp4",
      brief: "รีวิวกาแฟ",
      publish_at: PAST_SERIAL,
      yt: true,
      ig: true,
      tt: true,
      fb: true,
      status: "ready",
      yt_title: "ชื่อคลิป",
      yt_description: "คำอธิบาย #Shorts",
      ig_caption: "แคปชัน IG",
      tt_caption: "แคปชัน TT",
      fb_caption: "แคปชัน FB",
      yt_url: "",
      ig_url: "",
      tt_url: "",
      fb_url: "",
      attempts: 0,
      error: "",
      updated_at: "",
    },
    { id: "VID-BADTIME", drive_file_id: "file-bad", status: "ready", publish_at: "เย็นนี้", yt: true },
    { id: "VID-STUCK", drive_file_id: "file-stuck", status: "posting", updated_at: 46000, yt: true },
    { id: "VID-NEW", drive_file_id: "file-new", file_name: "new.mp4", brief: "รีวิวกาแฟคั่วอ่อน", status: "new" },
  ],
  inbox: [
    { id: "file-new", name: "new.mp4", mimeType: "video/mp4" },
    { id: "file-brand-new-123456", name: "fresh.mov", mimeType: "video/quicktime" },
    { id: "file-doc", name: "notes.txt", mimeType: "text/plain" },
  ],
  failedExecution: [
    {
      execution: { id: "231", url: "http://localhost:5678/execution/231", lastNodeExecuted: "อ่านชีต queue", error: { message: "token <expired>" }, mode: "trigger" },
      workflow: { id: "vpIntake00000001", name: "1 · Intake" },
    },
  ],
  n8nWorkflows: [
    { id: "wf-a", name: "Workflow A", nodes: [] },
    { id: "wf-b", name: "Workflow B", nodes: [] },
  ],
};

function itemsLiteral(rows) {
  return `return ${JSON.stringify(rows.map((json) => ({ json })))};`;
}

function replaceWithCode(node, jsCode) {
  return {
    id: node.id,
    name: node.name,
    type: "n8n-nodes-base.code",
    typeVersion: 2,
    position: node.position,
    parameters: { jsCode },
    ...(node.alwaysOutputData ? { alwaysOutputData: true } : {}),
  };
}

const FAKE_VIDEO_BASE64 = Buffer.from("fake-video-bytes").toString("base64");

function mockGoogleSheets(node) {
  const { operation, sheetName } = node.parameters;
  if (operation === "read") return replaceWithCode(node, itemsLiteral(FIXTURES[sheetName.value]));
  return replaceWithCode(node, "return $input.all();");
}

function mockGoogleDrive(node) {
  const { resource, operation } = node.parameters;
  if (resource === "fileFolder" && node.parameters.filter.whatToSearch === "files") {
    return replaceWithCode(node, itemsLiteral(FIXTURES.inbox));
  }
  if (resource === "fileFolder") return replaceWithCode(node, "return [];");
  if (operation === "download") {
    return replaceWithCode(
      node,
      `return [{ json: { id: "file-due" }, binary: { data: { data: "${FAKE_VIDEO_BASE64}", mimeType: "video/mp4", fileName: "due.mp4" } } }];`,
    );
  }
  if (operation === "upload") {
    // คืนเนื้อไฟล์ที่จะอัปโหลด เพื่อให้ check-results.mjs ตรวจได้
    return replaceWithCode(
      node,
      `const file = $input.first().binary.data;
const content = (await this.helpers.getBinaryDataBuffer(0, "data")).toString("utf8");
return [{ json: { fileName: file.fileName, content } }];`,
    );
  }
  if (resource === "folder") return replaceWithCode(node, 'return [{ json: { id: "folder-new", name: $input.first().json.name } }];');
  return replaceWithCode(node, "return $input.all().map((item) => ({ json: { ...item.json, moved: true } }));");
}

function mockHttp(node) {
  const params = { ...node.parameters, authentication: "none" };
  params.url = params.url
    .replace("https://api.upload-post.com", MOCK)
    .replace("https://api.anthropic.com", MOCK);
  const { credentials, ...rest } = node;
  return { ...rest, parameters: params };
}

function transform(node) {
  switch (node.type) {
    case "n8n-nodes-base.googleSheets":
      return mockGoogleSheets(node);
    case "n8n-nodes-base.googleDrive":
      return mockGoogleDrive(node);
    case "n8n-nodes-base.telegram":
      return replaceWithCode(node, "return $input.all();");
    case "n8n-nodes-base.httpRequest":
      return mockHttp(node);
    case "n8n-nodes-base.n8n":
      return replaceWithCode(node, itemsLiteral(FIXTURES.n8nWorkflows));
    case "n8n-nodes-base.errorTrigger":
      return replaceWithCode(node, itemsLiteral(FIXTURES.failedExecution));
    case "n8n-nodes-base.wait":
      return { ...node, parameters: { ...node.parameters, amount: 1 } };
    case "n8n-nodes-base.scheduleTrigger":
      // n8n execute ต้องเริ่มจาก trigger ที่รันด้วยมือได้
      return { id: node.id, name: node.name, type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: node.position, parameters: {} };
    default:
      return node;
  }
}

mkdirSync(OUT_DIR, { recursive: true });
for (const file of readdirSync(join(ROOT, "workflows")).filter((name) => name.endsWith(".json"))) {
  const workflow = JSON.parse(readFileSync(join(ROOT, "workflows", file), "utf8"));
  const errorTrigger = workflow.nodes.find((node) => node.type === "n8n-nodes-base.errorTrigger");
  workflow.nodes = workflow.nodes.map(transform);
  if (errorTrigger) {
    // Error Trigger รันจาก `n8n execute` ไม่ได้ จึงเริ่มด้วย manual trigger แล้วส่งข้อมูลจำลองแทน
    const start = "เริ่มทดสอบ";
    workflow.nodes.unshift({ id: "e2e-start", name: start, type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [-220, 0], parameters: {} });
    workflow.connections[start] = { main: [[{ node: errorTrigger.name, type: "main", index: 0 }]] };
  }
  delete workflow.settings.errorWorkflow;
  writeFileSync(join(OUT_DIR, file), JSON.stringify(workflow, null, 2));
}
console.log(`เขียน workflow ทดสอบไว้ที่ ${OUT_DIR}`);
