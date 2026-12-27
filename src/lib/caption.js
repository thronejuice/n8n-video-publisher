// Caption: เลือกแถวที่ต้องเขียนแคปชัน สร้าง request ถึง Claude และแปลงผลกลับเป็นข้อมูลสำหรับชีต
if (typeof module !== "undefined" && typeof STATUS === "undefined") {
  Object.assign(globalThis, require("./common.js"));
}

const CLAUDE_MODEL = "claude-sonnet-5-5";
const CLAUDE_MAX_TOKENS = 4000;
const CLAUDE_EFFORT = "medium";
const DEFAULT_CAPTION_BATCH = 5;

// ขีดจำกัดความยาวของแต่ละแพลตฟอร์ม (นับเป็นตัวอักษร)
const LIMITS = {
  yt_title: 100,
  yt_description: 5000,
  ig_caption: 2200,
  tt_caption: 2200,
  fb_caption: 2200,
};
const SHORTS_TAG = "#Shorts";

const CAPTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["yt_title", "yt_description", "ig_caption", "tt_caption", "fb_caption"],
  properties: {
    yt_title: { type: "string", description: "ชื่อคลิป YouTube Shorts ไม่เกิน 100 ตัวอักษร" },
    yt_description: { type: "string", description: "คำอธิบายคลิป YouTube" },
    ig_caption: { type: "string", description: "แคปชัน Instagram Reels พร้อมแฮชแท็ก" },
    tt_caption: { type: "string", description: "แคปชัน TikTok พร้อมแฮชแท็ก" },
    fb_caption: { type: "string", description: "แคปชัน Facebook Reels พร้อมแฮชแท็ก" },
  },
};

function selectRowsForCaption(rows, limit) {
  const max = limit > 0 ? limit : DEFAULT_CAPTION_BATCH;
  return (rows || [])
    .filter((row) => text(row.status) === STATUS.NEW && !isBlank(row.brief))
    .slice(0, max);
}

function describeBrandRules(settings) {
  const lines = [];
  if (!isBlank(settings.brand_voice)) lines.push(`น้ำเสียงของแบรนด์: ${settings.brand_voice}`);
  if (!isBlank(settings.banned_words)) lines.push(`คำต้องห้าม (ห้ามใช้): ${settings.banned_words}`);
  if (!isBlank(settings.fixed_hashtags)) {
    lines.push(`แฮชแท็กประจำ (ระบบจะเติมให้เอง ไม่ต้องใส่ซ้ำ): ${settings.fixed_hashtags}`);
  }
  return lines.length ? lines.join("\n") : "ไม่มีข้อกำหนดเพิ่มเติม";
}

// system prompt คงที่ (ช่วยให้ prompt caching ทำงาน) ส่วนข้อมูลที่เปลี่ยนทุกคลิปอยู่ใน user message
function buildCaptionRequest(row, settings, systemPrompt) {
  const userMessage = [
    `ชื่อไฟล์: ${text(row.file_name)}`,
    `บรีฟคลิป:\n${text(row.brief)}`,
    `ข้อกำหนดของแบรนด์:\n${describeBrandRules(settings)}`,
  ].join("\n\n");

  return {
    model: CLAUDE_MODEL,
    max_tokens: CLAUDE_MAX_TOKENS,
    output_config: {
      effort: CLAUDE_EFFORT,
      format: { type: "json_schema", schema: CAPTION_SCHEMA },
    },
    fallbacks: "default",
    system: systemPrompt,
    messages: [{ role: "user", content: userMessage }],
  };
}

function firstTextBlock(response) {
  const blocks = Array.isArray(response && response.content) ? response.content : [];
  const block = blocks.find((item) => item && item.type === "text");
  return block ? block.text : "";
}

// อ่านคำตอบของ Claude แบบระวัง: เช็ก error, refusal และ max_tokens ก่อนอ่านเนื้อหา
function parseCaptionResponse(response) {
  if (!response || response.error) {
    return { ok: false, error: "เรียก Claude ไม่สำเร็จ ตรวจ API key และยอดเครดิต" };
  }
  if (response.stop_reason === "refusal") {
    return { ok: false, error: "Claude ปฏิเสธการเขียนแคปชันนี้ ลองปรับบรีฟ" };
  }
  if (response.stop_reason === "max_tokens") {
    return { ok: false, error: "คำตอบของ Claude ยาวเกินกำหนด ลองย่อบรีฟ" };
  }
  let parsed;
  try {
    parsed = JSON.parse(firstTextBlock(response));
  } catch (parseError) {
    return { ok: false, error: "อ่านผลจาก Claude ไม่ได้ (JSON ไม่ถูกต้อง)" };
  }
  const missing = CAPTION_SCHEMA.required.filter((field) => isBlank(parsed[field]));
  if (missing.length) {
    return { ok: false, error: `Claude ไม่ได้ส่งช่อง ${missing.join(", ")}` };
  }
  return { ok: true, captions: parsed };
}

function appendIfMissing(body, addition) {
  const base = text(body);
  if (isBlank(addition) || base.includes(addition)) return base;
  return base ? `${base}\n\n${addition}` : addition;
}

function appendHashtags(body, hashtags) {
  let result = text(body);
  for (const tag of text(hashtags).split(/\s+/).filter(Boolean)) {
    result = result.includes(tag) ? result : `${result} ${tag}`.trim();
  }
  return result;
}

// เติม #Shorts และแฮชแท็กประจำ แล้วตัดความยาวให้อยู่ในขีดจำกัด
function finalizeCaptions(captions, settings) {
  const fixed = text(settings.fixed_hashtags);
  const ytDescription = appendHashtags(captions.yt_description, fixed);
  return {
    yt_title: truncateChars(captions.yt_title, LIMITS.yt_title),
    yt_description: truncateChars(appendIfMissing(ytDescription, SHORTS_TAG), LIMITS.yt_description),
    ig_caption: truncateChars(appendHashtags(captions.ig_caption, fixed), LIMITS.ig_caption),
    tt_caption: truncateChars(appendHashtags(captions.tt_caption, fixed), LIMITS.tt_caption),
    fb_caption: truncateChars(appendHashtags(captions.fb_caption, fixed), LIMITS.fb_caption),
  };
}

// ข้อมูลที่จะเขียนกลับลงแถวเดิม (จับคู่ด้วยคอลัมน์ id)
function captionRowUpdate(row, result, settings, nowMs) {
  const update = { id: row.id, updated_at: formatBangkok(nowMs) };
  if (!result.ok) {
    update.status = STATUS.FAILED;
    update.error = result.error;
    return update;
  }
  Object.assign(update, finalizeCaptions(result.captions, settings));
  update.status = STATUS.REVIEW;
  update.error = "";
  return update;
}

if (typeof module !== "undefined") {
  module.exports = {
    LIMITS,
    CLAUDE_MODEL,
    selectRowsForCaption,
    buildCaptionRequest,
    parseCaptionResponse,
    finalizeCaptions,
    captionRowUpdate,
  };
}
