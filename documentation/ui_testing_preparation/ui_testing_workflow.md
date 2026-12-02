# GLAMAI — Face Shape Analyzer UI Testing Workflow

**Milestone:** Controlled UI Testing Preparation (Read-Only Diagnostic Plan)  
**Production Scope Audited:** React `18.3.1` + Vite `5.4.2` frontend, `@mediapipe/tasks-vision ^1.2.3` in-browser WASM/GPU landmarker, [`faceShapeAnalyzer.js`](file:///d:/FYP/AI_Based_makeup/frontend/src/utils/faceShapeAnalyzer.js), and Flask `3.1.3` backend.  
**Protection Status:** Zero source files, models, weights, or database records were modified.

---

## 1. Frontend Route Map (`frontend/src/App.jsx`)

- **Public & Standalone Routes (no Sidebar/Header):**
  - `/` -> `LandingPage` (CTAs route to `/guest/upload`, `/login`)
  - `/login`, `/register`, `/forgot-password` -> Authentication pages
  - `/guest/upload` -> `GuestPhotoUploadPage` (photo/camera entry)
  - `/guest/analysis` -> `GuestAnalysisPage` (API + in-browser MediaPipe + `classifyFaceShape`)
  - `/guest/results` & `/guest/occasion` -> `GuestResultsPage` (profile summary, event/time selection, `Unverified`/`Uncertain` gating)
  - `/guest/tryon` -> `GuestTryOnPage` (canvas virtual makeup simulation; redirects to `/result` if authenticated)
- **Authenticated Studio Routes (`ProtectedRoute` with Sidebar/Header):**
  - `/dashboard`, `/select-event` (`EventSelectionPage`), `/capture` (`CameraCapturePage`), `/processing` (`AIProcessingPage`), `/result` (`RecommendationResultPage`), `/try-shades`, `/try-makeup`, `/compare`, `/products`, `/save-look`, `/history`, `/saved-looks`, `/profile`, `/about`, `/how-it-works`, `/settings`, `/feedback` (unprotected), `/how-to-use`
  - Fallback `*`: redirects to `/` (standalone) or `/dashboard` (studio)

> **Orphan / Documented Bug Note:** [`PhotoUploadModal.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/components/common/PhotoUploadModal.jsx#L60) (not imported by any active page) navigates to `/analysis`, and [`NewAnalysisPage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/NewAnalysisPage.jsx) contains a mock timeout UI — neither route exists in `App.jsx`. Documented only; not modified.

---

## 2. Exact End-to-End Workflow: Image Selection -> Final Face Shape Result

### A. Guest Path (`/guest/upload` -> `/guest/analysis` -> `/guest/results` -> `/guest/tryon`)
1. **Image Selection (`GuestPhotoUploadPage.jsx`):**
   - **Gallery Upload (`<input accept=".jpg,.jpeg,.png,.webp">`):** Validates `file.type` against `['image/jpeg', 'image/jpg', 'image/png', 'image/webp']` (`Please upload a JPG, PNG, or WEBP image.`) and `file.size <= 10 MB` (`Image is too large...`). Loads via `new Image()` (`img.onerror` -> read error).
   - **Camera Capture:** Calls `navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } })` and exports un-cropped video dimensions as `camera-capture.jpg` (`image/jpeg`, `0.92`).
   - **Continue:** Calls `invalidateLandmarkCache('guest')`, encodes image to DataURL via `FileReader`, writes `sessionStorage.glamai_guest_image` and `sessionStorage.glamai_guest_filename`, and navigates to `/guest/analysis`.
2. **Backend Preflight & Colorimetry (`GuestAnalysisPage.jsx`):**
   - Redirects authenticated users to `/processing` or `/capture`.
   - Converts `glamai_guest_image` DataURL to `File` and posts `FormData('image', file)`:
     1. `POST /api/analysis/validate` (`30s` timeout via `analysisService.validatePhoto`). **Observed Error Swallowing Bug:** If the network/API fails, `catch` sets `validateResult = { detected: true }`. Only if the server responds HTTP `200` with `detected: false` does `GuestAnalysisPage` enter `isFailed = true` at Step 1.
     2. `POST /api/analysis/detect` (`60s` timeout via `analysisService.analyzePhoto`). If server is unreachable or `face_detected` is false, falls back to `analyzeInBrowser(imageData)` (which hardcodes `face_detected: true` and estimates coarse skin tone/undertone/skin type with placeholder `face_shape: 'Pending Landmark Analysis'`).
3. **In-Browser MediaPipe Landmarker (`faceLandmarkDetector.js` -> `detectFaceLandmarks`):**
   - Loads `@mediapipe/tasks-vision` WASM from same-origin `/wasm` and model binary from `/models/face_landmarker.task` (singleton; attempts `GPU` delegate, falls back to `CPU`; `runningMode: 'IMAGE'`, `numFaces: 1`, `minFaceDetectionConfidence: 0.5`).
   - Validates `rawLandmarks.length >= 468` (returns 478), coordinate finiteness, bounds `[-0.3, 1.3]`, and positive finite `imageDimensions` (`naturalWidth`, `naturalHeight`).
4. **Authoritative Face Shape Classification (`faceShapeAnalyzer.js` -> `classifyFaceShape`):**
   - Runs strict morphological & geometric quality gates (`validateQualityGates`): `FACE_SCALE_TOO_SMALL` (`wBox < 0.18` or `hBox < 0.22`), `RAW_BOUNDARY_COLLISION_TRUNCATED` (`<= 0.015` or `>= 0.985`), `DEGENERATE_INTEROCULAR_DISTANCE` (`< 25px`), `EXCESSIVE_IN_PLANE_ROLL` (`|roll| > 25°`), `DEGENERATE_FACIAL_DIMENSIONS`, `DEGENERATE_JAW_VECTORS`, `INVERTED_VERTICAL_ORDERING`, `EXCESSIVE_HORIZONTAL_ASYMMETRY_PROXY` (`> 0.35`). Failures yield `Uncertain` (or `Unverified` for bad dimensions/landmarks).
   - Computes roll-aligned `D=4` features (`FAR`, `JCR`, `FCR`, `thetaJaw`) plus diagnostic `MAR`, `VFR`, and `verticalProportionRatio`.
   - Computes standardized Mahalanobis distances with `SHRINKAGE_LAMBDA = 0.30` (`Config_3` / `E1-Compound`), converts `exp(-0.5 * dist^2)` to **uncalibrated** normalized affinity scores (`diagnostics.is_calibrated = false`), and thresholds `margin = top1 - top2`:
     - `margin < 0.06` -> `primary_shape = 'Ambiguous'`, `confidence_tier = 'Ambiguous / Borderline'`, `top_candidate = topShape`, `secondary_shape = runnerUpShape`
     - `0.06 <= margin < 0.15` -> `primary_shape = topShape`, `confidence_tier = 'Moderate estimate'`
     - `margin >= 0.15` -> `primary_shape = topShape`, `confidence_tier = 'Confident estimate'`
   - Stores `analysisData.face_shape` and `analysisData.face_shape_details` in `sessionStorage.glamai_guest_analysis`. Even if `detectFaceLandmarks` fails (setting `face_shape: 'Unverified'`, `source: 'pipeline_detector_failure'`), `GuestAnalysisPage` still shows `isComplete = true` ("Verified" badge) and lets the user click `"Continue to Your Beauty Profile"`.
5. **Results & Gate Enforcement (`GuestResultsPage.jsx` -> `GuestTryOnPage.jsx`):**
   - `GuestResultsPage` renders `face_shape` + `/ secondary_shape`, `confidence_tier`, and `diagnostics.calibration_disclaimer` (`"Experimental face shape estimate · ..."`).
   - **Blocking/Fallback UI:**
     - `Unverified`: Displays rose alert (`"Face landmarks could not be verified..."`) and only `"Retake Photo"` (`/guest/upload`).
     - `Uncertain`: Displays amber alert offering `"Retake Photo"` OR `"Continue with Oval Fallback"` (`glamai_oval_fallback_signature` bound via `image_signature`).
     - `Ambiguous` or canonical shape: Calls `POST /api/recommendations/generate` (with canonical `matchingShape`) and navigates to `/guest/tryon`.

### B. Authenticated Member Path (`/capture` -> `/processing` -> `/select-event` -> `/result`)
1. **`CameraCapturePage.jsx`:** Same MIME (`jpg/png/webp`) and `10 MB` checks as guest upload; however, live camera capture crops webcam video to `3:4` aspect ratio (`sWidth / sHeight`) with horizontal mirroring. Saves DataURL to `glamai_guest_image` and navigates to `/processing` with `location.state.capturedImage`.
2. **`AIProcessingPage.jsx`:**
   - Skips `/api/analysis/validate`; directly posts `/api/analysis/detect` (`25s` timeout). Swallows backend `422`/network failure into `analyzeInBrowser()` (which returns `face_detected: true`, `confidence: 0.90`).
   - Runs identical in-browser `detectFaceLandmarks()` + `classifyFaceShape()`. Saves result to `glamai_member_analysis` (if `isAuthenticated`) and enters `phase = 'profile'`.
   - **Documented Bug:** When `detectFaceLandmarks()` returns no face (`face_shape: 'Unverified'`), `AIProcessingPage` still displays the beauty profile with `"85% Match"` / `"90% Match"` from `raw.confidence` alongside `Face Shape: Unverified`.
3. **`EventSelectionPage.jsx` & `RecommendationResultPage.jsx`:**
   - `EventSelectionPage` blocks `Unverified` with `"Retake Photo"`, prompts explicit Oval Fallback vs Retake for `Uncertain`, and passes canonical `matchingShape` (`top_candidate` when `Ambiguous`) to `POST /api/recommendations/generate`, then navigates to `/result` while preserving `analysis.face_shape` (`Uncertain`/`Ambiguous`/canonical) and rendering `effectiveSimShape` + diagnostic notices on `RecommendationResultPage`.
