/**
 * Maps faceShapeAnalyzer diagnostics.quality_flags onto user-facing retake guidance
 * for Uncertain results without altering any classification thresholds or outputs.
 */

export const UNCERTAIN_FLAG_GUIDANCE = Object.freeze({
  FACE_SCALE_TOO_SMALL: 'Move closer to the camera and keep your full face visible.',
  EXCESSIVE_HORIZONTAL_ASYMMETRY_PROXY: 'Face the camera directly.',
  RAW_BOUNDARY_COLLISION_TRUNCATED: 'Move your face slightly away from the image edges.',
});

export const DEFAULT_UNCERTAIN_GUIDANCE =
  'Due to photo framing, tilt, or lighting, your face shape is uncertain.';

/**
 * Resolves flag-specific guidance messages for an Uncertain face-shape result.
 * Falls back to the default message when quality_flags is empty, missing, or unmapped.
 */
export function getUncertainGuidance(qualityFlags) {
  if (!Array.isArray(qualityFlags) || qualityFlags.length === 0) {
    return {
      hasSpecificGuidance: false,
      messages: [DEFAULT_UNCERTAIN_GUIDANCE],
    };
  }

  const messages = [];
  const seen = new Set();

  for (const flag of qualityFlags) {
    if (typeof flag !== 'string') continue;
    const message = UNCERTAIN_FLAG_GUIDANCE[flag];
    if (message && !seen.has(message)) {
      seen.add(message);
      messages.push(message);
    }
  }

  if (messages.length === 0) {
    return {
      hasSpecificGuidance: false,
      messages: [DEFAULT_UNCERTAIN_GUIDANCE],
    };
  }

  return {
    hasSpecificGuidance: true,
    messages,
  };
}

const CANONICAL_ARCHETYPES = Object.freeze(['Oval', 'Round', 'Square', 'Heart', 'Oblong']);
const PRESERVED_NON_CANONICAL_STATES = Object.freeze(['Uncertain', 'Unverified']);

/**
 * Normalizes a candidate string to one of the five supported archetypes.
 * Returns null when missing, empty, or not one of Oval/Round/Square/Heart/Oblong.
 */
export function normalizeCanonicalArchetype(rawCandidate) {
  if (typeof rawCandidate !== 'string') return null;
  const trimmed = rawCandidate.trim().toLowerCase();
  if (!trimmed) return null;
  return CANONICAL_ARCHETYPES.find((shape) => shape.toLowerCase() === trimmed) || null;
}

/**
 * Resolves the single displayed Face Shape string across Guest and Member UIs without
 * modifying underlying analysis.face_shape or simulation predictions.
 * - Preserves 'Uncertain' and 'Unverified' status states.
 * - Uses details.top_candidate when valid (including Ambiguous results).
 * - Returns 'Unavailable' when top_candidate is null, missing, or invalid.
 */
export function resolveDisplayedFaceShape(faceShape, details) {
  const normalizedShape = typeof faceShape === 'string' ? faceShape.trim() : '';

  const preservedState = PRESERVED_NON_CANONICAL_STATES.find(
    (state) => state.toLowerCase() === normalizedShape.toLowerCase()
  );
  if (preservedState) {
    return preservedState;
  }

  const topCandidate = normalizeCanonicalArchetype(details?.top_candidate);
  if (topCandidate) {
    return topCandidate;
  }

  const isMarkedAmbiguous =
    normalizedShape.toLowerCase() === 'ambiguous' || details?.is_ambiguous === true;
  if (isMarkedAmbiguous) {
    return 'Unavailable';
  }

  return normalizeCanonicalArchetype(normalizedShape) || 'Unavailable';
}

/**
 * Suppresses ambiguous tier text from confidence badges while preserving
 * non-ambiguous tiers (e.g. "Confident estimate", "Moderate estimate").
 */
export function resolveDisplayedConfidenceTier(confidenceTier, faceShape, details) {
  if (
    details?.is_ambiguous === true ||
    (typeof faceShape === 'string' && faceShape.trim().toLowerCase() === 'ambiguous')
  ) {
    return null;
  }
  if (typeof confidenceTier !== 'string') return null;
  const trimmed = confidenceTier.trim();
  if (!trimmed || trimmed.toLowerCase().includes('ambiguous')) {
    return null;
  }
  return trimmed;
}

