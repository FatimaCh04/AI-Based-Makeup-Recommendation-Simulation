/**
 * GLAMAI Face Shape Analyzer (Phase 2A Standalone Utility)
 * 
 * Client-Side Geometric Classifier for Facial Morphology
 * 
 * Mathematical Formulation:
 * - Pixel-space 2D roll inverse rotation around mid-ocular center.
 * - Canonical 4-Feature Vector: X = [FAR, JCR, FCR, theta_jaw].
 * - Standardized Z-space regularized squared Mahalanobis distance with
 *   cyclic Jacobi condition-number validation, positive-definiteness guarantee,
 *   and diagonal squared-distance fallback.
 * - Multi-tiered heuristic quality gates: exhaustive landmark completeness (468 points),
 *   bounding box scale, raw boundary proximity, roll limit, degenerate eye-span,
 *   strict non-clamped dimensional thresholds, vertical ordering sanity,
 *   and horizontal symmetry proxy.
 * - Status tiers: Unverified, Uncertain, Ambiguous, Moderate estimate, Confident estimate.
 * - Decoupled morphological diagnostics: MAR and VFR.
 * 
 * DISCLAIMER:
 * This implementation is an experimental prototype. All statistical class parameters
 * and margin decision thresholds are uncalibrated engineering placeholders.
 * They do not represent clinically validated or empirically proven predictive accuracy.
 */

// Immutable Diagnostic Metadata
export const PROTOTYPE_METADATA = Object.freeze({
  is_calibrated: false,
  calibration_status: 'experimental_prototype_uncalibrated',
  model_type: 'prototype_distance_heuristic',
  model_version: '0.1.0-phase2a',
  feature_vector: ['FAR', 'JCR', 'FCR', 'theta_jaw'],
  calibration_disclaimer: 'Parameters and thresholds are uncalibrated engineering placeholders. Not for clinical, anthropometric, or diagnostic use.'
});

export const CANONICAL_SHAPES = Object.freeze(['Oval', 'Round', 'Square', 'Heart', 'Oblong']);

export const STATUS_TIERS = Object.freeze({
  UNVERIFIED: 'Unverified',
  UNCERTAIN: 'Uncertain',
  AMBIGUOUS: 'Ambiguous',
  MODERATE: 'Moderate estimate',
  CONFIDENT: 'Confident estimate'
});

// Key Canonical Landmark Indices (MediaPipe 468/478 mesh)
export const LANDMARK_INDICES = Object.freeze({
  faceOvalTop: 10,       // Estimated upper forehead facial-mesh boundary proxy
  chinGnathion: 152,     // Soft-tissue menton / chin-apex proxy
  nasion: 168,           // Soft-tissue nasion proxy
  pronasale: 1,          // Soft-tissue nose tip proxy
  leftZygion: 234,       // Lateral cheekbone edge (viewer left)
  rightZygion: 454,      // Lateral cheekbone edge (viewer right)
  leftTemple: 54,        // Supraorbital / lateral forehead contour margin (viewer left)
  rightTemple: 284,      // Supraorbital / lateral forehead contour margin (viewer right)
  leftJawAnchor: 58,     // Lower-jaw contour boundary anchor (viewer left)
  rightJawAnchor: 288,   // Lower-jaw contour boundary anchor (viewer right)
  leftExocanthion: 33,   // Left eye lateral canthus
  rightExocanthion: 263  // Right eye lateral canthus
});

// Heuristic Quality Gate Thresholds
export const QUALITY_THRESHOLDS = Object.freeze({
  MIN_LANDMARK_COUNT: 468,
  MIN_BOUNDING_BOX_WIDTH: 0.18,      // 18% of image width
  MIN_BOUNDING_BOX_HEIGHT: 0.22,     // 22% of image height
  BOUNDARY_PROXIMITY_MARGIN: 0.015,  // 1.5% from raw border
  MAX_ROLL_DEGREES: 25.0,
  MIN_INTEROCULAR_DISTANCE_PX: 25.0,
  MIN_PHYSIO_HEIGHT_PX: 50.0,
  MIN_CHEEK_WIDTH_PX: 40.0,
  MIN_JAW_VECTOR_PX: 15.0,
  MIN_MORPHO_HEIGHT_PX: 35.0,
  MAX_SYMMETRY_PROXY: 0.35,
  VFR_LOW: 0.52,
  VFR_HIGH: 0.78,
  MARGIN_AMBIGUOUS: 0.06,
  MARGIN_CONFIDENT: 0.15
});

/**
 * Uncalibrated Archetype Centroids & Variance Baselines (Engineering Placeholders)
 * Values stored strictly in physical raw feature units:
 * Order: [FAR, JCR, FCR, theta_jaw (degrees)]
 * Variances: dimensionless ratios squared for 0..2, degrees squared for 3
 */
export const CLASS_ARCHETYPES = Object.freeze({
  Oval: {
    mean: [0.84, 0.80, 0.83, 102.0],
    variance: [0.0025, 0.0025, 0.0025, 81.0]
  },
  Round: {
    mean: [0.89, 0.85, 0.83, 118.0],
    variance: [0.0025, 0.0025, 0.0025, 81.0]
  },
  Square: {
    mean: [0.88, 0.90, 0.88, 116.0],
    variance: [0.0025, 0.0025, 0.0025, 81.0]
  },
  Heart: {
    mean: [0.82, 0.73, 0.90, 95.0],
    variance: [0.0036, 0.0025, 0.0025, 81.0]
  },
  Oblong: {
    mean: [0.72, 0.80, 0.81, 106.0],
    variance: [0.0036, 0.0036, 0.0025, 100.0]
  }
});

// Pooled Standardization Statistics Across Archetypes (Physical Raw Units)
export const POOLED_STANDARDIZATION = Object.freeze({
  mean: [0.830, 0.816, 0.850, 107.4],
  std: [0.080, 0.070, 0.050, 12.0]
});

// Shrinkage regularization parameter
export const SHRINKAGE_LAMBDA = 0.30;
export const VARIANCE_FLOOR = 1e-4;
export const CONDITION_NUMBER_MAX = 1e4;

/**
 * Applies linear covariance shrinkage regularization:
 * Sigma* = (1 - lambda) * Sigma + lambda * diag(Sigma)
 * 
 * Preserves diagonal variances exactly:
 * Sigma*_{ii} = (1 - lambda) * Sigma_{ii} + lambda * Sigma_{ii} = Sigma_{ii}
 * Off-diagonal elements are scaled by (1 - lambda):
 * Sigma*_{ij} = (1 - lambda) * Sigma_{ij} (for i != j)
 * 
 * @param {Array<Array<number>>} Sigma - Symmetric 4x4 covariance matrix
 * @param {number} [lambda=SHRINKAGE_LAMBDA] - Shrinkage intensity in [0, 1]
 * @returns {Array<Array<number>>|null} Shrunk covariance matrix or null if invalid
 */
export function applyCovarianceShrinkage(Sigma, lambda = SHRINKAGE_LAMBDA) {
  // 1. Validate lambda: finite number within [0, 1]
  if (!Number.isFinite(lambda) || lambda < 0 || lambda > 1) {
    return null;
  }

  // 2. Validate dimensions: exactly 4 rows and 4 columns
  if (!Array.isArray(Sigma) || Sigma.length !== 4) {
    return null;
  }
  for (let i = 0; i < 4; i++) {
    if (!Array.isArray(Sigma[i]) || Sigma[i].length !== 4) {
      return null;
    }
  }

  // 3. Validate finite numbers and strictly positive diagonals
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      if (typeof Sigma[i][j] !== 'number' || !Number.isFinite(Sigma[i][j])) {
        return null;
      }
    }
    if (Sigma[i][i] <= 0) {
      return null;
    }
  }

  // 4. Validate symmetry: Math.abs(Sigma[i][j] - Sigma[j][i]) <= 1e-10
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      if (Math.abs(Sigma[i][j] - Sigma[j][i]) > 1e-10) {
        return null;
      }
    }
  }

  // 5. Apply exact linear shrinkage formula unconditionally (no diagonal shortcut):
  // SigmaStar[i][i] = Sigma[i][i]
  // SigmaStar[i][j] = (1 - lambda) * Sigma[i][j] for i !== j
  const S_star = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];

  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      if (i === j) {
        S_star[i][j] = Sigma[i][j];
      } else {
        S_star[i][j] = (1.0 - lambda) * Sigma[i][j];
      }
    }
  }

  return S_star;
}

/**
 * Calculates Euclidean distance between two 2D points.
 */
export function dist2D(p1, p2) {
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

/**
 * Computes 4x4 Cholesky decomposition: A = L * L^T.
 * Returns lower triangular matrix L or null if not positive-definite.
 */
export function cholesky4x4(A) {
  const L = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];

  for (let i = 0; i < 4; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = 0;
      for (let k = 0; k < j; k++) {
        sum += L[i][k] * L[j][k];
      }

      if (i === j) {
        const val = A[i][i] - sum;
        if (val <= 1e-7) {
          return null; // Not positive-definite
        }
        L[i][j] = Math.sqrt(val);
      } else {
        L[i][j] = (A[i][j] - sum) / L[j][j];
      }
    }
  }

  return L;
}

/**
 * Solves L * y = b using forward substitution for 4x4 lower triangular matrix L.
 */
export function forwardSolve4x4(L, b) {
  const y = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    let sum = 0;
    for (let k = 0; k < i; k++) {
      sum += L[i][k] * y[k];
    }
    y[i] = (b[i] - sum) / L[i][i];
  }
  return y;
}

/**
 * Computes eigenvalues and spectral condition number of a symmetric 4x4 matrix
 * using the cyclic Jacobi eigenvalue algorithm.
 * 
 * Validates:
 * - 4x4 array dimensions
 * - Finite numeric values
 * - Matrix symmetry (|A[i][j] - A[j][i]| <= 1e-10)
 * 
 * Returns:
 * - valid: boolean
 * - converged: boolean
 * - isPositiveDefinite: boolean (true if lambdaMin > 1e-10)
 * - lambdaMin: number
 * - lambdaMax: number
 * - kappa: number (lambdaMax / lambdaMin, or Infinity if lambdaMin <= 1e-10)
 * - eigenvalues: number[] (sorted ascending)
 * - reason?: string
 */
export function computeMatrixConditionNumber(A, maxSweeps = 15, tol = 1e-12) {
  if (!Array.isArray(A) || A.length !== 4) {
    return { valid: false, converged: false, isPositiveDefinite: false, lambdaMin: 0, lambdaMax: 0, kappa: Infinity, eigenvalues: [], reason: 'INVALID_DIMENSIONS' };
  }
  for (let i = 0; i < 4; i++) {
    if (!Array.isArray(A[i]) || A[i].length !== 4) {
      return { valid: false, converged: false, isPositiveDefinite: false, lambdaMin: 0, lambdaMax: 0, kappa: Infinity, eigenvalues: [], reason: 'INVALID_DIMENSIONS' };
    }
    for (let j = 0; j < 4; j++) {
      if (!Number.isFinite(A[i][j])) {
        return { valid: false, converged: false, isPositiveDefinite: false, lambdaMin: 0, lambdaMax: 0, kappa: Infinity, eigenvalues: [], reason: 'NON_FINITE_VALUES' };
      }
    }
  }
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      if (Math.abs(A[i][j] - A[j][i]) > 1e-10) {
        return { valid: false, converged: false, isPositiveDefinite: false, lambdaMin: 0, lambdaMax: 0, kappa: Infinity, eigenvalues: [], reason: 'ASYMMETRIC_MATRIX' };
      }
    }
  }

  const S = A.map(row => [...row]);
  let converged = false;

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let offDiagSum = 0;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 4; q++) {
        offDiagSum += Math.abs(S[p][q]);
      }
    }
    if (offDiagSum < tol) {
      converged = true;
      break;
    }

    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 4; q++) {
        const spq = S[p][q];
        if (Math.abs(spq) < 1e-15) continue;
        const spp = S[p][p];
        const sqq = S[q][q];
        const tau = (sqq - spp) / (2.0 * spq);
        const t = Math.sign(tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.hypot(1.0, tau));
        const c = 1.0 / Math.hypot(1.0, t);
        const s = t * c;
        const theta = s / (1.0 + c);

        S[p][q] = 0;
        S[q][p] = 0;
        S[p][p] = spp - t * spq;
        S[q][q] = sqq + t * spq;

        for (let j = 0; j < p; j++) {
          const sjp = S[j][p];
          const sjq = S[j][q];
          S[j][p] = sjp - s * (sjq + theta * sjp);
          S[p][j] = S[j][p];
          S[j][q] = sjq + s * (sjp - theta * sjq);
          S[q][j] = S[j][q];
        }
        for (let j = p + 1; j < q; j++) {
          const spj = S[p][j];
          const sjq = S[j][q];
          S[p][j] = spj - s * (sjq + theta * spj);
          S[j][p] = S[p][j];
          S[j][q] = sjq + s * (spj - theta * sjq);
          S[q][j] = S[j][q];
        }
        for (let j = q + 1; j < 4; j++) {
          const spj = S[p][j];
          const sqj = S[q][j];
          S[p][j] = spj - s * (sqj + theta * spj);
          S[j][p] = S[p][j];
          S[j][q] = sqj + s * (spj - theta * sqj);
          S[q][j] = S[j][q];
        }
      }
    }
  }

  if (!converged) {
    return { valid: false, converged: false, isPositiveDefinite: false, lambdaMin: 0, lambdaMax: 0, kappa: Infinity, eigenvalues: [], reason: 'EIGENVALUE_NON_CONVERGENCE' };
  }

  const ev = [S[0][0], S[1][1], S[2][2], S[3][3]].sort((a, b) => a - b);
  const lambdaMin = ev[0];
  const lambdaMax = ev[3];
  const isPositiveDefinite = lambdaMin > 1e-10;
  const kappa = isPositiveDefinite ? lambdaMax / lambdaMin : Infinity;

  return {
    valid: true,
    converged: true,
    isPositiveDefinite,
    lambdaMin,
    lambdaMax,
    kappa,
    eigenvalues: ev
  };
}

/**
 * Validates baseline archetype parameter dictionaries and pooled standardization constants.
 * Rejects NaN, Infinity, negative, zero variances or non-positive standard deviations.
 */
export function validateArchetypeParameters(archetypes = CLASS_ARCHETYPES, pooled = POOLED_STANDARDIZATION) {
  if (!pooled || !Array.isArray(pooled.mean) || pooled.mean.length !== 4 ||
      !Array.isArray(pooled.std) || pooled.std.length !== 4) {
    return { valid: false, reason: 'INVALID_POOLED_PARAMETERS' };
  }
  for (let k = 0; k < 4; k++) {
    if (!Number.isFinite(pooled.mean[k])) {
      return { valid: false, reason: 'INVALID_POOLED_PARAMETERS' };
    }
    if (!Number.isFinite(pooled.std[k]) || pooled.std[k] <= 0) {
      return { valid: false, reason: 'INVALID_POOLED_PARAMETERS' };
    }
  }

  if (!archetypes || typeof archetypes !== 'object') {
    return { valid: false, reason: 'INVALID_ARCHETYPE_PARAMETERS' };
  }

  for (const shape of CANONICAL_SHAPES) {
    const arch = archetypes[shape];
    if (!arch || !Array.isArray(arch.mean) || arch.mean.length !== 4 ||
        !Array.isArray(arch.variance) || arch.variance.length !== 4) {
      return { valid: false, reason: 'INVALID_ARCHETYPE_PARAMETERS', failedArchetype: shape };
    }
    for (let k = 0; k < 4; k++) {
      if (!Number.isFinite(arch.mean[k])) {
        return { valid: false, reason: 'INVALID_ARCHETYPE_PARAMETERS', failedArchetype: shape };
      }
      if (!Number.isFinite(arch.variance[k]) || arch.variance[k] <= 0) {
        return { valid: false, reason: 'INVALID_COVARIANCE_VARIANCE', failedArchetype: shape };
      }
    }
  }

  return { valid: true };
}

/**
 * Computes squared Mahalanobis distance D_M^2 = (Z - mu)^T * S^-1 * (Z - mu).
 * If Cholesky decomposition fails, or spectral condition number exceeds 10,000,
 * or matrix is not strictly positive-definite, falls back to diagonal squared standardized distance.
 * 
 * Strict Validation:
 * - Rejects non-finite or negative feature inputs.
 * - Rejects invalid archetype parameters.
 * - Rejects structurally invalid custom covariance matrices (dimensions, asymmetry, non-finite values, non-positive diagonals).
 * - Enforces that diagonal fallback uses strictly positive, finite variances.
 */
export function computeSquaredDistance(
  Z,
  classKey,
  customCovariance = null,
  archetypes = CLASS_ARCHETYPES,
  pooled = POOLED_STANDARDIZATION,
  options = {}
) {
  // 1. Validate feature vector Z
  if (!Array.isArray(Z) || Z.length !== 4) {
    return { valid: false, dSquared: NaN, reason: 'INVALID_FEATURE_VECTOR' };
  }
  for (let i = 0; i < 4; i++) {
    if (!Number.isFinite(Z[i])) {
      return { valid: false, dSquared: NaN, reason: 'NON_FINITE_FEATURE_VECTOR' };
    }
  }

  // 2. Validate archetype
  const archetype = archetypes?.[classKey];
  if (!archetype || !Array.isArray(archetype.mean) || archetype.mean.length !== 4 ||
      !Array.isArray(archetype.variance) || archetype.variance.length !== 4) {
    return { valid: false, dSquared: NaN, reason: 'INVALID_ARCHETYPE_PARAMETERS' };
  }
  for (let i = 0; i < 4; i++) {
    if (!Number.isFinite(archetype.mean[i])) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_ARCHETYPE_MEAN' };
    }
    if (!Number.isFinite(archetype.variance[i]) || archetype.variance[i] <= 0) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_COVARIANCE_VARIANCE' };
    }
  }

  // 3. Validate pooled parameters
  if (!pooled || !Array.isArray(pooled.mean) || pooled.mean.length !== 4 ||
      !Array.isArray(pooled.std) || pooled.std.length !== 4) {
    return { valid: false, dSquared: NaN, reason: 'INVALID_POOLED_PARAMETERS' };
  }
  for (let i = 0; i < 4; i++) {
    if (!Number.isFinite(pooled.mean[i])) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_POOLED_MEAN' };
    }
    if (!Number.isFinite(pooled.std[i]) || pooled.std[i] <= 0) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_POOLED_STD' };
    }
  }

  // 4. Project archetype mean to standardized Z-space
  const mu_Z = archetype.mean.map((m, k) => (m - pooled.mean[k]) / pooled.std[k]);

  // 5. Standardized diagonal variances
  // The variance floor is applied ONLY to otherwise valid positive variance
  const var_Z = archetype.variance.map((v, k) => {
    const rawStd = pooled.std[k];
    const zVar = v / (rawStd * rawStd);
    return Math.max(zVar, VARIANCE_FLOOR);
  });

  // Verify all var_Z are finite and strictly positive
  for (let i = 0; i < 4; i++) {
    if (!Number.isFinite(var_Z[i]) || var_Z[i] <= 0) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_COVARIANCE_VARIANCE' };
    }
  }

  // 6. Handle custom covariance if supplied
  let S_star;
  if (customCovariance !== null && customCovariance !== undefined) {
    if (!Array.isArray(customCovariance) || customCovariance.length !== 4) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_CUSTOM_COVARIANCE' };
    }
    for (let i = 0; i < 4; i++) {
      if (!Array.isArray(customCovariance[i]) || customCovariance[i].length !== 4) {
        return { valid: false, dSquared: NaN, reason: 'INVALID_CUSTOM_COVARIANCE' };
      }
      for (let j = 0; j < 4; j++) {
        if (!Number.isFinite(customCovariance[i][j])) {
          return { valid: false, dSquared: NaN, reason: 'INVALID_CUSTOM_COVARIANCE' };
        }
      }
    }
    // Symmetry check
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        if (Math.abs(customCovariance[i][j] - customCovariance[j][i]) > 1e-10) {
          return { valid: false, dSquared: NaN, reason: 'INVALID_CUSTOM_COVARIANCE' };
        }
      }
    }
    // Diagonal variances check: must be finite and strictly positive
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(customCovariance[i][i]) || customCovariance[i][i] <= 0) {
        return { valid: false, dSquared: NaN, reason: 'INVALID_CUSTOM_COVARIANCE' };
      }
    }
    // Determine and validate shrinkage parameter lambda
    let lambda = SHRINKAGE_LAMBDA;
    if (typeof options === 'number') {
      lambda = options;
    } else if (options && typeof options === 'object') {
      if (options.shrinkageLambda !== undefined) {
        lambda = options.shrinkageLambda;
      } else if (options.lambda !== undefined) {
        lambda = options.lambda;
      }
    } else if (options !== null && options !== undefined) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_SHRINKAGE_PARAMETER' };
    }

    if (!Number.isFinite(lambda) || lambda < 0 || lambda > 1) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_SHRINKAGE_PARAMETER' };
    }

    // Apply linear shrinkage: Sigma* = (1 - lambda) * Sigma + lambda * diag(Sigma)
    const shrunk = applyCovarianceShrinkage(customCovariance, lambda);
    if (!shrunk) {
      return { valid: false, dSquared: NaN, reason: 'INVALID_SHRINKAGE_PARAMETER' };
    }

    // Keep existing variance floor behavior for valid positive diagonal variances
    for (let i = 0; i < 4; i++) {
      shrunk[i][i] = Math.max(shrunk[i][i], VARIANCE_FLOOR);
    }

    S_star = shrunk;
  } else {
    S_star = [
      [var_Z[0], 0, 0, 0],
      [0, var_Z[1], 0, 0],
      [0, 0, var_Z[2], 0],
      [0, 0, 0, var_Z[3]]
    ];
  }

  // Difference vector in Z-space
  const diff = Z.map((z, k) => z - mu_Z[k]);

  // Spectral condition number and eigenvalue decomposition
  const spectral = computeMatrixConditionNumber(S_star);
  if (!spectral.valid) {
    return { valid: false, dSquared: NaN, reason: spectral.reason, spectral };
  }

  let isFallback = false;
  let dSquared = 0;

  // Use full covariance Cholesky only when strictly positive definite and well-conditioned
  if (spectral.isPositiveDefinite && spectral.kappa <= CONDITION_NUMBER_MAX) {
    const L = cholesky4x4(S_star);
    if (L) {
      const y = forwardSolve4x4(L, diff);
      dSquared = y[0] * y[0] + y[1] * y[1] + y[2] * y[2] + y[3] * y[3];
    } else {
      isFallback = true;
      dSquared = diff.reduce((acc, d, k) => acc + (diff[k] * diff[k]) / S_star[k][k], 0);
    }
  } else {
    // Approved diagonal fallback for valid but unsuitable (ill-conditioned or singular) matrices
    isFallback = true;
    dSquared = diff.reduce((acc, d, k) => acc + (diff[k] * diff[k]) / S_star[k][k], 0);
  }

  if (!Number.isFinite(dSquared) || dSquared < 0) {
    return { valid: false, dSquared: NaN, isFallback, spectral, reason: 'INVALID_DISTANCE' };
  }

  return { valid: true, dSquared, isFallback, spectral };
}

/**
 * Validates facial landmark integrity and morphological quality gates.
 * Returns { valid: boolean, status: string, qualityFlags: string[], metrics: Object }
 */
export function validateQualityGates(landmarks, width, height) {
  const qualityFlags = [];

  // 0. Strict Image Dimension Validation
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return {
      status: STATUS_TIERS.UNVERIFIED,
      qualityFlags: ['INVALID_IMAGE_DIMENSIONS']
    };
  }

  // 1. Point count check
  if (!landmarks || !Array.isArray(landmarks) || landmarks.length < QUALITY_THRESHOLDS.MIN_LANDMARK_COUNT) {
    return {
      status: STATUS_TIERS.UNVERIFIED,
      qualityFlags: ['LANDMARK_DETECTION_FAILED']
    };
  }

  // 2. Exhaustive coordinate finiteness check (indices 0 through 467)
  // Must execute strictly BEFORE calculating the bounding box
  for (let i = 0; i < QUALITY_THRESHOLDS.MIN_LANDMARK_COUNT; i++) {
    const pt = landmarks[i];
    if (
      !pt ||
      typeof pt !== 'object' ||
      typeof pt.x !== 'number' ||
      typeof pt.y !== 'number' ||
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y)
    ) {
      return {
        status: STATUS_TIERS.UNVERIFIED,
        qualityFlags: ['NON_FINITE_COORDINATES']
      };
    }
  }

  // 3. Facial bounding box scale calculation over all 468 base landmarks
  // (Safe to access landmarks[i].x and landmarks[i].y now because all 468 are validated finite numbers)
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < QUALITY_THRESHOLDS.MIN_LANDMARK_COUNT; i++) {
    const p = landmarks[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const wBox = maxX - minX;
  const hBox = maxY - minY;

  if (wBox < QUALITY_THRESHOLDS.MIN_BOUNDING_BOX_WIDTH || hBox < QUALITY_THRESHOLDS.MIN_BOUNDING_BOX_HEIGHT) {
    qualityFlags.push('FACE_SCALE_TOO_SMALL');
  }

  // 4. Pre-rotation boundary proximity check on raw normalized coordinates
  const boundaryMargin = QUALITY_THRESHOLDS.BOUNDARY_PROXIMITY_MARGIN;
  const boundaryCheckIndices = [
    LANDMARK_INDICES.faceOvalTop,
    LANDMARK_INDICES.chinGnathion,
    LANDMARK_INDICES.leftZygion,
    LANDMARK_INDICES.rightZygion,
    LANDMARK_INDICES.leftJawAnchor,
    LANDMARK_INDICES.rightJawAnchor
  ];

  for (const idx of boundaryCheckIndices) {
    const p = landmarks[idx];
    if (
      p.x <= boundaryMargin || p.x >= (1.0 - boundaryMargin) ||
      p.y <= boundaryMargin || p.y >= (1.0 - boundaryMargin)
    ) {
      qualityFlags.push('RAW_BOUNDARY_COLLISION_TRUNCATED');
      break;
    }
  }

  // Scale key coordinates to pixel units
  const px = {};
  for (const [key, idx] of Object.entries(LANDMARK_INDICES)) {
    px[key] = {
      x: landmarks[idx].x * width,
      y: landmarks[idx].y * height
    };
  }

  // 5. Inter-ocular distance & degenerate ocular scale check
  const dOcular = dist2D(px.leftExocanthion, px.rightExocanthion);
  if (!Number.isFinite(dOcular) || dOcular < QUALITY_THRESHOLDS.MIN_INTEROCULAR_DISTANCE_PX) {
    qualityFlags.push('DEGENERATE_INTEROCULAR_DISTANCE');
  }

  // 6. In-plane roll calculation & validation
  const deltaY = px.rightExocanthion.y - px.leftExocanthion.y;
  const deltaX = px.rightExocanthion.x - px.leftExocanthion.x;
  const rollRad = Math.atan2(deltaY, deltaX);
  const rollDeg = (rollRad * 180.0) / Math.PI;

  if (Math.abs(rollDeg) > QUALITY_THRESHOLDS.MAX_ROLL_DEGREES) {
    qualityFlags.push('EXCESSIVE_IN_PLANE_ROLL');
  }

  // Apply 2D inverse rotation by -rollRad around mid-ocular center
  const midEye = {
    x: (px.leftExocanthion.x + px.rightExocanthion.x) / 2.0,
    y: (px.leftExocanthion.y + px.rightExocanthion.y) / 2.0
  };

  const cosR = Math.cos(-rollRad);
  const sinR = Math.sin(-rollRad);

  const rot = {};
  for (const [key, pt] of Object.entries(px)) {
    const dx = pt.x - midEye.x;
    const dy = pt.y - midEye.y;
    rot[key] = {
      x: cosR * dx - sinR * dy + midEye.x,
      y: sinR * dx + cosR * dy + midEye.y
    };
  }

  // 7. Dimensional sanity thresholds in roll-corrected pixel space
  const hPhysio = dist2D(rot.chinGnathion, rot.faceOvalTop);
  const cheekSpan = Math.abs(rot.rightZygion.x - rot.leftZygion.x);
  const wCheek = dist2D(rot.leftZygion, rot.rightZygion);

  if (!Number.isFinite(hPhysio) || hPhysio < QUALITY_THRESHOLDS.MIN_PHYSIO_HEIGHT_PX ||
      !Number.isFinite(wCheek) || wCheek < QUALITY_THRESHOLDS.MIN_CHEEK_WIDTH_PX) {
    qualityFlags.push('DEGENERATE_FACIAL_DIMENSIONS');
  }

  const vL = {
    x: rot.leftJawAnchor.x - rot.chinGnathion.x,
    y: rot.leftJawAnchor.y - rot.chinGnathion.y
  };
  const vR = {
    x: rot.rightJawAnchor.x - rot.chinGnathion.x,
    y: rot.rightJawAnchor.y - rot.chinGnathion.y
  };
  const magL = Math.hypot(vL.x, vL.y);
  const magR = Math.hypot(vR.x, vR.y);

  if (!Number.isFinite(magL) || magL < QUALITY_THRESHOLDS.MIN_JAW_VECTOR_PX ||
      !Number.isFinite(magR) || magR < QUALITY_THRESHOLDS.MIN_JAW_VECTOR_PX) {
    qualityFlags.push('DEGENERATE_JAW_VECTORS');
  }

  // 8. Resolution-independent vertical ordering sanity check
  const epsOrder = Math.max(2.5, 0.05 * dOcular);
  const verticalOrderValid = (
    rot.faceOvalTop.y <= rot.nasion.y + epsOrder &&
    rot.nasion.y <= rot.pronasale.y + epsOrder &&
    rot.pronasale.y <= rot.chinGnathion.y + epsOrder
  );

  if (!verticalOrderValid) {
    qualityFlags.push('INVERTED_VERTICAL_ORDERING');
  }

  // 9. Horizontal symmetry proxy (no silent clamping)
  const midZygionX = (rot.leftZygion.x + rot.rightZygion.x) / 2.0;
  const semiCheekSpan = cheekSpan * 0.5;
  const horizontalSymmetryProxy = semiCheekSpan > 0 ? (rot.pronasale.x - midZygionX) / semiCheekSpan : 0;

  if (Math.abs(horizontalSymmetryProxy) > QUALITY_THRESHOLDS.MAX_SYMMETRY_PROXY) {
    qualityFlags.push('EXCESSIVE_HORIZONTAL_ASYMMETRY_PROXY');
  }

  const isUncertain = qualityFlags.length > 0;

  return {
    status: isUncertain ? STATUS_TIERS.UNCERTAIN : 'VALID',
    qualityFlags,
    rot,
    wBox,
    hBox,
    dOcular,
    rollDeg,
    horizontalSymmetryProxy
  };
}

/**
 * Extracts facial feature ratios from roll-corrected pixel coordinates.
 * Validates physical dimensions without denominator clamping or artificial epsilons.
 */
export function extractFeatures(rot) {
  if (!rot || !rot.chinGnathion || !rot.faceOvalTop || !rot.leftZygion || !rot.rightZygion ||
      !rot.leftJawAnchor || !rot.rightJawAnchor || !rot.leftTemple || !rot.rightTemple || !rot.nasion) {
    return {
      valid: false,
      status: STATUS_TIERS.UNCERTAIN,
      qualityFlags: ['MISSING_GEOMETRIC_LANDMARKS'],
      vector: null,
      diagnostics: null
    };
  }

  const hPhysio = dist2D(rot.chinGnathion, rot.faceOvalTop);
  const wCheek = dist2D(rot.leftZygion, rot.rightZygion);
  const wJaw = dist2D(rot.leftJawAnchor, rot.rightJawAnchor);
  const wForehead = dist2D(rot.leftTemple, rot.rightTemple);
  const hMorpho = dist2D(rot.chinGnathion, rot.nasion);

  const vL = {
    x: rot.leftJawAnchor.x - rot.chinGnathion.x,
    y: rot.leftJawAnchor.y - rot.chinGnathion.y
  };
  const vR = {
    x: rot.rightJawAnchor.x - rot.chinGnathion.x,
    y: rot.rightJawAnchor.y - rot.chinGnathion.y
  };

  const magL = Math.hypot(vL.x, vL.y);
  const magR = Math.hypot(vR.x, vR.y);

  const qualityFlags = [];

  // Validate physiognomic height and cheek width without silent clamping
  if (!Number.isFinite(hPhysio) || hPhysio < QUALITY_THRESHOLDS.MIN_PHYSIO_HEIGHT_PX) {
    qualityFlags.push('DEGENERATE_FACIAL_DIMENSIONS');
  }
  if (!Number.isFinite(wCheek) || wCheek < QUALITY_THRESHOLDS.MIN_CHEEK_WIDTH_PX) {
    qualityFlags.push('DEGENERATE_FACIAL_DIMENSIONS');
  }

  // Validate jaw vector lengths without silent clamping
  if (!Number.isFinite(magL) || magL < QUALITY_THRESHOLDS.MIN_JAW_VECTOR_PX) {
    qualityFlags.push('DEGENERATE_JAW_VECTORS');
  }
  if (!Number.isFinite(magR) || magR < QUALITY_THRESHOLDS.MIN_JAW_VECTOR_PX) {
    qualityFlags.push('DEGENERATE_JAW_VECTORS');
  }

  // If geometry fails dimensional validation, return Uncertain immediately
  if (qualityFlags.length > 0) {
    return {
      valid: false,
      status: STATUS_TIERS.UNCERTAIN,
      qualityFlags,
      vector: null,
      diagnostics: {
        hPhysio,
        wCheek,
        wJaw,
        wForehead,
        hMorpho,
        magL,
        magR,
        quality_flags: qualityFlags
      }
    };
  }

  // Primary Feature Calculations (no denominator clamping)
  const FAR = wCheek / hPhysio;
  const JCR = wJaw / wCheek;
  const FCR = wForehead / wCheek;

  // Chin-Apex Divergence Angle without +1e-7 denominator epsilon
  const dotProd = vL.x * vR.x + vL.y * vR.y;
  const denom = magL * magR;
  const cosRaw = dotProd / denom;

  if (!Number.isFinite(cosRaw)) {
    return {
      valid: false,
      status: STATUS_TIERS.UNCERTAIN,
      qualityFlags: ['DEGENERATE_JAW_VECTORS'],
      vector: null,
      diagnostics: { hPhysio, wCheek, magL, magR }
    };
  }

  // Clamp cosine to [-1.0, 1.0] only after valid division
  const cosTheta = Math.max(-1.0, Math.min(1.0, cosRaw));
  const thetaJaw = (Math.acos(cosTheta) * 180.0) / Math.PI;

  if (!Number.isFinite(thetaJaw)) {
    return {
      valid: false,
      status: STATUS_TIERS.UNCERTAIN,
      qualityFlags: ['DEGENERATE_JAW_VECTORS'],
      vector: null,
      diagnostics: { hPhysio, wCheek, magL, magR }
    };
  }

  // Independent Diagnostic Ratios (Decoupled from statistical distance)
  let MAR = null;
  let VFR = null;
  let verticalProportionRatio = null;

  // Validate morphological height without arbitrary minimums
  if (Number.isFinite(hMorpho) && hMorpho >= QUALITY_THRESHOLDS.MIN_MORPHO_HEIGHT_PX) {
    MAR = wCheek / hMorpho;
    VFR = hMorpho / hPhysio;
  } else {
    qualityFlags.push('DEGENERATE_MORPHOLOGICAL_HEIGHT');
  }

  // Validate vertical facial third segments without denominator epsilon
  const upperFaceSpan = Math.abs(rot.nasion.y - rot.faceOvalTop.y);
  const lowerFaceSpan = Math.abs(rot.chinGnathion.y - rot.nasion.y);
  if (Number.isFinite(upperFaceSpan) && Number.isFinite(lowerFaceSpan) && lowerFaceSpan >= 10.0) {
    verticalProportionRatio = upperFaceSpan / lowerFaceSpan;
  }

  return {
    valid: true,
    status: 'VALID',
    qualityFlags,
    vector: [FAR, JCR, FCR, thetaJaw],
    diagnostics: {
      FAR,
      JCR,
      FCR,
      thetaJaw,
      MAR,
      VFR,
      verticalProportionRatio,
      wCheek,
      wJaw,
      wForehead,
      hPhysio,
      hMorpho,
      magL,
      magR
    }
  };
}

/**
 * Authoritative Face Shape Classifier (Standalone Phase 2A Utility)
 * 
 * @param {Array<Object>} landmarks - MediaPipe 468/478 normalized facial landmarks
 * @param {Object} [imageDimensions={width: 1, height: 1}] - Original natural image dimensions
 * @param {Object} [options={}] - Optional parameter overrides for calibration / testing
 * @returns {Object} Full classification payload with canonical statuses and diagnostics
 */
export function classifyFaceShape(landmarks, imageDimensions = { width: 1, height: 1 }, options = {}) {
  // Strict Image Dimension Validation
  if (
    !imageDimensions ||
    typeof imageDimensions !== 'object' ||
    typeof imageDimensions.width !== 'number' ||
    typeof imageDimensions.height !== 'number' ||
    !Number.isFinite(imageDimensions.width) ||
    !Number.isFinite(imageDimensions.height) ||
    imageDimensions.width <= 0 ||
    imageDimensions.height <= 0
  ) {
    return {
      primary_shape: STATUS_TIERS.UNVERIFIED,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNVERIFIED,
      confidence_tier: STATUS_TIERS.UNVERIFIED,
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        quality_flags: ['INVALID_IMAGE_DIMENSIONS'],
        status: 'invalid_image_dimensions'
      }
    };
  }

  const width = imageDimensions.width;
  const height = imageDimensions.height;

  // STEP 1 & STEP 2: Validate Landmark Availability & Morphological Quality Gates
  const gateResult = validateQualityGates(landmarks, width, height);

  if (gateResult.status === STATUS_TIERS.UNVERIFIED) {
    return {
      primary_shape: STATUS_TIERS.UNVERIFIED,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNVERIFIED,
      confidence_tier: STATUS_TIERS.UNVERIFIED,
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        quality_flags: gateResult.qualityFlags,
        status: 'landmarks_unavailable'
      }
    };
  }

  if (gateResult.status === STATUS_TIERS.UNCERTAIN) {
    return {
      primary_shape: STATUS_TIERS.UNCERTAIN,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNCERTAIN,
      confidence_tier: STATUS_TIERS.UNCERTAIN,
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        quality_flags: gateResult.qualityFlags,
        status: 'unreliable_geometry',
        roll_degrees: gateResult.rollDeg || 0,
        horizontal_symmetry_proxy: gateResult.horizontalSymmetryProxy || 0,
        w_box: gateResult.wBox || 0,
        h_box: gateResult.hBox || 0
      }
    };
  }

  // STEP 3: Feature Extraction & Dimensional Verification (No Silent Clamping)
  const extractResult = extractFeatures(gateResult.rot);
  if (!extractResult.valid || extractResult.status === STATUS_TIERS.UNCERTAIN) {
    return {
      primary_shape: STATUS_TIERS.UNCERTAIN,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNCERTAIN,
      confidence_tier: STATUS_TIERS.UNCERTAIN,
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        quality_flags: [...gateResult.qualityFlags, ...(extractResult.qualityFlags || [])],
        status: 'unreliable_geometry',
        ...extractResult.diagnostics
      }
    };
  }

  const { vector, diagnostics: featureDiag } = extractResult;

  // STEP 4: Validate Archetype & Covariance Parameters Before Metric Evaluation
  const archetypes = (options && options.archetypes) || CLASS_ARCHETYPES;
  const pooled = (options && options.pooled) || POOLED_STANDARDIZATION;

  const isCustomCovariancesSupplied = Boolean(options) &&
    Object.prototype.hasOwnProperty.call(options, 'customCovariances') &&
    options.customCovariances !== undefined &&
    options.customCovariances !== null;

  const customCovariances = isCustomCovariancesSupplied ? options.customCovariances : null;

  // Strict exact five-class custom covariance validation
  if (isCustomCovariancesSupplied) {
    let isValidSet = false;
    let failedArchetype = null;

    if (
      typeof customCovariances === 'object' &&
      customCovariances !== null &&
      !Array.isArray(customCovariances)
    ) {
      const keys = Object.keys(customCovariances);
      if (keys.length === CANONICAL_SHAPES.length && keys.every(key => CANONICAL_SHAPES.includes(key))) {
        isValidSet = true;
      } else {
        const missing = CANONICAL_SHAPES.find(k => !keys.includes(k));
        failedArchetype = missing || keys.find(k => !CANONICAL_SHAPES.includes(k)) || 'invalid_keys';
      }
    }

    if (!isValidSet) {
      const qualityFlags = [
        ...gateResult.qualityFlags,
        ...extractResult.qualityFlags,
        'INCOMPLETE_CUSTOM_COVARIANCE',
        'INCOMPLETE_ARCHETYPE_EVALUATION'
      ];
      return {
        primary_shape: STATUS_TIERS.UNCERTAIN,
        secondary_shape: null,
        top_candidate: STATUS_TIERS.UNCERTAIN,
        confidence_tier: STATUS_TIERS.UNCERTAIN,
        ambiguity_margin: 0.0,
        affinities: {},
        is_ambiguous: false,
        diagnostics: {
          ...PROTOTYPE_METADATA,
          ...featureDiag,
          quality_flags: qualityFlags,
          status: 'unreliable_geometry',
          failed_archetype: failedArchetype,
          reason: 'INCOMPLETE_CUSTOM_COVARIANCE'
        }
      };
    }
  }

  const paramValidation = validateArchetypeParameters(archetypes, pooled);
  if (!paramValidation.valid) {
    const qualityFlags = [
      ...gateResult.qualityFlags,
      ...extractResult.qualityFlags
    ];
    const reportedFlag = paramValidation.reason || 'INVALID_ARCHETYPE_PARAMETERS';
    if (!qualityFlags.includes(reportedFlag)) {
      qualityFlags.push(reportedFlag);
    }
    if (!qualityFlags.includes('INCOMPLETE_ARCHETYPE_EVALUATION')) {
      qualityFlags.push('INCOMPLETE_ARCHETYPE_EVALUATION');
    }

    return {
      primary_shape: STATUS_TIERS.UNCERTAIN,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNCERTAIN,
      confidence_tier: STATUS_TIERS.UNCERTAIN,
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        ...featureDiag,
        quality_flags: qualityFlags,
        status: 'unreliable_geometry',
        failed_archetype: paramValidation.failedArchetype || null,
        reason: paramValidation.reason
      }
    };
  }

  // Project raw feature vector into standardized Z-space: Z = (X - mu) / sigma
  const Z = vector.map((val, k) => (val - pooled.mean[k]) / pooled.std[k]);

  // STEP 5: Evaluate Class Squared Distances & Log-Affinities
  const logAffinities = {};
  let anyFallback = false;
  let failedArchetype = null;
  let failureReason = null;

  for (const shape of CANONICAL_SHAPES) {
    const customCov = customCovariances ? customCovariances[shape] : null;
    const distResult = computeSquaredDistance(Z, shape, customCov, archetypes, pooled, options);

    if (!distResult.valid || !Number.isFinite(distResult.dSquared) || distResult.dSquared < 0) {
      failedArchetype = shape;
      failureReason = distResult.reason || 'INVALID_DISTANCE';
      break;
    }

    // Continuous log-affinity: log S_c = -0.5 * D_M^2
    const logAffinity = -0.5 * distResult.dSquared;
    if (!Number.isFinite(logAffinity)) {
      failedArchetype = shape;
      failureReason = 'INVALID_DISTANCE';
      break;
    }

    if (distResult.isFallback) anyFallback = true;
    logAffinities[shape] = logAffinity;
  }

  // Complete Five-Archetype Abort Policy: all five canonical archetypes must be evaluated
  if (failedArchetype !== null || Object.keys(logAffinities).length !== CANONICAL_SHAPES.length) {
    const qualityFlags = [
      ...gateResult.qualityFlags,
      ...extractResult.qualityFlags
    ];
    const reportedFlag = failureReason || 'INVALID_DISTANCE';
    if (!qualityFlags.includes(reportedFlag)) {
      qualityFlags.push(reportedFlag);
    }
    if (!qualityFlags.includes('INCOMPLETE_ARCHETYPE_EVALUATION')) {
      qualityFlags.push('INCOMPLETE_ARCHETYPE_EVALUATION');
    }

    return {
      primary_shape: STATUS_TIERS.UNCERTAIN,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNCERTAIN,
      confidence_tier: STATUS_TIERS.UNCERTAIN,
      ambiguity_margin: 0.0,
      affinities: {}, // Empty affinities as explicitly required by atomic-abort policy
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        ...featureDiag,
        quality_flags: qualityFlags,
        status: 'unreliable_geometry',
        failed_archetype: failedArchetype,
        reason: failureReason || 'incomplete_archetype_evaluation'
      }
    };
  }

  // Numerically Stable Affinity Normalization:
  // Subtract maximum log-affinity m = max_j(log S_j) before exponentiating
  let maxLogAffinity = -Infinity;
  for (const shape of CANONICAL_SHAPES) {
    if (logAffinities[shape] > maxLogAffinity) {
      maxLogAffinity = logAffinities[shape];
    }
  }

  if (!Number.isFinite(maxLogAffinity)) {
    const qualityFlags = [
      ...gateResult.qualityFlags,
      ...extractResult.qualityFlags,
      'INVALID_AFFINITY_NORMALIZATION',
      'INCOMPLETE_ARCHETYPE_EVALUATION'
    ];
    return {
      primary_shape: STATUS_TIERS.UNCERTAIN,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNCERTAIN,
      confidence_tier: STATUS_TIERS.UNCERTAIN,
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        ...featureDiag,
        quality_flags: qualityFlags,
        status: 'unreliable_geometry',
        failed_archetype: null,
        reason: 'INVALID_AFFINITY_NORMALIZATION'
      }
    };
  }

  let sumShifted = 0;
  const shiftedExp = {};
  for (const shape of CANONICAL_SHAPES) {
    const expVal = Math.exp(logAffinities[shape] - maxLogAffinity);
    if (!Number.isFinite(expVal) || expVal < 0) {
      sumShifted = NaN;
      break;
    }
    shiftedExp[shape] = expVal;
    sumShifted += expVal;
  }

  // Max-shifted exponential guarantees sumShifted >= exp(0) === 1.0 > 0, preventing sum underflow.
  // Note: While the total sum cannot underflow, individual distant archetypes may mathematically
  // underflow to 0.0 in IEEE-754 double precision when (log S_c - maxLogAffinity) is extreme.
  if (!Number.isFinite(sumShifted) || sumShifted <= 0) {
    const qualityFlags = [
      ...gateResult.qualityFlags,
      ...extractResult.qualityFlags,
      'INVALID_AFFINITY_NORMALIZATION',
      'INCOMPLETE_ARCHETYPE_EVALUATION'
    ];
    return {
      primary_shape: STATUS_TIERS.UNCERTAIN,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNCERTAIN,
      confidence_tier: STATUS_TIERS.UNCERTAIN,
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        ...featureDiag,
        quality_flags: qualityFlags,
        status: 'unreliable_geometry',
        failed_archetype: null,
        reason: 'INVALID_AFFINITY_NORMALIZATION'
      }
    };
  }

  // Normalized affinities: A_c = exp(log S_c - m) / sum(exp(log S_j - m))
  // Uncalibrated geometric affinities; not calibrated probabilities.
  const normalizedAffinities = {};
  for (const shape of CANONICAL_SHAPES) {
    const norm = shiftedExp[shape] / sumShifted;
    // Allow IEEE-754 zero underflow for distant archetypes; reject NaN, Infinity, negative values
    if (!Number.isFinite(norm) || norm < 0) {
      const qualityFlags = [
        ...gateResult.qualityFlags,
        ...extractResult.qualityFlags,
        'INVALID_AFFINITY_NORMALIZATION',
        'INCOMPLETE_ARCHETYPE_EVALUATION'
      ];
      return {
        primary_shape: STATUS_TIERS.UNCERTAIN,
        secondary_shape: null,
        top_candidate: STATUS_TIERS.UNCERTAIN,
        confidence_tier: STATUS_TIERS.UNCERTAIN,
        ambiguity_margin: 0.0,
        affinities: {},
        is_ambiguous: false,
        diagnostics: {
          ...PROTOTYPE_METADATA,
          ...featureDiag,
          quality_flags: qualityFlags,
          status: 'unreliable_geometry',
          failed_archetype: shape,
          reason: 'INVALID_NORMALIZED_AFFINITY'
        }
      };
    }
    normalizedAffinities[shape] = norm;
  }

  // Rank shapes by descending unrounded normalized affinity score
  const ranked = [...CANONICAL_SHAPES].sort((a, b) => normalizedAffinities[b] - normalizedAffinities[a]);
  const topShape = ranked[0];
  const runnerUpShape = ranked[1];

  // The top candidate affinity must remain strictly positive
  if (normalizedAffinities[topShape] <= 0) {
    const qualityFlags = [
      ...gateResult.qualityFlags,
      ...extractResult.qualityFlags,
      'INVALID_AFFINITY_NORMALIZATION',
      'INCOMPLETE_ARCHETYPE_EVALUATION'
    ];
    return {
      primary_shape: STATUS_TIERS.UNCERTAIN,
      secondary_shape: null,
      top_candidate: STATUS_TIERS.UNCERTAIN,
      confidence_tier: STATUS_TIERS.UNCERTAIN,
      ambiguity_margin: 0.0,
      affinities: {},
      is_ambiguous: false,
      diagnostics: {
        ...PROTOTYPE_METADATA,
        ...featureDiag,
        quality_flags: qualityFlags,
        status: 'unreliable_geometry',
        failed_archetype: topShape,
        reason: 'INVALID_TOP_AFFINITY'
      }
    };
  }

  // Calculate classification margin from UNROUNDED normalized affinities
  const margin = normalizedAffinities[topShape] - normalizedAffinities[runnerUpShape];

  // Forehead reliability check (soft diagnostic warning ONLY - does NOT modify affinity values)
  const isForeheadReliable = featureDiag.VFR !== null &&
    featureDiag.VFR >= QUALITY_THRESHOLDS.VFR_LOW &&
    featureDiag.VFR <= QUALITY_THRESHOLDS.VFR_HIGH;
  const qualityFlags = [...gateResult.qualityFlags, ...extractResult.qualityFlags];
  if (!isForeheadReliable) {
    qualityFlags.push('UNRELIABLE_FOREHEAD_PROPORTION_WARNING');
  }

  // STEP 6: Margin Thresholding & Decision Assignment
  let primaryShape = topShape;
  let secondaryShape = runnerUpShape;
  let confidenceTier = STATUS_TIERS.CONFIDENT;
  let isAmbiguous = false;

  if (margin < QUALITY_THRESHOLDS.MARGIN_AMBIGUOUS) {
    primaryShape = STATUS_TIERS.AMBIGUOUS;
    confidenceTier = 'Ambiguous / Borderline';
    isAmbiguous = true;
  } else if (margin < QUALITY_THRESHOLDS.MARGIN_CONFIDENT) {
    primaryShape = topShape;
    confidenceTier = STATUS_TIERS.MODERATE;
    isAmbiguous = false;
  } else {
    primaryShape = topShape;
    confidenceTier = STATUS_TIERS.CONFIDENT;
    isAmbiguous = false;
  }

  return {
    primary_shape: primaryShape,
    secondary_shape: secondaryShape,
    top_candidate: topShape,
    confidence_tier: confidenceTier,
    ambiguity_margin: Math.round(margin * 1000) / 1000,
    affinities: Object.fromEntries(
      Object.entries(normalizedAffinities).map(([k, v]) => [k, Math.round(v * 1000) / 1000])
    ),
    is_ambiguous: isAmbiguous,
    diagnostics: {
      ...PROTOTYPE_METADATA,
      ...featureDiag,
      quality_flags: qualityFlags,
      status: isAmbiguous ? 'ambiguous' : (confidenceTier === STATUS_TIERS.MODERATE ? 'moderate_estimate' : 'confident_estimate'),
      is_fallback_metric: anyFallback,
      roll_degrees: Math.round((gateResult.rollDeg || 0) * 10) / 10,
      horizontal_symmetry_proxy: Math.round((gateResult.horizontalSymmetryProxy || 0) * 1000) / 1000,
      w_box: Math.round(gateResult.wBox * 1000) / 1000,
      h_box: Math.round(gateResult.hBox * 1000) / 1000,
      interocular_distance_px: Math.round((gateResult.dOcular || 0) * 10) / 10,
      forehead_reliable: isForeheadReliable
    }
  };
}
