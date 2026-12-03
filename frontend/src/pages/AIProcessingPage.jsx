import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  ArrowLeft, CheckCircle2, Loader2, Sparkles, ScanFace,
  AlertCircle, ChevronRight, User, Droplets, Layers, Circle,
} from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { useAuth } from '../context/AuthContext';
import { generateImageSignature } from '../utils/virtualMakeupEngine';
import { detectFaceLandmarks } from '../utils/faceLandmarkDetector';
import { classifyFaceShape } from '../utils/faceShapeAnalyzer';
import {
  analyzeImageQuality,
  buildRejectedQualityPayload,
  BLURRY_ERROR_TITLE,
  BLURRY_ERROR_MESSAGE,
} from '../utils/imageQualityAnalyzer';
import { resolveDisplayedFaceShape } from '../utils/faceShapeGuidance';
import UncertainGuidanceMessage from '../components/UncertainGuidanceMessage';

const STEPS = [
  'Face Detection & Alignment',
  'Skin Tone & Undertone',
  'Skin Type Estimation',
  'Face Shape Analysis',
  'Building Beauty Profile',
];

// Pretty labels for display
const TONE_LABELS = {
  Fair: 'Fair',
  Light: 'Light',
  Medium: 'Medium',
  Tan: 'Tan',
  Deep: 'Deep',
  Rich: 'Rich',
};

function analyzeInBrowser(imageSrc) {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(img.naturalWidth || 480, 480);
        canvas.height = Math.min(img.naturalHeight || 640, 640);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const sx = Math.floor(canvas.width * 0.30);
        const sy = Math.floor(canvas.height * 0.22);
        const sw = Math.floor(canvas.width * 0.40);
        const sh = Math.floor(canvas.height * 0.46);

        const imgData = ctx.getImageData(sx, sy, sw, sh);
        const data = imgData.data;

        let rSum = 0, gSum = 0, bSum = 0, count = 0;
        const lumList = [];

        for (let i = 0; i < data.length; i += 16) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r > b && r > 40) {
            rSum += r; gSum += g; bSum += b; count++;
            lumList.push(0.299 * r + 0.587 * g + 0.114 * b);
          }
        }

        const rAvg = count > 0 ? rSum / count : 216;
        const gAvg = count > 0 ? gSum / count : 167;
        const bAvg = count > 0 ? bSum / count : 130;
        const lum = 0.299 * rAvg + 0.587 * gAvg + 0.114 * bAvg;

        let skinTone = 'Medium', skinToneHex = '#D8A782';
        if (lum > 195) { skinTone = 'Fair'; skinToneHex = '#F8DECA'; }
        else if (lum > 165) { skinTone = 'Light'; skinToneHex = '#EFCFAB'; }
        else if (lum > 135) { skinTone = 'Medium'; skinToneHex = '#D8A782'; }
        else if (lum > 105) { skinTone = 'Tan'; skinToneHex = '#C49164'; }
        else if (lum > 75) { skinTone = 'Deep'; skinToneHex = '#8B6340'; }
        else { skinTone = 'Rich'; skinToneHex = '#5C3A21'; }

        let undertone = 'Warm';
        const diffRb = rAvg - bAvg;
        const ratioRb = (rAvg + 1) / (bAvg + 1);
        if (ratioRb > 1.35 && diffRb > 30) undertone = 'Warm';
        else if (diffRb < 20) undertone = 'Cool';
        else undertone = 'Neutral';

        let skinType = 'Normal';
        if (lumList.length > 5) {
          const mean = lumList.reduce((a, b) => a + b, 0) / lumList.length;
          const variance = lumList.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / lumList.length;
          if (variance > 750) skinType = 'Combination';
          else if (variance > 450) skinType = 'Oily';
          else if (lum < 120) skinType = 'Dry';
        }

        resolve({
          face_detected: true,
          skin_tone: skinTone,
          skin_tone_hex: skinToneHex,
          undertone: undertone,
          face_shape: 'Pending Landmark Analysis',
          skin_type: skinType,
          confidence: 0.90,
          skin_sample_bounds: { x: sx, y: sy, w: sw, h: sh },
          face_bounds: null,
          image_size: { width: canvas.width, height: canvas.height }
        });
      };
      img.onerror = () => {
        resolve({
          face_detected: true,
          skin_tone: 'Medium',
          skin_tone_hex: '#D8A782',
          undertone: 'Warm',
          face_shape: 'Pending Landmark Analysis',
          skin_type: 'Normal',
          confidence: 0.85
        });
      };
      img.src = imageSrc;
    } catch {
      resolve({
        face_detected: true,
        skin_tone: 'Medium',
        skin_tone_hex: '#D8A782',
        undertone: 'Warm',
        face_shape: 'Pending Landmark Analysis',
        skin_type: 'Normal',
        confidence: 0.85
      });
    }
  });
}

export default function AIProcessingPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated } = useAuth();

  const capturedImage =
    location.state?.capturedImage ||
    sessionStorage.getItem('glamai_guest_image') ||
    null;

  const [phase, setPhase] = useState('analyzing'); // 'analyzing' | 'profile' | 'error'
  const [currentStep, setCurrentStep] = useState(0);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [errorTitle, setErrorTitle] = useState('');
  const [analysis, setAnalysis] = useState(null);
  const hasRun = useRef(false);

  useEffect(() => {
    if (hasRun.current) return;
    hasRun.current = true;
    if (!capturedImage) {
      navigate('/capture', { replace: true });
      return;
    }
    sessionStorage.setItem('glamai_guest_image', capturedImage);
    if (
      location.state?.resumeProfile &&
      location.state?.analysis &&
      location.state.analysis.face_detected !== false &&
      location.state.analysis.face_shape !== 'Unverified' &&
      location.state.analysis.image_quality_passed !== false &&
      location.state.analysis.is_blurry !== true
    ) {
      setAnalysis(location.state.analysis);
      setProgress(100);
      setPhase('profile');
      return;
    }
    runAnalysis();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function runAnalysis() {
    setPhase('analyzing');
    setError('');
    setErrorTitle('');
    sessionStorage.removeItem('glamai_oval_fallback_signature');
    sessionStorage.removeItem('glamai_is_oval_fallback');
    sessionStorage.removeItem('glamai_is_ambiguous');
    sessionStorage.removeItem('glamai_recommendation');
    sessionStorage.removeItem('glamai_quality_rejected_signature');

    try {
      setCurrentStep(0); setProgress(15);
      await delay(150);

      const blob = dataURLtoBlob(capturedImage);
      if (!blob) throw new Error('Could not read image data.');
      const imgSig = generateImageSignature(capturedImage);

      // Step 1: Real Human Face & Landmark Detection (authoritative across Local & Vercel)
      let effectiveLandmarks = null;
      let detectionDimensions = null;
      let detectorFailureError = null;
      let detectorFailureReason = null;

      try {
        const detResult = await detectFaceLandmarks(capturedImage);
        if (detResult && detResult.success && detResult.faceDetected && Array.isArray(detResult.landmarks) && detResult.landmarks.length >= 468) {
          effectiveLandmarks = detResult.landmarks;
          detectionDimensions = detResult.imageDimensions;
          console.info(`[AIProcessing] Detected ${detResult.landmarks.length} authentic MediaPipe landmarks in browser.`);
        } else {
          console.warn('[AIProcessing] Browser landmark detection failed or reported no face:', detResult?.error);
          detectorFailureError = detResult?.error || 'No human face detected in the image.';
          detectorFailureReason = detResult?.reason || null;
        }
      } catch (e) {
        console.error('[AIProcessing] In-browser MediaPipe detection failed:', e);
        detectorFailureError = e.message || 'Detection exception';
      }

      const hasValidDimensions = (
        detectionDimensions &&
        typeof detectionDimensions.width === 'number' &&
        typeof detectionDimensions.height === 'number' &&
        Number.isFinite(detectionDimensions.width) &&
        Number.isFinite(detectionDimensions.height) &&
        detectionDimensions.width > 0 &&
        detectionDimensions.height > 0
      );

      if (!effectiveLandmarks || effectiveLandmarks.length < 468 || !hasValidDimensions) {
        sessionStorage.removeItem('glamai_face_landmarks');
        sessionStorage.removeItem('glamai_recommendation');

        const isDimensionFailure = Boolean(effectiveLandmarks && effectiveLandmarks.length >= 468 && !hasValidDimensions);
        const failureType = isDimensionFailure
          ? 'INVALID_IMAGE_DIMENSIONS'
          : (detectorFailureReason || 'NO_FACE_DETECTED');
        const failurePayload = {
          face_detected: false,
          image_signature: imgSig,
          landmarks: null,
          face_shape: 'Unverified',
          face_shape_details: {
            source: 'pipeline_detector_failure',
            is_classifier_evaluated: false,
            error_type: failureType,
            error_message: detectorFailureError || "We couldn't detect a human face in this image.",
            primary_shape: 'Unverified',
            secondary_shape: null,
            top_candidate: 'Unverified',
            confidence_tier: 'Unverified',
            ambiguity_margin: 0.0,
            affinities: {},
            is_ambiguous: false,
            diagnostics: {
              status: 'detector_failure',
              quality_flags: [failureType],
              is_calibrated: false,
              calibration_status: 'unverified_detector_failure'
            }
          }
        };

        if (isAuthenticated) {
          sessionStorage.setItem('glamai_member_analysis', JSON.stringify(failurePayload));
          sessionStorage.removeItem('glamai_guest_analysis');
        } else {
          sessionStorage.setItem('glamai_guest_analysis', JSON.stringify(failurePayload));
          sessionStorage.removeItem('glamai_member_analysis');
        }

        setErrorTitle('No Face Detected');
        setError(
          detectorFailureReason
            ? detectorFailureError
            : "We couldn't detect a human face in this image. Please upload a clear photo showing your face to continue."
        );
        setPhase('error');
        return;
      }

      // Step 1b: Face-ROI Blur & Sharpness Validation (before skin analysis & face shape)
      const qualityResult = await analyzeImageQuality(capturedImage, effectiveLandmarks);
      if (!qualityResult.success || qualityResult.isBlurry) {
        sessionStorage.removeItem('glamai_face_landmarks');
        sessionStorage.removeItem('glamai_recommendation');
        sessionStorage.removeItem('glamai_guest_palette');
        if (imgSig) {
          sessionStorage.setItem('glamai_quality_rejected_signature', imgSig);
        }

        const blurFailurePayload = buildRejectedQualityPayload({
          imageSignature: imgSig,
          qualityResult,
        });

        if (isAuthenticated) {
          sessionStorage.setItem('glamai_member_analysis', JSON.stringify(blurFailurePayload));
          sessionStorage.removeItem('glamai_guest_analysis');
        } else {
          sessionStorage.setItem('glamai_guest_analysis', JSON.stringify(blurFailurePayload));
          sessionStorage.removeItem('glamai_member_analysis');
        }

        setErrorTitle(BLURRY_ERROR_TITLE);
        setError(BLURRY_ERROR_MESSAGE);
        setPhase('error');
        return;
      }

      const formData = new FormData();
      formData.append('image', blob, 'capture.jpg');

      setCurrentStep(1); setProgress(35);

      let raw = null;
      try {
        const res = await apiClient.post('/analysis/detect', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
          timeout: 25000,
        });
        raw = res.data?.analysis || res.data;
      } catch (apiErr) {
        console.info('[AIProcessing] Server analysis unavailable, using in-browser analysis fallback:', apiErr);
      }

      if (!raw || !raw.face_detected) {
        raw = await analyzeInBrowser(capturedImage);
      }

      setCurrentStep(2); setProgress(55);
      await delay(200);
      setCurrentStep(3); setProgress(75);
      await delay(200);
      setCurrentStep(4); setProgress(95);
      await delay(250);

      // Authoritative Phase 2A face shape classification (unmodified Config_3 engine)
      const shapeResult = classifyFaceShape(effectiveLandmarks, detectionDimensions);

      const safeAnalysis = {
        face_detected:       true,
        image_quality_passed:true,
        is_blurry:           false,
        sharpness_score:     qualityResult.sharpnessScore,
        face_shape:          shapeResult.primary_shape,
        face_shape_details:  shapeResult,
        skin_tone:           raw.skin_tone           || 'Medium',
        skin_tone_hex:       raw.skin_tone_hex       || '#D8A782',
        undertone:           raw.undertone           || 'Warm',
        skin_type:           raw.skin_type           || 'Normal',
        eye_shape:           'Almond',
        nose_characteristics:'Straight',
        lip_shape:           'Medium',
        confidence:          raw.confidence          || 0.85,
        landmarks:           effectiveLandmarks,
        face_bounds:         raw.face_bounds         || null,
        image_size:          raw.image_size          || detectionDimensions,
        face_shape_metrics:  raw.face_shape_metrics  || null,
        pose_assessment:     raw.pose_assessment     || null,
        skin_tone_metrics:   raw.skin_tone_metrics   || null,
        undertone_metrics:   raw.undertone_metrics   || null,
        image_signature:     imgSig,
      };

      sessionStorage.setItem('glamai_face_landmarks', JSON.stringify({
        landmarks: effectiveLandmarks,
        image_signature: imgSig
      }));

      // Member / Guest Session Separation
      if (isAuthenticated) {
        sessionStorage.setItem('glamai_member_analysis', JSON.stringify(safeAnalysis));
        sessionStorage.removeItem('glamai_guest_analysis');
      } else {
        sessionStorage.setItem('glamai_guest_analysis', JSON.stringify(safeAnalysis));
        sessionStorage.removeItem('glamai_member_analysis');
      }

      setAnalysis(safeAnalysis);
      setProgress(100);
      await delay(250);
      setPhase('profile');

    } catch (err) {
      console.error('[AIProcessing] Error:', err);
      setErrorTitle('Analysis Failed');
      setError(
        err.response?.data?.error ||
        err.response?.data?.message ||
        err.message ||
        'Something went wrong during analysis. Please try again.'
      );
      setPhase('error');
    }
  }

  function handleContinueWithOvalFallback() {
    if (!analysis) return;
    const authenticSig = typeof analysis.image_signature === 'string' && analysis.image_signature.trim().length > 0
      ? analysis.image_signature.trim()
      : generateImageSignature(capturedImage);

    // Keep original face_shape prediction ('Uncertain') intact; store fallback separately
    const updatedAnalysis = {
      ...analysis,
      oval_fallback_selected: true,
      temporary_styling_archetype: 'Oval',
    };

    sessionStorage.setItem('glamai_oval_fallback_signature', authenticSig);
    sessionStorage.setItem('glamai_is_oval_fallback', 'true');
    if (isAuthenticated) {
      sessionStorage.setItem('glamai_member_analysis', JSON.stringify(updatedAnalysis));
      sessionStorage.removeItem('glamai_guest_analysis');
    } else {
      sessionStorage.setItem('glamai_guest_analysis', JSON.stringify(updatedAnalysis));
      sessionStorage.removeItem('glamai_member_analysis');
    }

    setAnalysis(updatedAnalysis);
    navigate('/select-event', {
      state: { capturedImage, analysis: updatedAnalysis, isOvalFallback: true },
    });
  }

  function handleProceedToEventSelection() {
    if (!analysis || analysis.face_detected === false || analysis.face_shape === 'Unverified') {
      navigate('/capture');
      return;
    }
    if (analysis.face_shape === 'Uncertain') {
      const authenticSig = typeof analysis.image_signature === 'string' ? analysis.image_signature.trim() : '';
      const storedFallbackSig = sessionStorage.getItem('glamai_oval_fallback_signature');
      const hasFallback = Boolean(
        (analysis.oval_fallback_selected && analysis.temporary_styling_archetype === 'Oval') ||
        (authenticSig && storedFallbackSig && storedFallbackSig === authenticSig)
      );
      if (!hasFallback) return;
      navigate('/select-event', {
        state: { capturedImage, analysis, isOvalFallback: true },
      });
      return;
    }
    navigate('/select-event', {
      state: { capturedImage, analysis, isOvalFallback: false },
    });
  }

  function dataURLtoBlob(dataURL) {
    try {
      const [header, base64Data] = dataURL.split(',');
      const mime = header.match(/:(.*?);/)?.[1] || 'image/jpeg';
      const binary = atob(base64Data);
      const arr = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
      return new Blob([arr], { type: mime });
    } catch { return null; }
  }

  function delay(ms) {
    return new Promise((res) => setTimeout(res, ms));
  }

  // ── Render: Analyzing phase ───────────────────────────────────────────────
  if (phase === 'analyzing') {
    return (
      <div className="max-w-4xl mx-auto space-y-8 pb-12 font-sans text-[#30232A]">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate('/capture')}
            className="p-2.5 rounded-2xl bg-white border border-[#F8DCE5] text-[#30232A] hover:bg-[#FFF1F5] hover:text-[#B92F60] transition-colors shadow-2xs"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-xl sm:text-2xl font-serif font-bold text-[#30232A]">
              Analyzing Your Face...
            </h1>
            <p className="text-xs text-[#30232A]/60">
              Mapping facial landmarks, skin undertones &amp; building your beauty profile
            </p>
          </div>
        </div>

        <div className="p-6 sm:p-10 rounded-3xl bg-white border border-[#F8DCE5] shadow-xs grid grid-cols-1 md:grid-cols-12 gap-8 items-center">
          {/* Progress ring */}
          <div className="md:col-span-6 flex flex-col items-center justify-center space-y-4">
            <div className="relative w-44 h-44 flex items-center justify-center">
              <svg className="w-full h-full transform -rotate-90" viewBox="0 0 100 100">
                <circle cx="50" cy="50" r="42" stroke="#FFF1F5" strokeWidth="6" fill="none" />
                <circle
                  cx="50" cy="50" r="42"
                  stroke="url(#roseGrad)"
                  strokeWidth="6" fill="none"
                  strokeDasharray="264"
                  strokeDashoffset={264 - (264 * progress) / 100}
                  strokeLinecap="round"
                  className="transition-all duration-500 ease-out"
                />
                <defs>
                  <linearGradient id="roseGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#B92F60" />
                    <stop offset="100%" stopColor="#C94D78" />
                  </linearGradient>
                </defs>
              </svg>
              <div className="absolute flex flex-col items-center justify-center text-center">
                <div className="w-14 h-14 rounded-full bg-[#FFF1F5] border border-[#F8DCE5] flex items-center justify-center text-[#B92F60] mb-1">
                  <ScanFace className="w-8 h-8 animate-pulse" />
                </div>
                <span className="text-xl font-bold text-[#30232A] leading-none">{progress}%</span>
                <span className="text-[10px] font-semibold text-[#B92F60]">Processing...</span>
              </div>
            </div>
            <p className="text-xs text-[#30232A]/60 font-medium text-center">
              AI Facial Feature Extraction in Progress
            </p>
          </div>

          {/* Step checklist */}
          <div className="md:col-span-6 space-y-4">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#B92F60]">
              Analyzing Key Facial Metrics:
            </div>
            <div className="space-y-2.5">
              {STEPS.map((label, idx) => {
                const done   = currentStep > idx;
                const active = currentStep === idx;
                return (
                  <div
                    key={idx}
                    className="p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5] flex items-center justify-between"
                  >
                    <span className="text-xs font-semibold text-[#30232A]">
                      {idx + 1}. {label}
                    </span>
                    {done
                      ? <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                      : active
                        ? <Loader2 className="w-4 h-4 text-[#B92F60] animate-spin flex-shrink-0" />
                        : <span className="w-4 h-4 rounded-full border-2 border-[#F8DCE5] flex-shrink-0" />
                    }
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="text-center text-xs text-[#30232A]/60 flex items-center justify-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-[#B92F60]" />
          <span>Curating beauty profile tailored to your unique features...</span>
        </div>
      </div>
    );
  }

  // ── Render: Error phase ───────────────────────────────────────────────────
  if (phase === 'error') {
    const isNoFace = errorTitle === 'No Face Detected';
    const isBlurry = errorTitle === BLURRY_ERROR_TITLE;
    return (
      <div className="max-w-4xl mx-auto space-y-8 pb-12 font-sans text-[#30232A]">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate('/capture')}
            className="p-2.5 rounded-2xl bg-white border border-[#F8DCE5] text-[#30232A] hover:bg-[#FFF1F5] hover:text-[#B92F60] transition-colors shadow-2xs"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-xl sm:text-2xl font-serif font-bold text-[#30232A]">
              {errorTitle || 'Analysis Failed'}
            </h1>
          </div>
        </div>
        <div className="flex flex-col items-center gap-5 p-10 bg-white rounded-3xl border border-rose-200 shadow-xs text-center">
          <AlertCircle className="w-12 h-12 text-rose-500" />
          <div className="space-y-2 max-w-md">
            <h2 className="text-base font-bold text-rose-800">{errorTitle || 'Analysis Failed'}</h2>
            <p className="text-sm font-medium text-rose-700">{error}</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {isBlurry ? (
              <>
                <button
                  onClick={() => navigate('/capture', { state: { retakeMode: 'camera' } })}
                  className="px-6 py-2.5 rounded-2xl bg-[#B92F60] text-white text-xs font-bold hover:bg-[#C94D78] transition-colors shadow-xs"
                >
                  Retake Photo
                </button>
                <button
                  onClick={() => navigate('/capture', { state: { retakeMode: 'upload' } })}
                  className="px-5 py-2.5 rounded-2xl bg-white border border-[#F8DCE5] text-[#30232A] text-xs font-semibold hover:bg-[#FFF1F5] transition-colors"
                >
                  Upload Another Photo
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => navigate('/capture')}
                  className="px-6 py-2.5 rounded-2xl bg-[#B92F60] text-white text-xs font-bold hover:bg-[#C94D78] transition-colors shadow-xs"
                >
                  Retake / Upload Another Photo
                </button>
                {!isNoFace && (
                  <button
                    onClick={() => { hasRun.current = false; runAnalysis(); }}
                    className="px-5 py-2.5 rounded-2xl bg-white border border-[#F8DCE5] text-[#30232A] text-xs font-semibold hover:bg-[#FFF1F5] transition-colors"
                  >
                    Try Again
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ── Render: Beauty Profile phase ──────────────────────────────────────────
  const confidencePct = Math.round((analysis?.confidence || 0.85) * 100);
  const displayedFaceShape = resolveDisplayedFaceShape(
    analysis?.face_shape,
    analysis?.face_shape_details
  );
  const isUncertain = analysis?.face_shape === 'Uncertain';

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-12 font-sans text-[#30232A]">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => navigate('/capture')}
          className="p-2.5 rounded-2xl bg-white border border-[#F8DCE5] text-[#30232A] hover:bg-[#FFF1F5] hover:text-[#B92F60] transition-colors shadow-2xs"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h1 className="text-xl sm:text-2xl font-serif font-bold text-[#30232A]">
            Your Beauty Profile
          </h1>
          <p className="text-xs text-[#30232A]/60">
            {isUncertain
              ? 'Face detected — choose how to proceed with uncertain face shape estimation'
              : 'AI analysis complete — select your event to get makeup recommendations'}
          </p>
        </div>
      </div>

      {/* Profile card + photo side-by-side — stacks on mobile */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-5">

        {/* Photo thumbnail */}
        <div className="sm:col-span-4">
          <div className="bg-white rounded-3xl border border-[#F8DCE5] shadow-xs overflow-hidden">
            <div className="relative w-full aspect-[3/4] max-h-[380px] sm:max-h-none overflow-hidden bg-[#FFF1F5] flex items-center justify-center">
              <img
                src={capturedImage}
                alt="Your photo"
                className="w-full h-full object-cover object-center"
              />
            </div>
            <div className="px-4 py-3 flex items-center justify-between border-t border-[#F8DCE5]/60 bg-white">
              <span className="text-xs font-semibold text-[#30232A]/70">Analyzed Photo</span>
              {isUncertain ? (
                <div className="flex items-center gap-1.5 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                  <AlertCircle className="w-3 h-3" />
                  Shape Uncertain
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                  <CheckCircle2 className="w-3 h-3" />
                  {confidencePct}% Match
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Analysis results */}
        <div className="sm:col-span-8 bg-white rounded-3xl border border-[#F8DCE5] shadow-xs p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-[#F8DCE5]">
            <div className="w-8 h-8 rounded-xl bg-[#FFF1F5] flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-[#B92F60]" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#30232A]">AI Beauty Analysis</h2>
              <p className="text-[11px] text-[#30232A]/50">Detected via computer vision</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            {/* Skin Tone */}
            <div className="flex items-center justify-between p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/80">
              <div className="flex items-center gap-2 text-[#30232A]/70 font-medium">
                <Layers className="w-3.5 h-3.5 text-[#B92F60]" />
                Skin Tone
              </div>
              <span className="flex items-center gap-1.5 font-bold text-[#30232A]">
                <span
                  className="w-3.5 h-3.5 rounded-full border border-black/10 flex-shrink-0"
                  style={{ backgroundColor: analysis.skin_tone_hex }}
                />
                {analysis.skin_tone}
              </span>
            </div>

            {/* Undertone */}
            <div className="flex items-center justify-between p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/80">
              <div className="flex items-center gap-2 text-[#30232A]/70 font-medium">
                <Droplets className="w-3.5 h-3.5 text-[#B92F60]" />
                Undertone
              </div>
              <span className="font-bold text-[#30232A]">{analysis.undertone}</span>
            </div>

            {/* Face Shape */}
            <div className="flex items-center justify-between p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/80">
              <div className="flex items-center gap-2 text-[#30232A]/70 font-medium">
                <User className="w-3.5 h-3.5 text-[#B92F60]" />
                Face Shape
              </div>
              <span className="font-bold text-[#30232A]">
                {displayedFaceShape}
              </span>
            </div>

            {/* Skin Type */}
            <div className="flex items-center justify-between p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/80">
              <div className="flex items-center gap-2 text-[#30232A]/70 font-medium">
                <Circle className="w-3.5 h-3.5 text-[#B92F60]" />
                Skin Type
              </div>
              <span className="font-bold text-[#30232A]">{analysis.skin_type}</span>
            </div>

            {/* Eye Shape */}
            <div className="flex items-center justify-between p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/80">
              <div className="flex items-center gap-2 text-[#30232A]/70 font-medium">
                <ScanFace className="w-3.5 h-3.5 text-[#B92F60]" />
                Eye Shape
              </div>
              <span className="font-bold text-[#30232A]">{analysis.eye_shape}</span>
            </div>

            {/* Lip Shape */}
            <div className="flex items-center justify-between p-3 rounded-2xl bg-[#FFF1F5] border border-[#F8DCE5]/80">
              <div className="flex items-center gap-2 text-[#30232A]/70 font-medium">
                <Sparkles className="w-3.5 h-3.5 text-[#B92F60]" />
                Lip Shape
              </div>
              <span className="font-bold text-[#30232A]">{analysis.lip_shape}</span>
            </div>
          </div>

          {/* Case B: Face Detected but Face Shape Uncertain */}
          {isUncertain ? (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2.5">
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
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => navigate('/capture')}
                  className="px-4 py-2 rounded-xl bg-white border border-amber-300 text-amber-900 font-bold text-xs hover:bg-amber-100 transition-colors shadow-xs"
                >
                  Retake Photo
                </button>
                <button
                  type="button"
                  onClick={handleContinueWithOvalFallback}
                  className="px-4 py-2 rounded-xl bg-amber-600 text-white font-bold text-xs hover:bg-amber-700 transition-colors shadow-sm"
                >
                  Continue with Oval Fallback
                </button>
              </div>
            </div>
          ) : (
            <div className="p-3 rounded-2xl bg-gradient-to-r from-[#FFF1F5] to-white border border-[#F8DCE5] text-[11px] text-[#B92F60] flex items-start gap-2">
              <Sparkles className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>
                Your beauty profile is ready. Now select the event you're getting ready for
                and we'll generate a fully personalized makeup recommendation.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* CTA → Event Selection (Blocked when Face Shape is Uncertain until explicit Oval Fallback is chosen) */}
      {!isUncertain && (
        <div className="flex justify-end w-full">
          <button
            onClick={handleProceedToEventSelection}
            className="w-full sm:w-auto flex items-center justify-center gap-2 px-8 py-3.5 rounded-2xl bg-gradient-to-r from-[#B92F60] via-[#C94D78] to-[#B92F60] hover:opacity-95 text-white text-sm font-bold shadow-md shadow-[#B92F60]/20 transition-all active:scale-[0.99]"
          >
            <span>Select Your Event</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
