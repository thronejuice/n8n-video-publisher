# เอกสารออกแบบ: Multi-platform video publisher ด้วย n8n

ระบบโพสต์คลิปสั้นแนวตั้ง 9:16 คลิปเดียวไปที่ YouTube Shorts, Instagram Reels, TikTok และ Facebook Reels ผู้ใช้มีคนเดียว และมีบัญชีแพลตฟอร์มละ 1 บัญชี วิธีติดตั้งอยู่ใน [README](../README.md)

## 1. ภาพรวม

```
┌──────────── Google Drive ────────────┐     ┌──────── Google Sheets ────────┐
│ inbox/   ← ผู้ใช้วางคลิป              │     │ queue    : 1 แถว = 1 คลิป     │
│ posted/YYYY-MM/ ← ระบบย้ายคลิปที่โพสต์ครบ │     │ settings : น้ำเสียง แฮชแท็ก ค่าแพลตฟอร์ม │
│ backups/ ← workflow JSON รายสัปดาห์    │     └───────────────┬───────────────┘
└──────────────────┬───────────────────┘                     │
                   │                                         │
        ┌──────────▼─────────── n8n (Docker บน Ubuntu, localhost:5678) ──────────┐
        │ 1 Intake (5 นาที)  2 Caption (5 นาที)  3 Publisher (15 นาที)              │
        │ 4 Error handler (เมื่อ workflow พัง)    5 Backup (อาทิตย์ 03:00)          │
        └──────┬──────────────────┬──────────────────────┬──────────────────────┘
               │                  │                      │
        Claude Sonnet 5.5     Upload-Post API        Telegram bot
        (เขียนแคปชันไทย)    (YT / IG / TT / FB)     (แจ้งเตือน)
```

- **คิวงาน** คือ Google Sheets ผู้ใช้ทั้งดูและแก้ได้โดยไม่ต้องเปิด n8n
- **การโพสต์** ทั้ง 4 แพลตฟอร์มผ่าน Upload-Post ที่เดียว
- **n8n** รันบนเครื่องส่วนตัว และรับการเชื่อมต่อจาก localhost เท่านั้น ทุก workflow เป็นแบบ schedule ที่ดึงข้อมูลออกไปเอง จึงไม่ต้องมี webhook ขาเข้า โดเมน หรือ tunnel ส่วน Google OAuth ก็ redirect กลับมาที่ `localhost` ได้

## 2. การตัดสินใจหลัก

| # | เรื่อง | เลือก | เหตุผล |
| --- | --- | --- | --- |
| Q1–Q3 | ผู้ใช้และบัญชี | 1 คน, แพลตฟอร์มละ 1 บัญชี | ไม่ต้องมีระบบสิทธิ์หรือหลาย profile |
| Q4–Q5 | รูปแบบคลิป | คลิปสั้น 9:16 คลิปเดียวใช้ทุกแพลตฟอร์ม | ไม่ต้องตัดต่อหรือแปลงไฟล์ใน n8n |
| Q8 | คิวงาน | Google Sheets | แก้ได้จากมือถือ เห็นสถานะทันที ไม่ต้องดูแลฐานข้อมูล |
| Q9, Q16 | วิธีโพสต์ | Upload-Post ทั้ง 4 แพลตฟอร์ม | YouTube API ของโปรเจกต์ที่ยังไม่ผ่าน audit จะบังคับให้คลิปเป็น private ส่วน TikTok/IG API ต้องขออนุมัติแอป |
| Q10–Q11 | การอนุมัติ | AI เขียนแคปชัน แล้วคนตรวจก่อนตั้ง `ready` | กันข้อความผิดพลาดหลุดออกไปสาธารณะ |
| Q12–Q15 | AI | Claude Sonnet 5.5 เขียนภาษาไทยจากบรีฟเท่านั้น | ไม่ต้องส่งวิดีโอให้ AI ดู ต้นทุนต่ำ และไม่แต่งข้อเท็จจริงเพิ่ม |
| Q17, Q24 | เวลาโพสต์ | คอลัมน์ `publish_at` ตรวจทุก 15 นาที เขตเวลา Asia/Bangkok ทุกชั้น | กันโพสต์คลาดเวลา 7 ชั่วโมงจาก UTC |
| Q18 | เลือกแพลตฟอร์ม | ช่องติ๊ก `yt`/`ig`/`tt`/`fb` ต่อแถว | บางคลิปไม่เหมาะกับบางแพลตฟอร์ม |
| Q19–Q20 | ความล้มเหลว | ลองใหม่สูงสุด 3 ครั้ง เฉพาะแพลตฟอร์มที่ยังไม่มีลิงก์ แล้วจบที่ `partial` | ไม่โพสต์ซ้ำในแพลตฟอร์มที่สำเร็จแล้ว |
| Q21 | แจ้งเตือน | Telegram | ฟรี เร็ว และใช้บนมือถือ |
| Q22 | การรับคลิป | ดึงอัตโนมัติจากโฟลเดอร์ `inbox` | ผู้ใช้แค่ลากไฟล์ใส่ Drive |
| Q23 | ค่าเริ่มต้นแพลตฟอร์ม | YT public / ไม่ใช่เนื้อหาเด็ก / #Shorts; TT public เปิด comment/duet/stitch; IG Reels ขึ้น feed; FB Reels เผยแพร่ทันที | แก้ได้ในแท็บ `settings` |
| Q25–Q26 | หลังโพสต์ | ย้ายไฟล์ไป `posted/YYYY-MM` | `inbox` เหลือเฉพาะงานที่ค้าง |
| Q27–Q29 | ที่รัน | เครื่อง Ubuntu ส่วนตัว + Docker Compose | ไม่มีค่าเซิร์ฟเวอร์ |
| Q30 | เครื่องดับ | ไม่ทำระบบตามโพสต์ที่พลาด | เครื่องเปิดตลอด และ Publisher จะเก็บแถวที่เลยเวลาไปแล้วเองในรอบถัดไป |
| Q31 | สำรองข้อมูล | export workflow ขึ้น Drive ทุกสัปดาห์ ผู้ใช้เก็บ `N8N_ENCRYPTION_KEY` เอง | กู้คืนได้ถ้าเครื่องเสีย |
| Q32 | ที่เก็บโค้ด | repo ส่วนตัวใหม่ | แยกจากโปรเจกต์อื่น |

## 3. ข้อมูล

### 3.1 แท็บ `queue`

| คอลัมน์ | ใครเขียน | หมายเหตุ |
| --- | --- | --- |
| `id` | Intake | `VID-YYYYMMDD-<6 ตัวท้ายของ file id>` ใช้เป็น key ในการอัปเดตแถว |
| `drive_file_id`, `file_name` | Intake | ใช้กันการสร้างแถวซ้ำ และใช้ดาวน์โหลดไฟล์ |
| `brief` | ผู้ใช้ | Caption จะทำงานกับแถวนี้เมื่อบรีฟไม่ว่าง |
| `publish_at` | ผู้ใช้ | รับได้ทั้งวันที่ของชีต, `YYYY-MM-DD HH:mm`, `DD/MM/YYYY HH:mm` (ใช้ปี พ.ศ. ได้) หรือ ISO ที่มี timezone |
| `yt`, `ig`, `tt`, `fb` | Intake ติ๊กครบ / ผู้ใช้แก้ | ช่องติ๊ก |
| `status` | ระบบ + ผู้ใช้ | ดูหัวข้อ 3.3 |
| `yt_title`, `yt_description`, `ig_caption`, `tt_caption`, `fb_caption` | Caption / ผู้ใช้แก้ | ตัดตามขีดจำกัดของแพลตฟอร์ม (100 / 5000 / 2200 / 2200 ตัวอักษร) ส่วน `fb_caption` ตัดที่ 2200 |
| `yt_url`, `ig_url`, `tt_url`, `fb_url` | Publisher | มีค่าแล้ว = แพลตฟอร์มนั้นจะไม่ถูกโพสต์อีก |
| `attempts` | Publisher | +1 ทุกครั้งที่ล็อกแถวเพื่อโพสต์ |
| `error` | ทุก workflow | ข้อผิดพลาดล่าสุด เป็นภาษาไทย |
| `updated_at` | ทุก workflow | เวลาไทย |

### 3.2 แท็บ `settings` (key | value | note)

ทุก workflow อ่านแท็บนี้ใหม่ทุกรอบ จึงเปลี่ยนค่าได้โดยไม่ต้องแก้ workflow ค่าทั้งหมดอยู่ใน [sheets/settings.csv](../sheets/settings.csv):

- แคปชัน: `brand_voice`, `banned_words`, `fixed_hashtags`, `caption_batch_size`
- YouTube: `yt_privacy`, `yt_made_for_kids`, `yt_category_id`
- Instagram: `ig_share_to_feed`
- TikTok: `tt_privacy`, `tt_disable_comment`, `tt_disable_duet`, `tt_disable_stitch`
- Facebook: `fb_video_state`
- การลองใหม่: `max_attempts` (3), `poll_timeout_minutes` (20), `stuck_minutes` (150)

### 3.3 สถานะ

```
new ──(Caption สำเร็จ)──► review ──(ผู้ใช้ตรวจแล้ว)──► ready ──(ถึง publish_at)──► posting
 │                                                    ▲                        │
 └──(Caption พัง)──► failed                            └── ยังไม่ครบ, ยังลองได้ ◄──┤
                                                                               ├──► done     ครบทุกแพลตฟอร์มที่ติ๊ก
                                                                               ├──► partial  ลองครบแล้ว ได้บางแพลตฟอร์ม
                                                                               └──► failed   ลองครบแล้ว ไม่ได้เลย
```

- แถวที่ข้อมูลไม่ครบหรือ `publish_at` อ่านไม่ออกจะถูกตั้งเป็น `failed` พร้อมเหตุผล ไม่ปล่อยค้างใน `ready`
- แถวที่ค้างใน `posting` นานเกิน `stuck_minutes` (เช่น n8n ถูกปิดกลางคัน) จะถูกตั้งเป็น `failed` ค่านี้ต้องมากกว่า 4 × (10 + `poll_timeout_minutes`) เพราะการส่งไฟล์ (สูงสุด 10 นาที) และรอผลครบ 4 แพลตฟอร์มอาจใช้เวลาถึง 120 นาที
- ผู้ใช้กู้แถวที่ล้มเหลวได้โดยตั้ง `attempts` เป็น 0 แล้วตั้ง `status` เป็น `ready`

## 4. Workflow

ทุก workflow ตั้งเขตเวลา Asia/Bangkok และส่ง error ไปที่ workflow 4 ตรรกะทั้งหมดอยู่ใน `src/lib/*.js` และถูกฝังลงใน Code node ตอน build จึงทดสอบนอก n8n ได้

### 4.1 Intake (ทุก 5 นาที)

1. อ่านรายชื่อไฟล์ใน `inbox` และอ่านแถวใน `queue`
2. เก็บเฉพาะไฟล์วิดีโอที่ยังไม่มี `drive_file_id` อยู่ในชีต
3. เพิ่มแถวใหม่ (`status = new`, ติ๊กครบทั้ง 4 แพลตฟอร์ม, `attempts = 0`)
4. แจ้ง Telegram ว่ามีคลิปใหม่และให้กรอกบรีฟ

### 4.2 Caption (ทุก 5 นาที)

1. เลือกแถวที่ `status = new` และมีบรีฟ ไม่เกิน `caption_batch_size` แถว
2. เรียก Claude ทีละแถว (ดูหัวข้อ 5)
3. ต่อท้ายด้วย `fixed_hashtags` และ `#Shorts` (เฉพาะ YouTube) แล้วตัดความยาว
4. เขียนกลับลงชีต: สำเร็จเป็น `review`, ไม่สำเร็จเป็น `failed` พร้อมเหตุผล
5. แจ้ง Telegram

### 4.3 Publisher (ทุก 15 นาที)

1. **เก็บกวาด**: ตั้งแถวที่ `publish_at` ผิดรูปแบบ หรือค้างใน `posting` นานเกินไป เป็น `failed` และแจ้งเตือน
2. **เลือก 1 แถว**: แถว `ready` ที่ `publish_at ≤ ตอนนี้` และถึงเวลาก่อนแถวอื่น ทำครั้งละ 1 คลิปเพื่อไม่ให้การทำงานซ้อนกัน
3. **ตรวจ**: ต้องมีไฟล์ มีแคปชันของแพลตฟอร์มที่ติ๊ก และยังเหลือแพลตฟอร์มที่ต้องโพสต์ ถ้าไม่ผ่าน ตั้งเป็น `failed` หรือ `done`
4. **ล็อก**: ตั้ง `status = posting` และ `attempts + 1` ก่อนเริ่มอัปโหลด
5. **อัปโหลดทีละแพลตฟอร์ม**: ดาวน์โหลดไฟล์จาก Drive ครั้งเดียว แล้วส่งไป `POST /api/upload` แบบ `async_upload` พร้อม `Idempotency-Key = <id>-<แพลตฟอร์ม>-<attempts>` เพื่อกันโพสต์ซ้ำเมื่อ request ถูกส่งซ้ำในรอบเดียวกัน
6. **รอผล**: ถาม `GET /api/uploadposts/status` ทุก 30 วินาที จนได้สถานะสุดท้าย หรือรอเกิน `poll_timeout_minutes`
7. **สรุป** (`computeFinalState`): ใส่ลิงก์ของแพลตฟอร์มที่สำเร็จ แล้วเลือกสถานะเป็น `done`, `ready` (ลองใหม่รอบหน้า), `partial` หรือ `failed`
8. **เขียนกลับ + แจ้ง Telegram**: ถ้าเป็น `done` ให้ย้ายไฟล์ไป `posted/YYYY-MM` (สร้างโฟลเดอร์ถ้ายังไม่มี)

**กันโพสต์ซ้ำ**: ถ้ารอผลจนหมดเวลา หรือได้สถานะที่ไม่รู้จัก ระบบจะถือว่า "อาจโพสต์ไปแล้ว" และใส่ลิงก์แทนเป็น `upload-post:<request_id>` เพราะโพสต์ซ้ำในบัญชีจริงแก้ยากกว่าการให้ผู้ใช้ไปตรวจใน dashboard

### 4.4 Error handler

เมื่อ workflow ใดพังโดยไม่ได้จัดการ (เช่น token Google หมดอายุ) workflow นี้จะส่งชื่อ workflow, node และข้อความผิดพลาดไปที่ Telegram

ต้อง Publish workflow นี้ด้วย n8n ไม่รัน error workflow ที่ยังไม่ Publish และบันทึกไว้ใน log เท่านั้น (ทดสอบแล้วบน 2.50.16)

### 4.5 Backup (อาทิตย์ 03:00)

ดึงทุก workflow ผ่าน n8n API แล้วอัปโหลดเป็นไฟล์ JSON ไปที่ `backups` ไฟล์นี้ไม่มีค่า secret ของ credentials เพราะ n8n เก็บแยกและเข้ารหัสด้วย `N8N_ENCRYPTION_KEY`

## 5. Claude

- **Model**: `claude-sonnet-5-5`, `effort: medium`, `max_tokens: 4000`
- **รูปแบบผลลัพธ์**: บังคับด้วย structured outputs (`output_config.format` แบบ JSON schema) ที่มีฟิลด์ `yt_title`, `yt_description`, `ig_caption`, `tt_caption` และ `fb_caption` ไม่ใช้ forced tool choice เพราะ Sonnet 5.5 ไม่รองรับ
- **Server-side fallback**: เปิดไว้ (`anthropic-beta: server-side-fallback-2026-07-01`, `fallbacks: "default"`) ถ้าโมเดลปฏิเสธคำขอ API จะส่งต่อให้โมเดลสำรองเอง
- **System prompt** ([prompts/caption-system.md](../prompts/caption-system.md)): เขียนภาษาไทย ใช้เฉพาะข้อเท็จจริงในบรีฟ ทำตาม `brand_voice` ห้ามใช้ `banned_words` และไม่ใส่แฮชแท็กประจำหรือ #Shorts เอง (ระบบต่อท้ายให้)
- **การจัดการผล**: ถ้าได้ error, refusal, หรือ `max_tokens` หรือ JSON ไม่ครบ แถวจะถูกตั้งเป็น `failed` พร้อมเหตุผลภาษาไทย ไม่เขียนแคปชันครึ่ง ๆ กลาง ๆ ลงชีต

## 6. Upload-Post

| แพลตฟอร์ม | ฟิลด์ที่ส่ง |
| --- | --- |
| ทุกแพลตฟอร์ม | `user`, `platform[]`, `video`, `title`, `async_upload=true` |
| YouTube | `title` = `yt_title`, `description`, `privacyStatus`, `selfDeclaredMadeForKids`, `categoryId` |
| Instagram | `title` = `ig_caption`, `media_type=REELS`, `share_to_feed` |
| TikTok | `title` = `tt_caption`, `privacy_level`, `disable_comment`, `disable_duet`, `disable_stitch` |
| Facebook | `title` = `fb_caption` ตัดที่ 255 ตัวอักษร, `facebook_description` = `fb_caption`, `facebook_page_id`, `facebook_media_type=REELS`, `video_state` |

ชื่อฟิลด์อ้างอิงจาก SDK ทางการ (`upload-post` บน npm) และ community node `n8n-nodes-upload-post` ฟิลด์ของ Facebook อ้างอิงจาก[เอกสาร API](https://docs.upload-post.com/api/upload-video) ส่วนรูปแบบผลลัพธ์ของแต่ละแพลตฟอร์มไม่มีเอกสาร โค้ดจึงอ่านได้หลายรูปแบบ (`results[platform]` หรือ `platforms[]`) สิ่งที่ต้องตรวจเมื่อใช้งานจริงครั้งแรกมีอยู่ในหัวข้อ 8

## 7. ความปลอดภัย

- **n8n**: เปิดที่ `127.0.0.1:5678` เท่านั้น
- **ค่า secret**: อยู่ใน credentials ของ n8n ที่เข้ารหัสแล้ว และใน `.env` ซึ่งไม่ถูก commit
- **`.env`**: เก็บแค่ ID ของชีต โฟลเดอร์ และ chat ไม่มี API key
- **`N8N_BLOCK_ENV_ACCESS_IN_NODE=false`**: ทำให้ expression อ่านค่า ID จาก `.env` ได้ ยอมรับได้เพราะมีผู้ใช้คนเดียว และไม่มีใครอื่นแก้ workflow ได้
- **Google OAuth**: ขอสิทธิ์เฉพาะ Drive และ Sheets และกด Publish app เพื่อไม่ให้ token หมดอายุทุก 7 วัน

## 8. การทดสอบ

| ระดับ | ทดสอบอะไร | ผล |
| --- | --- | --- |
| Unit (`npm test`) | อ่านเวลาไทย, การกันแถวซ้ำ, request/response ของ Claude, การเลือกแถว, ฟิลด์ Upload-Post, การสรุปสถานะ, ข้อความแจ้งเมื่อ workflow พัง | 35/35 ผ่าน |
| E2E (`test/e2e/run.sh`) | รัน workflow 1–5 ใน n8n จริง โดยแทน Google/Telegram/n8n API ด้วยข้อมูลจำลอง และแทน Upload-Post/Anthropic ด้วย mock server | 34/34 ผ่านบน n8n 2.50.16 ส่วน Docker `n8nio/n8n:3.6.8` ทดสอบแค่ workflow 1–3 ก่อนเพิ่ม Facebook (28/28 ผ่าน) |
| Docker Compose | `docker compose up` ด้วยไฟล์จริง, import, ผูก credential ตามชื่อ, เปิด editor | ผ่าน |

**ยังไม่ได้ทดสอบ**:

- การเรียกบริการจริง (Google, Telegram, Upload-Post, Anthropic)
- workflow 4 และ 5 บน n8n 3.6.8
- การดึง workflow ผ่าน n8n API จริงใน workflow 5
- รูปแบบผลลัพธ์จริงของ endpoint สถานะของ Upload-Post

ทั้งหมดนี้ให้ทดสอบตามขั้นตอนที่ 8 ใน README ก่อนเปิดใช้งาน

## 9. สิ่งที่ตั้งใจไม่ทำ

- หลายบัญชีหรือหลายผู้ใช้
- ปรับขนาดหรือตัดต่อวิดีโอ
- AI ดูเนื้อหาวิดีโอ
- ตามโพสต์ที่พลาดตอนเครื่องดับ: Publisher จะเก็บแถวที่เลยเวลาแล้วในรอบถัดไปอยู่แล้ว แต่ไม่ได้ปรับเวลาให้
- ดึงสถิติยอดวิวกลับมา
