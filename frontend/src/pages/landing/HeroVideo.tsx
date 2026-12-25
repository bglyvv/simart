import { useEffect, useRef, useState } from 'react';
import { ChevronsDown, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import landing from '../../data/landing.json';
import FilmCaptions from './FilmCaptions';
import FilmPlayer from './FilmPlayer';
import VideoDialog from './VideoDialog';
import Wave from './Wave';

/*
 * To put in the real film: drop the file (and its poster) into
 * src/assets/landing/video/, delete the old one, and set `hero.video.file` /
 * `filePhone` (a smaller copy with the same timing, for small screens) /
 * `poster` in src/data/landing.json. Nothing else refers to it. Every file in
 * that folder ships with the site, so keep only what is used there.
 *
 * `logoAt` is the second the film's closing logo starts. The logo sits in the
 * middle of the frame, under the headline, so wherever the words lie over the
 * film the background never shows it: the picture fades out and starts over
 * (with the sound on, it stays dark until the music has ended). "Videoya bax"
 * always plays the whole film.
 *
 * `captions` are the subtitles (seconds), drawn by FilmCaptions.
 */
const VIDEO_FILES = import.meta.glob<string>('../../assets/landing/video/*', { eager: true, query: '?url', import: 'default' });
const asset = (name: string) => VIDEO_FILES[`../../assets/landing/video/${name}`];

const copy = landing.hero;
const poster = asset(copy.video.poster);
const SMALL_SCREEN = '(max-width:719px),(pointer:coarse) and (max-height:500px)';
const FADE = 0.4; // seconds, as in home.css
// The layout with the words above the film, not over it (same query as in home.css).
const UPRIGHT = '(max-width:719px),(max-aspect-ratio:1/1)';

export default function HeroVideo() {
  const sectionRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [reduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // Picked once, so turning the phone never restarts the film or fetches the other file.
  const [film] = useState(() => asset(window.matchMedia(SMALL_SCREEN).matches ? copy.video.filePhone : copy.video.file));
  // What the visitor wants; the film also waits while it is off screen or the dialog is open.
  const [wanted, setWanted] = useState(!reduced);
  const [visible, setVisible] = useState(true);
  const [watching, setWatching] = useState(false);
  const [muted, setMuted] = useState(true);
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.15 });
    observer.observe(sectionRef.current!);
    return () => observer.disconnect();
  }, []);

  const playing = wanted && visible && !watching;
  useEffect(() => {
    const video = videoRef.current!;
    if (!playing) {
      video.pause();
      return;
    }
    video.play().catch((error: DOMException) => {
      // Autoplay refused (e.g. low-power mode): stay on the poster, offer "play".
      if (error.name === 'NotAllowedError') setWanted(false);
    });
  }, [playing]);

  // Keeps the closing logo from showing under the headline (see the top of the file).
  useEffect(() => {
    const video = videoRef.current!;
    const upright = window.matchMedia(UPRIGHT);
    const fadeAt = copy.video.logoAt - FADE;
    let frame = 0;
    const check = () => {
      const skipLogo = !upright.matches;
      if (skipLogo && !video.seeking) {
        // Paused in the ending: back to the last picture before the fade, so something shows.
        if (video.paused && video.currentTime >= fadeAt) video.currentTime = fadeAt - 0.05;
        else if (video.muted && video.currentTime >= copy.video.logoAt) video.currentTime = 0;
      }
      // Until a jump is done the old picture is still up: stay dark.
      setDark(skipLogo && (video.seeking || video.currentTime >= fadeAt));
    };
    const watch = () => {
      check();
      cancelAnimationFrame(frame);
      if (!video.paused) frame = requestAnimationFrame(watch);
    };
    const events = ['play', 'pause', 'seeked', 'timeupdate']; // timeupdate goes on when the browser holds back frames
    events.forEach((name) => video.addEventListener(name, watch));
    upright.addEventListener('change', watch);
    return () => {
      cancelAnimationFrame(frame);
      events.forEach((name) => video.removeEventListener(name, watch));
      upright.removeEventListener('change', watch);
    };
  }, []);

  function toggleSound() {
    const next = !muted;
    videoRef.current!.muted = next;
    setMuted(next);
    if (!next) setWanted(true);
  }

  function scrollDown() {
    document.getElementById('animations')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  }

  return (
    <section
      ref={sectionRef}
      className="hm-hero"
      aria-labelledby="heroTitle"
      style={{ '--focus': copy.video.focus, '--focus-phone': copy.video.focusPhone } as React.CSSProperties}
    >
      <div className={`hm-hero-media${dark ? ' is-dark' : ''}`}>
        <video ref={videoRef} src={film} poster={poster} muted={muted} loop playsInline preload={reduced ? 'none' : 'metadata'} aria-hidden="true" tabIndex={-1} />
        {!watching && <FilmCaptions videoRef={videoRef} />}
      </div>
      <div className="hm-hero-text">
        <h1 id="heroTitle">{copy.title}</h1>
        <p>{copy.text}</p>
        <div className="hm-hero-actions">
          <button
            type="button"
            className="hm-gold"
            onClick={(e) => {
              e.currentTarget.focus(); // Safari doesn't focus clicked buttons; the dialog returns focus here
              setWatching(true);
            }}
          >
            <svg width="19" height="21" viewBox="0 0 19 21" aria-hidden="true">
              <path fill="currentColor" d="M2 3Q2 0 5 2L17 9Q20 10.5 17 12L5 19Q2 21 2 18Z" />
            </svg>
            {copy.watch}
          </button>
          <a className="hm-outline" href={copy.joinHref} data-route>
            {copy.join}
          </a>
        </div>
      </div>
      <div className="hm-hero-foot">
        <button type="button" className="hm-scroll" onClick={scrollDown}>
          {copy.scroll}
          <ChevronsDown size={24} aria-hidden="true" />
        </button>
        <div className="hm-tools">
          <button type="button" className="hm-tool" onClick={toggleSound}>
            {muted ? <VolumeX size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
            {muted ? copy.unmute : copy.mute}
          </button>
          <button type="button" className="hm-tool is-round" aria-label={wanted ? copy.pause : copy.play} onClick={() => setWanted(!wanted)}>
            {wanted ? <Pause size={20} fill="currentColor" aria-hidden="true" /> : <Play size={20} fill="currentColor" aria-hidden="true" />}
          </button>
        </div>
      </div>
      <Wave color="#fdf8ee" />
      {watching && (
        <VideoDialog title={copy.title} onClose={() => setWatching(false)}>
          <FilmPlayer src={film} poster={poster} />
        </VideoDialog>
      )}
    </section>
  );
}
