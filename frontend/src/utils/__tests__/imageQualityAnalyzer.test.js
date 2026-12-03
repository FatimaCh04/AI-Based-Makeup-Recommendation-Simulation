import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  QUALITY_CONFIG,
  BLURRY_ERROR_TITLE,
  BLURRY_ERROR_MESSAGE,
  computeFaceRoiFromLandmarks,
  rgbaToGrayscale,
  evaluateGrayscaleSharpness,
  isAnalysisQualityRejected,
  buildRejectedQualityPayload,
} from '../imageQualityAnalyzer.js';

function createLandmarks(minX = 0.25, maxX = 0.75, minY = 0.15, maxY = 0.85) {
  const pts = new Array(468);
  for (let i = 0; i < 468; i++) {
    const t = i / 467;
    pts[i] = {
      x: minX + (maxX - minX) * t,
      y: minY + (maxY - minY) * ((i % 10) / 9),
      z: 0,
    };
  }
  return pts;
}

/**
 * Generates a synthetic 128x128 grayscale face-feature pattern (eyes, brows, nose, lips texture)
 * with realistic luminance contrast (~45 std dev) for deterministic optical unit testing.
 */
function createSharpPattern(width = 128, height = 128, intensityScale = 1.0) {
  const gray = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Base skin tone + broad face shading (~40 luma std) + crisp facial structural edges
      let val = 155 + 45 * Math.sin((x / width) * Math.PI * 2) + 25 * Math.cos((y / height) * Math.PI);

      // Left & right eye/brow sharp bars
      const inEyeRow = (y >= 34 && y <= 44) || (y >= 24 && y <= 28);
      const inLeftEye = x >= 26 && x <= 48;
      const inRightEye = x >= 80 && x <= 102;
      if (inEyeRow && (inLeftEye || inRightEye)) {
        val = y % 2 === 0 ? 45 : 70;
      }

      // Nose bridge & nostrils
      if (x >= 58 && x <= 70 && y >= 50 && y <= 82) {
        val = x === 64 ? 195 : 115;
      }

      // Lip contour
      if (x >= 44 && x <= 84 && y >= 94 && y <= 106) {
        val = Math.abs(y - 100) <= 2 ? 75 : 120;
      }

      gray[y * width + x] = Math.min(255, Math.max(0, val * intensityScale));
    }
  }
  return gray;
}

function gaussianBlurGray(src, width, height, radius = 3, sigma = 1.5) {
  const kernel = [];
  let sum = 0;
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(-(k * k) / (2 * sigma * sigma));
    kernel.push(w);
    sum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const tmp = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = Math.min(width - 1, Math.max(0, x + k));
        acc += src[y * width + sx] * kernel[k + radius];
      }
      tmp[y * width + x] = acc;
    }
  }

  const out = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const sy = Math.min(height - 1, Math.max(0, y + k));
        acc += tmp[sy * width + x] * kernel[k + radius];
      }
      out[y * width + x] = acc;
    }
  }
  return out;
}

function horizontalMotionBlurGray(src, width, height, halfWidth = 7) {
  const out = new Float64Array(width * height);
  const len = halfWidth * 2 + 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -halfWidth; k <= halfWidth; k++) {
        const sx = Math.min(width - 1, Math.max(0, x + k));
        acc += src[y * width + sx];
      }
      out[y * width + x] = acc / len;
    }
  }
  return out;
}

describe('GLAMAI Image Quality Analyzer Unit Tests', () => {
  describe('ROI Extraction & Grayscale Conversion', () => {
    it('computes inset facial ROI excluding background corners', () => {
      const lms = createLandmarks(0.2, 0.8, 0.1, 0.9);
      const roi = computeFaceRoiFromLandmarks(lms, 1000, 1000);
      assert.ok(roi);
      assert.deepEqual(roi.fullFaceBox, { x: 200, y: 100, width: 600, height: 800 });
      assert.equal(roi.x, 272); // 200 + 0.12 * 600
      assert.equal(roi.y, 196); // 100 + 0.12 * 800
      assert.equal(roi.width, 456); // 600 * (1 - 0.24)
      assert.equal(roi.height, 640); // 800 * (1 - 0.20)
    });

    it('rejects incomplete landmarks (< 468) or invalid dimensions', () => {
      assert.equal(computeFaceRoiFromLandmarks(new Array(467).fill({ x: 0.5, y: 0.5 }), 600, 600), null);
      assert.equal(computeFaceRoiFromLandmarks(createLandmarks(), 0, 600), null);
      assert.equal(computeFaceRoiFromLandmarks(createLandmarks(), 600, NaN), null);
    });

    it('converts RGBA buffer accurately via Rec. 601 coefficients', () => {
      const rgba = new Uint8ClampedArray([100, 150, 200, 255, 255, 0, 0, 255]);
      const gray = rgbaToGrayscale(rgba, 2, 1);
      assert.ok(Math.abs(gray[0] - (0.299 * 100 + 0.587 * 150 + 0.114 * 200)) < 1e-6);
      assert.ok(Math.abs(gray[1] - 0.299 * 255) < 1e-6);
    });
  });

  describe('Laplacian Variance Sharpness Classification', () => {
    it('accepts a clear sharp facial pattern', () => {
      const sharp = createSharpPattern(128, 128, 1.0);
      const res = evaluateGrayscaleSharpness(sharp, 128, 128);
      assert.equal(res.success, true);
      assert.equal(res.isBlurry, false);
      assert.equal(res.reason, 'CLEAR_IMAGE');
      assert.ok(res.sharpnessScore >= QUALITY_CONFIG.SHARPNESS_THRESHOLD);
    });

    it('accepts a dark-but-sharp facial pattern via luminance contrast normalization', () => {
      const sharp = createSharpPattern(128, 128, 1.0);
      const darkSharp = createSharpPattern(128, 128, 0.40);
      const resSharp = evaluateGrayscaleSharpness(sharp, 128, 128);
      const resDark = evaluateGrayscaleSharpness(darkSharp, 128, 128);
      assert.equal(resDark.success, true);
      assert.equal(resDark.isBlurry, false);
      assert.ok(resDark.sharpnessScore >= QUALITY_CONFIG.SHARPNESS_THRESHOLD);
      assert.ok(Math.abs(resSharp.sharpnessScore - resDark.sharpnessScore) < 15.0);
    });

    it('rejects moderately and severely blurred facial patterns', () => {
      const sharp = createSharpPattern(128, 128, 1.0);
      const modBlur = gaussianBlurGray(sharp, 128, 128, 6, 2.5);
      const sevBlur = gaussianBlurGray(sharp, 128, 128, 12, 5.0);

      const resMod = evaluateGrayscaleSharpness(modBlur, 128, 128);
      assert.equal(resMod.success, true);
      assert.equal(resMod.isBlurry, true);
      assert.equal(resMod.message, BLURRY_ERROR_MESSAGE);
      assert.ok(resMod.sharpnessScore < QUALITY_CONFIG.SHARPNESS_THRESHOLD);

      const resSev = evaluateGrayscaleSharpness(sevBlur, 128, 128);
      assert.equal(resSev.success, true);
      assert.equal(resSev.isBlurry, true);
      assert.ok(resSev.sharpnessScore < resMod.sharpnessScore);
    });

    it('rejects 1D directional motion blur via directional balance check', () => {
      const sharp = createSharpPattern(128, 128, 1.0);
      const motionBlur = horizontalMotionBlurGray(sharp, 128, 128, 8);
      const res = evaluateGrayscaleSharpness(motionBlur, 128, 128);
      assert.equal(res.success, true);
      assert.equal(res.isBlurry, true);
      assert.ok(['BLURRY_FACE_REGION', 'MOTION_BLUR_DETECTED'].includes(res.reason));
    });

    it('rejects blurred image contaminated with pixel-level white noise', () => {
      const sharp = createSharpPattern(128, 128, 1.0);
      const blurred = gaussianBlurGray(sharp, 128, 128, 10, 4.0);
      const noisyBlur = new Float64Array(blurred.length);
      let seed = 123456789;
      for (let i = 0; i < blurred.length; i++) {
        // Uncorrelated LCG pixel noise (sigma ~ 7)
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        const u = (seed / 0xffffffff) - 0.5;
        const noise = u * 24;
        noisyBlur[i] = Math.min(255, Math.max(0, blurred[i] + noise));
      }
      const res = evaluateGrayscaleSharpness(noisyBlur, 128, 128);
      assert.equal(res.success, true);
      assert.equal(res.isBlurry, true);
    });

    it('rejects flat/pitch-black low-contrast frames safely', () => {
      const flat = new Float64Array(128 * 128).fill(12);
      const res = evaluateGrayscaleSharpness(flat, 128, 128);
      assert.equal(res.success, true);
      assert.equal(res.isBlurry, true);
      assert.equal(res.reason, 'LOW_CONTRAST_OR_EXPOSURE');
    });
  });

  describe('Downstream Session & Bypass Guards', () => {
    it('builds rejected quality payload with Unverified face_shape and exact error text', () => {
      const payload = buildRejectedQualityPayload({
        imageSignature: 'sig_test_blur',
        qualityResult: {
          success: true,
          isBlurry: true,
          sharpnessScore: 4.12,
          reason: 'BLURRY_FACE_REGION',
          message: BLURRY_ERROR_MESSAGE,
        },
      });
      assert.equal(BLURRY_ERROR_TITLE, 'Photo Too Blurry');
      assert.equal(payload.face_detected, true);
      assert.equal(payload.image_quality_passed, false);
      assert.equal(payload.is_blurry, true);
      assert.equal(payload.face_shape, 'Unverified');
      assert.equal(payload.face_shape_details.source, 'image_quality_blur_gate');
      assert.equal(isAnalysisQualityRejected(payload, 'sig_test_blur').rejected, true);
      assert.equal(isAnalysisQualityRejected(payload, 'sig_test_blur').reason, 'BLURRY_IMAGE');
    });

    it('blocks stale successful analysis when image_signature mismatches newly uploaded photo', () => {
      const validOldAnalysis = {
        face_detected: true,
        image_quality_passed: true,
        is_blurry: false,
        face_shape: 'Oval',
        image_signature: 'sig_old_sharp_photo',
      };
      assert.equal(isAnalysisQualityRejected(validOldAnalysis, 'sig_old_sharp_photo').rejected, false);
      const stale = isAnalysisQualityRejected(validOldAnalysis, 'sig_new_blurry_photo');
      assert.equal(stale.rejected, true);
      assert.equal(stale.reason, 'IMAGE_SIGNATURE_MISMATCH');
    });
  });
});
