import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_UNCERTAIN_GUIDANCE,
  UNCERTAIN_FLAG_GUIDANCE,
  getUncertainGuidance,
  normalizeCanonicalArchetype,
  resolveDisplayedFaceShape,
  resolveDisplayedConfidenceTier,
} from '../faceShapeGuidance.js';

describe('getUncertainGuidance', () => {
  it('returns exact guidance for FACE_SCALE_TOO_SMALL', () => {
    const res = getUncertainGuidance(['FACE_SCALE_TOO_SMALL']);
    assert.equal(res.hasSpecificGuidance, true);
    assert.deepEqual(res.messages, [
      'Move closer to the camera and keep your full face visible.',
    ]);
  });

  it('returns exact guidance for EXCESSIVE_HORIZONTAL_ASYMMETRY_PROXY', () => {
    const res = getUncertainGuidance(['EXCESSIVE_HORIZONTAL_ASYMMETRY_PROXY']);
    assert.equal(res.hasSpecificGuidance, true);
    assert.deepEqual(res.messages, ['Face the camera directly.']);
  });

  it('returns exact guidance for RAW_BOUNDARY_COLLISION_TRUNCATED', () => {
    const res = getUncertainGuidance(['RAW_BOUNDARY_COLLISION_TRUNCATED']);
    assert.equal(res.hasSpecificGuidance, true);
    assert.deepEqual(res.messages, [
      'Move your face slightly away from the image edges.',
    ]);
  });

  it('deduplicates multiple flags and preserves order', () => {
    const res = getUncertainGuidance([
      'FACE_SCALE_TOO_SMALL',
      'RAW_BOUNDARY_COLLISION_TRUNCATED',
      'FACE_SCALE_TOO_SMALL',
    ]);
    assert.equal(res.hasSpecificGuidance, true);
    assert.deepEqual(res.messages, [
      UNCERTAIN_FLAG_GUIDANCE.FACE_SCALE_TOO_SMALL,
      UNCERTAIN_FLAG_GUIDANCE.RAW_BOUNDARY_COLLISION_TRUNCATED,
    ]);
  });

  it('falls back to default guidance when flags are missing, empty, or unknown', () => {
    for (const input of [undefined, null, [], ['UNKNOWN_FLAG'], ['EXCESSIVE_IN_PLANE_ROLL']]) {
      const res = getUncertainGuidance(input);
      assert.equal(res.hasSpecificGuidance, false);
      assert.deepEqual(res.messages, [DEFAULT_UNCERTAIN_GUIDANCE]);
    }
  });
});

describe('resolveDisplayedFaceShape', () => {
  it('displays each of the five canonical face shapes cleanly', () => {
    for (const shape of ['Oval', 'Round', 'Square', 'Heart', 'Oblong']) {
      assert.equal(
        resolveDisplayedFaceShape(shape, {
          top_candidate: shape,
          secondary_shape: 'Oval',
          is_ambiguous: false,
        }),
        shape
      );
      assert.equal(resolveDisplayedFaceShape(shape, null), shape);
    }
  });

  it('displays only top_candidate for Ambiguous Oval / Square example', () => {
    const details = {
      primary_shape: 'Ambiguous',
      top_candidate: 'Oval',
      secondary_shape: 'Square',
      confidence_tier: 'Ambiguous / Borderline',
      is_ambiguous: true,
    };
    assert.equal(resolveDisplayedFaceShape('Ambiguous', details), 'Oval');
    assert.equal(
      resolveDisplayedConfidenceTier(details.confidence_tier, 'Ambiguous', details),
      null
    );
  });

  it('displays only top_candidate for Ambiguous Round / Square example', () => {
    const details = {
      primary_shape: 'Ambiguous',
      top_candidate: 'Round',
      secondary_shape: 'Square',
      confidence_tier: 'Ambiguous / Borderline',
      is_ambiguous: true,
    };
    assert.equal(resolveDisplayedFaceShape('Ambiguous', details), 'Round');
    assert.equal(
      resolveDisplayedConfidenceTier(details.confidence_tier, 'Ambiguous', details),
      null
    );
  });

  it('returns Unavailable when top_candidate is null, missing, or invalid', () => {
    assert.equal(resolveDisplayedFaceShape('Ambiguous', null), 'Unavailable');
    assert.equal(
      resolveDisplayedFaceShape('Ambiguous', { top_candidate: null, secondary_shape: 'Square' }),
      'Unavailable'
    );
    assert.equal(
      resolveDisplayedFaceShape('Ambiguous', { top_candidate: '', secondary_shape: 'Oval' }),
      'Unavailable'
    );
    assert.equal(
      resolveDisplayedFaceShape('Ambiguous', { top_candidate: 'Ambiguous', secondary_shape: 'Oval' }),
      'Unavailable'
    );
    assert.equal(
      resolveDisplayedFaceShape('Ambiguous', { top_candidate: 'Diamond', secondary_shape: 'Oval' }),
      'Unavailable'
    );
    assert.equal(resolveDisplayedFaceShape(null, undefined), 'Unavailable');
    assert.equal(normalizeCanonicalArchetype('  heart '), 'Heart');
    assert.equal(normalizeCanonicalArchetype('Diamond'), null);
  });

  it('preserves Uncertain, Unverified, and non-ambiguous confidence tiers', () => {
    assert.equal(
      resolveDisplayedFaceShape('Uncertain', { top_candidate: 'Uncertain' }),
      'Uncertain'
    );
    assert.equal(
      resolveDisplayedFaceShape('Unverified', { top_candidate: 'Unverified' }),
      'Unverified'
    );
    assert.equal(
      resolveDisplayedConfidenceTier('Confident estimate', 'Square', { is_ambiguous: false }),
      'Confident estimate'
    );
    assert.equal(
      resolveDisplayedConfidenceTier('Moderate estimate', 'Oval', { is_ambiguous: false }),
      'Moderate estimate'
    );
  });
});
