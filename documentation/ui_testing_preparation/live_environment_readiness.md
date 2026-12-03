# GLAMAI — Live Environment Readiness & Deployment Configuration Audit

**Audit Date:** 2026-12-02  
**Deployment Files Inspected:** [`vercel.json`](file:///d:/FYP/AI_Based_makeup/vercel.json), [`frontend/vercel.json`](file:///d:/FYP/AI_Based_makeup/frontend/vercel.json), [`api/index.py`](file:///d:/FYP/AI_Based_makeup/api/index.py), [`backend/render.yaml`](file:///d:/FYP/AI_Based_makeup/backend/render.yaml), [`backend/Procfile`](file:///d:/FYP/AI_Based_makeup/backend/Procfile), [`frontend/.env.example`](file:///d:/FYP/AI_Based_makeup/frontend/.env.example), [`frontend/src/services/apiClient.js`](file:///d:/FYP/AI_Based_makeup/frontend/src/services/apiClient.js).

---

## 1. Live URL & Version Status in Project Configuration

| Property | Finding from Project Configuration | Verification Action Required Before Live Test |
| :--- | :--- | :--- |
| **Live Frontend URL** | **Not hardcoded in repository configuration.** Neither `vercel.json`, `frontend/vercel.json`, `README.md`, nor source files record a concrete `https://<app>.vercel.app` domain, and no local `.vercel/project.json` exists in this workspace. | Tester must supply the deployed Vercel frontend URL from the Vercel Dashboard before executing live test rows. |
| **Live Backend / API URL** | **Dual-target configuration:** (1) Root [`vercel.json`](file:///d:/FYP/AI_Based_makeup/vercel.json#L9-L17) rewrites same-origin `/api/(.*)` -> `/api/index.py` (when `VITE_API_URL` is unset in Vercel); (2) [`frontend/.env.example`](file:///d:/FYP/AI_Based_makeup/frontend/.env.example#L5) & [`backend/render.yaml`](file:///d:/FYP/AI_Based_makeup/backend/render.yaml#L3) configure an optional standalone Render service (`name: glamai-backend`, placeholder `VITE_API_URL=https://your-backend-name.onrender.com/api`). | Record resolved `API_BASE_URL` and inspect `GET <backend>/api/health` (`status`, `version`, `database`) and `POST /api/analysis/detect` (`skin_tone_source`) to confirm whether Vercel Serverless or Render is active. |
| **Latest Local Git Commit** | Branch `main` at commit `66773bc36d4e731dfd018bbeb6a8a175f893362e` (`GIT_REMOTE: https://github.com/FatimaCh04/AI-Based-Makeup-Recommendation-Simulation.git`). | Confirm live Vercel/Render deployment commit SHA matches `66773bc36d` in hosting dashboard before comparing local vs. live outputs. |

---

## 2. Live Image Upload & Face Shape Pipeline Differences vs. Local

1. **Same Client-Side MediaPipe & Phase 2A Face Shape Engine (If Deployed at Current Commit):**
   - [`vercel.json`](file:///d:/FYP/AI_Based_makeup/vercel.json#L2-L3) builds `frontend/dist` (`npm --prefix frontend install && npm --prefix frontend run build`), bundling [`frontend/public/wasm/*`](file:///d:/FYP/AI_Based_makeup/frontend/public/wasm) and [`frontend/public/models/face_landmarker.task`](file:///d:/FYP/AI_Based_makeup/frontend/public/models/face_landmarker.task) as same-origin static assets (`/wasm`, `/models/face_landmarker.task`).
   - Browser face-shape extraction and [`faceShapeAnalyzer.js`](file:///d:/FYP/AI_Based_makeup/frontend/src/utils/faceShapeAnalyzer.js) (`D=4`, `Config_3` Mahalanobis, `MARGIN_AMBIGUOUS = 0.06`, `Uncertain` / `Ambiguous` / `Unverified` gates) run 100% client-side.
   - **Critical Caution:** Do **not** assume live equals `66773bc36d` until verified; if live hosts an older deployment or a different bundle build, client-side `face_shape` logic or asset availability could differ.
2. **Backend API Divergence (`Vercel Serverless` vs. `Render` vs. `Local`):**
   - **On Vercel Serverless (`/api/index.py`):** `vercel.json` excludes `backend/models/*.task`, `backend/tests/**`, `backend/venv*/**`, and `api/requirements.txt` omits `opencv-python` and `mediapipe`. Therefore `_cv_available` is `False` in `analysis_routes.py`:
     - `POST /api/analysis/validate` immediately returns HTTP `200 { "success": true, "detected": true }` **without actually inspecting the image** (`analysis_routes.py:211-216`).
     - `POST /api/analysis/detect` runs `_serverless_analyze_image()` (PIL center-crop heuristic, returning `"skin_tone_source": "Serverless Photometric Skin Analysis"`, plus ONNX `skin_type_efficientnetb0.onnx` if loaded) and `"landmarks": null`, returning a placeholder crop-ratio `face_shape` that the frontend later overwrites via `classifyFaceShape`.
     - `POST /api/analysis/landmarks` returns HTTP `200 { "success": true, "face_detected": true, "landmarks": null }`.
   - **On Render (`backend/render.yaml`):** `backend/requirements.txt` installs `opencv-python-headless` and `gunicorn`, **without `mediapipe`** (and without `onnxruntime` listed in `backend/requirements.txt`, though `mediapipe` requires `backend/venv_mediapipe_test` locally). Thus Render executes OpenCV HSV contour fallback unless a custom build provides MediaPipe/ONNX.

---

## 3. CORS & Static Asset Checks on Live

1. **CORS Configuration ([`backend/app.py`](file:///d:/FYP/AI_Based_makeup/backend/app.py#L21-L22)):**
   - `CORS(app, resources={r"/api/*": {"origins": FRONTEND_URL}})` where `FRONTEND_URL = os.environ.get("FRONTEND_URL", "*")`.
   - Same-origin Vercel (`/api/*` rewrite) avoids browser CORS preflight issues cleanly. If `VITE_API_URL` points to an external Render domain, `FRONTEND_URL` on Render must match the exact Vercel origin (including `https://`, no trailing slash) or `"*"`.
   - Verify HTTP `POST` multipart upload to `/api/analysis/detect` in browser DevTools Network tab (`Access-Control-Allow-Origin` present, no `4xx` preflight failure).
2. **Same-Origin Static MediaPipe Assets Check (`GET` `200` on Live):**
   - `GET https://<live-domain>/models/face_landmarker.task` -> must return `200 OK` (`~3.58 MB`, binary `application/octet-stream`), NOT `text/html` (`index.html` SPA rewrite trap if missing!).
   - `GET https://<live-domain>/wasm/vision_wasm_internal.js` & `.wasm` -> must return `200 OK` with `application/wasm` / JS MIME types so `FilesetResolver.forVisionTasks('/wasm')` succeeds without cross-origin WASM failures.
3. **Vercel Function Size & Excluded Files:** `backend/models/skin_type_efficientnetb0.onnx` (`16.1 MB`) is included while `.keras` & `.task` are excluded by `vercel.json`; verify `/api/health` and `/api/analysis/detect` do not throw `500` or bundle size errors on Vercel cold start.
