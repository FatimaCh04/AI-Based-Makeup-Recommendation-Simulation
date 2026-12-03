import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  ArrowLeft, Sparkles, Heart, Palette, Droplets, Check,
  ChevronDown, ChevronUp, Info, ScanFace, User, Layers,
  Circle, Eye as EyeIcon, BadgeCheck, Download, AlertCircle, Loader2
} from 'lucide-react';
import BeforeAfterSlider from '../components/common/BeforeAfterSlider';
import { useAuth } from '../context/AuthContext';
import { apiClient } from '../services/apiClient';
import {
  applyFoundationToCanvas,
  applyLipstickToCanvas,
  applyBlushToCanvas,
  applyEyeshadowToCanvas,
  applyEyelinerToCanvas,
  applyMascaraToCanvas,
  applyHighlighterToCanvas,
  getCachedLandmarks,
  detectRealLandmarksInBrowser,
  generateImageSignature
} from '../utils/virtualMakeupEngine';

const CAT = {
  Foundation:  { emoji: '🧴' },
  Lipstick:    { emoji: '💄' },
  Eyeshadow:   { emoji: '👁️' },
  Blush:       { emoji: '🌸' },
  Eyeliner:    { emoji: '✏️' },
  Mascara:     { emoji: '✨' },
  Highlighter: { emoji: '💫' },
};

function PRow({ icon: Icon, label, value, swatch }) {
  return (
    <div className="flex items-center justify-between py-1.5 border-b border-[#F8DCE5]/50 last:border-0 gap-2">
      <span className="flex items-center gap-1.5 text-[11px] text-[#30232A]/50 font-medium">
        <Icon className="w-3 h-3 text-[#B92F60] flex-shrink-0" />{label}
      </span>
      <span className="flex items-center gap-1.5 text-[11px] font-bold text-[#30232A]">
        {swatch && <span className="w-3 h-3 rounded-full border border-black/10 flex-shrink-0" style={{ backgroundColor: swatch }} />}
        {value || '—'}
      </span>
    </div>
  );
}

export default function RecommendationResultPage() {
  const navigate            = useNavigate();
  const location            = useLocation();
  const { isAuthenticated } = useAuth();

  const [saved,            setSaved]            = useState(false);
  const [saveError,        setSaveError]        = useState('');
  const [showSkinGuide,        setShowSkinGuide]        = useState(false);
  const [showSimulationGuide,  setShowSimulationGuide]  = useState(false);
  const [simulatedImage,       setSimulatedImage]       = useState(null);
  const [expandedShade,    setExpandedShade]    = useState(null);
  const [landmarksMissing, setLandmarksMissing] = useState(false);

  const capturedImage =
    location.state?.capturedImage ||
    sessionStorage.getItem('glamai_guest_image') ||
    'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=800&q=80';

  const selectedEvent = location.state?.selectedEvent || {
    name: sessionStorage.getItem('glamai_guest_occasion') || 'Party',
    id:   'party',
  };

  const analysis = (() => {
    if (location.state?.analysis) return location.state.analysis;
    const s = isAuthenticated
      ? (sessionStorage.getItem('glamai_member_analysis') || sessionStorage.getItem('glamai_guest_analysis'))
      : sessionStorage.getItem('glamai_guest_analysis');
    if (s) try { return JSON.parse(s); } catch {}
    return { face_shape:'Oval', skin_tone:'Medium', skin_tone_hex:'#D8A782',
             undertone:'Warm', skin_type:'Normal', eye_shape:'Almond',
             nose_characteristics:'Straight', lip_shape:'Medium' };
  })();

  const authenticImageSig = (
    typeof analysis?.image_signature === 'string' && analysis.image_signature.trim().length > 0
      ? analysis.image_signature.trim()
      : (analysis?.id ? String(analysis.id) : null)
  );
  const storedFallbackSig = sessionStorage.getItem('glamai_oval_fallback_signature');

  // Exact Fallback Precedence:
  // 1. Explicit navigation state `true`  -> Explicitly confirmed fallback.
  // 2. Explicit navigation state `false` -> Explicitly disabled fallback (e.g. saved looks, standard runs).
  // 3. Navigation state `undefined`      -> Authentic image_signature match ONLY.
  // 4. Missing or invalid evidence       -> Strictly evaluates to `false`.
  const isOvalFallback = Boolean(
    analysis?.face_shape === 'Uncertain' && (
      location.state?.isOvalFallback === true
        ? true
        : location.state?.isOvalFallback === false
          ? false
          : Boolean(authenticImageSig && storedFallbackSig && storedFallbackSig === authenticImageSig)
    )
  );
  const isAmbiguous = Boolean(
    location.state?.isAmbiguous ||
    sessionStorage.getItem('glamai_is_ambiguous') === 'true' ||
    analysis?.face_shape === 'Ambiguous'
  );

  const effectiveSimShape = (() => {
    // 1. Explicit user-confirmed fallback on Uncertain analysis
    if (isOvalFallback) return 'Oval';

    // 2. Ambiguous analysis: use top_candidate ONLY if validly present
    if (isAmbiguous) {
      const topCand = analysis?.face_shape_details?.top_candidate;
      if (typeof topCand === 'string' && ['round', 'square', 'oblong', 'heart', 'oval'].includes(topCand.trim().toLowerCase())) {
        return topCand.trim();
      }
      // Missing or invalid top_candidate: do NOT invent Oval
      return 'Unadjusted';
    }

    // 3. Known canonical archetype
    const shape = String(analysis?.face_shape || '').trim().toLowerCase();
    if (['round', 'square', 'oblong', 'heart', 'oval'].includes(shape)) {
      return analysis.face_shape.trim();
    }

    // 4. Uncertain / Unverified / Unknown without explicit fallback
    return analysis?.face_shape ? String(analysis.face_shape).trim() : 'Unverified';
  })();

  // Synchronize session storage on initial navigation with explicit fallback to survive page refresh
  useEffect(() => {
    if (isOvalFallback && authenticImageSig) {
      sessionStorage.setItem('glamai_oval_fallback_signature', authenticImageSig);
    } else if (location.state?.isOvalFallback === false || (analysis?.face_shape && analysis?.face_shape !== 'Uncertain')) {
      sessionStorage.removeItem('glamai_oval_fallback_signature');
      sessionStorage.removeItem('glamai_is_oval_fallback');
    }
  }, [isOvalFallback, authenticImageSig, analysis?.face_shape, location.state?.isOvalFallback]);

  const recommendation = (() => {
    if (location.state?.recommendation) return location.state.recommendation;
    const s = sessionStorage.getItem('glamai_recommendation');
    if (s) try { return JSON.parse(s); } catch {}
    return null;
  })();

  const eventLabel = selectedEvent.name || 'Makeup';
  const pageTitle  = `Your ${eventLabel} Makeup Look`;
  const shades     = recommendation?.shades || [];

  useEffect(() => {
    if (!capturedImage) return;
    const foundHex = recommendation?.shade_map?.foundation?.hex ||
      recommendation?.shades?.find(s => s.category?.toLowerCase() === 'foundation')?.hex ||
      analysis?.skin_tone_hex || '#D8A782';
    const foundFinish = recommendation?.shades?.find(s => s.category?.toLowerCase() === 'foundation')?.finish || 'Satin Dewy';

    const blushHex = recommendation?.shade_map?.blush?.hex ||
      recommendation?.shades?.find(s => s.category?.toLowerCase() === 'blush')?.hex ||
      '#D37D64';
    const blushFinish = recommendation?.shades?.find(s => s.category?.toLowerCase() === 'blush')?.finish || 'Luminous';

    const highHex = recommendation?.shade_map?.highlighter?.hex ||
      recommendation?.shades?.find(s => s.category?.toLowerCase() === 'highlighter')?.hex ||
      '#EAD5A6';
    const highFinish = recommendation?.shades?.find(s => s.category?.toLowerCase() === 'highlighter')?.finish || 'Radiant Luminous';

    const eyeHex = recommendation?.shade_map?.eyeshadow?.hex ||
      recommendation?.shades?.find(s => s.category?.toLowerCase() === 'eyeshadow')?.hex ||
      '#8F5E43';
    const eyeFinish = recommendation?.shades?.find(s => s.category?.toLowerCase() === 'eyeshadow')?.finish || 'Shimmer';

    const linerHex = recommendation?.shade_map?.eyeliner?.hex ||
      recommendation?.shades?.find(s => s.category?.toLowerCase() === 'eyeliner')?.hex ||
      '#1A1A1A';
    const linerName  = recommendation?.shades?.find(s => s.category?.toLowerCase() === 'eyeliner')?.name || '';
    const linerStyle = linerName.toLowerCase().includes('wing') ? 'Winged' : 'Classic';

    const mascaraHex = recommendation?.shade_map?.mascara?.hex ||
      recommendation?.shades?.find(s => s.category?.toLowerCase() === 'mascara')?.hex ||
      '#101010';
    const mascaraVolume = recommendation?.shades?.find(s => s.category?.toLowerCase() === 'mascara')?.finish || 'volumizing';

    const lipHex = recommendation?.shade_map?.lipstick?.hex ||
      recommendation?.shades?.find(s => s.category?.toLowerCase() === 'lipstick')?.hex ||
      '#B92F60';
    const lipFinish = recommendation?.shades?.find(s => s.category?.toLowerCase() === 'lipstick')?.finish || 'Satin';

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || 600;
      c.height = img.naturalHeight || 750;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, c.width, c.height);

      try {
        let landmarks = getCachedLandmarks(analysis, capturedImage, 'auto', c.width, c.height);
        if (!landmarks) {
          try {
            landmarks = await detectRealLandmarksInBrowser(capturedImage);
            if (landmarks) {
              sessionStorage.setItem('glamai_face_landmarks', JSON.stringify({
                landmarks,
                image_signature: generateImageSignature(capturedImage)
              }));
            }
          } catch (e) {
            console.warn('[RecommendationResultPage] Fallback landmark detection error:', e);
          }
        }

        if (landmarks) {
          setLandmarksMissing(false);
          const faceShape = effectiveSimShape;
          const occasion = selectedEvent.name || 'Casual';
          const isGlamOccasion = ['wedding', 'party', 'eid'].includes(occasion.toLowerCase());

          // 1. Face-aware Foundation (Base Complexion Layer)
          applyFoundationToCanvas(ctx, c.width, c.height, landmarks, {
            hex: foundHex,
            coverage: isGlamOccasion ? 'full' : 'medium',
            finish: foundFinish,
            opacity: isGlamOccasion ? 0.70 : 0.48,
            occasion
          });

          // 2. Face-aware Blush (Face-shape customized)
          applyBlushToCanvas(ctx, c.width, c.height, landmarks, {
            hex: blushHex,
            finish: blushFinish,
            opacity: isGlamOccasion ? 0.65 : 0.55,
            faceShape,
            occasion
          });

          // 3. Face-aware Highlighter (Face-shape customized)
          applyHighlighterToCanvas(ctx, c.width, c.height, landmarks, {
            hex: highHex,
            finish: highFinish,
            opacity: isGlamOccasion ? 0.58 : 0.50,
            faceShape,
            occasion
          });

          // 4. Face-aware Eyeshadow
          applyEyeshadowToCanvas(ctx, c.width, c.height, landmarks, {
            hex: eyeHex,
            finish: eyeFinish,
            opacity: isGlamOccasion ? 0.70 : 0.65,
            occasion
          });

          // 5. Face-aware Eyeliner
          applyEyelinerToCanvas(ctx, c.width, c.height, landmarks, {
            hex: linerHex,
            style: linerStyle,
            opacity: isGlamOccasion ? 0.95 : 0.90,
            thickness: isGlamOccasion ? 2.2 : 1.8,
            occasion
          });

          // 6. Face-aware Mascara
          applyMascaraToCanvas(ctx, c.width, c.height, landmarks, {
            hex: mascaraHex || (isGlamOccasion ? '#080808' : '#141414'),
            intensity: isGlamOccasion ? 'Dramatic' : (mascaraVolume || 'Defined'),
            volume: isGlamOccasion ? 'Dramatic' : (mascaraVolume || 'Defined'),
            opacity: 0.95,
            occasion
          });

          // 7. Face-aware Lipstick
          applyLipstickToCanvas(ctx, c.width, c.height, landmarks, {
            hex: lipHex,
            finish: lipFinish,
            opacity: isGlamOccasion ? 0.82 : 0.65,
            occasion
          });
        } else {
          setLandmarksMissing(true);
          console.warn('[GlamAI] Facial landmarks unavailable for simulation in RecommendationResultPage');
        }
      } catch (err) {
        console.error('[GlamAI] Simulation render error:', err);
      }

      setSimulatedImage(c.toDataURL('image/jpeg', 0.92));
    };
    img.src = capturedImage;
  }, [capturedImage, recommendation, analysis, effectiveSimShape]);

  const handleDownload = () => {
    const targetImg = simulatedImage || capturedImage;
    if (!targetImg) return;
    const link = document.createElement('a');
    link.href = targetImg;
    link.download = `glamai-${(selectedEvent.name || 'look').toLowerCase().replace(/[^a-z0-9]/g, '-')}-result.jpg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const [isSaving, setIsSaving] = useState(false);

  const compressImageForUpload = (dataUrl, maxDim = 480, quality = 0.72) => {
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image')) {
      return Promise.resolve(dataUrl);
    }
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  };

  const handleSave = async () => {
    if (!isAuthenticated) { navigate('/login'); return; }
    setSaveError('');
    setIsSaving(true);
    try {
      const [thumbComp, origComp] = await Promise.all([
        compressImageForUpload(simulatedImage || capturedImage, 480, 0.72),
        compressImageForUpload(capturedImage, 480, 0.72)
      ]);

      const lookPayload = {
        title: pageTitle,
        event: selectedEvent.name,
        thumbnail: thumbComp,
        original_image: origComp,
        analysis,
        shades: recommendation?.shade_map || {},
        palette_name: recommendation?.look_name || pageTitle,
      };

      let savedResult = null;
      try {
        const res = await apiClient.post('/user/saved-looks', lookPayload);
        savedResult = res.data?.look;
      } catch (err) {
        console.warn('[GlamAI] API save look fallback to local store:', err);
      }

      const localLook = savedResult || {
        id: 'local-' + Date.now(),
        date: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
        created_at: new Date().toISOString(),
        ...lookPayload
      };

      try {
        const existing = JSON.parse(localStorage.getItem('glamai_local_saved_looks') || '[]');
        const updated = [localLook, ...existing.filter(l => l.id !== localLook.id)];
        localStorage.setItem('glamai_local_saved_looks', JSON.stringify(updated.slice(0, 30)));
      } catch (lsErr) {
        console.warn('[GlamAI] LocalStorage save warning:', lsErr);
      }

      setSaved(true);
      setTimeout(() => setSaved(false), 3500);
    } catch (err) {
      console.error('[GlamAI] Save look error:', err);
      setSaveError('Could not save look. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const getSimulationGuidance = (shape, isFallback, isAmb) => {
    const s = String(shape).toLowerCase();
    if (isFallback) {
      return {
        title: 'Oval Fallback (Standard Balanced Geometry)',
        blushText: 'Simulation applies baseline diagonal sweep along natural cheekbone contours without angular modification.',
        highlightText: 'Simulation centers luminous crest placement along the peak of the zygomatic arch and nasal bridge.',
        note: 'Facial landmarks were unverified. Standard Oval styling is applied; unpersonalized simulation adjustments are omitted.'
      };
    }
    if (s === 'unadjusted' || (isAmb && s !== 'round' && s !== 'square' && s !== 'oblong' && s !== 'heart' && s !== 'oval')) {
      return {
        title: 'Ambiguous Facial Geometry (Unadjusted Baseline)',
        blushText: 'Simulation applies classic diagonal sweep along natural cheekbone contours without angular modification.',
        highlightText: 'Simulation centers balanced crest placement along cheekbone peaks and nasal bridge.',
        note: 'Facial landmarks exhibit hybrid geometric affinities without a distinct primary archetype candidate. Standard baseline geometry is applied without personalized angular adjustments.'
      };
    }
    if (s === 'uncertain' || s === 'unverified') {
      return {
        title: 'Unverified Facial Architecture',
        blushText: 'Simulation applies baseline cheek placement without personalized angle adjustments.',
        highlightText: 'Simulation applies centered high-point radiance along the nasal bridge and zygomatic peaks.',
        note: 'Facial landmarks were unverified. Standard baseline geometry is applied; personalized contour adjustments are omitted.'
      };
    }
    if (s === 'round') {
      return {
        title: 'Round Facial Architecture',
        blushText: 'Simulation rotates blush angle upward toward the temples and narrows horizontal spread to emphasize vertical facial dimension.',
        highlightText: 'Simulation positions the cheekbone highlight crest higher along the cheekbone to guide radiance upward.',
        note: isAmb
          ? `Features exhibit geometric affinity to both ${analysis?.face_shape_details?.top_candidate} and ${analysis?.face_shape_details?.secondary_shape}. Simulation adjustments are matched to the primary candidate (${analysis?.face_shape_details?.top_candidate}).`
          : 'Tailored in simulation to introduce vertical balance for round cheek geometry.'
      };
    }
    if (s === 'square') {
      return {
        title: 'Square Facial Architecture',
        blushText: 'Simulation focuses blush in a soft rounded pattern centered directly over cheek apples rather than diagonal sweeps.',
        highlightText: 'Simulation centers highlight along the cheekbone crest with balanced radial falloff.',
        note: isAmb
          ? `Features exhibit geometric affinity to both ${analysis?.face_shape_details?.top_candidate} and ${analysis?.face_shape_details?.secondary_shape}. Simulation adjustments are matched to the primary candidate (${analysis?.face_shape_details?.top_candidate}).`
          : 'Tailored in simulation to soften angular jawline transitions by drawing visual attention inward to cheek apples.'
      };
    }
    if (s === 'oblong') {
      return {
        title: 'Oblong Facial Architecture',
        blushText: 'Simulation flattens the diagonal sweep angle across mid-cheeks with wider horizontal spread.',
        highlightText: 'Simulation aligns cheekbone highlight in a flatter horizontal band across the cheekbone.',
        note: isAmb
          ? `Features exhibit geometric affinity to both ${analysis?.face_shape_details?.top_candidate} and ${analysis?.face_shape_details?.secondary_shape}. Simulation adjustments are matched to the primary candidate (${analysis?.face_shape_details?.top_candidate}).`
          : 'Tailored in simulation to create apparent horizontal width and balance vertical facial length.'
      };
    }
    if (s === 'heart') {
      return {
        title: 'Heart Facial Architecture',
        blushText: 'Simulation shifts blush placement origin slightly lower down the mid-cheek.',
        highlightText: 'Simulation applies gentle cheekbone crest radiance paired with central facial high points.',
        note: isAmb
          ? `Features exhibit geometric affinity to both ${analysis?.face_shape_details?.top_candidate} and ${analysis?.face_shape_details?.secondary_shape}. Simulation adjustments are matched to the primary candidate (${analysis?.face_shape_details?.top_candidate}).`
          : 'Tailored in simulation to visually balance forehead breadth with a tapered chin.'
      };
    }
    // Oval / Default
    return {
      title: 'Oval Facial Architecture',
      blushText: 'Simulation applies the classic diagonal sweep along the natural cheekbone arch from cheek center toward the hairline.',
      highlightText: 'Simulation centers balanced crest placement along cheekbone peaks, bridge of the nose, and Cupid\'s bow.',
      note: isAmb
        ? `Features exhibit geometric affinity to both ${analysis?.face_shape_details?.top_candidate} and ${analysis?.face_shape_details?.secondary_shape}. Simulation adjustments are matched to the primary candidate (${analysis?.face_shape_details?.top_candidate}).`
        : 'Preserves balanced facial symmetry using natural anatomical cheekbone alignment.'
    };
  };

  const simGuidance = getSimulationGuidance(effectiveSimShape, isOvalFallback, isAmbiguous);

  return (
    <div className="max-w-6xl mx-auto pb-10 font-sans text-[#30232A] space-y-4">

      {/* ── HEADER ──────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => navigate('/select-event', { state: { capturedImage, analysis } })}
            className="flex-shrink-0 w-9 h-9 rounded-2xl bg-white border border-[#F8DCE5] hover:bg-[#FFF1F5] hover:border-[#B92F60]/40 transition-all shadow-sm flex items-center justify-center"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-base sm:text-xl font-serif font-bold text-[#30232A] leading-tight">{pageTitle}</h1>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFF1F5] border border-[#F8DCE5] text-[10px] font-bold text-[#B92F60]">
                <BadgeCheck className="w-3 h-3" /> AI Matched
              </span>
            </div>
            <p className="text-[11px] text-[#30232A]/50 mt-0.5">
              Personalized for <span className="font-semibold text-[#B92F60]">{analysis.skin_tone}</span> skin · <span className="font-semibold text-[#B92F60]">{analysis.undertone}</span> undertones
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
          <button
            onClick={handleDownload}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-2xl text-xs font-bold border border-[#F8DCE5] bg-white text-[#30232A] hover:bg-[#FFF1F5] hover:border-[#B92F60]/40 transition-all shadow-sm"
            title="Download simulated makeup look"
          >
            <Download className="w-3.5 h-3.5 text-[#B92F60]" /> Download
          </button>
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-2xl text-xs font-bold border transition-all shadow-sm disabled:opacity-60 cursor-pointer"
            style={saved ? { background:'#10B981', color:'#fff', borderColor:'#10B981' } : { background:'#fff', color:'#B92F60', borderColor:'#F8DCE5' }}
          >
            {isSaving ? (
              <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving...</>
            ) : saved ? (
              <><Check className="w-3.5 h-3.5" /> Saved!</>
            ) : (
              <><Heart className="w-3.5 h-3.5" style={{ fill:'#B92F6025' }} /> Save Look</>
            )}
          </button>
        </div>
      </div>
      {saveError && <p className="text-[11px] text-rose-500 text-right">{saveError}</p>}

      {/* ── COMPARISON + BEAUTY PROFILE ─────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">

        {/* Before/After */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-[#F8DCE5] shadow-sm overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#F8DCE5]/60 bg-[#FFF9FB]">
            <p className="text-xs font-bold text-[#30232A]">Before &amp; After Comparison</p>
            <span className="text-[10px] text-[#30232A]/35">← Drag slider →</span>
          </div>
          <div className="p-3">
            {landmarksMissing && (
              <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center gap-2.5 text-xs text-amber-800">
                <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                <span>Facial landmarks could not be detected with high confidence from this angle or lighting. Showing natural preview. For full 3D makeup simulation, please use a clear front-facing portrait.</span>
              </div>
            )}
            <BeforeAfterSlider
              beforeImage={capturedImage}
              afterImage={simulatedImage || capturedImage}
              beforeLabel="Before"
              afterLabel={`After — ${eventLabel}`}
            />
          </div>
        </div>

        {/* Beauty Profile */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-[#F8DCE5] shadow-sm overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-2.5 border-b border-[#F8DCE5]/60 bg-[#FFF9FB]">
            <div className="w-6 h-6 rounded-lg bg-[#FFF1F5] flex items-center justify-center">
              <ScanFace className="w-3.5 h-3.5 text-[#B92F60]" />
            </div>
            <div>
              <p className="text-xs font-bold text-[#30232A]">Your Beauty Profile</p>
              <p className="text-[10px] text-[#30232A]/40">AI-detected facial features</p>
            </div>
          </div>
          <div className="p-4 space-y-3">
            {/* Skin tone */}
            <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-[#FFF1F5] border border-[#F8DCE5]">
              <div className="w-11 h-11 rounded-full border-2 border-white shadow-md flex-shrink-0"
                   style={{ background:`radial-gradient(circle at 38% 35%,${(analysis.skin_tone_hex||'#D8A782')}CC,${analysis.skin_tone_hex||'#C9875A'})` }} />
              <div>
                <p className="text-[10px] text-[#30232A]/45 font-medium">Skin Tone</p>
                <p className="text-sm font-black text-[#30232A] leading-tight">{analysis.skin_tone || '—'}</p>
                {analysis.skin_tone_hex && <p className="text-[9px] font-mono text-[#B92F60]">{analysis.skin_tone_hex.toUpperCase()}</p>}
              </div>
            </div>
            {/* Attributes */}
            <div>
              <PRow
                icon={User}
                label="Face Shape"
                value={
                  analysis.face_shape_details?.secondary_shape ? (
                    <span>
                      {analysis.face_shape}
                      <span className="text-[10px] text-[#B92F60] font-normal ml-1">
                        (/ {analysis.face_shape_details.secondary_shape})
                      </span>
                    </span>
                  ) : (
                    analysis.face_shape
                  )
                }
              />
              {analysis.face_shape_details?.confidence_tier && (
                <div className="mx-3 my-1 px-2.5 py-1 flex items-center justify-between text-[10px] text-[#30232A]/70 bg-white rounded-lg border border-[#F8DCE5]">
                  <span>Geometric Affinity:</span>
                  <span className="font-bold text-[#B92F60]">{analysis.face_shape_details.confidence_tier}</span>
                </div>
              )}
              <PRow icon={Droplets} label="Undertone"  value={analysis.undertone}  />
              <PRow icon={Layers}   label="Skin Type"  value={analysis.skin_type}  />
              <PRow icon={EyeIcon}  label="Eye Shape"  value={analysis.eye_shape}  />
              <PRow icon={Circle}   label="Lip Shape"  value={analysis.lip_shape}  />
            </div>
            {/* Note & Calibration Disclaimer */}
            <div className="space-y-1.5">
              <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-[#FFF1F5] border border-[#F8DCE5]">
                <Sparkles className="w-3 h-3 text-[#B92F60] flex-shrink-0 mt-0.5" />
                <p className="text-[11px] text-[#B92F60] leading-relaxed">
                  Shades selected for <strong>{analysis.skin_tone?.toLowerCase()}</strong> skin &amp; <strong>{analysis.undertone?.toLowerCase()}</strong> undertones.
                </p>
              </div>
              {analysis.face_shape_details?.diagnostics?.calibration_disclaimer && (
                <p className="text-[9px] text-[#30232A]/40 px-2 italic text-center">
                  Experimental face shape estimate · {analysis.face_shape_details.diagnostics.calibration_disclaimer}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Fallback Notice for Uncertain Face Shape */}
      {isOvalFallback && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900 flex items-start gap-3 shadow-xs">
          <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-bold text-amber-800 text-sm">Face Shape Fallback Rules Applied</p>
            <p className="text-[11px] text-amber-800/85 leading-relaxed">
              Facial landmarks could not be verified with confidence due to photo tilt or lighting. Recommendations below are styled using <strong>Oval archetype rules</strong> (Classic Apple Sweep blush, balanced cheekbone highlight). Contour angles are not personalized.
            </p>
          </div>
        </div>
      )}

      {/* Ambiguous Shape Notice */}
      {isAmbiguous && !isOvalFallback && (
        <div className="bg-purple-50 border border-purple-200 rounded-2xl p-3.5 text-xs text-purple-900 flex items-start gap-2.5 shadow-xs">
          <Sparkles className="w-4 h-4 text-purple-600 flex-shrink-0 mt-0.5" />
          <div className="text-[11px] text-purple-800/85 leading-relaxed">
            <strong>Hybrid / Ambiguous Face Shape:</strong> Your features exhibit close geometric affinity to both <strong>{analysis.face_shape_details?.top_candidate || 'primary'}</strong> and <strong>{analysis.face_shape_details?.secondary_shape || 'secondary'}</strong> archetypes. Contouring rules were matched against the primary candidate.
          </div>
        </div>
      )}

      {/* ── RECOMMENDED MAKEUP SHADES ───────────────────────────────── */}
      {shades.length > 0 && (
        <div className="bg-white rounded-2xl border border-[#F8DCE5] shadow-sm overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#F8DCE5]/60 bg-[#FFF9FB]">
            <div>
              <h2 className="text-sm font-serif font-bold text-[#30232A]">Recommended Makeup Shades</h2>
              {recommendation?.description && (
                <p className="text-[10px] text-[#30232A]/45 mt-0.5">{recommendation.description}</p>
              )}
            </div>
            <span className="hidden sm:flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FFF1F5] border border-[#F8DCE5] text-[10px] font-bold text-[#B92F60]">
              <Sparkles className="w-3 h-3" /> {recommendation?.look_name || eventLabel}
            </span>
          </div>

          {/* Shade cards — compact uniform grid */}
          <div className="p-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-2.5">
            {shades.map((shade, idx) => {
              const meta      = CAT[shade.category] || { emoji: '🎨' };
              const isOpen    = expandedShade === idx;
              const shadeName = shade.name || shade.shade || '—';
              const hex       = shade.hex || '#D8A782';

              return (
                <div key={idx} className="rounded-xl border border-[#F8DCE5] bg-white hover:border-[#B92F60]/40 hover:shadow-sm transition-all overflow-hidden flex flex-col">
                  {/* Swatch */}
                  <div className="h-10 w-full flex-shrink-0 relative" style={{ backgroundColor: hex }}>
                    <span className="absolute top-1.5 left-2 text-xs leading-none">{meta.emoji}</span>
                    <span className="absolute bottom-1 right-1.5 text-[8px] font-mono text-white/80 bg-black/20 px-1 rounded leading-tight">{hex.toUpperCase()}</span>
                  </div>
                  {/* Body */}
                  <div className="p-2.5 flex flex-col gap-1 flex-1">
                    <p className="text-[9px] font-black uppercase tracking-wider leading-none text-[#B92F60]">{shade.category}</p>
                    <p className="text-[11px] font-bold text-[#30232A] leading-snug line-clamp-2">{shadeName}</p>
                    {shade.finish && <p className="text-[9px] text-[#30232A]/35 leading-none">{shade.finish}</p>}
                    {shade.why && (
                      <>
                        <button
                          type="button"
                          onClick={() => setExpandedShade(isOpen ? null : idx)}
                          className="mt-auto pt-1.5 border-t border-[#F8DCE5] flex items-center justify-between text-[9px] font-semibold text-[#B92F60]"
                        >
                          <span className="flex items-center gap-0.5"><Info className="w-2.5 h-2.5" /> Why?</span>
                          {isOpen ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                        </button>
                        {isOpen && <p className="text-[9px] text-[#30232A]/60 leading-relaxed pt-1">{shade.why}</p>}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── ACTION BUTTONS ──────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          onClick={() => navigate('/try-shades', { state: { capturedImage, selectedEvent } })}
          className="flex items-center justify-center gap-2 py-3 rounded-2xl text-white text-sm font-bold shadow-md transition-all active:scale-[0.98] hover:opacity-95"
          style={{ background:'linear-gradient(135deg,#B92F60,#C94D78)' }}
        >
          <Palette className="w-4 h-4" /> Try Different Shades
        </button>
        <button
          onClick={() => {
            setShowSimulationGuide(!showSimulationGuide);
            if (!showSimulationGuide) setShowSkinGuide(false);
          }}
          className="flex items-center justify-center gap-2 py-3 rounded-2xl bg-white border border-[#F8DCE5] text-[#B92F60] text-sm font-bold transition-all active:scale-[0.98] hover:bg-[#FFF1F5]"
        >
          <ScanFace className="w-4 h-4" /> {showSimulationGuide ? 'Hide Simulation Guide' : 'Simulation Guide'}
        </button>
        <button
          onClick={() => {
            setShowSkinGuide(!showSkinGuide);
            if (!showSkinGuide) setShowSimulationGuide(false);
          }}
          className="flex items-center justify-center gap-2 py-3 rounded-2xl bg-white border border-[#F8DCE5] text-[#B92F60] text-sm font-bold transition-all active:scale-[0.98] hover:bg-[#FFF1F5]"
        >
          <Droplets className="w-4 h-4" /> {showSkinGuide ? 'Hide Skin Guide' : 'View Skin Guide'}
        </button>
      </div>

      {/* ── FACE SHAPE SIMULATION GUIDE ─────────────────────────────── */}
      {showSimulationGuide && (
        <div className="bg-white rounded-2xl border border-[#F8DCE5] shadow-sm overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#F8DCE5]/60 bg-[#FFF9FB]">
            <div className="flex items-center gap-2">
              <ScanFace className="w-4 h-4 text-[#B92F60]" />
              <h3 className="text-sm font-serif font-bold text-[#30232A]">Face Shape Simulation Guide — {simGuidance.title}</h3>
            </div>
            <span className="text-[10px] font-semibold text-[#B92F60] bg-[#FFF1F5] px-2 py-0.5 rounded-full border border-[#F8DCE5]">
              Virtual Engine Tuning
            </span>
          </div>
          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3 rounded-xl bg-[#FFF1F5] border border-[#F8DCE5] space-y-1">
              <p className="text-xs font-bold text-[#B92F60] flex items-center gap-1.5">
                <span>🌸</span> Blush Placement Adjustment
              </p>
              <p className="text-[11px] text-[#30232A]/70 leading-relaxed">{simGuidance.blushText}</p>
            </div>
            <div className="p-3 rounded-xl bg-[#FFF1F5] border border-[#F8DCE5] space-y-1">
              <p className="text-xs font-bold text-[#B92F60] flex items-center gap-1.5">
                <span>💫</span> Highlight Angle Adjustment
              </p>
              <p className="text-[11px] text-[#30232A]/70 leading-relaxed">{simGuidance.highlightText}</p>
            </div>
          </div>
          {simGuidance.note && (
            <div className="px-4 pb-3">
              <div className="p-2.5 rounded-lg bg-[#FAF8F5] border border-[#EBE7E0] flex items-start gap-2">
                <Info className="w-3.5 h-3.5 text-[#8A7B70] flex-shrink-0 mt-0.5" />
                <p className="text-[10px] text-[#6E6259] leading-relaxed">
                  <span className="font-semibold">Engine Note: </span>
                  {simGuidance.note}
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── SKIN GUIDE ──────────────────────────────────────────────── */}
      {showSkinGuide && (
        <div className="bg-white rounded-2xl border border-[#F8DCE5] shadow-sm overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-2.5 border-b border-[#F8DCE5]/60 bg-[#FFF9FB]">
            <Droplets className="w-4 h-4 text-[#B92F60]" />
            <h3 className="text-sm font-serif font-bold text-[#30232A]">Skin Guide — {analysis.skin_type || 'Your'} Skin</h3>
          </div>
          <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              { step:'1. Prep',   text:`Apply hydrating toner and oil-balancing primer suited to your ${(analysis.skin_type||'Normal').toLowerCase()} skin.` },
              { step:'2. Apply', text:'Use a damp beauty sponge to press foundation for seamless blending.' },
              { step:'3. Set',   text:'Dust translucent powder on T-zone and finish with a dewy fixing mist.' },
            ].map(({ step, text }) => (
              <div key={step} className="p-3 rounded-xl bg-[#FFF1F5] border border-[#F8DCE5] space-y-1">
                <p className="text-xs font-bold text-[#B92F60]">{step}</p>
                <p className="text-[11px] text-[#30232A]/65 leading-relaxed">{text}</p>
              </div>
            ))}
          </div>
        </div>
      )}

    </div>
  );
}
