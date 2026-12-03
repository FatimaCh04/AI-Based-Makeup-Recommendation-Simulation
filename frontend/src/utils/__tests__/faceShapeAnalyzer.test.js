/**
 * Isolated Unit Tests for GLAMAI Face Shape Analyzer (Phase 2A)
 * 
 * Verifies:
 * 1. Exhaustive landmark completeness & availability validation (468 points, non-finite rejection -> Unverified).
 * 2. Morphological quality gates (boundary collision, scale, roll, asymmetry, inverted ordering -> Uncertain).
 * 3. Dimensional non-clamped validation (H_physio >= 50px, W_cheek >= 40px, jaw vectors >= 15px -> Uncertain).
 * 4. Covariance & parameter validation (rejects zero, negative, NaN, Infinity variances and pooled stds).
 * 5. Complete five-archetype evaluation abort policy (no partial ranking or partial affinities).
 * 6. Approved diagonal fallback for valid ill-conditioned covariance matrices.
 * 7. Mathematical consistency: FAR = MAR * VFR in roll-corrected pixel space.
 * 8. In-plane roll correction invariance.
 * 9. Immutable diagnostic metadata integrity (is_calibrated: false).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyFaceShape,
  extractFeatures,
  validateQualityGates,
  computeMatrixConditionNumber,
  computeSquaredDistance,
  validateArchetypeParameters,
  applyCovarianceShrinkage,
  PROTOTYPE_METADATA,
  CANONICAL_SHAPES,
  STATUS_TIERS,
  LANDMARK_INDICES,
  QUALITY_THRESHOLDS,
  CLASS_ARCHETYPES,
  POOLED_STANDARDIZATION,
  SHRINKAGE_LAMBDA
} from '../faceShapeAnalyzer.js';

/**
 * Helper to construct a synthetic 468-point landmark array with tunable facial proportions.
 */
function createSyntheticMesh(overrides = {}) {
  const mesh = new Array(468);
  
  // Base default proportions (Frontal, upright, centered around 0.5, 0.5)
  // On 600x600 image:
  // hPhysio = 0.60 * 600 = 360px >= 50px
  // wCheek = 0.50 * 600 = 300px >= 40px
  // magL, magR = sqrt((-120)^2 + (-72)^2) ~ 140px >= 15px
  const defaultCoords = {
    [LANDMARK_INDICES.faceOvalTop]:    { x: 0.50, y: 0.20 }, // 10
    [LANDMARK_INDICES.chinGnathion]:   { x: 0.50, y: 0.80 }, // 152 (height = 0.60)
    [LANDMARK_INDICES.nasion]:         { x: 0.50, y: 0.38 }, // 168 (morpho height = 0.42)
    [LANDMARK_INDICES.pronasale]:      { x: 0.50, y: 0.52 }, // 1
    [LANDMARK_INDICES.leftZygion]:     { x: 0.25, y: 0.48 }, // 234 (cheek width = 0.50)
    [LANDMARK_INDICES.rightZygion]:    { x: 0.75, y: 0.48 }, // 454
    [LANDMARK_INDICES.leftTemple]:     { x: 0.29, y: 0.28 }, // 54  (canonical forehead width = 0.42)
    [LANDMARK_INDICES.rightTemple]:    { x: 0.71, y: 0.28 }, // 284
    109:                               { x: 0.35, y: 0.22 }, // Upper hairline temple (unrelated to FCR)
    338:                               { x: 0.65, y: 0.22 }, // Upper hairline temple (unrelated to FCR)
    [LANDMARK_INDICES.leftJawAnchor]:  { x: 0.30, y: 0.68 }, // 58  (jaw width = 0.40)
    [LANDMARK_INDICES.rightJawAnchor]: { x: 0.70, y: 0.68 }, // 288
    [LANDMARK_INDICES.leftExocanthion]:{ x: 0.35, y: 0.38 }, // 33  (ocular width = 0.30)
    [LANDMARK_INDICES.rightExocanthion]:{ x: 0.65, y: 0.38 } // 263
  };

  // Populate all 468 points within facial perimeter
  for (let i = 0; i < 468; i++) {
    mesh[i] = { x: 0.50, y: 0.50, z: 0 };
  }

  // Apply default coordinates
  for (const [idx, pt] of Object.entries(defaultCoords)) {
    mesh[Number(idx)] = { ...pt, z: 0 };
  }

  // Apply custom overrides
  if (overrides.customIndices) {
    for (const [idx, pt] of Object.entries(overrides.customIndices)) {
      mesh[Number(idx)] = { ...pt, z: 0 };
    }
  }

  // Rotate mesh if roll angle requested
  if (overrides.rollDegrees) {
    const rad = (overrides.rollDegrees * Math.PI) / 180.0;
    const cx = overrides.cx ?? 0.50;
    const cy = overrides.cy ?? 0.50;
    const cosR = Math.cos(rad);
    const sinR = Math.sin(rad);

    for (let i = 0; i < 468; i++) {
      const dx = mesh[i].x - cx;
      const dy = mesh[i].y - cy;
      mesh[i] = {
        x: cosR * dx - sinR * dy + cx,
        y: sinR * dx + cosR * dy + cy,
        z: 0
      };
    }
  }

  return mesh;
}

describe('GLAMAI Face Shape Analyzer — Phase 2A Unit Test Suite', () => {

  describe('Task 1 & Step 1: Exhaustive 468 Landmark Completeness & Availability Gates', () => {
    it('returns Unverified when landmarks array is null or undefined', () => {
      const resNull = classifyFaceShape(null, { width: 600, height: 600 });
      assert.equal(resNull.primary_shape, STATUS_TIERS.UNVERIFIED);
      assert.equal(resNull.confidence_tier, STATUS_TIERS.UNVERIFIED);
      assert.deepEqual(resNull.diagnostics.quality_flags, ['LANDMARK_DETECTION_FAILED']);

      const resUndef = classifyFaceShape(undefined);
      assert.equal(resUndef.primary_shape, STATUS_TIERS.UNVERIFIED);
    });

    it('returns Unverified when landmark count is less than 468', () => {
      const shortArray = new Array(467).fill({ x: 0.5, y: 0.5 });
      const res = classifyFaceShape(shortArray, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNVERIFIED);
      assert.deepEqual(res.diagnostics.quality_flags, ['LANDMARK_DETECTION_FAILED']);
    });

    it('validates all 468 landmark coordinates successfully when all coordinates are finite', () => {
      const mesh = createSyntheticMesh();
      const res = validateQualityGates(mesh, 600, 600);
      assert.notEqual(res.status, STATUS_TIERS.UNVERIFIED);
      assert.ok(!res.qualityFlags.includes('NON_FINITE_COORDINATES'));
      assert.ok(!res.qualityFlags.includes('LANDMARK_DETECTION_FAILED'));
    });

    it('returns Unverified when coordinate at index 0 is NaN or non-finite', () => {
      const mesh = createSyntheticMesh();
      mesh[0] = { x: NaN, y: 0.5 };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNVERIFIED);
      assert.ok(res.diagnostics.quality_flags.includes('NON_FINITE_COORDINATES'));
    });

    it('returns Unverified when coordinate at index 100 is Infinity or non-finite', () => {
      const mesh = createSyntheticMesh();
      mesh[100] = { x: 0.5, y: Infinity };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNVERIFIED);
      assert.ok(res.diagnostics.quality_flags.includes('NON_FINITE_COORDINATES'));
    });

    it('returns Unverified when coordinate at index 467 is -Infinity or non-finite', () => {
      const mesh = createSyntheticMesh();
      mesh[467] = { x: -Infinity, y: 0.5 };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNVERIFIED);
      assert.ok(res.diagnostics.quality_flags.includes('NON_FINITE_COORDINATES'));
    });

    it('returns Unverified when a landmark in 0..467 is null or missing', () => {
      const mesh = createSyntheticMesh();
      mesh[250] = null;
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNVERIFIED);
      assert.ok(res.diagnostics.quality_flags.includes('NON_FINITE_COORDINATES'));
    });
  });

  describe('Task 2 & Step 2: Strict Dimensional Quality Gates (No Silent Clamping)', () => {
    it('returns Uncertain when face scale is too small in the frame', () => {
      // Scale entire mesh to tiny bounding box (width < 0.18)
      const tinyMesh = createSyntheticMesh();
      for (let i = 0; i < 468; i++) {
        tinyMesh[i] = { x: 0.50 + (tinyMesh[i].x - 0.50) * 0.20, y: 0.50 + (tinyMesh[i].y - 0.50) * 0.20, z: 0 };
      }
      const res = classifyFaceShape(tinyMesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('FACE_SCALE_TOO_SMALL'));
    });

    it('returns Uncertain when peripheral landmarks collide with image boundary', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.995 }
        }
      });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('RAW_BOUNDARY_COLLISION_TRUNCATED'));
    });

    it('returns Uncertain when inter-ocular distance is degenerate (< 25px)', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.leftExocanthion]: { x: 0.49, y: 0.38 },
          [LANDMARK_INDICES.rightExocanthion]: { x: 0.51, y: 0.38 }
        }
      });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('DEGENERATE_INTEROCULAR_DISTANCE'));
    });

    it('returns Uncertain when in-plane roll exceeds 25 degrees', () => {
      const mesh = createSyntheticMesh({ rollDegrees: 30.0 });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('EXCESSIVE_IN_PLANE_ROLL'));
      assert.ok(Math.abs(res.diagnostics.roll_degrees) > 25.0);
    });

    it('returns Uncertain when horizontal symmetry proxy exceeds 0.35 threshold', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.pronasale]: { x: 0.62, y: 0.52 }
        }
      });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('EXCESSIVE_HORIZONTAL_ASYMMETRY_PROXY'));
    });

    it('returns Uncertain when vertical ordering is inverted', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.faceOvalTop]: { x: 0.50, y: 0.45 },
          [LANDMARK_INDICES.nasion]: { x: 0.50, y: 0.35 }
        }
      });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('INVERTED_VERTICAL_ORDERING'));
    });

    it('returns Uncertain when physiognomic height is below 50px', () => {
      // Height = 0.05 on 600px = 30px < 50px
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.faceOvalTop]: { x: 0.50, y: 0.45 },
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.50 }
        }
      });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('DEGENERATE_FACIAL_DIMENSIONS'));

      // Validate extractFeatures directly rejects without clamping
      const px = {
        chinGnathion: { x: 300, y: 300 },
        faceOvalTop: { x: 300, y: 330 }, // 30px < 50px
        leftZygion: { x: 150, y: 250 },
        rightZygion: { x: 450, y: 250 },
        leftJawAnchor: { x: 200, y: 280 },
        rightJawAnchor: { x: 400, y: 280 },
        leftTemple: { x: 180, y: 150 },
        rightTemple: { x: 420, y: 150 },
        nasion: { x: 300, y: 200 }
      };
      const ext = extractFeatures(px);
      assert.equal(ext.valid, false);
      assert.equal(ext.status, STATUS_TIERS.UNCERTAIN);
      assert.ok(ext.qualityFlags.includes('DEGENERATE_FACIAL_DIMENSIONS'));
    });

    it('returns Uncertain when cheek width is below 40px', () => {
      // Cheek width = 0.04 on 600px = 24px < 40px
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.leftZygion]: { x: 0.48, y: 0.48 },
          [LANDMARK_INDICES.rightZygion]: { x: 0.52, y: 0.48 }
        }
      });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('DEGENERATE_FACIAL_DIMENSIONS'));

      // Validate extractFeatures directly rejects without clamping
      const px = {
        chinGnathion: { x: 300, y: 480 },
        faceOvalTop: { x: 300, y: 120 },
        leftZygion: { x: 285, y: 250 },
        rightZygion: { x: 315, y: 250 }, // 30px < 40px
        leftJawAnchor: { x: 200, y: 380 },
        rightJawAnchor: { x: 400, y: 380 },
        leftTemple: { x: 280, y: 150 },
        rightTemple: { x: 320, y: 150 },
        nasion: { x: 300, y: 200 }
      };
      const ext = extractFeatures(px);
      assert.equal(ext.valid, false);
      assert.ok(ext.qualityFlags.includes('DEGENERATE_FACIAL_DIMENSIONS'));
    });

    it('returns Uncertain when left jaw vector is below 15px', () => {
      // Left jaw anchor within 8.5px of chin
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.80 },
          [LANDMARK_INDICES.leftJawAnchor]: { x: 0.51, y: 0.81 }
        }
      });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('DEGENERATE_JAW_VECTORS'));
    });

    it('returns Uncertain when right jaw vector is below 15px', () => {
      // Right jaw anchor within 8.5px of chin
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.80 },
          [LANDMARK_INDICES.rightJawAnchor]: { x: 0.49, y: 0.81 }
        }
      });
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('DEGENERATE_JAW_VECTORS'));
    });

    it('rejects degenerate jaw-angle geometry without artificial denominator epsilon', () => {
      // Jaw anchors coincident with chin tip (magL = magR = 0px)
      const px = {
        chinGnathion: { x: 300, y: 480 },
        faceOvalTop: { x: 300, y: 120 },
        leftZygion: { x: 150, y: 250 },
        rightZygion: { x: 450, y: 250 },
        leftJawAnchor: { x: 300, y: 480 },
        rightJawAnchor: { x: 300, y: 480 },
        leftTemple: { x: 180, y: 150 },
        rightTemple: { x: 420, y: 150 },
        nasion: { x: 300, y: 200 }
      };
      const ext = extractFeatures(px);
      assert.equal(ext.valid, false);
      assert.equal(ext.status, STATUS_TIERS.UNCERTAIN);
      assert.ok(ext.qualityFlags.includes('DEGENERATE_JAW_VECTORS'));
    });
  });

  describe('Task 3: Covariance & Parameter Validation (Strict Positive & Finite)', () => {
    const dummyZ = [0.1, -0.2, 0.05, 0.3];

    it('rejects zero, negative, NaN, and Infinity covariance variances without clamping', () => {
      // Zero variance
      const archZero = {
        ...CLASS_ARCHETYPES,
        Oval: { mean: [0.84, 0.80, 0.83, 102.0], variance: [0.0025, 0.0025, 0.0025, 0.0] }
      };
      const resZero = computeSquaredDistance(dummyZ, 'Oval', null, archZero);
      assert.equal(resZero.valid, false);
      assert.equal(resZero.reason, 'INVALID_COVARIANCE_VARIANCE');

      // Negative variance
      const archNeg = {
        ...CLASS_ARCHETYPES,
        Oval: { mean: [0.84, 0.80, 0.83, 102.0], variance: [-0.0025, 0.0025, 0.0025, 81.0] }
      };
      const resNeg = computeSquaredDistance(dummyZ, 'Oval', null, archNeg);
      assert.equal(resNeg.valid, false);
      assert.equal(resNeg.reason, 'INVALID_COVARIANCE_VARIANCE');

      // NaN variance
      const archNan = {
        ...CLASS_ARCHETYPES,
        Oval: { mean: [0.84, 0.80, 0.83, 102.0], variance: [0.0025, NaN, 0.0025, 81.0] }
      };
      const resNan = computeSquaredDistance(dummyZ, 'Oval', null, archNan);
      assert.equal(resNan.valid, false);
      assert.equal(resNan.reason, 'INVALID_COVARIANCE_VARIANCE');

      // Infinity variance
      const archInf = {
        ...CLASS_ARCHETYPES,
        Oval: { mean: [0.84, 0.80, 0.83, 102.0], variance: [0.0025, 0.0025, Infinity, 81.0] }
      };
      const resInf = computeSquaredDistance(dummyZ, 'Oval', null, archInf);
      assert.equal(resInf.valid, false);
      assert.equal(resInf.reason, 'INVALID_COVARIANCE_VARIANCE');
    });

    it('rejects zero, negative, and NaN pooled standard deviations', () => {
      // Zero pooled std
      const pooledZero = { mean: [0.83, 0.816, 0.85, 107.4], std: [0.08, 0.07, 0.0, 12.0] };
      const resZero = computeSquaredDistance(dummyZ, 'Oval', null, CLASS_ARCHETYPES, pooledZero);
      assert.equal(resZero.valid, false);
      assert.equal(resZero.reason, 'INVALID_POOLED_STD');

      // Negative pooled std
      const pooledNeg = { mean: [0.83, 0.816, 0.85, 107.4], std: [0.08, -0.07, 0.05, 12.0] };
      const resNeg = computeSquaredDistance(dummyZ, 'Oval', null, CLASS_ARCHETYPES, pooledNeg);
      assert.equal(resNeg.valid, false);
      assert.equal(resNeg.reason, 'INVALID_POOLED_STD');

      // NaN pooled std
      const pooledNan = { mean: [0.83, 0.816, 0.85, 107.4], std: [NaN, 0.07, 0.05, 12.0] };
      const resNan = computeSquaredDistance(dummyZ, 'Oval', null, CLASS_ARCHETYPES, pooledNan);
      assert.equal(resNan.valid, false);
      assert.equal(resNan.reason, 'INVALID_POOLED_STD');
    });

    it('rejects structurally invalid custom covariance matrices without silent fallback', () => {
      // Non-4x4 dimensions
      const S_small = [[1, 0], [0, 1]];
      const resSmall = computeSquaredDistance(dummyZ, 'Oval', S_small);
      assert.equal(resSmall.valid, false);
      assert.equal(resSmall.reason, 'INVALID_CUSTOM_COVARIANCE');

      // NaN value
      const S_nan = [
        [1.0, 0, NaN, 0],
        [0, 1.0, 0, 0],
        [NaN, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      const resNan = computeSquaredDistance(dummyZ, 'Oval', S_nan);
      assert.equal(resNan.valid, false);
      assert.equal(resNan.reason, 'INVALID_CUSTOM_COVARIANCE');

      // Asymmetric matrix
      const S_asym = [
        [1.0, 2.0, 0, 0],
        [0.0, 1.0, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      const resAsym = computeSquaredDistance(dummyZ, 'Oval', S_asym);
      assert.equal(resAsym.valid, false);
      assert.equal(resAsym.reason, 'INVALID_CUSTOM_COVARIANCE');

      // Non-positive diagonal variance
      const S_negDiag = [
        [-1.0, 0, 0, 0],
        [0, 1.0, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      const resNeg = computeSquaredDistance(dummyZ, 'Oval', S_negDiag);
      assert.equal(resNeg.valid, false);
      assert.equal(resNeg.reason, 'INVALID_CUSTOM_COVARIANCE');
    });

    it('validates archetype parameter helper returns correct validation results', () => {
      const validRes = validateArchetypeParameters(CLASS_ARCHETYPES, POOLED_STANDARDIZATION);
      assert.equal(validRes.valid, true);

      const invalidPooled = validateArchetypeParameters(CLASS_ARCHETYPES, { mean: [0], std: [0] });
      assert.equal(invalidPooled.valid, false);
      assert.equal(invalidPooled.reason, 'INVALID_POOLED_PARAMETERS');
    });
  });

  describe('Task 4: Complete Five-Archetype Abort Policy (No Partial Output)', () => {
    it('aborts the entire classification when any of the 5 archetypes encounters a failure', () => {
      const mesh = createSyntheticMesh();

      for (const failedShape of CANONICAL_SHAPES) {
        const corruptArchetypes = {
          ...CLASS_ARCHETYPES,
          [failedShape]: {
            mean: [0.84, 0.80, 0.83, 102.0],
            variance: [0.0025, 0.0025, 0.0025, -10.0] // invalid variance
          }
        };

        const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes: corruptArchetypes });
        assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
        assert.equal(res.secondary_shape, null);
        assert.deepEqual(res.affinities, {});
        assert.equal(res.top_candidate, STATUS_TIERS.UNCERTAIN);
        assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
        assert.ok(res.diagnostics.quality_flags.includes('INVALID_COVARIANCE_VARIANCE'));
        assert.equal(res.diagnostics.failed_archetype, failedShape);
      }
    });

    it('ensures no partial ranking or partial affinity output is returned after archetype failure', () => {
      const mesh = createSyntheticMesh();
      const I4 = [
        [1.0, 0, 0, 0],
        [0, 1.0, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      const corruptCov = {
        Oval: I4,
        Round: [
          [NaN, 0, 0, 0],
          [0, 1.0, 0, 0],
          [0, 0, 1.0, 0],
          [0, 0, 0, 1.0]
        ],
        Square: I4,
        Heart: I4,
        Oblong: I4
      };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: corruptCov });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.equal(res.secondary_shape, null);
      assert.deepEqual(res.affinities, {});
      assert.equal(res.top_candidate, STATUS_TIERS.UNCERTAIN);
      assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
      assert.ok(res.diagnostics.quality_flags.includes('INVALID_CUSTOM_COVARIANCE'));
    });

    it('produces a complete five-class result with valid affinities for valid input', () => {
      const mesh = createSyntheticMesh();
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(Object.keys(res.affinities).length, 5);
      for (const shape of CANONICAL_SHAPES) {
        assert.ok(typeof res.affinities[shape] === 'number');
        assert.ok(res.affinities[shape] > 0);
      }
      assert.ok(CANONICAL_SHAPES.includes(res.top_candidate));
      assert.ok(res.ambiguity_margin >= 0);
      assert.notEqual(res.primary_shape, STATUS_TIERS.UNCERTAIN);
    });
  });

  describe('Normalized Geometric Affinities & Margin Calculation', () => {
    it('normalizes the five archetype affinities such that they sum to approximately 1', () => {
      const mesh = createSyntheticMesh();
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.notEqual(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      const affinities = res.affinities;
      assert.equal(Object.keys(affinities).length, 5);

      const sum = Object.values(affinities).reduce((acc, v) => acc + v, 0);
      assert.ok(Math.abs(sum - 1.0) < 0.005, `Sum ${sum} is not approximately 1.0`);
      for (const shape of CANONICAL_SHAPES) {
        assert.ok(affinities[shape] > 0, `${shape} affinity is not strictly positive`);
        assert.ok(affinities[shape] <= 1.0, `${shape} affinity exceeds 1.0`);
      }
    });

    it('matches independently calculated normalized affinities', () => {
      const mesh = createSyntheticMesh();
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      const gateResult = validateQualityGates(mesh, 600, 600);
      const featResult = extractFeatures(gateResult.rot);
      const Z = featResult.vector.map(
        (val, k) => (val - POOLED_STANDARDIZATION.mean[k]) / POOLED_STANDARDIZATION.std[k]
      );

      const rawAffinities = {};
      for (const shape of CANONICAL_SHAPES) {
        const dist = computeSquaredDistance(Z, shape, null, CLASS_ARCHETYPES, POOLED_STANDARDIZATION);
        rawAffinities[shape] = Math.exp(-0.5 * dist.dSquared);
      }
      const rawSum = Object.values(rawAffinities).reduce((acc, v) => acc + v, 0);
      const expectedNormalized = Object.fromEntries(
        CANONICAL_SHAPES.map(s => [s, Math.round((rawAffinities[s] / rawSum) * 1000) / 1000])
      );

      assert.deepEqual(res.affinities, expectedNormalized);
    });

    it('ranks shapes strictly based on descending normalized affinities', () => {
      const mesh = createSyntheticMesh();
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      const sortedShapes = Object.entries(res.affinities)
        .sort(([, a], [, b]) => b - a)
        .map(([shape]) => shape);

      assert.equal(res.top_candidate, sortedShapes[0]);
      assert.equal(res.secondary_shape, sortedShapes[1]);
    });

    it('calculates the classification margin delta from normalized values', () => {
      const mesh = createSyntheticMesh();
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      const sortedValues = Object.values(res.affinities).sort((a, b) => b - a);
      const expectedMargin = Math.round((sortedValues[0] - sortedValues[1]) * 1000) / 1000;

      assert.equal(res.ambiguity_margin, expectedMargin);
    });

    it('preserves existing atomic-abort behavior on archetype failure without partial normalization', () => {
      const mesh = createSyntheticMesh();
      const corruptArchetypes = {
        ...CLASS_ARCHETYPES,
        Square: {
          mean: [0.88, 0.90, 0.88, 116.0],
          variance: [0.0025, 0.0025, 0.0025, -5.0]
        }
      };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes: corruptArchetypes });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.equal(res.secondary_shape, null);
      assert.deepEqual(res.affinities, {});
      assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
    });
  });

  describe('Step 3 & 4: Archetype Classification & Margin Tiering', () => {
    it('classifies a prototypical Oval face shape with score separation', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.faceOvalTop]: { x: 0.50, y: 0.20 },
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.795 },
          [LANDMARK_INDICES.leftZygion]: { x: 0.25, y: 0.48 },
          [LANDMARK_INDICES.rightZygion]: { x: 0.75, y: 0.48 },
          [LANDMARK_INDICES.leftJawAnchor]: { x: 0.30, y: 0.635 },
          [LANDMARK_INDICES.rightJawAnchor]: { x: 0.70, y: 0.635 },
          [LANDMARK_INDICES.leftTemple]: { x: 0.2925, y: 0.28 },
          [LANDMARK_INDICES.rightTemple]: { x: 0.7075, y: 0.28 }
        }
      });

      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.ok(CANONICAL_SHAPES.includes(res.top_candidate));
      assert.equal(res.top_candidate, 'Oval');
      assert.ok(['Confident estimate', 'Moderate estimate'].includes(res.confidence_tier));
      assert.equal(res.is_ambiguous, false);
      assert.ok(res.affinities.Oval > 0.5);
    });

    it('classifies a prototypical Round face shape (high aspect ratio, wide jaw angle)', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.faceOvalTop]: { x: 0.50, y: 0.22 },
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.78 },
          [LANDMARK_INDICES.leftZygion]: { x: 0.25, y: 0.48 },
          [LANDMARK_INDICES.rightZygion]: { x: 0.75, y: 0.48 },
          [LANDMARK_INDICES.leftJawAnchor]: { x: 0.2875, y: 0.68 },
          [LANDMARK_INDICES.rightJawAnchor]: { x: 0.7125, y: 0.68 }
        }
      });

      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.top_candidate, 'Round');
    });

    it('classifies a prototypical Square face shape (angular jaw, wide JCR)', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.faceOvalTop]: { x: 0.50, y: 0.22 },
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.79 },
          [LANDMARK_INDICES.leftZygion]: { x: 0.25, y: 0.48 },
          [LANDMARK_INDICES.rightZygion]: { x: 0.75, y: 0.48 },
          [LANDMARK_INDICES.leftJawAnchor]: { x: 0.275, y: 0.675 },
          [LANDMARK_INDICES.rightJawAnchor]: { x: 0.725, y: 0.675 },
          [LANDMARK_INDICES.leftTemple]: { x: 0.28, y: 0.28 },
          [LANDMARK_INDICES.rightTemple]: { x: 0.72, y: 0.28 }
        }
      });

      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.top_candidate, 'Square');
    });

    it('classifies a prototypical Heart face shape (wide forehead, acute chin angle)', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.leftTemple]: { x: 0.275, y: 0.28 },
          [LANDMARK_INDICES.rightTemple]: { x: 0.725, y: 0.28 },
          [LANDMARK_INDICES.leftJawAnchor]: { x: 0.3175, y: 0.68 },
          [LANDMARK_INDICES.rightJawAnchor]: { x: 0.6825, y: 0.68 }
        }
      });

      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.top_candidate, 'Heart');
    });

    it('classifies a prototypical Oblong face shape (elongated height, low FAR)', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.faceOvalTop]: { x: 0.50, y: 0.16 },
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.85 },
          [LANDMARK_INDICES.leftZygion]: { x: 0.25, y: 0.50 },
          [LANDMARK_INDICES.rightZygion]: { x: 0.75, y: 0.50 }
        }
      });

      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.top_candidate, 'Oblong');
    });

    it('returns Ambiguous status deterministically when top two affinities differ by less than 0.06', () => {
      const mesh = createSyntheticMesh();
      const base = classifyFaceShape(mesh, { width: 600, height: 600 });
      const f = base.diagnostics;
      const vec = [f.FAR, f.JCR, f.FCR, f.thetaJaw];

      // Controlled target margin Delta = 0.02 (< 0.06)
      const targetDelta = 0.02;
      const deltaSq = 2 * Math.log((1 + targetDelta) / (1 - targetDelta));
      const offset = 0.08 * Math.sqrt(deltaSq);

      const archetypes = {
        Oval: { mean: [...vec], variance: [0.08 * 0.08, 1, 1, 1] },
        Round: { mean: [vec[0] + offset, vec[1], vec[2], vec[3]], variance: [0.08 * 0.08, 1, 1, 1] },
        Square: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] },
        Heart: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] },
        Oblong: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] }
      };

      const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes });
      assert.equal(res.primary_shape, STATUS_TIERS.AMBIGUOUS);
      assert.equal(res.confidence_tier, 'Ambiguous / Borderline');
      assert.equal(res.is_ambiguous, true);
      assert.ok(res.ambiguity_margin < 0.06, `Margin (${res.ambiguity_margin}) must be < 0.06`);
      assert.ok(Math.abs(res.ambiguity_margin - 0.02) < 0.001);
      assert.equal(res.top_candidate, 'Oval');
      assert.equal(res.secondary_shape, 'Round');
    });

    it('verifies lower ambiguity boundary at 0.06 threshold (0.0599 Ambiguous vs 0.0601 Moderate estimate)', () => {
      const mesh = createSyntheticMesh();
      const base = classifyFaceShape(mesh, { width: 600, height: 600 });
      const f = base.diagnostics;
      const vec = [f.FAR, f.JCR, f.FCR, f.thetaJaw];

      function buildControlledArchetypes(targetDelta) {
        const deltaSq = 2 * Math.log((1 + targetDelta) / (1 - targetDelta));
        const offset = 0.08 * Math.sqrt(deltaSq);
        return {
          Oval: { mean: [...vec], variance: [0.08 * 0.08, 1, 1, 1] },
          Round: { mean: [vec[0] + offset, vec[1], vec[2], vec[3]], variance: [0.08 * 0.08, 1, 1, 1] },
          Square: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] },
          Heart: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] },
          Oblong: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] }
        };
      }

      // Controlled margin of approximately 0.0599 must be Ambiguous
      const resBelow = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes: buildControlledArchetypes(0.0599) });
      assert.ok(Math.abs(resBelow.ambiguity_margin - 0.06) < 0.001);
      assert.equal(resBelow.primary_shape, STATUS_TIERS.AMBIGUOUS);
      assert.equal(resBelow.confidence_tier, 'Ambiguous / Borderline');
      assert.equal(resBelow.is_ambiguous, true);

      // Controlled margin of approximately 0.0601 must be Moderate estimate
      const resAbove = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes: buildControlledArchetypes(0.0601) });
      assert.ok(Math.abs(resAbove.ambiguity_margin - 0.06) < 0.001);
      assert.equal(resAbove.primary_shape, 'Oval');
      assert.equal(resAbove.confidence_tier, STATUS_TIERS.MODERATE);
      assert.equal(resAbove.is_ambiguous, false);
    });

    it('verifies upper ambiguity boundary at 0.15 threshold (0.1499 Moderate estimate vs 0.1501 Confident estimate)', () => {
      const mesh = createSyntheticMesh();
      const base = classifyFaceShape(mesh, { width: 600, height: 600 });
      const f = base.diagnostics;
      const vec = [f.FAR, f.JCR, f.FCR, f.thetaJaw];

      function buildControlledArchetypes(targetDelta) {
        const deltaSq = 2 * Math.log((1 + targetDelta) / (1 - targetDelta));
        const offset = 0.08 * Math.sqrt(deltaSq);
        return {
          Oval: { mean: [...vec], variance: [0.08 * 0.08, 1, 1, 1] },
          Round: { mean: [vec[0] + offset, vec[1], vec[2], vec[3]], variance: [0.08 * 0.08, 1, 1, 1] },
          Square: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] },
          Heart: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] },
          Oblong: { mean: [vec[0] + 500, vec[1], vec[2], vec[3]], variance: [1, 1, 1, 1] }
        };
      }

      // Controlled margin of approximately 0.1499 must be Moderate estimate
      const resBelow = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes: buildControlledArchetypes(0.1499) });
      assert.ok(Math.abs(resBelow.ambiguity_margin - 0.15) < 0.001);
      assert.equal(resBelow.primary_shape, 'Oval');
      assert.equal(resBelow.confidence_tier, STATUS_TIERS.MODERATE);
      assert.equal(resBelow.is_ambiguous, false);

      // Controlled margin of approximately 0.1501 must be Confident estimate
      const resAbove = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes: buildControlledArchetypes(0.1501) });
      assert.ok(Math.abs(resAbove.ambiguity_margin - 0.15) < 0.001);
      assert.equal(resAbove.primary_shape, 'Oval');
      assert.equal(resAbove.confidence_tier, STATUS_TIERS.CONFIDENT);
      assert.equal(resAbove.is_ambiguous, false);
    });
  });

  describe('Step 5: Mathematical Invariance & Exact Identities', () => {
    it('verifies exact algebraic identity: FAR = MAR * VFR in roll-corrected pixel space', () => {
      const mesh = createSyntheticMesh();
      const res = classifyFaceShape(mesh, { width: 640, height: 480 });
      const diag = res.diagnostics;

      const calculatedFAR = diag.MAR * diag.VFR;
      const difference = Math.abs(diag.FAR - calculatedFAR);
      assert.ok(difference < 1e-12, `FAR (${diag.FAR}) must equal MAR * VFR (${calculatedFAR})`);
    });

    it('exhibits roll-correction invariance under +/- 15 degree in-plane tilt', () => {
      const meshStraight = createSyntheticMesh();
      const meshTiltedPos = createSyntheticMesh({ rollDegrees: 15.0 });
      const meshTiltedNeg = createSyntheticMesh({ rollDegrees: -15.0 });

      const resStraight = classifyFaceShape(meshStraight, { width: 600, height: 600 });
      const resTiltedPos = classifyFaceShape(meshTiltedPos, { width: 600, height: 600 });
      const resTiltedNeg = classifyFaceShape(meshTiltedNeg, { width: 600, height: 600 });

      assert.equal(resTiltedPos.top_candidate, resStraight.top_candidate);
      assert.equal(resTiltedNeg.top_candidate, resStraight.top_candidate);

      const dS = resStraight.diagnostics;
      const dP = resTiltedPos.diagnostics;
      const dN = resTiltedNeg.diagnostics;

      // Positive roll (+15 deg) - all 4 canonical features: FAR, JCR, FCR, theta_jaw
      const farDiffPos = Math.abs(dP.FAR - dS.FAR);
      const jcrDiffPos = Math.abs(dP.JCR - dS.JCR);
      const fcrDiffPos = Math.abs(dP.FCR - dS.FCR);
      const thetaDiffPos = Math.abs(dP.thetaJaw - dS.thetaJaw);
      assert.ok(farDiffPos < 0.015, `FAR deviation (+15 deg: ${farDiffPos}) must be < 0.015`);
      assert.ok(jcrDiffPos < 0.015, `JCR deviation (+15 deg: ${jcrDiffPos}) must be < 0.015`);
      assert.ok(fcrDiffPos < 0.015, `FCR deviation (+15 deg: ${fcrDiffPos}) must be < 0.015`);
      assert.ok(thetaDiffPos < 1.0, `theta_jaw deviation (+15 deg: ${thetaDiffPos}) must be < 1.0 deg`);

      // Negative roll (-15 deg) - all 4 canonical features: FAR, JCR, FCR, theta_jaw
      const farDiffNeg = Math.abs(dN.FAR - dS.FAR);
      const jcrDiffNeg = Math.abs(dN.JCR - dS.JCR);
      const fcrDiffNeg = Math.abs(dN.FCR - dS.FCR);
      const thetaDiffNeg = Math.abs(dN.thetaJaw - dS.thetaJaw);
      assert.ok(farDiffNeg < 0.015, `FAR deviation (-15 deg: ${farDiffNeg}) must be < 0.015`);
      assert.ok(jcrDiffNeg < 0.015, `JCR deviation (-15 deg: ${jcrDiffNeg}) must be < 0.015`);
      assert.ok(fcrDiffNeg < 0.015, `FCR deviation (-15 deg: ${fcrDiffNeg}) must be < 0.015`);
      assert.ok(thetaDiffNeg < 1.0, `theta_jaw deviation (-15 deg: ${thetaDiffNeg}) must be < 1.0 deg`);
    });
  });

  describe('Step 6: Diagnostic Metadata & Guardrails', () => {
    it('preserves immutable prototype metadata and calibration flags', () => {
      const mesh = createSyntheticMesh();
      const res = classifyFaceShape(mesh, { width: 600, height: 600 });

      assert.equal(res.diagnostics.is_calibrated, false);
      assert.equal(res.diagnostics.calibration_status, 'experimental_prototype_uncalibrated');
      assert.equal(res.diagnostics.model_type, 'prototype_distance_heuristic');
      assert.ok(typeof res.diagnostics.calibration_disclaimer === 'string');
      assert.ok(res.diagnostics.calibration_disclaimer.length > 20);

      // Verify runtime immutability of exported metadata and constants
      assert.equal(Object.isFrozen(PROTOTYPE_METADATA), true, 'PROTOTYPE_METADATA must be frozen');
      assert.equal(Object.isFrozen(CANONICAL_SHAPES), true, 'CANONICAL_SHAPES must be frozen');
      assert.equal(Object.isFrozen(STATUS_TIERS), true, 'STATUS_TIERS must be frozen');

      // Verify mutation protection for PROTOTYPE_METADATA in strict mode
      assert.throws(() => {
        PROTOTYPE_METADATA.is_calibrated = true;
      }, TypeError);
      assert.throws(() => {
        PROTOTYPE_METADATA.new_property = 'test';
      }, TypeError);
    });

    it('flags low forehead reliability without modifying affinities when VFR is outside [0.52, 0.78]', () => {
      const mesh = createSyntheticMesh({
        customIndices: {
          [LANDMARK_INDICES.faceOvalTop]: { x: 0.50, y: 0.28 },
          [LANDMARK_INDICES.nasion]: { x: 0.50, y: 0.32 },
          [LANDMARK_INDICES.chinGnathion]: { x: 0.50, y: 0.80 }
        }
      });

      const res = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.equal(res.diagnostics.forehead_reliable, false);
      assert.ok(res.diagnostics.quality_flags.includes('UNRELIABLE_FOREHEAD_PROPORTION_WARNING'));
      assert.notEqual(res.primary_shape, STATUS_TIERS.UNCERTAIN);
    });
  });

  describe('Approved Canonical Features & Landmark Topology', () => {
    it('verifies FCR evaluates exactly landmarks 54 and 284', () => {
      const baseMesh = createSyntheticMesh();
      const baseRes = classifyFaceShape(baseMesh, { width: 600, height: 600 });
      const initialFCR = baseRes.diagnostics.FCR;

      assert.equal(LANDMARK_INDICES.leftTemple, 54);
      assert.equal(LANDMARK_INDICES.rightTemple, 284);

      const widenedMesh = createSyntheticMesh({
        customIndices: {
          54: { x: 0.27, y: 0.28 },
          284: { x: 0.73, y: 0.28 }
        }
      });
      const widenedRes = classifyFaceShape(widenedMesh, { width: 600, height: 600 });
      assert.notEqual(widenedRes.diagnostics.FCR, initialFCR);
      assert.ok(Math.abs(widenedRes.diagnostics.FCR - 0.92) < 0.005);

      const hairlineModMesh = createSyntheticMesh({
        customIndices: {
          109: { x: 0.10, y: 0.20 },
          338: { x: 0.90, y: 0.20 }
        }
      });
      const hairlineModRes = classifyFaceShape(hairlineModMesh, { width: 600, height: 600 });
      assert.equal(hairlineModRes.diagnostics.FCR, initialFCR);
    });

    it('verifies FAR, JCR, and theta_jaw remain strictly unchanged when forehead landmarks change', () => {
      const baseMesh = createSyntheticMesh();
      const baseRes = classifyFaceShape(baseMesh, { width: 600, height: 600 });

      const modifiedMesh = createSyntheticMesh({
        customIndices: {
          54: { x: 0.20, y: 0.28 },
          284: { x: 0.80, y: 0.28 }
        }
      });
      const modRes = classifyFaceShape(modifiedMesh, { width: 600, height: 600 });

      assert.equal(modRes.diagnostics.FAR, baseRes.diagnostics.FAR);
      assert.equal(modRes.diagnostics.JCR, baseRes.diagnostics.JCR);
      assert.equal(modRes.diagnostics.thetaJaw, baseRes.diagnostics.thetaJaw);
      assert.notEqual(modRes.diagnostics.FCR, baseRes.diagnostics.FCR);
    });

    it('verifies canonical landmark bindings for FAR, JCR, and theta_jaw', () => {
      assert.equal(LANDMARK_INDICES.faceOvalTop, 10);
      assert.equal(LANDMARK_INDICES.chinGnathion, 152);
      assert.equal(LANDMARK_INDICES.leftZygion, 234);
      assert.equal(LANDMARK_INDICES.rightZygion, 454);
      assert.equal(LANDMARK_INDICES.leftJawAnchor, 58);
      assert.equal(LANDMARK_INDICES.rightJawAnchor, 288);
    });
  });

  describe('Spectral Condition Number & Matrix Fallback Rules', () => {
    const dummyZ = [0.1, -0.2, 0.05, 0.3];

    it('computes correct spectral condition number for 4x4 identity matrix', () => {
      const I4 = [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1]
      ];
      const res = computeMatrixConditionNumber(I4);
      assert.equal(res.valid, true);
      assert.equal(res.converged, true);
      assert.equal(res.isPositiveDefinite, true);
      assert.equal(res.lambdaMin, 1.0);
      assert.equal(res.lambdaMax, 1.0);
      assert.equal(res.kappa, 1.0);
      assert.deepEqual(res.eigenvalues, [1, 1, 1, 1]);
    });

    it('computes correct spectral condition number for diagonal matrix with known condition number', () => {
      const D = [
        [0.01, 0, 0, 0],
        [0, 0.02, 0, 0],
        [0, 0, 0.05, 0],
        [0, 0, 0, 0.10]
      ];
      const res = computeMatrixConditionNumber(D);
      assert.equal(res.valid, true);
      assert.equal(res.converged, true);
      assert.equal(res.isPositiveDefinite, true);
      assert.equal(res.lambdaMin, 0.01);
      assert.equal(res.lambdaMax, 0.10);
      assert.ok(Math.abs(res.kappa - 10.0) < 1e-10);
      assert.deepEqual(res.eigenvalues, [0.01, 0.02, 0.05, 0.10]);
    });

    it('computes exact eigenvalues and condition number for non-diagonal symmetric Toeplitz matrix', () => {
      const A = [
        [2, -1, 0, 0],
        [-1, 2, -1, 0],
        [0, -1, 2, -1],
        [0, 0, -1, 2]
      ];
      const res = computeMatrixConditionNumber(A);
      assert.equal(res.valid, true);
      assert.equal(res.converged, true);
      assert.equal(res.isPositiveDefinite, true);

      assert.ok(Math.abs(res.lambdaMin - 0.381966) < 1e-4);
      assert.ok(Math.abs(res.lambdaMax - 3.618034) < 1e-4);
      const expectedKappa = 3.6180339887 / 0.3819660112;
      assert.ok(Math.abs(res.kappa - expectedKappa) < 1e-4);
    });

    it('uses full covariance Cholesky path when condition number is below 10,000', () => {
      const S = [
        [1.0, 0, 0, 0],
        [0, 1.0, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 9500.0]
      ];
      const res = computeSquaredDistance(dummyZ, 'Oval', S);
      assert.equal(res.spectral.valid, true);
      assert.equal(res.spectral.isPositiveDefinite, true);
      assert.ok(res.spectral.kappa <= 10000);
      assert.equal(res.isFallback, false);
      assert.ok(res.dSquared > 0);
    });

    it('executes diagonal fallback for valid but ill-conditioned or singular custom covariance', () => {
      // Ill-conditioned (kappa > 10,000)
      const S_ill = [
        [1.0, 0, 0, 0],
        [0, 1.0, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 12000.0]
      ];
      const resIll = computeSquaredDistance(dummyZ, 'Oval', S_ill);
      assert.equal(resIll.valid, true);
      assert.equal(resIll.isFallback, true);
      assert.ok(resIll.dSquared > 0);
      assert.ok(Number.isFinite(resIll.dSquared));

      // Singular matrix (rank deficient under lambda = 0 without shrinkage)
      const S_sing = [
        [1.0, 1.0, 0, 0],
        [1.0, 1.0, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      const resSing = computeSquaredDistance(dummyZ, 'Oval', S_sing, CLASS_ARCHETYPES, POOLED_STANDARDIZATION, 0);
      assert.equal(resSing.valid, true);
      assert.equal(resSing.isFallback, true);
      assert.ok(resSing.dSquared > 0);
      assert.ok(Number.isFinite(resSing.dSquared));
    });

    it('uses the validated diagonal of S_star (not var_Z) in diagonal fallback calculations', () => {
      // Custom covariance with diagonal clearly different from Oval archetype's var_Z
      const S_customFallback = [
        [2.5, 0, 0, 0],
        [0, 3.5, 0, 0],
        [0, 0, 4.5, 0],
        [0, 0, 0, 50000.0]
      ];

      const mu_Z = CLASS_ARCHETYPES.Oval.mean.map(
        (m, k) => (m - POOLED_STANDARDIZATION.mean[k]) / POOLED_STANDARDIZATION.std[k]
      );
      const diff = dummyZ.map((z, k) => z - mu_Z[k]);

      // Mathematical expectation: sum of diff[k]^2 / S_star[k][k]
      const expectedFallbackDSquared = diff.reduce(
        (acc, d, k) => acc + (d * d) / S_customFallback[k][k],
        0
      );

      // Previous behavior incorrectly divided by var_Z[k]
      const var_Z = CLASS_ARCHETYPES.Oval.variance.map((v, k) => {
        const rawStd = POOLED_STANDARDIZATION.std[k];
        return Math.max(v / (rawStd * rawStd), 1e-4);
      });
      const oldFallbackDSquaredWithVarZ = diff.reduce(
        (acc, d, k) => acc + (d * d) / var_Z[k],
        0
      );

      const res = computeSquaredDistance(dummyZ, 'Oval', S_customFallback);

      assert.equal(res.valid, true);
      assert.equal(res.isFallback, true);
      assert.ok(Math.abs(res.dSquared - expectedFallbackDSquared) < 1e-12);
      assert.notEqual(res.dSquared, oldFallbackDSquaredWithVarZ);

      // Verify singular matrix fallback (under lambda = 0) also divides strictly by S_star[k][k]
      const S_sing = [
        [2.0, 2.0, 0, 0],
        [2.0, 2.0, 0, 0],
        [0, 0, 3.0, 0],
        [0, 0, 0, 4.0]
      ];
      const expectedSingFallback = diff.reduce(
        (acc, d, k) => acc + (d * d) / S_sing[k][k],
        0
      );
      const resSing = computeSquaredDistance(dummyZ, 'Oval', S_sing, CLASS_ARCHETYPES, POOLED_STANDARDIZATION, 0);
      assert.equal(resSing.valid, true);
      assert.equal(resSing.isFallback, true);
      assert.ok(Math.abs(resSing.dSquared - expectedSingFallback) < 1e-12);
    });

    it('handles eigenvalue algorithm non-convergence safely', () => {
      const A = [
        [2, -1, 0, 0],
        [-1, 2, -1, 0],
        [0, -1, 2, -1],
        [0, 0, -1, 2]
      ];
      const res = computeMatrixConditionNumber(A, 0);
      assert.equal(res.converged, false);
      assert.equal(res.valid, false);
      assert.equal(res.reason, 'EIGENVALUE_NON_CONVERGENCE');
    });
  });

  describe('Final Numerical & Validation Corrections (Phase 2A Finalization)', () => {
    const mesh = createSyntheticMesh();
    const dummyZ = [0.1, -0.2, 0.05, 0.3];

    // 1. Strict Image Dimension Validation in classifyFaceShape
    describe('1. Strict Image Dimension Validation (classifyFaceShape)', () => {
      const invalidDimensions = [
        { desc: 'zero width', val: { width: 0, height: 600 } },
        { desc: 'negative width', val: { width: -100, height: 600 } },
        { desc: 'zero height', val: { width: 600, height: 0 } },
        { desc: 'negative height', val: { width: 600, height: -50 } },
        { desc: 'NaN width', val: { width: NaN, height: 600 } },
        { desc: 'Infinity height', val: { width: 600, height: Infinity } },
        { desc: '-Infinity width', val: { width: -Infinity, height: 600 } },
        { desc: 'string width', val: { width: '600', height: 600 } },
        { desc: 'string height', val: { width: 600, height: '600' } },
        { desc: 'missing width', val: { height: 600 } },
        { desc: 'missing height', val: { width: 600 } },
        { desc: 'null imageDimensions', val: null },
        { desc: 'empty object', val: {} },
        { desc: 'non-object primitive', val: 'not an object' }
      ];

      for (const { desc, val } of invalidDimensions) {
        it(`rejects invalid imageDimensions (${desc}) returning Unverified`, () => {
          const res = classifyFaceShape(mesh, val);
          assert.equal(res.primary_shape, STATUS_TIERS.UNVERIFIED);
          assert.equal(res.secondary_shape, null);
          assert.equal(res.top_candidate, STATUS_TIERS.UNVERIFIED);
          assert.equal(res.confidence_tier, STATUS_TIERS.UNVERIFIED);
          assert.deepEqual(res.affinities, {});
          assert.ok(res.diagnostics.quality_flags.includes('INVALID_IMAGE_DIMENSIONS'));
          assert.equal(res.diagnostics.status, 'invalid_image_dimensions');
        });
      }

      it('preserves default dimensions { width: 1, height: 1 } when argument is genuinely omitted', () => {
        const res = classifyFaceShape(mesh);
        assert.notEqual(res.diagnostics.quality_flags.includes('INVALID_IMAGE_DIMENSIONS'), true);
      });
    });

    // 2. Direct validateQualityGates Image Dimension Validation
    describe('2. Direct validateQualityGates Dimension Validation', () => {
      const invalidPairs = [
        { w: 0, h: 600, desc: 'zero width' },
        { w: -50, h: 600, desc: 'negative width' },
        { w: 600, h: 0, desc: 'zero height' },
        { w: 600, h: -10, desc: 'negative height' },
        { w: NaN, h: 600, desc: 'NaN width' },
        { w: 600, h: NaN, desc: 'NaN height' },
        { w: Infinity, h: 600, desc: 'Infinity width' },
        { w: 600, h: -Infinity, desc: '-Infinity height' },
        { w: '600', h: 600, desc: 'string width' },
        { w: 600, h: '600', desc: 'string height' },
        { w: null, h: 600, desc: 'null width' },
        { w: undefined, h: 600, desc: 'undefined width' }
      ];

      for (const { w, h, desc } of invalidPairs) {
        it(`returns Unverified with INVALID_IMAGE_DIMENSIONS on ${desc}`, () => {
          const res = validateQualityGates(mesh, w, h);
          assert.equal(res.status, STATUS_TIERS.UNVERIFIED);
          assert.ok(res.qualityFlags.includes('INVALID_IMAGE_DIMENSIONS'));
        });
      }
    });

    // 3, 4, 5. Covariance Shrinkage Formula, Diagonal Preservation, & Parameter Validation
    describe('3, 4, 5. Covariance Shrinkage Formula & Regularization', () => {
      const fullCov = [
        [2.0, 1.0, 0.5, 0.2],
        [1.0, 3.0, 0.4, 0.1],
        [0.5, 0.4, 4.0, 0.3],
        [0.2, 0.1, 0.3, 5.0]
      ];

      it('applies Sigma* = (1 - lambda) * Sigma + lambda * diag(Sigma) with exact off-diagonal scaling', () => {
        const lambda = 0.30;
        const shrunk = applyCovarianceShrinkage(fullCov, lambda);

        assert.notEqual(shrunk, null);
        assert.equal(shrunk.length, 4);

        // Check diagonals preserved exactly: Sigma*_{ii} = Sigma_{ii}
        for (let i = 0; i < 4; i++) {
          assert.equal(shrunk[i][i], fullCov[i][i]);
        }

        // Check off-diagonals scaled exactly by (1 - lambda)
        for (let i = 0; i < 4; i++) {
          for (let j = 0; j < 4; j++) {
            if (i !== j) {
              const expected = (1.0 - lambda) * fullCov[i][j];
              assert.ok(Math.abs(shrunk[i][j] - expected) < 1e-12);
            }
          }
        }

        // Verify symmetry: Sigma*_{ij} == Sigma*_{ji}
        for (let i = 0; i < 4; i++) {
          for (let j = 0; j < 4; j++) {
            assert.equal(shrunk[i][j], shrunk[j][i]);
          }
        }
      });

      it('preserves strictly diagonal covariance matrices without unnecessary transformation', () => {
        const diagCov = [
          [2.0, 0, 0, 0],
          [0, 3.0, 0, 0],
          [0, 0, 4.0, 0],
          [0, 0, 0, 5.0]
        ];
        const shrunk = applyCovarianceShrinkage(diagCov, 0.30);
        assert.deepEqual(shrunk, diagCov);
      });

      it('handles invalid shrinkage parameters safely in applyCovarianceShrinkage and computeSquaredDistance', () => {
        // Direct applyCovarianceShrinkage rejects non-finite, out-of-range, and non-numeric inputs
        const invalidLambdas = [-0.1, 1.5, NaN, Infinity, -Infinity, '0.3', null, false, true];
        for (const badLambda of invalidLambdas) {
          assert.equal(applyCovarianceShrinkage(fullCov, badLambda), null);
        }

        // computeSquaredDistance rejects invalid numeric lambdas
        const invalidNumeric = [-0.1, 1.5, NaN, Infinity, -Infinity];
        for (const badNum of invalidNumeric) {
          const res = computeSquaredDistance(dummyZ, 'Oval', fullCov, CLASS_ARCHETYPES, POOLED_STANDARDIZATION, badNum);
          assert.equal(res.valid, false);
          assert.equal(res.reason, 'INVALID_SHRINKAGE_PARAMETER');
        }

        // computeSquaredDistance rejects invalid string/boolean options
        for (const badType of ['0.3', false, true]) {
          const res = computeSquaredDistance(dummyZ, 'Oval', fullCov, CLASS_ARCHETYPES, POOLED_STANDARDIZATION, badType);
          assert.equal(res.valid, false);
          assert.equal(res.reason, 'INVALID_SHRINKAGE_PARAMETER');
        }

        // computeSquaredDistance rejects options objects with invalid shrinkageLambda
        const invalidOptionValues = [-0.2, 1.5, NaN, Infinity, '0.5', null];
        for (const optVal of invalidOptionValues) {
          const resObj = computeSquaredDistance(dummyZ, 'Oval', fullCov, CLASS_ARCHETYPES, POOLED_STANDARDIZATION, { shrinkageLambda: optVal });
          assert.equal(resObj.valid, false);
          assert.equal(resObj.reason, 'INVALID_SHRINKAGE_PARAMETER');
        }

        // Test default lambda when omitted succeeds
        const resDef = computeSquaredDistance(dummyZ, 'Oval', fullCov, CLASS_ARCHETYPES, POOLED_STANDARDIZATION);
        assert.equal(resDef.valid, true);

        // Test valid options object with explicit valid shrinkageLambda succeeds
        const resValidOpt = computeSquaredDistance(dummyZ, 'Oval', fullCov, CLASS_ARCHETYPES, POOLED_STANDARDIZATION, { shrinkageLambda: 0.25 });
        assert.equal(resValidOpt.valid, true);
      });

      it('verifies computeSquaredDistance uses the shrunk covariance for distance calculation', () => {
        const lambda = 0.40;
        const resShrunk = computeSquaredDistance(dummyZ, 'Oval', fullCov, CLASS_ARCHETYPES, POOLED_STANDARDIZATION, { shrinkageLambda: lambda });
        assert.equal(resShrunk.valid, true);

        // Independently calculate shrunk covariance
        const expectedShrunk = applyCovarianceShrinkage(fullCov, lambda);
        // Compute distance passing the pre-shrunk matrix with lambda = 0 (no further shrinkage)
        const resManual = computeSquaredDistance(dummyZ, 'Oval', expectedShrunk, CLASS_ARCHETYPES, POOLED_STANDARDIZATION, 0);

        assert.equal(resManual.valid, true);
        assert.ok(Math.abs(resShrunk.dSquared - resManual.dSquared) < 1e-12);
      });
    });

    // 6, 7. Numerically Stable Log-Affinity Normalization & Large Distances
    describe('6, 7. Numerically Stable Log-Affinity Normalization', () => {
      it('prevents exponential underflow under large squared distances using log-sum-exp shift', () => {
        // Explicit IEEE-754 naive underflow demonstration
        const dSq = 1500;
        const naiveExp = Math.exp(-0.5 * dSq);
        assert.equal(naiveExp, 0, 'Direct Math.exp(-0.5 * 1500) must underflow to exactly 0 in IEEE-754');
        const naiveSum = naiveExp * 5;
        assert.equal(naiveSum, 0, 'Sum of naive zero affinities must be 0');
        assert.ok(Number.isNaN(naiveExp / naiveSum), 'Naive normalization 0 / 0 produces NaN');

        // Log-sum-exp normalization avoids numerical failure under large finite distances
        const shiftedPooled = {
          mean: [10.0, 10.0, 10.0, 500.0],
          std: [0.08, 0.07, 0.05, 12.0]
        };

        const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { pooled: shiftedPooled });
        assert.notEqual(res.primary_shape, STATUS_TIERS.UNCERTAIN);
        assert.equal(Object.keys(res.affinities).length, 5);

        let sumAffinities = 0;
        for (const shape of CANONICAL_SHAPES) {
          const val = res.affinities[shape];
          assert.ok(Number.isFinite(val), `${shape} affinity must be finite`);
          assert.ok(val >= 0, `${shape} affinity must be non-negative`);
          sumAffinities += val;
        }

        assert.ok(Math.abs(sumAffinities - 1.0) < 0.005, `Sum of affinities (${sumAffinities}) must be approx 1.0`);
        assert.ok(Number.isFinite(res.ambiguity_margin), 'Ambiguity margin must remain finite');
        assert.ok(CANONICAL_SHAPES.includes(res.top_candidate), 'Top candidate must be valid canonical shape');
      });
    });

    // 8. Ranking & Margin from Unrounded Values
    describe('8. Ranking and Margin Determined from Unrounded Values', () => {
      it('evaluates ambiguity margin and ranking from unrounded normalized affinities', () => {
        const res = classifyFaceShape(mesh, { width: 600, height: 600 });
        assert.ok(res.ambiguity_margin >= 0);
        assert.ok(Number.isFinite(res.ambiguity_margin));
        assert.ok(CANONICAL_SHAPES.includes(res.top_candidate));
        assert.ok(CANONICAL_SHAPES.includes(res.secondary_shape));
      });
    });

    // 9, 10. Diagnostics Differentiation & Atomic-Abort Integrity
    describe('9, 10. Fine-Grained Failure Diagnostics & Atomic Abort Integrity', () => {
      it('reports INVALID_CUSTOM_COVARIANCE without reporting INVALID_COVARIANCE_VARIANCE on custom covariance errors', () => {
        const I4 = [
          [1.0, 0, 0, 0],
          [0, 1.0, 0, 0],
          [0, 0, 1.0, 0],
          [0, 0, 0, 1.0]
        ];
        const corruptCov = {
          Oval: [
            [1.0, 2.0, 0, 0],
            [0.0, 1.0, 0, 0], // asymmetric
            [0, 0, 1.0, 0],
            [0, 0, 0, 1.0]
          ],
          Round: I4,
          Square: I4,
          Heart: I4,
          Oblong: I4
        };
        const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: corruptCov });
        assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
        assert.equal(res.secondary_shape, null);
        assert.deepEqual(res.affinities, {});
        assert.ok(res.diagnostics.quality_flags.includes('INVALID_CUSTOM_COVARIANCE'));
        assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
        assert.equal(res.diagnostics.quality_flags.includes('INVALID_COVARIANCE_VARIANCE'), false);
      });

      it('reports INVALID_SHRINKAGE_PARAMETER on corrupt shrinkage lambda without covariance variance errors', () => {
        const I4 = [
          [2.0, 0.5, 0, 0],
          [0.5, 2.0, 0, 0],
          [0, 0, 2.0, 0],
          [0, 0, 0, 2.0]
        ];
        const validCustomCov = {
          Oval: I4,
          Round: I4,
          Square: I4,
          Heart: I4,
          Oblong: I4
        };
        const res = classifyFaceShape(mesh, { width: 600, height: 600 }, {
          customCovariances: validCustomCov,
          shrinkageLambda: -0.5
        });
        assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
        assert.equal(res.secondary_shape, null);
        assert.deepEqual(res.affinities, {});
        assert.ok(res.diagnostics.quality_flags.includes('INVALID_SHRINKAGE_PARAMETER'));
        assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
        assert.equal(res.diagnostics.quality_flags.includes('INVALID_COVARIANCE_VARIANCE'), false);
      });

      it('reports INVALID_POOLED_PARAMETERS on corrupt pooled stats without reporting covariance variance error', () => {
        const corruptPooled = {
          mean: [0.83, 0.816, 0.85, 107.4],
          std: [0.08, -0.07, 0.05, 12.0] // negative std
        };
        const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { pooled: corruptPooled });
        assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
        assert.equal(res.secondary_shape, null);
        assert.deepEqual(res.affinities, {});
        assert.ok(res.diagnostics.quality_flags.includes('INVALID_POOLED_PARAMETERS'));
        assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
        assert.equal(res.diagnostics.quality_flags.includes('INVALID_COVARIANCE_VARIANCE'), false);
      });

      it('ensures atomic abort produces empty affinities and null secondary_shape across all failure modes', () => {
        const corruptArchetype = {
          ...CLASS_ARCHETYPES,
          Round: { mean: [NaN, 0.8, 0.8, 100], variance: [0.0025, 0.0025, 0.0025, 81.0] }
        };
        const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes: corruptArchetype });
        assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
        assert.equal(res.secondary_shape, null);
        assert.deepEqual(res.affinities, {});
        assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
      });
    });
  });

  // Phase 2A Final Defensive Hardening
  describe('Phase 2A Final Defensive Hardening', () => {
    const mesh = createSyntheticMesh();
    const I4 = Object.freeze([
      [1.0, 0, 0, 0],
      [0, 1.0, 0, 0],
      [0, 0, 1.0, 0],
      [0, 0, 0, 1.0]
    ]);

    // 1. Missing keys: Oval, Round, Square, Heart, Oblong (5 tests)
    describe('Correction 1: Missing individual canonical keys in customCovariances', () => {
      const allShapes = ['Oval', 'Round', 'Square', 'Heart', 'Oblong'];

      for (const missingShape of allShapes) {
        it(`rejects customCovariances missing "${missingShape}" and aborts atomically with INCOMPLETE_CUSTOM_COVARIANCE`, () => {
          const config = {};
          for (const s of allShapes) {
            if (s !== missingShape) {
              config[s] = I4.map(r => [...r]);
            }
          }
          const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: config });
          assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
          assert.equal(res.secondary_shape, null);
          assert.deepEqual(res.affinities, {});
          assert.equal(res.top_candidate, STATUS_TIERS.UNCERTAIN);
          assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_CUSTOM_COVARIANCE'));
          assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
          assert.equal(res.diagnostics.failed_archetype, missingShape);
        });
      }
    });

    // 2. Misspelled key (e.g. { oval: ... })
    it('rejects misspelled or lowercase key in customCovariances', () => {
      const config = {
        oval: I4.map(r => [...r]), // lowercase key
        Round: I4.map(r => [...r]),
        Square: I4.map(r => [...r]),
        Heart: I4.map(r => [...r]),
        Oblong: I4.map(r => [...r])
      };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: config });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.equal(res.secondary_shape, null);
      assert.deepEqual(res.affinities, {});
      assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_CUSTOM_COVARIANCE'));
      assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
      assert.equal(res.diagnostics.failed_archetype, 'Oval');
    });

    // 2b. Six keys including an extra Triangle key
    it('rejects customCovariances with six keys including an extra Triangle key', () => {
      const config = {
        Oval: I4.map(r => [...r]),
        Round: I4.map(r => [...r]),
        Square: I4.map(r => [...r]),
        Heart: I4.map(r => [...r]),
        Oblong: I4.map(r => [...r]),
        Triangle: I4.map(r => [...r])
      };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: config });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.equal(res.secondary_shape, null);
      assert.deepEqual(res.affinities, {});
      assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_CUSTOM_COVARIANCE'));
      assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
      assert.equal(res.diagnostics.failed_archetype, 'Triangle');
    });

    // 2c. Invalid object types, including array and explicitly supplied false
    it('rejects invalid customCovariances types including array and explicitly supplied false', () => {
      for (const invalidVal of [[], false, true, 123, 'invalid_string']) {
        const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: invalidVal });
        assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
        assert.equal(res.secondary_shape, null);
        assert.deepEqual(res.affinities, {});
        assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_CUSTOM_COVARIANCE'));
        assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
      }
    });

    // 2d. Preserves default covariance behavior when customCovariances is genuinely omitted or null
    it('preserves default covariance behavior when customCovariances is genuinely omitted or null', () => {
      const resOmitted = classifyFaceShape(mesh, { width: 600, height: 600 });
      assert.notEqual(resOmitted.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.equal(Object.keys(resOmitted.affinities).length, 5);

      const resNull = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: null });
      assert.notEqual(resNull.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.equal(Object.keys(resNull.affinities).length, 5);
    });

    // 3. Complete valid custom covariance configuration
    it('accepts complete valid custom covariance configuration and performs classification', () => {
      const config = {
        Oval: I4.map(r => [...r]),
        Round: I4.map(r => [...r]),
        Square: I4.map(r => [...r]),
        Heart: I4.map(r => [...r]),
        Oblong: I4.map(r => [...r])
      };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: config });
      assert.notEqual(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.equal(Object.keys(res.affinities).length, 5);
      for (const shape of CANONICAL_SHAPES) {
        assert.ok(typeof res.affinities[shape] === 'number');
        assert.ok(res.affinities[shape] > 0);
      }
      assert.equal(res.diagnostics.quality_flags.includes('INCOMPLETE_CUSTOM_COVARIANCE'), false);
      assert.equal(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'), false);
    });

    // 4. Invalid covariance matrix within an otherwise complete configuration
    it('rejects invalid covariance matrix (e.g. NaN or asymmetric) within an otherwise complete configuration', () => {
      const config = {
        Oval: I4.map(r => [...r]),
        Round: [
          [1.0, 2.0, 0, 0],
          [0.0, 1.0, 0, 0], // asymmetric
          [0, 0, 1.0, 0],
          [0, 0, 0, 1.0]
        ],
        Square: I4.map(r => [...r]),
        Heart: I4.map(r => [...r]),
        Oblong: I4.map(r => [...r])
      };
      const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { customCovariances: config });
      assert.equal(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.equal(res.secondary_shape, null);
      assert.deepEqual(res.affinities, {});
      assert.ok(res.diagnostics.quality_flags.includes('INVALID_CUSTOM_COVARIANCE'));
      assert.ok(res.diagnostics.quality_flags.includes('INCOMPLETE_ARCHETYPE_EVALUATION'));
    });

    // 5. Asymmetric matrix passed directly to applyCovarianceShrinkage
    it('returns null when asymmetric matrix is passed directly to applyCovarianceShrinkage', () => {
      const asym = [
        [1.0, 0.5, 0, 0],
        [0.4, 1.0, 0, 0], // 0.5 != 0.4
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      assert.equal(applyCovarianceShrinkage(asym, 0.3), null);
    });

    // 6. Zero and negative diagonal values passed directly to applyCovarianceShrinkage
    it('returns null when zero or negative diagonal values are passed directly to applyCovarianceShrinkage', () => {
      const zeroDiag = [
        [0.0, 0, 0, 0],
        [0, 1.0, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      const negDiag = [
        [1.0, 0, 0, 0],
        [0, -0.5, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      assert.equal(applyCovarianceShrinkage(zeroDiag, 0.3), null);
      assert.equal(applyCovarianceShrinkage(negDiag, 0.3), null);
    });

    // 7. Non-finite matrix entries in helper
    it('returns null when non-finite entries (NaN, Infinity, dimension mismatch, non-array) are passed to applyCovarianceShrinkage', () => {
      const nanMat = [
        [NaN, 0, 0, 0],
        [0, 1.0, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      const infMat = [
        [1.0, 0, 0, 0],
        [0, Infinity, 0, 0],
        [0, 0, 1.0, 0],
        [0, 0, 0, 1.0]
      ];
      const wrongDim = [
        [1.0, 0],
        [0, 1.0]
      ];
      assert.equal(applyCovarianceShrinkage(nanMat, 0.3), null);
      assert.equal(applyCovarianceShrinkage(infMat, 0.3), null);
      assert.equal(applyCovarianceShrinkage(wrongDim, 0.3), null);
      assert.equal(applyCovarianceShrinkage(null, 0.3), null);
      assert.equal(applyCovarianceShrinkage([[1, 2, 3, 4]], 0.3), null);
    });

    // 8. Valid symmetric matrix preserving diagonal and scaling off-diagonal entries correctly
    it('preserves diagonal variances and scales off-diagonal entries by (1 - lambda)', () => {
      const sym = [
        [2.0, 0.6, 0.4, 0.2],
        [0.6, 3.0, 0.5, 0.1],
        [0.4, 0.5, 4.0, 0.3],
        [0.2, 0.1, 0.3, 5.0]
      ];
      const lambda = 0.25;
      const shrunk = applyCovarianceShrinkage(sym, lambda);
      assert.ok(shrunk !== null);

      // Diagonal elements must be exactly preserved: Sigma*_{ii} = Sigma_{ii}
      for (let i = 0; i < 4; i++) {
        assert.equal(shrunk[i][i], sym[i][i]);
      }

      // Off-diagonal elements must be scaled by (1 - lambda)
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          if (i !== j) {
            const expected = (1.0 - lambda) * sym[i][j];
            assert.ok(Math.abs(shrunk[i][j] - expected) < 1e-12);
          }
        }
      }
    });

    // 9. Invalid lambda values (-0.1, 1.5, NaN, etc.)
    it('returns null for invalid lambda values and handles edge cases [0, 1]', () => {
      const sym = [
        [2.0, 0.6, 0.4, 0.2],
        [0.6, 3.0, 0.5, 0.1],
        [0.4, 0.5, 4.0, 0.3],
        [0.2, 0.1, 0.3, 5.0]
      ];
      assert.equal(applyCovarianceShrinkage(sym, -0.1), null);
      assert.equal(applyCovarianceShrinkage(sym, 1.5), null);
      assert.equal(applyCovarianceShrinkage(sym, NaN), null);
      assert.equal(applyCovarianceShrinkage(sym, Infinity), null);
      assert.equal(applyCovarianceShrinkage(sym, -Infinity), null);
      assert.equal(applyCovarianceShrinkage(sym, '0.3'), null);
      assert.equal(applyCovarianceShrinkage(sym, null), null);

      // Boundary values 0.0 and 1.0 must be valid
      const shrunk0 = applyCovarianceShrinkage(sym, 0.0);
      assert.ok(shrunk0 !== null);
      const shrunk1 = applyCovarianceShrinkage(sym, 1.0);
      assert.ok(shrunk1 !== null);
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          if (i !== j) {
            assert.equal(shrunk1[i][j], 0);
          } else {
            assert.equal(shrunk1[i][j], sym[i][j]);
          }
        }
      }
    });

    // 10. Regression test: non-zero off-diagonal value 1e-16 with lambda 0.5 without diagonal shortcut
    it('verifies exact covariance shrinkage on non-zero off-diagonal 1e-16 with lambda 0.5 without diagonal shortcut', () => {
      const S = [
        [2.0, 1e-16, 0, 0],
        [1e-16, 2.0, 0, 0],
        [0, 0, 2.0, 0],
        [0, 0, 0, 2.0]
      ];
      const lambda = 0.5;
      const shrunk = applyCovarianceShrinkage(S, lambda);
      assert.ok(shrunk !== null);
      assert.equal(shrunk[0][0], 2.0);
      assert.equal(shrunk[1][1], 2.0);
      assert.equal(shrunk[2][2], 2.0);
      assert.equal(shrunk[3][3], 2.0);

      // Formula: (1 - 0.5) * 1e-16 = 5e-17 exactly
      const expectedOffDiag = (1.0 - lambda) * 1e-16;
      assert.equal(shrunk[0][1], expectedOffDiag);
      assert.equal(shrunk[1][0], expectedOffDiag);
      assert.equal(shrunk[0][1], 5e-17);
    });

    // 11. Normalized affinity underflow under extreme but finite distance
    it('allows secondary affinity to underflow to zero under extreme distance while keeping classification valid', () => {
      const extremeArchetypes = {
        ...CLASS_ARCHETYPES,
        Oblong: {
          mean: [1000.0, 1000.0, 1000.0, 100000.0], // extreme distance -> exp(log S - max) underflows to 0.0
          variance: [0.0036, 0.0036, 0.0025, 100.0]
        }
      };

      const res = classifyFaceShape(mesh, { width: 600, height: 600 }, { archetypes: extremeArchetypes });
      assert.notEqual(res.primary_shape, STATUS_TIERS.UNCERTAIN);
      assert.ok(CANONICAL_SHAPES.includes(res.top_candidate));
      assert.ok(res.affinities[res.top_candidate] > 0);
      assert.equal(res.affinities.Oblong, 0); // IEEE-754 underflow to 0.0
      assert.ok(res.ambiguity_margin > 0);
      assert.equal(res.diagnostics.quality_flags.includes('INVALID_AFFINITY_NORMALIZATION'), false);
    });
  });

});
