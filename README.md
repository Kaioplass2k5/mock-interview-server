# MockInterview AI - REST API Server

Backend REST API cho ứng dụng di động **MockInterview AI**, xây dựng bằng **Node.js (>=18)**, **Express**, **MongoDB (Mongoose)** và **OpenAI API (`gpt-4o-mini`)** với cơ chế Key Rotation, trích xuất PDF CV (`pdf-parse`) & RAM Caching.

## Cấu trúc thư mục

```text
mock-interview-server/
├── config/
│   └── db.js                 # Kết nối MongoDB Atlas
├── middleware/
│   └── auth.js               # Xác thực header x-app-secret
├── models/
│   ├── User.js               # Schema người dùng (XP, Rank, Streak, Badges, Avg Score)
│   ├── InterviewHistory.js   # Schema lịch sử phỏng vấn (Điểm vòng, 6 trục Radar, Offer Letter)
│   └── Roadmap.js            # Schema lộ trình luyện phỏng vấn 14 ngày
├── routes/
│   ├── aiRoutes.js           # POST /api/ai/generate
│   ├── userRoutes.js         # Auth, cập nhật tiến độ, bảng xếp hạng Top 15
│   ├── interviewRoutes.js    # CRUD lịch sử phỏng vấn & tự tính lại averageScore
│   └── roadmapRoutes.js      # Lấy, lưu/ghi đè lộ trình 14 ngày & toggle ngày (+XP)
├── services/
│   └── geminiProxy.js        # Proxy gọi OpenAI gpt-4o-mini (Key Rotation + pdf-parse + 30m RAM Cache)
├── .env.example              # Mẫu biến môi trường
├── .gitignore
├── package.json
├── README.md
└── server.js                 # Entry point Express
```

---

## 1. Hướng dẫn chạy Local

### Yêu cầu
- **Node.js >= 18.0.0** (sử dụng `fetch` native, không dùng `node-fetch`).
- Tài khoản **MongoDB Atlas** (hoặc MongoDB local).
- Ít nhất 1 **OpenAI API Key** (khuyến nghị 2–3 key để kích hoạt Key Rotation khi gặp lỗi `429`).

### Các bước cài đặt

```bash
# 1. Cài đặt dependencies
npm install

# 2. Tạo file .env từ mẫu
cp .env.example .env
```

Mở file `.env` và điền thông tin:

```env
PORT=5000
NODE_ENV=development
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/mock_interview_ai?retryWrites=true&w=majority
OPENAI_API_KEYS=sk-proj-key1,sk-proj-key2,sk-proj-key3
APP_SECRET_KEY=your_secret_key_here
CORS_ORIGINS=*
```

> **Lưu ý:** Nếu để trống `APP_SECRET_KEY`, middleware xác thực `x-app-secret` sẽ tự động bỏ qua (thuận tiện khi test local).

### Khởi chạy server

```bash
# Chế độ development (tự reload với Node watch)
npm run dev

# Chế độ production
npm start
```

Kiểm tra server đang hoạt động:

```bash
curl http://localhost:5000/health
# => {"status":"OK","timestamp":"..."}
```

---

## 2. Hướng dẫn Deploy lên Render

1. Đẩy mã nguồn lên GitHub/GitLab.
2. Truy cập [Render Dashboard](https://dashboard.render.com/) -> chọn **New +** -> **Web Service**.
3. Kết nối repository `mock-interview-server`.
4. Cấu hình dịch vụ:
   - **Runtime:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
5. Trong mục **Environment Variables**, thêm các biến sau:
   - `NODE_ENV`: `production`
   - `MONGODB_URI`: Chuỗi kết nối MongoDB Atlas (nhớ whitelist IP `0.0.0.0/0` trên MongoDB Atlas Network Access).
   - `OPENAI_API_KEYS`: Danh sách OpenAI API key phân tách bằng dấu phẩy (ví dụ: `sk-key1,sk-key2,sk-key3`).
   - `APP_SECRET_KEY`: Chuỗi bí mật dùng chung giữa Mobile App và Server.
6. Nhấn **Create Web Service** và đợi deploy hoàn tất.

> Server đã cấu hình sẵn `app.set('trust proxy', 1)` để `express-rate-limit` nhận diện đúng IP thực sau reverse proxy của Render, và `express.json({ limit: '15mb' })` để nhận file CV PDF dạng Base64 mà không bị lỗi `PayloadTooLarge`.

---

## 3. Tài liệu API Endpoints

Tất cả các endpoint `/api/*` cần gửi kèm header sau (khi `APP_SECRET_KEY` được cấu hình trong `.env`):

```http
x-app-secret: <APP_SECRET_KEY>
Content-Type: application/json
```

### Health Check
- `GET /health` -> Trả về `{ "status": "OK", "timestamp": "..." }`

### AI Proxy (`/api/ai`) — Rate limit: 30 req / phút / IP
- `POST /api/ai/generate`
  - Hỗ trợ `prompt` (chuỗi đơn — tự động cache RAM 30 phút nếu trùng lặp) **hoặc** `contents` (mảng lịch sử chat chuẩn Gemini).
  - Tùy chọn: `systemInstruction`, `responseMimeType` (vd: `"application/json"`), `inlineData` (`{ mimeType: "application/pdf", data: "<base64>" }`), `generationConfig`, `model`.
- `POST /api/ai/tts` — Body JSON: `{ text, voice = "nova", speed = 1.05 }`.
  - Gọi OpenAI TTS (`tts-1`, định dạng `mp3`, tự cắt gọn nếu vượt quá 4000 ký tự) và trả về `{ success: true, audioBase64, mimeType: "audio/mpeg" }`.
- `POST /api/ai/stt` — `multipart/form-data` với field `audio` (hỗ trợ `.m4a`, `.mp3`, `.wav`, `.webm`, tối đa 25MB).
  - Gọi OpenAI Whisper (`whisper-1`, `language: "vi"`, kèm prompt thuật ngữ IT) và trả về `{ success: true, text }`.

### Người dùng & Bảng xếp hạng (`/api/users`)
- `POST /api/users/auth` — Body: `{ username, pin, deviceId }`.
  - Chuẩn hóa `username` (`trim().toLowerCase()`).
  - Trùng `username` + đúng `pin` -> `200` (đồng bộ user). Sai `pin` -> `401` (`{ message: "Sai mã PIN" }`).
  - Chưa tồn tại -> `201` (tạo mới với `xp: 0`, `rank: "Intern"`, `badges: []`, `averageScore: 0`).
- `PATCH /api/users/:id/progress` — Body: `{ xp, rank, streak, badges }`.
- `GET /api/users/leaderboard` — Top 15 người dùng có `xp` cao nhất (ẩn `pin`, chỉ trả về `username`, `rank`, `xp`, `badgesCount`, `averageScore`).

### Lịch sử Phỏng vấn (`/api/interviews`)
- `GET /api/interviews/:userId` — Danh sách phỏng vấn của user (mới nhất trước).
- `POST /api/interviews` — Body: `{ userId, position, level, overallScore, roundScores, radarScores, conversation, offerLetter, feedback, durationSeconds, xpEarned }`. Tự động tính lại `averageScore` cho user.
- `DELETE /api/interviews/:id` — Xóa bản ghi và tính lại `averageScore` cho user.

### Lộ trình 14 ngày (`/api/roadmaps`)
- `GET /api/roadmaps/:userId` — Lấy lộ trình hiện tại của user.
- `POST /api/roadmaps` — Body: `{ userId, targetRole, targetLevel, title, summary, xpPerDay, days }`. Lưu mới hoặc ghi đè lộ trình 14 ngày.
- `PATCH /api/roadmaps/:userId/toggle-day` — Body: `{ day, completed?, xpReward? }`. Đánh dấu hoàn thành / chưa hoàn thành ngày và cập nhật XP cho user.
