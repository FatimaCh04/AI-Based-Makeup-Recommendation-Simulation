/**
 * GLAMAI Client-Side Face-ROI Blur & Image Quality Analyzer
 *
 * Uses the browser Canvas API and MediaPipe 468/478 landmarks to isolate the
 * inner facial region, normalize crop scale, convert to Rec. 601 grayscale,
 * suppress single-pixel sensor noise, and compute contrast-normalized
 * Laplacian variance plus directional second-derivative balance.
 *
 * Zero external CV dependencies; operates identically in Local and Live (Vercel)
 * browser environments.
 */

export const BLURRY_ERROR_TITLE = 'Photo Too Blurry';

export const BLURRY_ERROR_MESSAGE =
  'Your photo is too blurry for accurate makeup analysis and simulation. Please upload a clear, well-focused photo.';

export const QUALITY_CONFIG = Object.freeze({
  NORMALIZED_SIZE: 128,
  MIN_LANDMARK_COUNT: 468,
  ROI_INSET_X: 0.12,
  ROI_INSET_TOP: 0.12,
  ROI_INSET_BOTTOM: 0.08,
  MIN_CROP_WIDTH_PX: 48,
  MIN_CROP_HEIGHT_PX: 48,
  MIN_CONTRAST_STD: 6.0,
  CONTRAST_REF_STD: 45.0,
  MIN_CONTRAST_SCALE: 0.35,
  SHARPNESS_THRESHOLD: 18.0,
  MIN_DIRECTIONAL_THRESHOLD: 2.0,
});

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Resolves a string URL/dataURL, HTMLImageElement, or HTMLCanvasElement into a drawable source.
 */
function resolveDrawableSource(imageSource) {
  return new Promise((resolve, reject) => {
    if (typeof HTMLImageElement !== 'undefined' && imageSource instanceof HTMLImageElement) {
      if (imageSource.complete && imageSource.naturalWidth > 0) {
        resolve({
          element: imageSource,
          width: imageSource.naturalWidth,
          height: imageSource.naturalHeight,
        });
      } else {
        imageSource.onload = () =>
          resolve({
            element: imageSource,
            width: imageSource.naturalWidth,
            height: imageSource.naturalHeight,
          });
        imageSource.onerror = () => reject(new Error('Failed to load HTMLImageElement.'));
      }
      return;
    }

    if (typeof HTMLCanvasElement !== 'undefined' && imageSource instanceof HTMLCanvasElement) {
      resolve({
        element: imageSource,
        width: imageSource.width,
        height: imageSource.height,
      });
      return;
    }

    if (typeof imageSource === 'string' && typeof Image !== 'undefined') {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () =>
        resolve({
          element: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
        });
      img.onerror = () => reject(new Error('Failed to decode image source string.'));
      img.src = imageSource;
      return;
    }

    reject(new Error('Unsupported or unavailable image source for quality analysis.'));
  });
}

/**
 * Computes the cropped inner facial Region of Interest (ROI) from normalized
 * MediaPipe landmarks [0..467] so background bokeh is excluded.
 */
export function computeFaceRoiFromLandmarks(landmarks, imageWidth, imageHeight, options = {}) {
  const cfg = { ...QUALITY_CONFIG, ...options };

  if (
    !Array.isArray(landmarks) ||
    landmarks.length < cfg.MIN_LANDMARK_COUNT ||
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return null;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < cfg.MIN_LANDMARK_COUNT; i++) {
    const pt = landmarks[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return null;
    }
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const clampedMinX = Math.max(0, Math.min(1, minX));
  const clampedMaxX = Math.max(0, Math.min(1, maxX));
  const clampedMinY = Math.max(0, Math.min(1, minY));
  const clampedMaxY = Math.max(0, Math.min(1, maxY));

  const normBoxW = clampedMaxX - clampedMinX;
  const normBoxH = clampedMaxY - clampedMinY;
  if (normBoxW <= 0 || normBoxH <= 0) {
    return null;
  }

  // Inset inward from outer oval to eliminate corner background bokeh
  const roiLeftNorm = clampedMinX + cfg.ROI_INSET_X * normBoxW;
  const roiRightNorm = clampedMaxX - cfg.ROI_INSET_X * normBoxW;
  const roiTopNorm = clampedMinY + cfg.ROI_INSET_TOP * normBoxH;
  const roiBottomNorm = clampedMaxY - cfg.ROI_INSET_BOTTOM * normBoxH;

  const x = Math.max(0, Math.round(roiLeftNorm * imageWidth));
  const y = Math.max(0, Math.round(roiTopNorm * imageHeight));
  const x2 = Math.min(imageWidth, Math.round(roiRightNorm * imageWidth));
  const y2 = Math.min(imageHeight, Math.round(roiBottomNorm * imageHeight));

  const width = Math.max(0, x2 - x);
  const height = Math.max(0, y2 - y);

  return {
    x,
    y,
    width,
    height,
    fullFaceBox: {
      x: Math.round(clampedMinX * imageWidth),
      y: Math.round(clampedMinY * imageHeight),
      width: Math.round(normBoxW * imageWidth),
      height: Math.round(normBoxH * imageHeight),
    },
  };
}

/**
 * Converts RGBA pixel bytes into a Rec. 601 grayscale Float64Array.
 */
export function rgbaToGrayscale(rgbaBytes, width, height) {
  const pixelCount = width * height;
  if (!rgbaBytes || rgbaBytes.length < pixelCount * 4) {
    throw new Error('RGBA buffer size does not match width x height.');
  }

  const gray = new Float64Array(pixelCount);
  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    gray[i] = 0.299 * rgbaBytes[p] + 0.587 * rgbaBytes[p + 1] + 0.114 * rgbaBytes[p + 2];
  }
  return gray;
}

/**
 * Applies one 3x3 binomial smoothing pass ([1,2,1; 2,4,2; 1,2,1] / 16)
 * to suppress high-frequency sensor noise prior to derivative estimation.
 */
function applyBinomial3x3(src, width, height) {
  const outW = width - 2;
  const outH = height - 2;
  const out = new Float64Array(outW * outH);

  for (let y = 0; y < outH; y++) {
    const sy = y + 1;
    const rowTop = (sy - 1) * width;
    const rowMid = sy * width;
    const rowBot = (sy + 1) * width;
    const outRow = y * outW;

    for (let x = 0; x < outW; x++) {
      const sx = x + 1;
      out[outRow + x] =
        (src[rowTop + sx - 1] +
          2 * src[rowTop + sx] +
          src[rowTop + sx + 1] +
          2 * src[rowMid + sx - 1] +
          4 * src[rowMid + sx] +
          2 * src[rowMid + sx + 1] +
          src[rowBot + sx - 1] +
          2 * src[rowBot + sx] +
          src[rowBot + sx + 1]) /
        16.0;
    }
  }

  return { data: out, width: outW, height: outH };
}

/**
 * Computes population variance of a Float64Array slice.
 */
function computeVariance(arr) {
  const n = arr.length;
  if (n === 0) return 0;

  let sum = 0;
  for (let i = 0; i < n; i++) sum += arr[i];
  const mean = sum / n;

  let sqDiffSum = 0;
  for (let i = 0; i < n; i++) {
    const d = arr[i] - mean;
    sqDiffSum += d * d;
  }
  return sqDiffSum / n;
}

/**
 * Evaluates grayscale facial crop sharpness via denoised, contrast-normalized
 * 4-neighbor Laplacian variance and directional second-derivative balance.
 */
export function evaluateGrayscaleSharpness(gray, width, height, options = {}) {
  const cfg = { ...QUALITY_CONFIG, ...options };

  if (
    !gray ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 16 ||
    height < 16 ||
    gray.length < width * height
  ) {
    return {
      success: false,
      isBlurry: false,
      sharpnessScore: 0,
      message: 'Invalid grayscale face buffer for sharpness evaluation.',
      reason: 'INVALID_BUFFER',
      metrics: null,
    };
  }

  const totalPixels = width * height;
  let lumaSum = 0;
  for (let i = 0; i < totalPixels; i++) lumaSum += gray[i];
  const meanLuma = lumaSum / totalPixels;

  let lumaSqDiff = 0;
  for (let i = 0; i < totalPixels; i++) {
    const d = gray[i] - meanLuma;
    lumaSqDiff += d * d;
  }
  const lumaStd = Math.sqrt(lumaSqDiff / totalPixels);

  if (!Number.isFinite(lumaStd) || lumaStd < cfg.MIN_CONTRAST_STD) {
    return {
      success: true,
      isBlurry: true,
      sharpnessScore: 0,
      message: BLURRY_ERROR_MESSAGE,
      reason: 'LOW_CONTRAST_OR_EXPOSURE',
      metrics: {
        meanLuma: round2(meanLuma),
        lumaStd: round2(lumaStd || 0),
        laplacianVariance: 0,
        directionalMinVariance: 0,
        threshold: cfg.SHARPNESS_THRESHOLD,
      },
    };
  }

  // Lighting/exposure invariance factor (bounded floor prevents flat-patch noise amplification)
  const contrastScale = Math.max(lumaStd / cfg.CONTRAST_REF_STD, cfg.MIN_CONTRAST_SCALE);
  const contrastNormSq = contrastScale * contrastScale;

  // Pass 1 smoothing -> directional second derivatives catch 1D motion blur cleanly
  const s1 = applyBinomial3x3(gray, width, height);
  const dirW = s1.width - 2;
  const dirH = s1.height - 2;
  const dxx = new Float64Array(dirW * dirH);
  const dyy = new Float64Array(dirW * dirH);

  for (let y = 0; y < dirH; y++) {
    const sy = y + 1;
    const rowTop = (sy - 1) * s1.width;
    const rowMid = sy * s1.width;
    const rowBot = (sy + 1) * s1.width;
    const outRow = y * dirW;

    for (let x = 0; x < dirW; x++) {
      const sx = x + 1;
      const center = s1.data[rowMid + sx];
      dxx[outRow + x] = s1.data[rowMid + sx - 1] + s1.data[rowMid + sx + 1] - 2.0 * center;
      dyy[outRow + x] = s1.data[rowTop + sx] + s1.data[rowBot + sx] - 2.0 * center;
    }
  }

  const varX = computeVariance(dxx) / contrastNormSq;
  const varY = computeVariance(dyy) / contrastNormSq;
  const directionalMinVariance = Math.min(varX, varY);

  // Pass 2 smoothing -> primary isotropic Laplacian variance suppresses ISO grain/JPEG noise
  const s2 = applyBinomial3x3(s1.data, s1.width, s1.height);
  const lapW = s2.width - 2;
  const lapH = s2.height - 2;
  const lap = new Float64Array(lapW * lapH);

  for (let y = 0; y < lapH; y++) {
    const sy = y + 1;
    const rowTop = (sy - 1) * s2.width;
    const rowMid = sy * s2.width;
    const rowBot = (sy + 1) * s2.width;
    const outRow = y * lapW;

    for (let x = 0; x < lapW; x++) {
      const sx = x + 1;
      lap[outRow + x] =
        s2.data[rowTop + sx] +
        s2.data[rowBot + sx] +
        s2.data[rowMid + sx - 1] +
        s2.data[rowMid + sx + 1] -
        4.0 * s2.data[rowMid + sx];
    }
  }

  const laplacianVariance = computeVariance(lap) / contrastNormSq;
  const sharpnessScore = round2(laplacianVariance);
  const roundedDirMin = round2(directionalMinVariance);

  const failedLaplacian = laplacianVariance < cfg.SHARPNESS_THRESHOLD;
  const failedDirectional = directionalMinVariance < cfg.MIN_DIRECTIONAL_THRESHOLD;
  const isBlurry = failedLaplacian || failedDirectional;

  let reason = 'CLEAR_IMAGE';
  if (failedLaplacian) {
    reason = 'BLURRY_FACE_REGION';
  } else if (failedDirectional) {
    reason = 'MOTION_BLUR_DETECTED';
  }

  return {
    success: true,
    isBlurry,
    sharpnessScore,
    message: isBlurry ? BLURRY_ERROR_MESSAGE : 'Image quality is clear and suitable for analysis.',
    reason,
    metrics: {
      meanLuma: round2(meanLuma),
      lumaStd: round2(lumaStd),
      contrastScale: round2(contrastScale),
      laplacianVariance: sharpnessScore,
      directionalMinVariance: roundedDirMin,
      threshold: cfg.SHARPNESS_THRESHOLD,
      directionalThreshold: cfg.MIN_DIRECTIONAL_THRESHOLD,
    },
  };
}

/**
 * Analyzes face-region sharpness of an image in the browser using Canvas API.
 *
 * @param {string|HTMLImageElement|HTMLCanvasElement} imageSource
 * @param {Array<{x: number, y: number, z?: number}>} landmarks - MediaPipe 468/478 normalized landmarks
 * @param {Object} [options={}] - Optional overrides for threshold calibration & testing
 * @returns {Promise<{success: boolean, isBlurry: boolean, sharpnessScore: number, message: string, reason: string, metrics?: Object}>}
 */
export async function analyzeImageQuality(imageSource, landmarks, options = {}) {
  const cfg = { ...QUALITY_CONFIG, ...options };

  if (!imageSource) {
    return {
      success: false,
      isBlurry: false,
      sharpnessScore: 0,
      message: 'No image source provided for quality analysis.',
      reason: 'INVALID_INPUT',
    };
  }

  if (!Array.isArray(landmarks) || landmarks.length < cfg.MIN_LANDMARK_COUNT) {
    return {
      success: false,
      isBlurry: false,
      sharpnessScore: 0,
      message: 'Valid facial landmarks are required before checking image quality.',
      reason: 'MISSING_LANDMARKS',
    };
  }

  if (typeof document === 'undefined') {
    return {
      success: false,
      isBlurry: false,
      sharpnessScore: 0,
      message: 'Browser Canvas environment is unavailable for image quality analysis.',
      reason: 'CANVAS_UNAVAILABLE',
    };
  }

  try {
    const resolved = await resolveDrawableSource(imageSource);
    const { element, width: imgW, height: imgH } = resolved;

    if (!Number.isFinite(imgW) || !Number.isFinite(imgH) || imgW <= 0 || imgH <= 0) {
      return {
        success: false,
        isBlurry: false,
        sharpnessScore: 0,
        message: 'Could not read natural image dimensions for quality analysis.',
        reason: 'INVALID_IMAGE_DIMENSIONS',
      };
    }

    const roi = computeFaceRoiFromLandmarks(landmarks, imgW, imgH, cfg);
    if (!roi || roi.width <= 0 || roi.height <= 0) {
      return {
        success: false,
        isBlurry: false,
        sharpnessScore: 0,
        message: 'Could not determine a valid facial region from landmarks.',
        reason: 'INVALID_FACE_ROI',
      };
    }

    if (roi.width < cfg.MIN_CROP_WIDTH_PX || roi.height < cfg.MIN_CROP_HEIGHT_PX) {
      return {
        success: true,
        isBlurry: true,
        sharpnessScore: 0,
        message: BLURRY_ERROR_MESSAGE,
        reason: 'INSUFFICIENT_FACE_RESOLUTION',
        metrics: {
          imageWidth: imgW,
          imageHeight: imgH,
          cropWidth: roi.width,
          cropHeight: roi.height,
          minCropWidthPx: cfg.MIN_CROP_WIDTH_PX,
          minCropHeightPx: cfg.MIN_CROP_HEIGHT_PX,
        },
      };
    }

    const normSize = cfg.NORMALIZED_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = normSize;
    canvas.height = normSize;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return {
        success: false,
        isBlurry: false,
        sharpnessScore: 0,
        message: '2D Canvas rendering context could not be initialized.',
        reason: 'CANVAS_CONTEXT_FAILED',
      };
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(element, roi.x, roi.y, roi.width, roi.height, 0, 0, normSize, normSize);

    const imageData = ctx.getImageData(0, 0, normSize, normSize);
    const gray = rgbaToGrayscale(imageData.data, normSize, normSize);
    const sharpnessResult = evaluateGrayscaleSharpness(gray, normSize, normSize, cfg);

    return {
      ...sharpnessResult,
      metrics: {
        ...(sharpnessResult.metrics || {}),
        imageWidth: imgW,
        imageHeight: imgH,
        cropWidth: roi.width,
        cropHeight: roi.height,
        normalizedSize: normSize,
      },
    };
  } catch (err) {
    return {
      success: false,
      isBlurry: false,
      sharpnessScore: 0,
      message: `Image quality analysis failed: ${err?.message || err}`,
      reason: 'IMAGE_QUALITY_EXCEPTION',
    };
  }
}

/**
 * Shared downstream guard verifying that an analysis object is neither rejected
 * (blurry / unverified / no face) nor stale relative to the active image signature.
 *
 * @param {Object|null|undefined} analysis
 * @param {string|null} [currentImageSignature=null]
 * @returns {{ rejected: boolean, reason: string|null }}
 */
export function isAnalysisQualityRejected(analysis, currentImageSignature = null) {
  if (!analysis || typeof analysis !== 'object') {
    return { rejected: false, reason: null };
  }

  if (
    analysis.is_blurry === true ||
    analysis.image_quality_passed === false ||
    analysis.face_shape_details?.source === 'image_quality_blur_gate'
  ) {
    return { rejected: true, reason: 'BLURRY_IMAGE' };
  }

  if (
    analysis.face_detected === false ||
    analysis.face_shape === 'Unverified' ||
    analysis.face_shape_details?.source === 'pipeline_detector_failure'
  ) {
    return { rejected: true, reason: 'UNVERIFIED_OR_NO_FACE' };
  }

  if (
    typeof currentImageSignature === 'string' &&
    currentImageSignature.trim().length > 0 &&
    typeof analysis.image_signature === 'string' &&
    analysis.image_signature.trim().length > 0 &&
    analysis.image_signature.trim() !== currentImageSignature.trim()
  ) {
    return { rejected: true, reason: 'IMAGE_SIGNATURE_MISMATCH' };
  }

  return { rejected: false, reason: null };
}

/**
 * Builds the standardized unverified/rejected analysis payload persisted to
 * sessionStorage when an image fails blur or resolution quality validation.
 */
export function buildRejectedQualityPayload({ imageSignature = '', qualityResult = null } = {}) {
  const errorType = qualityResult?.reason || 'BLURRY_FACE_REGION';
  const sharpnessScore = qualityResult?.sharpnessScore ?? 0;

  return {
    face_detected: true,
    image_quality_passed: false,
    is_blurry: true,
    sharpness_score: sharpnessScore,
    image_signature: imageSignature,
    landmarks: null,
    face_shape: 'Unverified',
    quality_details: qualityResult,
    face_shape_details: {
      source: 'image_quality_blur_gate',
      is_classifier_evaluated: false,
      error_type: errorType,
      error_message: BLURRY_ERROR_MESSAGE,
      primary_shape: 'Unverified',
      secondary_shape: null,
      top_candidate: 'Unverified',
      confidence_tier: 'Unverified',
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        status: 'image_quality_rejected',
        quality_flags: [errorType],
        sharpness_score: sharpnessScore,
        is_calibrated: false,
        calibration_status: 'image_quality_rejected',
      },
    },
  };
}

