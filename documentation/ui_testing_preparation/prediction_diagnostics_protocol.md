# GLAMAI — Prediction Diagnostics Protocol & Documented Observations

**Scope:** Standardized diagnostic capture procedure for controlled UI testing in Local (`http://localhost:3000`) and Live environments without modifying production code.

---

## 1. Zero-Code Diagnostic Extraction Procedure (Browser DevTools)

Because [`GuestAnalysisPage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/GuestAnalysisPage.jsx) and [`AIProcessingPage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/AIProcessingPage.jsx) persist the full `classifyFaceShape()` payload into `sessionStorage`, all required diagnostics can be captured directly via **Browser DevTools** (Network + Console):

1. Open DevTools (`F12`) -> **Network** tab (check `Preserve log`, filter `Fetch/XHR` + `/models` + `/wasm`) and **Console** tab.
2. Run one test scenario from [`face_shape_test_matrix.csv`](file:///d:/FYP/AI_Based_makeup/documentation/ui_testing_preparation/face_shape_test_matrix.csv) through `/guest/upload` -> `/guest/analysis` -> `/guest/results` (or `/capture` -> `/processing` -> `/select-event`).
3. Inspect the persisted analysis JSON in **DevTools Console** (read-only inspection):
   ```javascript
   JSON.parse(sessionStorage.getItem('glamai_guest_analysis') || sessionStorage.getItem('glamai_member_analysis'))
   ```

---

## 2. Mandatory Diagnostic Fields to Record Per Test

| Required Field | Exact Inspection Source | What to Record & Strict Interpretation Rules |
| :--- | :--- | :--- |
| **1. Image Identifier (Non-Identifying)** | `Test_ID` & `Non_Identifying_Image_ID` | Anonymized code (e.g., `FIX_HERO_CLEAN_01`, `DEV_HEART_001`, `SYN_NO_FACE_01`). Never record PII or personal filenames. |
| **2. Face Detection Result** | Console `[GuestAnalysis]` / `[AIProcessing]` / `[FaceLandmarker]` logs + `glamai_face_landmarks` presence | Record `true` / `false`, plus backend `/api/analysis/validate` `detected` and `/api/analysis/detect` `face_detected`. |
| **3. Landmark Count** | Console log (`Detected 478 authentic MediaPipe landmarks`) or `(analysis.landmarks || []).length` | Record exact count (`478`, `<468`, or `0`). Verify `glamai_face_landmarks` matches `image_signature`. |
| **4. Quality Gate Result** | `face_shape_details.diagnostics.status` & `quality_flags` | Record status (`confident_estimate`, `moderate_estimate`, `ambiguous`, `unreliable_geometry`, `insufficient_landmarks`, `invalid_image_dimensions`, `detector_failure`) plus all flags (`FACE_SCALE_TOO_SMALL`, `RAW_BOUNDARY_COLLISION_TRUNCATED`, `DEGENERATE_INTEROCULAR_DISTANCE`, `EXCESSIVE_IN_PLANE_ROLL`, `UNRELIABLE_FOREHEAD_PROPORTION_WARNING`, etc.), `roll_degrees`, `interocular_distance_px`, `w_box`, `h_box`. |
| **5. Extracted D4 Feature Values** | `face_shape_details.diagnostics.{FAR, JCR, FCR, thetaJaw}` (+ `MAR`, `VFR`, `verticalProportionRatio`) | Record floating-point `D=4` features computed after in-plane roll alignment (plus `is_fallback_metric` flag). |
| **6. Predicted Class** | `analysis.face_shape`, `face_shape_details.top_candidate`, `face_shape_details.secondary_shape` | Record final UI label (`Oval`, `Round`, `Square`, `Heart`, `Oblong`, `Ambiguous`, `Uncertain`, or `Unverified`) and top-two candidates. |
| **7. Confidence / Uncertainty Status** | `face_shape_details.confidence_tier`, `ambiguity_margin`, `affinities`, `diagnostics.is_calibrated` | **CRITICAL:** Record `ambiguity_margin` and `affinities` strictly as **uncalibrated normalized geometric affinity scores** (`is_calibrated: false`, derived from `exp(-0.5 * dist^2)` under `SHRINKAGE_LAMBDA = 0.30`). **Never label `affinities` or `confidence_tier` as calibrated probabilities.** Also record if `AIProcessingPage` displays the separate heuristic `confidencePct` (`% Match`) pill. |
| **8. API Response** | DevTools Network -> `/api/analysis/validate`, `/api/analysis/detect`, `/api/recommendations/generate` | Record HTTP status, `skin_tone_source`, `face_shape_source`, API-returned `face_shape` (before frontend overwrite), `multiple_faces_detected`, CORS headers, or network failure. |
| **9. Processing Time** | DevTools Network `Time` column + elapsed timestamp between `runAnalysis()` start and profile/completion render | Distinguish cold-start MediaPipe WASM/model load time (first run) from warm-cache inference time (subsequent runs). |
| **10. Error Messages** | Rendered UI error banners (red/amber cards) + DevTools Console errors/warnings | Capture exact text (e.g., `"Please upload a JPG, PNG, or WEBP image."`, `"Face landmarks could not be verified. Please retake your photo."`, `"Face shape could not be reliably estimated..."`). |

---

## 3. Existing UI & Pipeline Bugs Discovered During Read-Only Audit (Documented Only — Zero Edits Made)

1. **Silent API Failure & Premature "Verified" / "% Match" UI State on No-Face Images:**
   - [`GuestAnalysisPage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/GuestAnalysisPage.jsx#L216-L244) catches `/api/analysis/validate` errors as `{ detected: true }` and falls back to `analyzeInBrowser()` (which always returns `face_detected: true`). Even when `detectFaceLandmarks()` fails (`face_shape: 'Unverified'`), `GuestAnalysisPage` still sets `isComplete = true` (overlaying a `"Verified"` badge on the photo) and defers the blocking error to `GuestResultsPage`.
   - [`AIProcessingPage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/AIProcessingPage.jsx#L173-L185) similarly swallows HTTP `422` from `/api/analysis/detect` into `analyzeInBrowser()` (`confidence: 0.90`) and displays `"AI Beauty Analysis"` with `"85% Match"` or `"90% Match"` alongside `Face Shape: Unverified` before [`EventSelectionPage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/EventSelectionPage.jsx#L270-L288) blocks look generation.
2. **Missing Multi-Face Gate in Browser Landmarker:**
   - [`faceLandmarkDetector.js`](file:///d:/FYP/AI_Based_makeup/frontend/src/utils/faceLandmarkDetector.js#L42) initializes `FaceLandmarker` with `numFaces: 1`, so multi-face images silently evaluate only one face without raising a `MULTIPLE_FACES_DETECTED` warning in the UI (contrast with backend `mediapipe_service.py` `max_faces: 4`).
3. **Backend vs. Frontend Face Shape Divergence:**
   - Backend `/api/analysis/detect` returns a legacy heuristic `face_shape` (OpenCV Gaussian formula locally or center-crop ratio on Vercel serverless), which the frontend immediately overwrites using [`faceShapeAnalyzer.js`](file:///d:/FYP/AI_Based_makeup/frontend/src/utils/faceShapeAnalyzer.js). Testers must compare API payload vs. UI payload separately.
4. **Orphan Routes / Unused Components:**
   - [`PhotoUploadModal.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/components/common/PhotoUploadModal.jsx#L60) navigates to undefined route `/analysis`, and [`NewAnalysisPage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/NewAnalysisPage.jsx) is unrouted mock UI.
5. **Camera Crop Asymmetry Between Flows:**
   - [`CameraCapturePage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/CameraCapturePage.jsx#L68) crops webcam captures to a `3:4` aspect ratio, whereas [`GuestPhotoUploadPage.jsx`](file:///d:/FYP/AI_Based_makeup/frontend/src/pages/GuestPhotoUploadPage.jsx#L56-L73) captures raw webcam aspect ratio without `3:4` cropping.
