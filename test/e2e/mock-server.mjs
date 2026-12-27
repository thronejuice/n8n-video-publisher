// mock ของ Upload-Post และ Anthropic สำหรับทดสอบ workflow ใน n8n จริงโดยไม่ยิง API จริง
// ค่าเริ่มต้น TikTok ล้มเหลวเสมอ เพื่อทดสอบเส้นทาง "โพสต์ได้บางแพลตฟอร์ม" (ปิดด้วย MOCK_TIKTOK_FAIL=0)
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";

const PORT = Number(process.env.MOCK_PORT || 5799);
const LOG_FILE = process.env.MOCK_LOG || "mock-requests.json";
const TIKTOK_FAILS = process.env.MOCK_TIKTOK_FAIL !== "0";
const requests = [];
const statusCalls = {};

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function formFields(body) {
  // ดึงชื่อและค่าของ field ที่เป็นข้อความจาก multipart แบบง่าย ๆ (พอสำหรับตรวจในเทสต์)
  const fields = {};
  const text = body.toString("latin1");
  const regex = /name="([^"]+)"(?:; filename="([^"]*)")?\r\n(?:Content-Type: [^\r\n]+\r\n)?\r\n([\s\S]*?)\r\n--/g;
  let match;
  while ((match = regex.exec(text))) {
    const [, name, filename, value] = match;
    fields[name] = filename !== undefined ? `<file ${filename} ${value.length} bytes>` : Buffer.from(value, "latin1").toString("utf8");
  }
  return fields;
}

function send(res, status, json) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(json));
}

const CAPTIONS = {
  yt_title: "กาแฟแก้วนี้ดีจริง",
  yt_description: "รีวิวกาแฟคั่วอ่อน #กาแฟ",
  ig_caption: "ลองแล้ว ชอบมาก ☕ #กาแฟ",
  tt_caption: "กาแฟดี <ต้องลอง> #กาแฟ",
  fb_caption: "ใครชอบกาแฟคั่วอ่อนบ้าง #กาแฟ",
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const body = await readBody(req);
  const entry = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers };

  if (url.pathname === "/v1/messages") {
    entry.json = JSON.parse(body.toString("utf8"));
    requests.push(entry);
    send(res, 200, { type: "message", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(CAPTIONS) }] });
  } else if (url.pathname === "/api/upload") {
    entry.fields = formFields(body);
    requests.push(entry);
    const platform = entry.fields["platform[]"];
    send(res, 200, { success: true, request_id: `req-${platform}` });
  } else if (url.pathname === "/api/uploadposts/status") {
    requests.push(entry);
    const id = url.searchParams.get("request_id");
    const platform = id.replace("req-", "");
    statusCalls[id] = (statusCalls[id] || 0) + 1;
    if (statusCalls[id] < 2) {
      send(res, 200, { success: true, status: "pending" });
    } else if (platform === "tiktok" && TIKTOK_FAILS) {
      send(res, 200, { success: true, status: "failed", results: { tiktok: { success: false, error: "TikTok token expired" } } });
    } else {
      send(res, 200, { success: true, status: "completed", results: { [platform]: { success: true, url: `https://example.com/${platform}/1` } } });
    }
  } else {
    requests.push(entry);
    send(res, 404, { message: "not found" });
  }
  writeFileSync(LOG_FILE, JSON.stringify(requests, null, 2));
}).listen(PORT, "127.0.0.1", () => console.log(`mock listening on ${PORT}`));
