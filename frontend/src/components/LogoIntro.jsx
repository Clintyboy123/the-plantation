import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { easyEase } from '../utils/motion';
import { asset } from '../utils/asset';

// Page-load intro: the After Effects logo write-on (light version, rendered from
// "Plantation Logo Animation/The_Plantation_Logo_Write-On.aep") plays on a white screen. When the lockup is
// complete it holds for a breath, then fades away into the home page and the music starts.
//
//   0.0 - 5.3 s   the video plays: the script writes itself, the oval and P follow
//   5.3 - 5.9 s   it holds on the finished lockup
//   5.9 - 6.8 s   the intro fades to the page (Easy Ease); onReveal fires as it starts
//
// 'plantation:enter' fires as the fade starts, and the music player starts playing then. Browsers only allow
// sound after the visitor has clicked, tapped or pressed a key, so if they have not, the music starts on their
// first interaction instead. A click, Escape or "Skip" during the write-on goes straight in (and, being a
// click, lets the music start at once). Slow or failed video: straight to the page. Reduced motion: the still
// logo shows briefly instead.
const STOP_AT = 5.3; // seconds into the video: the lockup is complete and holding
const HOLD = 0.6; // seconds on the finished lockup before the fade
const FADE = 0.9;
const READY_WITHIN = 2500; // ms: if the video is not ready to play by then (slow connection), skip the intro
const SAFETY = 9000; // ms: whatever happens, never hold the visitor longer than this

export default function LogoIntro({ onReveal, onDone }) {
  const reduce = useReducedMotion();
  const video = useRef(null);
  const [leaving, setLeaving] = useState(false);
  const [gone, setGone] = useState(false);
  const left = useRef(false);

  // Called inside a click when the visitor skips, so the music may start right there.
  const leave = () => {
    if (left.current) return;
    left.current = true;
    window.dispatchEvent(new Event('plantation:enter'));
    setLeaving(true);
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  // Lock scrolling while the intro is up.
  useEffect(() => {
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = '';
    };
  }, []);

  // Play the write-on, hold on the lockup, then go.
  useEffect(() => {
    const go = () => leaveRef.current();
    if (reduce) {
      const t = setTimeout(go, 1400);
      return () => clearTimeout(t);
    }
    const v = video.current;
    if (!v) return undefined;
    let started = false;
    let hold;
    const notReady = setTimeout(() => !started && go(), READY_WITHIN);
    const safety = setTimeout(go, SAFETY);
    const start = () => {
      if (started) return;
      started = true;
      clearTimeout(notReady);
      const p = v.play();
      if (p && p.catch) p.catch(go);
    };
    const onTime = () => {
      if (v.currentTime >= STOP_AT && !hold) {
        v.pause();
        hold = setTimeout(go, HOLD * 1000);
      }
    };
    // Start as soon as the first frames are in ('canplay'), not once the whole file could play through:
    // the 431 KB video downloads ~3x faster than it plays even on slow 4G, so it never catches up.
    if (v.readyState >= 3) start();
    v.addEventListener('canplay', start);
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('ended', go);
    v.addEventListener('error', go);
    return () => {
      clearTimeout(notReady);
      clearTimeout(safety);
      clearTimeout(hold);
      v.removeEventListener('canplay', start);
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('ended', go);
      v.removeEventListener('error', go);
    };
  }, [reduce]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && leaveRef.current();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!leaving) return undefined;
    onReveal?.();
    const t = setTimeout(() => {
      document.documentElement.style.overflow = '';
      setGone(true);
      onDone?.();
    }, FADE * 1000);
    return () => clearTimeout(t);
  }, [leaving]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <AnimatePresence>
      {!gone && (
        <motion.div
          key="logo-intro"
          data-lenis-prevent
          data-logo-intro
          role="presentation"
          className="fixed inset-0 z-[80] overflow-hidden bg-white"
          initial={{ opacity: 1 }}
          animate={{ opacity: leaving ? 0 : 1 }}
          transition={{ duration: FADE, ease: easyEase }}
          onClick={leave}
        >
          {/* The white fills the whole screen, but the logo is centred in the part a phone always shows (100svh,
              with the browser's address and tool bars visible), so it reads in the middle, not low. */}
          {/* portrait screens: the mark sits at the optical middle, 43% down (pb 14svh), which reads as centred */}
          <div className="absolute inset-x-0 top-0 flex h-svh items-center justify-center portrait:pb-[14svh]">
            {reduce ? (
              <img src={asset('intro/logo-final.webp')} alt="The Plantation" className="w-[100vw] max-w-none shrink-0 object-contain md:w-[min(54vw,760px)]" />
            ) : (
              // multiply: the video's white becomes exactly the page's white, so no frame edge can ever show.
              // Kept deliberately small: the script spans ~540px on desktop (the video frame is 1.4x the script's width).
              <video
                ref={video}
                className="w-[100vw] max-w-none shrink-0 object-contain mix-blend-multiply md:w-[min(54vw,760px)]"
                src={asset('intro/logo-write-on.mp4?v=2')} // 960x540, 5.8 s: light enough to start on slow phones
                muted
                playsInline
                preload="auto"
                aria-label="The Plantation logo"
              />
            )}
            {!leaving && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  leave();
                }}
                className="absolute bottom-8 right-[var(--margin)] min-h-11 rounded-full px-5 type-nav text-stone outline-none transition-colors hover:text-forest"
              >
                Skip
              </button>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
