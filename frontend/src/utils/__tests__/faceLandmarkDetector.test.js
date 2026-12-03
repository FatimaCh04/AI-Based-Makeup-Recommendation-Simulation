import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MEDIAPIPE_FACE_OPTIONS,
  PLAUSIBILITY_CONFIG,
  evaluateHumanFacePlausibility,
} from '../faceLandmarkDetector.js';

function createLandmarks({
  wCheek = 0.50,
  hFace = 0.60,
  dOcular = 0.32,
  mouthWidth = 0.20,
} = {}) {
  const pts = new Array(468);
  for (let i = 0; i < 468; i++) {
    pts[i] = { x: 0.5, y: 0.5, z: 0 };
  }
  const halfCheek = wCheek / 2;
  const halfHeight = hFace / 2;
  const halfOcular = dOcular / 2;
  const halfMouth = mouthWidth / 2;

  pts[10] = { x: 0.5, y: 0.5 - halfHeight, z: 0 };
  pts[152] = { x: 0.5, y: 0.5 + halfHeight, z: 0 };
  pts[234] = { x: 0.5 - halfCheek, y: 0.5, z: 0.05 };
  pts[454] = { x: 0.5 + halfCheek, y: 0.5, z: 0.05 };
  pts[33] = { x: 0.5 - halfOcular, y: 0.42, z: 0 };
  pts[263] = { x: 0.5 + halfOcular, y: 0.42, z: 0 };
  pts[61] = { x: 0.5 - halfMouth, y: 0.65, z: 0 };
  pts[291] = { x: 0.5 + halfMouth, y: 0.65, z: 0 };
  pts[1] = { x: 0.5, y: 0.53, z: -0.08 };
  return pts;
}

describe('GLAMAI Face Landmark Detector — Confidence & Plausibility Validation', () => {
  describe('MediaPipe Confidence Configuration', () => {
    it('sets detection and presence confidence to 0.65 consistently', () => {
      assert.equal(MEDIAPIPE_FACE_OPTIONS.minFaceDetectionConfidence, 0.65);
      assert.equal(MEDIAPIPE_FACE_OPTIONS.minFacePresenceConfidence, 0.65);
      assert.equal(MEDIAPIPE_FACE_OPTIONS.numFaces, 1);
      assert.equal(MEDIAPIPE_FACE_OPTIONS.runningMode, 'IMAGE');
    });
  });

  describe('Pre-Blur Human-Face Plausibility Gate', () => {
    it('accepts clear, dark-skin, low-light sharp, glasses, beard, and blurred human portraits', () => {
      const standardHuman = createLandmarks();

      // 1. Clear portrait
      const clear = evaluateHumanFacePlausibility({
        landmarks: standardHuman,
        roiStd: 46.99,
        leftCheekStd: 10.67,
        rightCheekStd: 10.45,
        pixelsAvailable: true,
      });
      assert.equal(clear.plausible, true);

      // 2. Deep dark skin portrait (non-skin-tone-dependent check)
      const deepSkin = evaluateHumanFacePlausibility({
        landmarks: standardHuman,
        roiStd: 28.07,
        leftCheekStd: 7.03,
        rightCheekStd: 6.9,
        pixelsAvailable: true,
      });
      assert.equal(deepSkin.plausible, true);

      // 3. Dark-but-sharp portrait (0.35x and 0.20x brightness)
      const dark035 = evaluateHumanFacePlausibility({
        landmarks: standardHuman,
        roiStd: 16.44,
        leftCheekStd: 4.20,
        rightCheekStd: 4.10,
        pixelsAvailable: true,
      });
      const dark020 = evaluateHumanFacePlausibility({
        landmarks: standardHuman,
        roiStd: 9.39,
        leftCheekStd: 2.45,
        rightCheekStd: 2.40,
        pixelsAvailable: true,
      });
      assert.equal(dark035.plausible, true);
      assert.equal(dark020.plausible, true);

      // 4. Glasses + facial hair
      const glassesBeard = evaluateHumanFacePlausibility({
        landmarks: standardHuman,
        roiStd: 57.37,
        leftCheekStd: 15.39,
        rightCheekStd: 14.8,
        pixelsAvailable: true,
      });
      assert.equal(glassesBeard.plausible, true);

      // 5. Severely blurred human portrait (MUST pass plausibility so blur gate rejects it as Photo Too Blurry)
      const blurryHuman = evaluateHumanFacePlausibility({
        landmarks: standardHuman,
        roiStd: 39.49,
        leftCheekStd: 14.97,
        rightCheekStd: 14.2,
        pixelsAvailable: true,
      });
      assert.equal(blurryHuman.plausible, true);
    });

    it('rejects flat vector cat illustration metrics as non-photographic', () => {
      const catIllustrationLandmarks = createLandmarks({
        wCheek: 0.40,
        hFace: 0.42,
        dOcular: 0.248,
        mouthWidth: 0.092, // moR = 0.23
      });

      const res = evaluateHumanFacePlausibility({
        landmarks: catIllustrationLandmarks,
        roiStd: 5.57,
        leftCheekStd: 0.0,
        rightCheekStd: 0.0,
        pixelsAvailable: true,
      });
      assert.equal(res.plausible, false);
      assert.equal(res.reason, 'NON_PHOTOGRAPHIC_OR_FLAT_FILL');
    });

    it('does not reject valid human portraits on mouth geometry alone (pursed lips expression)', () => {
      const pursedHuman = createLandmarks({
        wCheek: 0.50,
        hFace: 0.60,
        dOcular: 0.32,
        mouthWidth: 0.115, // moR = 0.23, below 0.26, but real photo texture present
      });

      const res = evaluateHumanFacePlausibility({
        landmarks: pursedHuman,
        roiStd: 38.0,
        leftCheekStd: 11.2,
        rightCheekStd: 10.8,
        pixelsAvailable: true,
      });
      assert.equal(res.plausible, true);
    });

    it('rejects collapsed mouth combined with low non-photographic texture', () => {
      const hallucinated = createLandmarks({
        wCheek: 0.50,
        hFace: 0.60,
        dOcular: 0.32,
        mouthWidth: 0.11, // moR = 0.22
      });

      const res = evaluateHumanFacePlausibility({
        landmarks: hallucinated,
        roiStd: 10.5, // < 12.0
        leftCheekStd: 1.5, // < 2.0
        rightCheekStd: 1.6,
        pixelsAvailable: true,
      });
      assert.equal(res.plausible, false);
      assert.equal(res.reason, 'NON_HUMAN_FEATURE_STRUCTURE');
    });

    it('rejects extreme implausible landmark geometry', () => {
      const badEyeGap = createLandmarks({ wCheek: 0.50, dOcular: 0.10 }); // eyeGapRatio = 0.20 < 0.30
      const res = evaluateHumanFacePlausibility({
        landmarks: badEyeGap,
        roiStd: 40,
        leftCheekStd: 10,
        rightCheekStd: 10,
        pixelsAvailable: true,
      });
      assert.equal(res.plausible, false);
      assert.equal(res.reason, 'IMPLAUSIBLE_FACIAL_GEOMETRY');
    });

    it('avoids aggressive rejection when pixel readout is inconclusive', () => {
      const res = evaluateHumanFacePlausibility({
        landmarks: createLandmarks(),
        pixelsAvailable: false,
      });
      assert.equal(res.plausible, true);
      assert.equal(res.reason, 'PLAUSIBLE_GEOMETRY_ONLY');
    });
  });
});
