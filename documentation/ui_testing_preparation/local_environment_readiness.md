# GLAMAI — Local Environment Readiness Audit

**Audit Date:** 2026-12-02  
**Workspace Root:** `d:\FYP\AI_Based_makeup`  
**Security Compliance:** Zero environment variable values or secret keys read or exposed; only variable names and local setup status verified.

---

## 1. Exact Local Startup Commands

### Terminal 1 — Backend (Python Flask API)
From the repository root (`d:\FYP\AI_Based_makeup`):
```powershell
cd backend
.\venv\Scripts\python.exe app.py
```
- **Listening URL:** `http://localhost:5000` (binds `0.0.0.0:5000`, `FLASK_DEBUG=true` by default unless overridden in env).
- **Alternate activation style:** `.\venv\Scripts\activate` followed by `python app.py`.
- **Note on Python environments:** Do NOT use global system Python (`Python 3.14`), which lacks `flask`, `flask-cors`, `cv2`, and `onnxruntime`. Always use `backend\venv\Scripts\python.exe`. Landmark detection in `/api/analysis/validate`, `/api/analysis/detect`, and `/api/analysis/landmarks` automatically spawns `backend\venv_mediapipe_test\Scripts\python.exe` via [`mediapipe_client.py`](file:///d:/FYP/AI_Based_makeup/backend/services/mediapipe_client.py#L37-L40).

### Terminal 2 — Frontend (React + Vite Dev Server)
From a separate terminal at `d:\FYP\AI_Based_makeup`:
```powershell
cd frontend
npm run dev
```
- **Listening URL:** `http://localhost:3000` (`frontend/vite.config.js`: `server.port: 3000`, `proxy['/api'] -> 'http://localhost:5000'`).
- **Node runtime dependencies:** `frontend/node_modules` verified present (`@mediapipe/tasks-vision ^1.2.3`, `react 18.3.1`, `vite 5.4.2`). If starting on a clean machine, run `npm install` inside `frontend/` first.

---

## 2. Environment Variable Inventory (Names Only — Values Redacted)

| Scope | Variable Name | Present in Local `.env*`? | Purpose & Default Behavior |
| :--- | :--- | :--- | :--- |
| **Frontend (`frontend/.env.local`)** | `VITE_SUPABASE_URL` | **Yes** | Supabase project URL (`frontend/src/lib/supabase.js`) |
| **Frontend (`frontend/.env.local`)** | `VITE_SUPABASE_PUBLISHABLE_KEY` | **Yes** | Supabase anon/publishable client key |
| **Frontend (`frontend/.env.local`)** | `SUPABASE_SERVICE_ROLE_KEY` | **Yes** *(Hygiene note: non-`VITE_` key inside `frontend/`)* | Not exposed to Vite bundle, but unused by client |
| **Frontend (`frontend/.env.example`)** | `VITE_API_URL` | **Not set in `.env.local`** *(Expected locally)* | Defaults to `'/api'` in `apiClient.js`, which Vite proxies to `http://localhost:5000` |
| **Backend (`backend/app.py`, optional)** | `PORT`, `FLASK_DEBUG`, `FRONTEND_URL` | No `backend/.env` required locally | Defaults: `PORT=5000`, `FLASK_DEBUG="true"`, `FRONTEND_URL="*"` |
| **Backend (Supabase, optional)** | `SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_URL` / `VITE_SUPABASE_URL`, plus `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_ANON_KEY` / variants | Not set unless exported in shell or `backend/.env` | Falls back to file-based JSON storage (`backend/data/users.json`) if unconfigured; check `GET /api/health` |
| **Backend (OTP Email, optional)** | `SMTP_EMAIL`, `SMTP_PASSWORD`, `OWNER_EMAIL`, `SMTP_SERVER`, `SMTP_PORT` | Optional | Required only for SMTP OTP registration/reset tests |

---

## 3. Required Model, WASM & Landmark Assets Status

| Asset Path | Runtime Owner | Verified On Disk? | Size / Details |
| :--- | :--- | :---: | :--- |
| [`frontend/public/models/face_landmarker.task`](file:///d:/FYP/AI_Based_makeup/frontend/public/models/face_landmarker.task) | Browser (`GET /models/face_landmarker.task`) | **Yes** | `3,758,596 B` (~3.58 MB) |
| [`frontend/public/wasm/vision_wasm_internal.wasm`](file:///d:/FYP/AI_Based_makeup/frontend/public/wasm/vision_wasm_internal.wasm) & `.js` | Browser (`FilesetResolver.forVisionTasks('/wasm')`) | **Yes** | `14,665,716 B` (SIMD/non-SIMD WASM present) |
| [`frontend/public/wasm/vision_wasm_module_internal.wasm`](file:///d:/FYP/AI_Based_makeup/frontend/public/wasm/vision_wasm_module_internal.wasm) & `.js` | Browser (`/wasm`) | **Yes** | `14,665,738 B` |
| [`backend/models/face_landmarker.task`](file:///d:/FYP/AI_Based_makeup/backend/models/face_landmarker.task) | Python `mediapipe_service.py` (`venv_mediapipe_test`) | **Yes** | `3,758,596 B` |
| [`backend/models/skin_type_efficientnetb0.onnx`](file:///d:/FYP/AI_Based_makeup/backend/models/skin_type_efficientnetb0.onnx) | Python `onnxruntime` (`backend/venv`) | **Yes** | `16,122,672 B` |
| [`backend/models/skin_type_config.json`](file:///d:/FYP/AI_Based_makeup/backend/models/skin_type_config.json) | Python `skin_type_predictor.py` | **Yes** | `759 B` |
| External CDN Scripts (`frontend/index.html`) | Browser CDN (`fonts.googleapis.com`, `cdn.jsdelivr.net/npm/@mediapipe/face_mesh/face_mesh.js`) | Requires internet | Note: `faceLandmarkDetector.js` uses same-origin `/wasm` + `/models`, independent of CDN `face_mesh.js` |

---

## 4. Python Dependency & Virtualenv Verification

- **`backend/venv` (`Scripts/python.exe`):** Verified installed: `Flask 3.1.3`, `flask-cors 6.0.5`, `werkzeug 3.1.9`, `bcrypt 5.0.0`, `pyjwt 2.15.1`, `pillow 13.0.0`, `numpy 2.5.4`, `opencv-python 5.0.0.93`, `onnxruntime 1.32.0`, `requests 2.34.2`. (`gunicorn` not installed on Windows — expected since `app.py` Dev Server is used locally rather than Gunicorn).
- **`backend/venv_mediapipe_test` (`Scripts/python.exe`):** Verified installed: `mediapipe 1.1.1`, `opencv-contrib-python 5.0.0.93`, `pillow 13.0.0`, `numpy 2.5.4`.

---

## 5. Local Backend API Endpoints (Analyzed Blueprints)

- **Health:** `GET /`, `GET /api/health`
- **Analysis:** `POST /api/analysis/validate`, `POST /api/analysis/detect`, `POST /api/analysis/landmarks`, `GET /api/analysis/history`
- **Recommendations:** `POST /api/recommendations/generate`, `GET /api/recommendations/featured`, `GET /api/recommendations/by-occasion/<occasion>`
- **Auth & User:** `/api/auth/{register,verify-otp,resend-otp,login,me,forgot-password,reset-password}`, `/api/user/{profile,change-password,saved-looks,notifications}`, `POST /api/feedback/submit`

---

## 6. Browser Permissions & Pre-Test Browser Checks

1. **Camera Permission (`navigator.mediaDevices.getUserMedia`):** Required ONLY when clicking `"Use Camera"` on `/guest/upload` or `/capture`. Gallery file upload (`Upload From Gallery`) works without camera permission.
2. **WebGL / Hardware Acceleration (with CPU fallback):** `getFaceLandmarker()` tries `'GPU'` delegate first and automatically falls back to `'CPU'` if WebGL is unavailable or headless.
3. **Storage & Offline Cache:** Requires `sessionStorage` and `localStorage` enabled. Clear `sessionStorage` (`glamai_guest_*`, `glamai_face_landmarks`) between unrelated guest runs if isolating diagnostic timings, although `handleContinue()` already calls `invalidateLandmarkCache()`.
