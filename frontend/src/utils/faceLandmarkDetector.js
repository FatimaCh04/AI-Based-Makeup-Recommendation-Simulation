/**
 * Official Google MediaPipe Face Landmarker Client for GlamAI.
 * Runs 100% in-browser via WebAssembly and WebGL/GPU delegates.
 * Assets are loaded exclusively from same-origin Vercel URLs (/wasm and /models).
 * Detects authentic 478 3D facial landmarks without synthetic fallbacks.
 */

import { FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';
import { computeFaceRoiFromLandmarks, rgbaToGrayscale } from './imageQualityAnalyzer.js';

let _landmarkerInstance = null;
let _initPromise = null;

const WASM_PATH = '/wasm';
const MODEL_ASSET_PATH = '/models/face_landmarker.task';

export const MEDIAPIPE_FACE_OPTIONS = Object.freeze({
  runningMode: 'IMAGE',
  numFaces: 1,
  minFaceDetectionConfidence: 0.65,
  minFacePresenceConfidence: 0.65,
  minTrackingConfidence: 0.5,
  outputFaceBlendshapes: false,
  outputFacialTransformationMatrixes: false,
});

export const PLAUSIBILITY_CONFIG = Object.freeze({
  SAMPLE_SIZE: 96,
  ROI_INSET_X: 0.12,
  ROI_INSET_TOP: 0.12,
  ROI_INSET_BOTTOM: 0.08,
  FLAT_CHEEK_STD_MAX: 1.2,
  FLAT_ROI_STD_MAX: 7.0,
  MIN_EYE_GAP_RATIO: 0.30,
  MAX_EYE_GAP_RATIO: 0.95,
  MIN_FACE_ASPECT_RATIO: 0.30,
  MAX_FACE_ASPECT_RATIO: 1.80,
  LOW_MOUTH_RATIO_THRESHOLD: 0.26,
  LOW_TEXTURE_ROI_STD: 12.0,
  LOW_TEXTURE_CHEEK_STD: 2.0,
});

function createLandmarkerWithDelegate(vision, delegate) {
  return FaceLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: MODEL_ASSET_PATH,
      delegate,
    },
    ...MEDIAPIPE_FACE_OPTIONS,
  });
}

/**
 * Initializes and caches the singleton FaceLandmarker instance.
 * Attempts GPU delegate first; seamlessly falls back to CPU if WebGL/GPU is unavailable.
 */
export async function getFaceLandmarker() {
  if (_landmarkerInstance) {
    return _landmarkerInstance;
  }
  if (_initPromise) {
    return _initPromise;
  }

  _initPromise = (async () => {
    try {
      console.info('[FaceLandmarker] Initializing FilesetResolver from same-origin:', WASM_PATH);
      const vision = await FilesetResolver.forVisionTasks(WASM_PATH);

      let landmarker = null;
      try {
        console.info('[FaceLandmarker] Attempting FaceLandmarker creation with GPU delegate...');
        landmarker = await createLandmarkerWithDelegate(vision, 'GPU');
        console.info('[FaceLandmarker] GPU delegate initialized successfully.');
      } catch (gpuError) {
        console.warn('[FaceLandmarker] GPU delegate failed, falling back to CPU delegate:', gpuError);
        landmarker = await createLandmarkerWithDelegate(vision, 'CPU');
        console.info('[FaceLandmarker] CPU delegate initialized successfully.');
      }

      _landmarkerInstance = landmarker;
      return _landmarkerInstance;
    } catch (err) {
      console.error('[FaceLandmarker] Critical initialization failure:', err);
      _initPromise = null;
      throw new Error(`MediaPipe Face Landmarker initialization failed: ${err.message || err}`);
    }
  })();

  return _initPromise;
}

/**
 * Helper to convert a string (dataURL, blob URL, or image src) into an HTMLImageElement.
 */
function resolveImageElement(imageSource) {
  return new Promise((resolve, reject) => {
    if (imageSource instanceof HTMLImageElement) {
      if (imageSource.complete && imageSource.naturalWidth > 0) {
        resolve(imageSource);
      } else {
        imageSource.onload = () => resolve(imageSource);
        imageSource.onerror = (e) => reject(new Error('Failed to load HTMLImageElement: ' + e));
      }
      return;
    }

    if (imageSource instanceof HTMLCanvasElement) {
      resolve(imageSource);
      return;
    }

    if (typeof imageSource === 'string') {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode image from provided source string.'));
      img.src = imageSource;
      return;
    }

    reject(new Error('Unsupported image source type provided to FaceLandmarker.'));
  });
}

function dist2DNorm(p1, p2) {
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

function computePatchStdDev(gray, width, height, x1, y1, x2, y2) {
  const cx1 = Math.max(0, Math.min(width - 1, Math.floor(x1)));
  const cy1 = Math.max(0, Math.min(height - 1, Math.floor(y1)));
  const cx2 = Math.max(cx1 + 1, Math.min(width, Math.ceil(x2)));
  const cy2 = Math.max(cy1 + 1, Math.min(height, Math.ceil(y2)));

  let sum = 0;
  let count = 0;
  for (let y = cy1; y < cy2; y++) {
    const rowOffset = y * width;
    for (let x = cx1; x < cx2; x++) {
      sum += gray[rowOffset + x];
      count++;
    }
  }
  if (count === 0) return 0;

  const mean = sum / count;
  let sqDiff = 0;
  for (let y = cy1; y < cy2; y++) {
    const rowOffset = y * width;
    for (let x = cx1; x < cx2; x++) {
      const d = gray[rowOffset + x] - mean;
      sqDiff += d * d;
    }
  }
  return Math.sqrt(sqDiff / count);
}

/**
 * Evaluates whether detected landmarks and luminance-only texture metrics represent
 * a plausible human photograph rather than a flat non-human illustration or collapsed mesh.
 * Skin-tone independent and conservative when pixel data is inconclusive.
 */
export function evaluateHumanFacePlausibility({
  landmarks,
  roiStd = null,
  leftCheekStd = null,
  rightCheekStd = null,
  pixelsAvailable = false,
  options = {},
}) {
  const cfg = { ...PLAUSIBILITY_CONFIG, ...options };

  if (!Array.isArray(landmarks) || landmarks.length < 468) {
    return { plausible: false, reason: 'INCOMPLETE_LANDMARKS', metrics: null };
  }

  const leftZygion = landmarks[234];
  const rightZygion = landmarks[454];
  const foreheadTop = landmarks[10];
  const chinTip = landmarks[152];
  const leftExocanthion = landmarks[33];
  const rightExocanthion = landmarks[263];
  const mouthLeft = landmarks[61];
  const mouthRight = landmarks[291];

  if (
    !leftZygion || !rightZygion || !foreheadTop || !chinTip ||
    !leftExocanthion || !rightExocanthion || !mouthLeft || !mouthRight
  ) {
    return { plausible: false, reason: 'MISSING_KEY_LANDMARKS', metrics: null };
  }

  const wCheek = dist2DNorm(leftZygion, rightZygion);
  const hFace = dist2DNorm(foreheadTop, chinTip);
  const dOcular = dist2DNorm(leftExocanthion, rightExocanthion);
  const mouthWidth = dist2DNorm(mouthLeft, mouthRight);

  if (!Number.isFinite(wCheek) || !Number.isFinite(hFace) || !Number.isFinite(dOcular) ||
      wCheek <= 1e-4 || hFace <= 1e-4 || dOcular <= 1e-4) {
    return { plausible: false, reason: 'IMPLAUSIBLE_FACIAL_GEOMETRY', metrics: null };
  }

  const eyeGapRatio = dOcular / wCheek;
  const faceAspectRatio = wCheek / hFace;
  const mouthCheekRatio = mouthWidth / wCheek;

  const metrics = {
    eyeGapRatio: Math.round(eyeGapRatio * 1000) / 1000,
    faceAspectRatio: Math.round(faceAspectRatio * 1000) / 1000,
    mouthCheekRatio: Math.round(mouthCheekRatio * 1000) / 1000,
    roiStd: Number.isFinite(roiStd) ? Math.round(roiStd * 100) / 100 : null,
    leftCheekStd: Number.isFinite(leftCheekStd) ? Math.round(leftCheekStd * 100) / 100 : null,
    rightCheekStd: Number.isFinite(rightCheekStd) ? Math.round(rightCheekStd * 100) / 100 : null,
  };

  if (
    eyeGapRatio < cfg.MIN_EYE_GAP_RATIO ||
    eyeGapRatio > cfg.MAX_EYE_GAP_RATIO ||
    faceAspectRatio < cfg.MIN_FACE_ASPECT_RATIO ||
    faceAspectRatio > cfg.MAX_FACE_ASPECT_RATIO
  ) {
    return { plausible: false, reason: 'IMPLAUSIBLE_FACIAL_GEOMETRY', metrics };
  }

  // If pixel readout is unavailable or inconclusive, do not reject aggressively
  if (
    !pixelsAvailable ||
    !Number.isFinite(roiStd) ||
    !Number.isFinite(leftCheekStd) ||
    !Number.isFinite(rightCheekStd)
  ) {
    return { plausible: true, reason: 'PLAUSIBLE_GEOMETRY_ONLY', metrics };
  }

  const maxCheekStd = Math.max(leftCheekStd, rightCheekStd);

  // Rule 1: Reject flat vector / solid non-photographic illustration fills
  if (maxCheekStd < cfg.FLAT_CHEEK_STD_MAX && roiStd < cfg.FLAT_ROI_STD_MAX) {
    return { plausible: false, reason: 'NON_PHOTOGRAPHIC_OR_FLAT_FILL', metrics };
  }

  // Rule 2: Multi-cue guard (never reject on mouth ratio alone)
  const isMouthCollapsed = mouthCheekRatio < cfg.LOW_MOUTH_RATIO_THRESHOLD;
  const hasLowInteriorTexture = roiStd < cfg.LOW_TEXTURE_ROI_STD && maxCheekStd < cfg.LOW_TEXTURE_CHEEK_STD;
  if (isMouthCollapsed && hasLowInteriorTexture) {
    return { plausible: false, reason: 'NON_HUMAN_FEATURE_STRUCTURE', metrics };
  }

  return { plausible: true, reason: 'PLAUSIBLE_HUMAN_FACE', metrics };
}

/**
 * Extracts luminance-only facial ROI & cheek patch statistics via browser Canvas
 * and runs evaluateHumanFacePlausibility().
 */
export function validateHumanFacePlausibility(element, landmarks, imageWidth, imageHeight, options = {}) {
  const cfg = { ...PLAUSIBILITY_CONFIG, ...options };

  if (typeof document === 'undefined' || !element || !imageWidth || !imageHeight) {
    return evaluateHumanFacePlausibility({ landmarks, pixelsAvailable: false, options });
  }

  try {
    const roiInfo = computeFaceRoiFromLandmarks(landmarks, imageWidth, imageHeight);
    if (!roiInfo || !roiInfo.fullFaceBox || roiInfo.fullFaceBox.width < 8 || roiInfo.fullFaceBox.height < 8) {
      return evaluateHumanFacePlausibility({ landmarks, pixelsAvailable: false, options });
    }

    const { x: boxX, y: boxY, width: boxW, height: boxH } = roiInfo.fullFaceBox;
    const size = cfg.SAMPLE_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return evaluateHumanFacePlausibility({ landmarks, pixelsAvailable: false, options });
    }

    ctx.drawImage(element, boxX, boxY, boxW, boxH, 0, 0, size, size);
    const imgData = ctx.getImageData(0, 0, size, size);
    const gray = rgbaToGrayscale(imgData.data, size, size);

    const roiStd = computePatchStdDev(
      gray,
      size,
      size,
      size * cfg.ROI_INSET_X,
      size * cfg.ROI_INSET_TOP,
      size * (1 - cfg.ROI_INSET_X),
      size * (1 - cfg.ROI_INSET_BOTTOM)
    );

    const mapCheekBox = (indices) => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const idx of indices) {
        const pt = landmarks[idx];
        const px = ((pt.x * imageWidth - boxX) / boxW) * size;
        const py = ((pt.y * imageHeight - boxY) / boxH) * size;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      return computePatchStdDev(gray, size, size, minX - 2, minY - 2, maxX + 2, maxY + 2);
    };

    const leftCheekStd = mapCheekBox([117, 118, 205, 203]);
    const rightCheekStd = mapCheekBox([346, 347, 425, 423]);

    return evaluateHumanFacePlausibility({
      landmarks,
      roiStd,
      leftCheekStd,
      rightCheekStd,
      pixelsAvailable: true,
      options,
    });
  } catch (err) {
    // Tainted canvas or environment error -> remain inconclusive rather than falsely rejecting
    console.warn('[FaceLandmarker] Pixel plausibility inspection skipped:', err);
    return evaluateHumanFacePlausibility({ landmarks, pixelsAvailable: false, options });
  }
}

/**
 * Detects 478 authentic facial landmarks from an image source.
 * 
 * Returns:
 * {
 *   success: boolean,
 *   faceDetected: boolean,
 *   landmarks: Array<{x: number, y: number, z: number}> | null,
 *   count: number,
 *   error?: string
 * }
 */
export async function detectFaceLandmarks(imageSource) {
  if (!imageSource) {
    return {
      success: false,
      faceDetected: false,
      landmarks: null,
      count: 0,
      error: 'No image source provided for facial landmark detection.',
    };
  }

  try {
    const landmarker = await getFaceLandmarker();
    const element = await resolveImageElement(imageSource);

    const result = landmarker.detect(element);

    if (!result || !result.faceLandmarks || result.faceLandmarks.length === 0) {
      return {
        success: false,
        faceDetected: false,
        landmarks: null,
        count: 0,
        error: 'No face detected in the image. Please upload a clear front-facing portrait photo.',
      };
    }

    const rawLandmarks = result.faceLandmarks[0];

    // Validate that we have the full 478 points
    if (!Array.isArray(rawLandmarks) || rawLandmarks.length < 468) {
      return {
        success: false,
        faceDetected: false,
        landmarks: null,
        count: rawLandmarks ? rawLandmarks.length : 0,
        error: `Incomplete facial mesh detected (${rawLandmarks ? rawLandmarks.length : 0} points).`,
      };
    }

    // Validate coordinate finiteness and normalize
    const validatedLandmarks = [];
    for (let i = 0; i < rawLandmarks.length; i++) {
      const pt = rawLandmarks[i];
      if (
        !Number.isFinite(pt.x) ||
        !Number.isFinite(pt.y) ||
        !Number.isFinite(pt.z)
      ) {
        return {
          success: false,
          faceDetected: false,
          landmarks: null,
          count: 0,
          error: `Non-finite coordinate encountered at landmark index ${i}.`,
        };
      }

      // Check normalized bounds for x and y with reasonable tolerance for cropped/rotated faces
      if (pt.x < -0.3 || pt.x > 1.3 || pt.y < -0.3 || pt.y > 1.3) {
        return {
          success: false,
          faceDetected: false,
          landmarks: null,
          count: 0,
          error: `Landmark coordinates at index ${i} out of normalized bounds (x: ${pt.x}, y: ${pt.y}).`,
        };
      }

      validatedLandmarks.push({
        x: pt.x,
        y: pt.y,
        z: pt.z,
      });
    }

    const naturalWidth = element instanceof HTMLImageElement ? element.naturalWidth : (element.naturalWidth || element.width || 0);
    const naturalHeight = element instanceof HTMLImageElement ? element.naturalHeight : (element.naturalHeight || element.height || 0);

    // Pre-blur human-face plausibility check (rejects flat illustrations / collapsed non-human meshes)
    const plausibility = validateHumanFacePlausibility(element, validatedLandmarks, naturalWidth, naturalHeight);
    if (!plausibility.plausible) {
      console.warn('[FaceLandmarker] Rejected non-human or unsupported face candidate:', plausibility);
      return {
        success: false,
        faceDetected: false,
        landmarks: null,
        count: 0,
        reason: plausibility.reason,
        error: 'We could not detect a valid human face in this image. Illustrations, animals, and non-portrait images are unsupported.',
        plausibilityMetrics: plausibility.metrics,
      };
    }

    return {
      success: true,
      faceDetected: true,
      landmarks: validatedLandmarks,
      count: validatedLandmarks.length,
      imageDimensions: {
        width: naturalWidth,
        height: naturalHeight,
      },
    };
  } catch (err) {
    console.error('[FaceLandmarker] Detection exception:', err);
    return {
      success: false,
      faceDetected: false,
      landmarks: null,
      count: 0,
      error: `Facial landmark detection failed: ${err.message || err}`,
    };
  }
}
