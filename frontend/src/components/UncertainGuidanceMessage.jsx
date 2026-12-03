import React from 'react';
import { getUncertainGuidance } from '../utils/faceShapeGuidance';

export default function UncertainGuidanceMessage({ qualityFlags }) {
  const { hasSpecificGuidance, messages } = getUncertainGuidance(qualityFlags);

  if (!hasSpecificGuidance) {
    return (
      <p className="text-[11px] text-amber-800/90 leading-relaxed">
        {messages[0]} You can retake your photo for personalized contouring, or explicitly continue using <strong>Oval archetype styling rules</strong> as a temporary fallback.
      </p>
    );
  }

  return (
    <div className="space-y-1.5">
      {messages.length === 1 ? (
        <p className="text-[11px] text-amber-900/95 font-medium leading-relaxed">
          {messages[0]}
        </p>
      ) : (
        <ul className="list-disc list-inside text-[11px] text-amber-900/95 font-medium leading-relaxed space-y-0.5">
          {messages.map((msg) => (
            <li key={msg}>{msg}</li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-amber-800/90 leading-relaxed">
        You can retake your photo for personalized contouring, or explicitly continue using <strong>Oval archetype styling rules</strong> as a temporary fallback.
      </p>
    </div>
  );
}
