# n8n-video-publisher

ระบบโพสต์คลิปสั้นแนวตั้ง (9:16) **คลิปเดียวไปที่ YouTube Shorts, Instagram Reels, TikTok และ Facebook Reels** ด้วย n8n ที่รันบนเครื่อง Ubuntu ของคุณเอง

- วางไฟล์วิดีโอในโฟลเดอร์ Google Drive แล้วระบบจะสร้างแถวในชีตให้
- กรอกบรีฟ แล้ว Claude จะเขียนแคปชันภาษาไทยแยกตามแพลตฟอร์ม
- ตรวจแคปชัน เปลี่ยนสถานะเป็น `ready` แล้วระบบจะโพสต์ผ่าน Upload-Post ตามเวลาที่ตั้งไว้
- แจ้งผลทุกขั้นตอนทาง Telegram

รายละเอียดการออกแบบและเหตุผลของแต่ละการตัดสินใจอยู่ใน [docs/design.md](docs/design.md)

![Publisher workflow](docs/publisher-workflow.png)

## สิ่งที่ต้องมี

| สิ่งที่ต้องมี | ใช้ทำอะไร |
| --- | --- |
| เครื่อง Ubuntu ที่เปิดไว้ตลอด พร้อม Docker Engine และ Docker Compose | รัน n8n |
| บัญชี Google | Google Sheets (คิวงาน) และ Google Drive (เก็บไฟล์) |
| บัญชี [Upload-Post](https://upload-post.com) ที่ผูก YouTube, Instagram (Business หรือ Creator), TikTok และ Facebook (ต้องมี Page) ไว้ใน profile เดียวกัน | โพสต์คลิป |
| API key ของ Anthropic (Claude) | เขียนแคปชัน |
| Telegram bot | แจ้งเตือน |

## ติดตั้ง

**ทางลัด:** สคริปต์นี้ทำขั้นตอนที่ 1, 2 และ 5 ให้ในคำสั่งเดียว (ติดตั้ง Docker ถ้ายังไม่มี, สร้าง `.env` พร้อมกุญแจ, เปิด n8n) แล้วทำต่อจากขั้นตอนที่ 3:

```bash
git clone https://github.com/thronejuice/n8n-video-publisher.git && cd n8n-video-publisher && bash scripts/install-ubuntu.sh
```

หลังกรอก ID ใน `.env` แล้ว ให้รัน `bash scripts/install-ubuntu.sh` อีกครั้ง เพื่อให้ n8n อ่านค่าใหม่ (สคริปต์ไม่ทับ `.env` เดิม)

### 1. ติดตั้ง Docker บน Ubuntu

ทำตาม [คู่มือของ Docker](https://docs.docker.com/engine/install/ubuntu/) แล้วตรวจว่าใช้งานได้:

```bash
docker compose version
```

### 2. ดาวน์โหลดโปรเจกต์และตั้งค่า `.env`

```bash
git clone https://github.com/thronejuice/n8n-video-publisher.git
```

```bash
cd n8n-video-publisher && cp .env.example .env
```

สร้างกุญแจเข้ารหัส แล้วใส่ค่าที่ได้ใน `N8N_ENCRYPTION_KEY` ในไฟล์ `.env`:

```bash
openssl rand -hex 32
```

> จดกุญแจนี้เก็บไว้ในที่ปลอดภัย ถ้ากุญแจหาย credentials ทั้งหมดใน n8n จะใช้ไม่ได้

ค่าอื่นใน `.env` จะกรอกในขั้นตอนถัดไป

### 3. เตรียม Google Sheets และ Google Drive

1. สร้าง Google Sheet ใหม่ที่มี 2 แท็บ ชื่อ `queue` และ `settings` (ชื่อต้องตรงตัว)
2. แท็บ `queue`: วางหัวคอลัมน์จาก [sheets/queue-header.csv](sheets/queue-header.csv) ลงในแถวแรก
3. แท็บ `settings`: นำเข้า [sheets/settings.csv](sheets/settings.csv) (File → Import → Upload → Replace current sheet) แล้วแก้คอลัมน์ `value` ตามต้องการ
4. ตั้งเขตเวลาของชีตเป็น **(GMT+07:00) Bangkok** ที่ File → Settings ขั้นตอนนี้สำคัญ เพราะระบบอ่าน `publish_at` ตามเขตเวลาของชีต
5. เลือกคอลัมน์ `yt`, `ig`, `tt` และ `fb` แล้วเปลี่ยนเป็นช่องติ๊กที่ Insert → Checkbox
6. ใน Google Drive สร้าง 3 โฟลเดอร์:
   - `inbox` สำหรับวางคลิปใหม่
   - `posted` ระบบจะย้ายคลิปที่โพสต์ครบแล้วมาไว้ที่นี่ แยกตามเดือน
   - `backups` สำหรับไฟล์สำรอง workflow
7. ใส่ ID ลงใน `.env`:
   - `SHEET_ID` คือส่วนของ URL ชีตที่อยู่ระหว่าง `/d/` กับ `/edit`
   - `DRIVE_INBOX_FOLDER_ID`, `DRIVE_POSTED_FOLDER_ID` และ `DRIVE_BACKUP_FOLDER_ID` คือส่วนท้ายของ URL ของแต่ละโฟลเดอร์

### 4. เตรียม Upload-Post และ Telegram

- **Upload-Post**:
  1. สร้าง profile แล้วเชื่อม YouTube, Instagram, TikTok และ Facebook เข้ากับ profile นั้น
  2. ใส่ชื่อ profile ใน `UPLOAD_POST_USER`
  3. ใส่ ID ของ Facebook Page ใน `FACEBOOK_PAGE_ID` ระบบโพสต์ลง Page เท่านั้น ไม่โพสต์ลงโปรไฟล์ส่วนตัว ถ้าปักหมุด Page ไว้ใน profile ของ Upload-Post คลิปจะไปที่ Page นั้นแทนค่านี้
  4. สร้าง API key ใน dashboard แล้วเก็บไว้ใช้ในขั้นตอนที่ 6
- **Telegram**:
  1. คุยกับ [@BotFather](https://t.me/BotFather) เพื่อสร้าง bot แล้วเก็บ token ไว้
  2. ส่งข้อความหา bot ของคุณ 1 ข้อความ
  3. เปิด `https://api.telegram.org/bot<TOKEN>/getUpdates` ในเบราว์เซอร์ แล้วนำค่า `chat.id` ที่เห็นไปใส่ใน `TELEGRAM_CHAT_ID`

### 5. เปิด n8n

```bash
docker compose up -d
```

เปิด <http://localhost:5678> แล้วสร้างบัญชีเจ้าของ (owner)

n8n รับการเชื่อมต่อจากเครื่องนี้เท่านั้น (`127.0.0.1`) จึงไม่ต้องมีโดเมน และไม่ต้องเปิดพอร์ตออกอินเทอร์เน็ต

### 6. สร้าง credentials ตั้งชื่อให้ตรงตามตาราง

workflow อ้างถึง credential ด้วยชื่อ ถ้าสร้าง credential ด้วยชื่อตรงตามตารางนี้ **ก่อน import** n8n จะผูก credential ให้ทุก node เอง (ทดสอบแล้วกับ n8n 3.6.8)

สร้างได้ที่ Overview → Credentials → Create credential

| ชื่อ (ต้องตรงตัว) | ประเภท | ค่าที่กรอก |
| --- | --- | --- |
| `Google Sheets account` | Google Sheets OAuth2 API | Client ID และ Client Secret (ดูหัวข้อถัดไป) |
| `Google Drive account` | Google Drive OAuth2 API | Client ID และ Client Secret ชุดเดียวกัน |
| `Telegram account` | Telegram API | token จาก BotFather |
| `Anthropic API key` | Header Auth | Name: `x-api-key`, Value: API key ของ Anthropic |
| `Upload-Post API key` | Header Auth | Name: `Authorization`, Value: `Apikey <API key ของคุณ>` |
| `n8n account` | n8n API | API key จาก Settings → n8n API, Base URL: `http://127.0.0.1:5678/api/v1` (ห้ามใช้ `localhost` เพราะ n8n จะต่อผ่าน IPv6 แล้วเชื่อมไม่ได้) |

**สร้าง Google OAuth client** (ใช้ชุดเดียวกันทั้ง Sheets และ Drive)

1. ที่ [Google Cloud Console](https://console.cloud.google.com/) สร้างโปรเจกต์ใหม่ แล้วเปิดใช้ **Google Drive API** และ **Google Sheets API**
2. ตั้งค่า OAuth consent screen แบบ External แล้วเพิ่มอีเมลของคุณเป็น test user
3. สร้าง OAuth client ID ประเภท **Web application** ที่มี Authorized redirect URI เป็น `http://localhost:5678/rest/oauth2-credential/callback`
4. กรอก Client ID และ Client Secret ใน credential ทั้งสองตัว แล้วกด Sign in with Google

> ถ้า consent screen อยู่ในโหมด Testing, Google จะให้ token หมดอายุทุก 7 วัน แล้ว workflow จะเริ่มพัง วิธีแก้คือกด **Publish app** ในหน้า consent screen สำหรับการใช้คนเดียวไม่ต้องผ่านการตรวจของ Google แค่ต้องกดยืนยันผ่านหน้าเตือนตอน sign in

### 7. Import workflow

```bash
docker compose exec n8n n8n import:workflow --separate --input=/import
```

คำสั่งนี้จะสร้าง 5 workflow ให้เปิดดูว่าทุก node มี credential ผูกอยู่ ถ้า node ไหนมีคำเตือนสีแดง ให้เปิด node นั้นแล้วเลือก credential เอง

### 8. ทดสอบ แล้วเปิดใช้งาน

1. วางคลิปทดสอบใน `inbox` เปิด workflow **1 · Intake** แล้วกด **Execute workflow** ควรมีแถวใหม่ขึ้นในชีต
2. กรอก `brief` ในแถวนั้น แล้วรัน **2 · Caption** แคปชันจะถูกเขียนลงชีต และสถานะจะเปลี่ยนเป็น `review`
3. เตรียมโพสต์ทดสอบในแถวนั้น:
   - ติ๊กไว้แค่ 1 แพลตฟอร์มก่อน
   - ถ้าทดสอบ YouTube ให้ตั้ง `yt_privacy` เป็น `private` ในแท็บ `settings`
   - ถ้าทดสอบ Facebook ให้ตั้ง `fb_video_state` เป็น `DRAFT` คลิปจะเป็นฉบับร่างใน Page
   - ตั้ง `publish_at` เป็นเวลาที่ผ่านไปแล้ว และเปลี่ยนสถานะเป็น `ready`
   - รัน **3 · Publisher**
4. เมื่อทุกอย่างถูกต้องแล้ว ให้กด **Publish** (เปิดใช้งาน) ครบทั้ง 5 workflow โดยเริ่มจาก workflow 4 ถ้าไม่ Publish workflow 4 n8n จะไม่ส่งแจ้งเตือนเมื่อ workflow อื่นพัง

### 9. ปิดโหมด sleep

ระบบทำงานได้เฉพาะตอนที่เครื่องเปิดอยู่ ถ้าเป็นเครื่องที่ตั้งใจเปิดไว้ตลอด ให้ปิดโหมด sleep:

```bash
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

Docker จะเปิด n8n ให้เองทุกครั้งที่เครื่องบูต (`restart: unless-stopped`)

## การใช้งานประจำวัน

```
วางคลิปใน inbox ─► ระบบสร้างแถว (new) ─► กรอก brief + publish_at
   ─► AI เขียนแคปชัน (review) ─► ตรวจ/แก้แคปชัน แล้วตั้ง ready
   ─► ถึงเวลา ระบบโพสต์ (posting) ─► done / ลองใหม่อัตโนมัติ / partial / failed
```

Intake และ Caption ทำงานทุก 5 นาที Publisher ตรวจคิวทุก 15 นาทีและโพสต์ครั้งละ 1 คลิป

| คอลัมน์ | กรอกเอง | ความหมาย |
| --- | --- | --- |
| `brief` | ✅ | คลิปเกี่ยวกับอะไรและอยากเน้นอะไร ยิ่งละเอียด แคปชันยิ่งตรง |
| `publish_at` | ✅ | เวลาไทยในรูปแบบ `2026-12-25 18:00` |
| `yt` `ig` `tt` `fb` | ✅ | ติ๊กแพลตฟอร์มที่จะโพสต์ (ค่าเริ่มต้นคือติ๊กครบทั้ง 4) |
| `status` | ✅ เฉพาะการเปลี่ยนเป็น `ready` | `new` → `review` → `ready` → `posting` → `done` / `partial` / `failed` |
| `yt_title` … `fb_caption` | แก้ได้ | แคปชันที่ AI เขียน แก้ได้ก่อนตั้ง `ready` |
| `yt_url` `ig_url` `tt_url` `fb_url` | ❌ | ลิงก์โพสต์ ระบบจะไม่โพสต์ซ้ำในแพลตฟอร์มที่มีลิงก์แล้ว |
| `attempts` `error` `updated_at` | ❌ | จำนวนครั้งที่ลอง ข้อผิดพลาดล่าสุด และเวลาที่อัปเดตล่าสุด |

- **โพสต์ไม่ครบ**:
  - ระบบลองใหม่เองทุก 15 นาที (ค่าเริ่มต้นสูงสุด 3 ครั้ง) และลองเฉพาะแพลตฟอร์มที่ยังไม่มีลิงก์
  - ถ้าลองครบแล้วยังไม่สำเร็จ สถานะจะเป็น `partial` หรือ `failed`
  - แก้ปัญหาตามข้อความในคอลัมน์ `error` แล้วตั้ง `attempts` เป็น 0 และ `status` เป็น `ready` เพื่อลองใหม่
- **ลิงก์ที่ขึ้นต้นด้วย `upload-post:`**: Upload-Post รายงานว่าโพสต์แล้ว (หรือรอผลจนหมดเวลา) แต่ไม่ส่งลิงก์กลับมา ให้ตรวจใน dashboard ของ Upload-Post ระบบใส่ค่านี้ไว้เพื่อกันการโพสต์ซ้ำ
- **อยากโพสต์ซ้ำในแพลตฟอร์มที่โพสต์แล้ว**: ลบลิงก์ในคอลัมน์ `*_url` ของแพลตฟอร์มนั้นก่อน
- **เปลี่ยนน้ำเสียง แฮชแท็กประจำ หรือค่าของแต่ละแพลตฟอร์ม**: แก้ในแท็บ `settings` ได้เลย มีผลในรอบถัดไปโดยไม่ต้องแก้ workflow

## สำรองข้อมูล

- **ชีต**: Google เก็บประวัติให้แล้ว (File → Version history)
- **workflow**: workflow 5 จะ export ทุก workflow ขึ้นโฟลเดอร์ `backups` ทุกวันอาทิตย์ 03:00 (ไม่รวมค่า secret ของ credentials)
- **`N8N_ENCRYPTION_KEY` และ API key ต่าง ๆ**: เก็บเองในที่ปลอดภัย เช่น password manager

## แก้ไขตรรกะของ workflow

ไฟล์ใน `workflows/` สร้างจากโค้ดใน `src/lib/` และ `prompts/` ด้วยสคริปต์ จึงไม่ควรแก้ JSON ด้วยมือ หลังแก้โค้ดให้รันคำสั่งนี้ (ต้องใช้ Node.js 20 ขึ้นไป):

```bash
npm test && npm run build
```

จากนั้น import ซ้ำด้วยคำสั่งในขั้นตอนที่ 7:

- workflow เดิมจะถูกเขียนทับ เพราะ id คงที่
- credential จะถูกผูกให้ใหม่ตามชื่อ
- ต้องกด Publish workflow ที่เปิดใช้งานอยู่อีกครั้ง

| ไฟล์ | เนื้อหา |
| --- | --- |
| `src/lib/common.js` | ค่าคงที่ สถานะ การอ่านเวลาไทย และการอ่านชีต settings |
| `src/lib/intake.js` | สร้างแถวจากไฟล์ใหม่ |
| `src/lib/caption.js` | request ที่ส่งถึง Claude และการอ่านผล |
| `src/lib/publish.js` | เลือกคลิปที่ถึงเวลา ฟิลด์ของ Upload-Post การอ่านผล และการสรุปสถานะ |
| `src/lib/notify.js` | ข้อความ Telegram |
| `prompts/caption-system.md` | system prompt สำหรับเขียนแคปชัน |
| `scripts/build-workflows.mjs` | ประกอบ workflow JSON |
| `test/*.test.js` | unit test (`npm test`) |
| `test/e2e/` | ทดสอบใน n8n จริงกับ mock server (ต้องมี n8n ในเครื่อง ดูวิธีใช้ที่หัวไฟล์ `run.sh`) |

## ข้อจำกัดที่ควรรู้

- **รูปแบบผลลัพธ์ของ Upload-Post**: ฟิลด์ที่ส่งไปตรวจกับ SDK ทางการแล้ว แต่ยังไม่ได้ทดสอบกับบัญชีจริง ส่วนรูปแบบคำตอบของ endpoint สถานะไม่มีเอกสารละเอียด ระบบจึงอ่านแบบยืดหยุ่น ถ้าลิงก์ในชีตขึ้นต้นด้วย `upload-post:` บ่อย แปลว่าควรปรับฟังก์ชัน `findPlatformResult` ใน `src/lib/publish.js`
- **Facebook**: คลิปที่ยาวเกิน 90 วินาทีจะขึ้นเป็นวิดีโอธรรมดาของ Page ไม่ใช่ Reel เอกสารของ Upload-Post ไม่ได้บอกว่าฟิลด์ไหนเป็นแคปชันที่คนเห็น ระบบจึงส่งทั้ง `title` (ตัดที่ 255 ตัวอักษร) และ `facebook_description` (แคปชันเต็ม) ให้ตรวจแคปชันในโพสต์แรก
- **Claude**: ใช้ `claude-sonnet-5-5` และเปิด server-side fallback ไว้ ถ้าคำขอถูกปฏิเสธ (refusal) API จะส่งต่อให้โมเดลสำรองเอง ถ้าไม่ต้องการ ให้ลบ `fallbacks` และ header `anthropic-beta` ออกจาก `scripts/build-workflows.mjs`
- **ยังไม่ได้ทดสอบกับบริการจริง**: ทดสอบแล้วด้วย unit test และ n8n จริงที่ต่อกับ mock server แต่ยังไม่ได้ยิง Google, Telegram, Upload-Post หรือ Anthropic จริง ส่วน workflow 4 (Error handler) และ 5 (Backup) ทดสอบบน n8n 2.50.16 แล้ว แต่ยังไม่ได้รันบน 3.6.8 ให้ทดสอบตามขั้นตอนที่ 8 ก่อนเปิดใช้งาน
