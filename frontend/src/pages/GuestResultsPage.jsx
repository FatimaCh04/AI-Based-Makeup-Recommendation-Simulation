import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  Sparkles, ArrowLeft, Sun, Moon, Check, Droplets, Palette, CircleDot,
  Heart, PartyPopper, Coffee, Briefcase, AlertCircle
} from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { useAuth } from '../context/AuthContext';
import { generateImageSignature } from '../utils/virtualMakeupEngine';
import { isAnalysisQualityRejected } from '../utils/imageQualityAnalyzer';
import {
  resolveDisplayedFaceShape,
  resolveDisplayedConfidenceTier,
} from '../utils/faceShapeGuidance';
import UncertainGuidanceMessage from '../components/UncertainGuidanceMessage';

const CANONICAL_SHAPES = ['Oval', 'Round', 'Square', 'Heart', 'Oblong'];

function normalizeCanonicalShape(rawShape) {
  if (!rawShape || typeof rawShape !== 'string') return null;
  const trimmed = rawShape.trim();
  return CANONICAL_SHAPES.find(c => c.toLowerCase() === trimmed.toLowerCase()) || null;
}

const EVENTS = [
  { id: 'Wedding', label: 'Wedding', tagline: 'Glamorous and Elegant', icon: Heart },
  { id: 'Party', label: 'Party', tagline: 'Trendy and Stylish', icon: PartyPopper },
  { id: 'Casual / Daily Wear', label: 'Casual / Daily Wear', tagline: 'Natural and Fresh', icon: Coffee },
  { id: 'Office', label: 'Office', tagline: 'Subtle and Professional', icon: Briefcase },
];

const TIME_OPTIONS = [
  { id: 'Day', label: 'Day Makeup', icon: Sun, desc: 'Luminous, natural lighting finish' },
  { id: 'Night', label: 'Night Makeup', icon: Moon, desc: 'Defined, bold evening elegance' },
];

export default function GuestResultsPage() {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const [analysis, setAnalysis] = useState(null);
  const [imageData, setImageData] = useState(null);

  const [selectedEvent, setSelectedEvent] = useState('Party');
  const [selectedTime, setSelectedTime] = useState('Day');
  const [isGenerating, setIsGenerating] = useState(false);
  const [ovalFallbackSelected, setOvalFallbackSelected] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const stored = sessionStorage.getItem('glamai_guest_analysis');
    const img = sessionStorage.getItem('glamai_guest_image');
    if (!stored || !img) {
      navigate('/guest/upload', { replace: true });
      return;
    }
    try {
      const parsed = JSON.parse(stored);
      const imgSig = generateImageSignature(img);
      const guard = isAnalysisQualityRejected(parsed, imgSig);
      if (
        !parsed ||
        guard.rejected ||
        (imgSig && sessionStorage.getItem('glamai_quality_rejected_signature') === imgSig)
      ) {
        navigate('/guest/upload', { replace: true });
        return;
      }
      const sig = typeof parsed.image_signature === 'string' ? parsed.image_signature.trim() : '';
      const storedFallbackSig = sessionStorage.getItem('glamai_oval_fallback_signature');
      const hasFallback = Boolean(
        parsed.face_shape === 'Uncertain' && (
          (parsed.oval_fallback_selected && parsed.temporary_styling_archetype === 'Oval') ||
          (sig && storedFallbackSig && storedFallbackSig === sig)
        )
      );
      setOvalFallbackSelected(hasFallback);
      setAnalysis(parsed);
      setImageData(img);
    } catch {
      navigate('/guest/upload', { replace: true });
    }
  }, [navigate]);

  if (!analysis) return null;

  const isUnverified = analysis.face_detected === false || analysis.face_shape === 'Unverified';
  const isUncertain  = !isUnverified && analysis.face_shape === 'Uncertain';
  const isAmbiguous  = !isUnverified && analysis.face_shape === 'Ambiguous';
  const hasApprovedFallback = Boolean(isUncertain && ovalFallbackSelected);

  const handleConfirmOvalFallback = () => {
    const authenticImageSig =
      typeof analysis.image_signature === 'string' && analysis.image_signature.trim().length > 0
        ? analysis.image_signature.trim()
        : null;
    // Keep original prediction face_shape === 'Uncertain'; store fallback choice separately
    const updated = {
      ...analysis,
      oval_fallback_selected: true,
      temporary_styling_archetype: 'Oval',
    };
    if (authenticImageSig) {
      sessionStorage.setItem('glamai_oval_fallback_signature', authenticImageSig);
    }
    sessionStorage.setItem('glamai_is_oval_fallback', 'true');
    sessionStorage.setItem('glamai_guest_analysis', JSON.stringify(updated));
    setAnalysis(updated);
    setOvalFallbackSelected(true);
    setError('');
  };

  const handleGenerateLook = async () => {
    if (isUnverified) {
      setError('No human face was detected. Please retake your photo.');
      return;
    }
    if (isUncertain && !hasApprovedFallback) {
      setError('Please choose either Retake Photo or Continue with Oval Fallback in your Beauty Profile above.');
      return;
    }
    const validCandidate = normalizeCanonicalShape(analysis?.face_shape_details?.top_candidate);
    if (isAmbiguous && !validCandidate) {
      setError('Ambiguous face shape could not identify a valid candidate archetype. Please retake your photo with direct, even lighting.');
      return;
    }
    const validCanonical = normalizeCanonicalShape(analysis?.face_shape);
    if (!isAmbiguous && !isUncertain && !validCanonical) {
      setError('Unrecognized face shape detected. Please retake your photo.');
      return;
    }
    if (!selectedEvent) {
      setError('Please select an event.');
      return;
    }

    setError('');
    setIsGenerating(true);
    try {
      // Save choices in sessionStorage (preserving original analysis.face_shape)
      sessionStorage.setItem('glamai_guest_occasion', selectedEvent);
      sessionStorage.setItem('glamai_guest_time', selectedTime);

      const authenticImageSig = typeof analysis.image_signature === 'string' && analysis.image_signature.trim().length > 0 ? analysis.image_signature.trim() : null;
      if (hasApprovedFallback && isUncertain && authenticImageSig) {
        sessionStorage.setItem('glamai_oval_fallback_signature', authenticImageSig);
        sessionStorage.setItem('glamai_is_oval_fallback', 'true');
      } else {
        sessionStorage.removeItem('glamai_oval_fallback_signature');
        sessionStorage.removeItem('glamai_is_oval_fallback');
      }

      if (isAmbiguous) {
        sessionStorage.setItem('glamai_is_ambiguous', 'true');
      } else {
        sessionStorage.removeItem('glamai_is_ambiguous');
      }

      // Determine canonical recommendation matching input
      let matchingShape;
      if (hasApprovedFallback && isUncertain) {
        matchingShape = 'Oval';
      } else if (isAmbiguous) {
        matchingShape = validCandidate;
      } else {
        matchingShape = validCanonical;
      }

      // Call backend recommendations API with canonical matching shape
      try {
        const response = await apiClient.post('/recommendations/generate', {
          analysis: {
            ...analysis,
            face_shape: matchingShape
          },
          occasion: selectedEvent,
          time_of_day: selectedTime
        });
        if (response.data && response.data.recommendation) {
          sessionStorage.setItem('glamai_guest_palette', JSON.stringify(response.data.recommendation));
        }
      } catch (apiErr) {
        console.warn('Backend recommendation error, relying on local generator:', apiErr);
      }

      const isAuth = isAuthenticated || !!localStorage.getItem('glamai_token');
      if (isAuth) {
        navigate('/result', {
          state: {
            isOvalFallback: Boolean(hasApprovedFallback && isUncertain),
            isAmbiguous: isAmbiguous
          }
        });
      } else {
        navigate('/guest/tryon', {
          state: {
            isOvalFallback: Boolean(hasApprovedFallback && isUncertain),
            isAmbiguous: isAmbiguous
          }
        });
      }
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Could not generate recommendations. Please try again.');
    } finally {
      setIsGenerating(false);
    }
  };

  const skinToneVal = analysis.skin_tone || 'Not available';
  const undertoneVal = analysis.undertone || 'Not available';
  const skinTypeVal = analysis.skin_type || 'Not available';
  const faceShapeVal = resolveDisplayedFaceShape(
    analysis.face_shape,
    analysis.face_shape_details
  );
  const displayedConfidenceTier = resolveDisplayedConfidenceTier(
    analysis.face_shape_details?.confidence_tier,
    analysis.face_shape,
    analysis.face_shape_details
  );

  return (
    <div className="min-h-screen bg-[#FFF1F5] flex flex-col font-sans text-[#30232A]">
      {/* Header */}
      <header className="px-6 py-4 flex items-center justify-between border-b border-[#F8DCE5] bg-white/70 backdrop-blur-sm sticky top-0 z-20">
        <Link to="/" className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-[#B92F60] to-[#C94D78] flex items-center justify-center text-white shadow-xs">
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="text-base font-bold text-[#30232A] tracking-tight">AI GLAM</span>
        </Link>
        <button
          onClick={() => navigate('/guest/upload')}
          className="text-xs font-semibold text-[#30232A]/70 hover:text-[#B92F60] flex items-center gap-1 transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          New Photo
        </button>
      </header>

      {/* Main Single Continuous Workflow Container */}
      <main className="flex-1 flex justify-center px-4 py-8">
        <div className="w-full max-w-3xl space-y-6">

          {/* SECTION A: Beauty Profile (Compact Summary) */}
          <section className="bg-white rounded-3xl border border-[#F8DCE5] p-5 sm:p-6 shadow-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#F8DCE5]">
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-[#B92F60]/10 flex items-center justify-center text-[#B92F60]">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base sm:text-lg font-serif font-bold text-[#30232A] leading-tight">
                    Your Beauty Profile
                  </h2>
                  <p className="text-[11px] text-[#30232A]/60">Detected from your uploaded portrait</p>
                </div>
              </div>

              {/* Small Face Thumbnail */}
              {imageData && (
                <div className="w-11 h-11 rounded-full overflow-hidden border-2 border-[#F8DCE5] shadow-2xs flex-shrink-0">
                  <img src={imageData} alt="Your portrait" className="w-full h-full object-cover" />
                </div>
              )}
            </div>

            {/* Compact 4-Metric Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4">
              {/* Skin Tone */}
              <div className="p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/70 flex flex-col justify-between">
                <div className="flex items-center justify-between text-xs text-[#30232A]/60">
                  <span>Skin Tone</span>
                  <Palette className="w-3.5 h-3.5 text-[#B92F60]" />
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  {analysis.skin_tone_hex && (
                    <span
                      className="w-3.5 h-3.5 rounded-full border border-black/10 flex-shrink-0"
                      style={{ backgroundColor: analysis.skin_tone_hex }}
                    />
                  )}
                  <span className="text-xs font-bold text-[#30232A] truncate">{skinToneVal}</span>
                </div>
              </div>

              {/* Undertone */}
              <div className="p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/70 flex flex-col justify-between">
                <div className="flex items-center justify-between text-xs text-[#30232A]/60">
                  <span>Undertone</span>
                  <Sun className="w-3.5 h-3.5 text-[#B92F60]" />
                </div>
                <div className="mt-1">
                  <span className="text-xs font-bold text-[#30232A]">{undertoneVal}</span>
                </div>
              </div>

              {/* Skin Type */}
              <div className="p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/70 flex flex-col justify-between">
                <div className="flex items-center justify-between text-xs text-[#30232A]/60">
                  <span>Skin Type</span>
                  <Droplets className="w-3.5 h-3.5 text-[#B92F60]" />
                </div>
                <div className="mt-1">
                  <span className="text-xs font-bold text-[#30232A]">{skinTypeVal}</span>
                </div>
              </div>

              {/* Face Shape */}
              <div className="p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/70 flex flex-col justify-between">
                <div className="flex items-center justify-between text-xs text-[#30232A]/60">
                  <span>Face Shape</span>
                  <CircleDot className="w-3.5 h-3.5 text-[#B92F60]" />
                </div>
                <div className="mt-1">
                  <div className="flex items-center gap-1 flex-wrap">
                    <span className="text-xs font-bold text-[#30232A]">{faceShapeVal}</span>
                  </div>
                  {displayedConfidenceTier ? (
                    <span className="inline-block mt-0.5 text-[9px] font-semibold text-[#B92F60] bg-white px-1.5 py-0.5 rounded border border-[#F8DCE5]">
                      {displayedConfidenceTier}
                    </span>
                  ) : !analysis.face_shape_details?.confidence_tier ? (
                    <span className="inline-block mt-0.5 text-[9px] font-semibold text-[#30232A]/40 bg-white px-1.5 py-0.5 rounded border border-[#F8DCE5]">
                      Legacy unverified
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            {analysis.face_shape_details?.diagnostics?.calibration_disclaimer && (
              <p className="text-[10px] text-[#30232A]/40 text-center mt-2 italic">
                Experimental face shape estimate · {analysis.face_shape_details.diagnostics.calibration_disclaimer}
              </p>
            )}

            {/* Case B: Face Detected but Face Shape Uncertain (Beauty Profile Decision) */}
            {isUncertain && (
              <div className="mt-4 p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2.5">
                <div className="flex items-center gap-2 font-bold text-sm text-amber-800">
                  <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                  <span>Face Shape: Uncertain</span>
                </div>
                <p className="text-[11px] text-amber-900 font-semibold leading-relaxed">
                  Face shape could not be reliably estimated from this photo.
                </p>
                <UncertainGuidanceMessage
                  qualityFlags={analysis?.face_shape_details?.diagnostics?.quality_flags}
                />
                {hasApprovedFallback && (
                  <p className="text-[11px] font-semibold text-amber-900 bg-white/80 border border-amber-300 rounded-xl px-3 py-1.5 inline-block">
                    Temporary Styling Archetype Selected: Oval Fallback (Original prediction kept as Uncertain)
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => navigate('/guest/upload')}
                    className="px-4 py-2 rounded-xl bg-white border border-amber-300 text-amber-900 font-bold text-xs hover:bg-amber-100 transition-colors shadow-xs"
                  >
                    Retake Photo
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmOvalFallback}
                    className="px-4 py-2 rounded-xl bg-amber-600 text-white font-bold text-xs hover:bg-amber-700 transition-colors shadow-sm"
                  >
                    {hasApprovedFallback ? 'Oval Fallback Selected' : 'Continue with Oval Fallback'}
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* SECTION B: Select Your Event */}
          <section className="bg-white rounded-3xl border border-[#F8DCE5] p-5 sm:p-6 shadow-xs">
            <div className="mb-4">
              <h2 className="text-base sm:text-lg font-serif font-bold text-[#30232A]">
                Select Your Event
              </h2>
              <p className="text-xs text-[#30232A]/60 mt-0.5">
                Choose an occasion to tailor the aesthetic intensity and color harmony
              </p>
            </div>

            {/* 4 Compact Event Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {EVENTS.map((event) => {
                const Icon = event.icon;
                const isSelected = selectedEvent === event.id;
                return (
                  <button
                    key={event.id}
                    type="button"
                    onClick={() => setSelectedEvent(event.id)}
                    className={`flex items-center gap-3 p-3.5 rounded-2xl border text-left transition-all ${
                      isSelected
                        ? 'bg-[#F8DCE5] border-[#B92F60] shadow-xs ring-1 ring-[#B92F60]'
                        : 'bg-white border-[#F8DCE5] hover:border-[#B92F60]/40'
                    }`}
                  >
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 transition-colors ${
                        isSelected ? 'bg-[#B92F60] text-white' : 'bg-[#FFF1F5] text-[#B92F60]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={`text-xs font-bold ${isSelected ? 'text-[#B92F60]' : 'text-[#30232A]'}`}>
                        {event.label}
                      </p>
                      <p className="text-[11px] text-[#30232A]/60 truncate mt-0.5">{event.tagline}</p>
                    </div>
                    {isSelected && (
                      <div className="w-5 h-5 rounded-full bg-[#B92F60] flex items-center justify-center flex-shrink-0 text-white">
                        <Check className="w-3 h-3 stroke-[3]" />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* SECTION C: Select Makeup Time */}
          <section className="bg-white rounded-3xl border border-[#F8DCE5] p-5 sm:p-6 shadow-xs">
            <div className="mb-4">
              <h2 className="text-base sm:text-lg font-serif font-bold text-[#30232A]">
                Select Makeup Time
              </h2>
              <p className="text-xs text-[#30232A]/60 mt-0.5">
                Lighting conditions affect foundation undertone radiance and contrast
              </p>
            </div>

            {/* 2 Compact Time Options */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {TIME_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const isSelected = selectedTime === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSelectedTime(opt.id)}
                    className={`flex items-center gap-3 p-3.5 rounded-2xl border text-left transition-all ${
                      isSelected
                        ? 'bg-[#F8DCE5] border-[#B92F60] shadow-xs ring-1 ring-[#B92F60]'
                        : 'bg-white border-[#F8DCE5] hover:border-[#B92F60]/40'
                    }`}
                  >
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 transition-colors ${
                        isSelected ? 'bg-[#B92F60] text-white' : 'bg-[#FFF1F5] text-[#B92F60]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={`text-xs font-bold ${isSelected ? 'text-[#B92F60]' : 'text-[#30232A]'}`}>
                        {opt.label}
                      </p>
                      <p className="text-[11px] text-[#30232A]/60 mt-0.5">{opt.desc}</p>
                    </div>
                    {isSelected && (
                      <div className="w-5 h-5 rounded-full bg-[#B92F60] flex items-center justify-center flex-shrink-0 text-white">
                        <Check className="w-3 h-3 stroke-[3]" />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Action Area with Fallback & Gate Handling */}
          <div className="pt-2 text-center space-y-3">
            {error && (
              <div className="flex items-start gap-2 bg-rose-50 border border-rose-200 rounded-2xl p-3.5 text-xs text-rose-700 text-left">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0 text-rose-600" />
                <span>{error}</span>
              </div>
            )}

            {isUnverified && (
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 text-left space-y-2">
                <div className="flex items-center gap-2 font-bold text-sm">
                  <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
                  <span>Face landmarks could not be verified. Please retake your photo.</span>
                </div>
                <p className="text-[11px] text-rose-700/85">
                  Recommendations are blocked until a clear, front-facing face is detected.
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/guest/upload')}
                  className="px-5 py-2 rounded-xl bg-rose-600 text-white font-bold text-xs hover:bg-rose-700 transition-colors shadow-sm"
                >
                  Retake Photo
                </button>
              </div>
            )}

            {isUncertain && !hasApprovedFallback && (
              <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 text-xs text-amber-900">
                Please choose <strong>Retake Photo</strong> or <strong>Continue with Oval Fallback</strong> in your Beauty Profile above before generating your look.
              </div>
            )}

            {!isUnverified && (!isUncertain || hasApprovedFallback) && (
              <button
                type="button"
                onClick={handleGenerateLook}
                disabled={isGenerating}
                className="w-full sm:w-auto px-8 py-3 text-xs sm:text-sm font-bold text-white bg-[#B92F60] hover:bg-[#C94D78] rounded-2xl shadow-xs transition-all active:scale-95 inline-flex items-center justify-center gap-2 disabled:opacity-40"
              >
                <span>Generate My Makeup Look</span>
                <Sparkles className="w-4 h-4" />
              </button>
            )}
          </div>

        </div>
      </main>
    </div>
  );
}
