import { useEffect, useRef, useState } from 'react';
import landing from '../../data/landing.json';
import FilmCaptions from './FilmCaptions';

const stamp = (s: number) => new Date(s * 1000).toISOString().slice(11, 23);
const VTT = `WEBVTT\n\n${landing.hero.video.captions.map((c) => `${stamp(c.from)} --> ${stamp(c.to)}\n${c.text}\n`).join('\n')}`;

/**
 * The whole film with sound. In native fullscreen only the <video> itself is on
 * screen, so there the same lines come from a text track. Our own lines are off
 * whenever that track shows (also when it's switched on from the player's menu).
 */
export default function FilmPlayer({ src, poster }: { src: string; poster: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [nativeLines, setNativeLines] = useState(false);

  useEffect(() => {
    const video = videoRef.current!;
    const url = URL.createObjectURL(new Blob([VTT], { type: 'text/vtt' }));
    const element = document.createElement('track');
    Object.assign(element, { kind: 'subtitles', srclang: 'az', label: landing.hero.video.captionsLabel, src: url });
    video.append(element);
    const track = element.track;
    track.mode = 'hidden';

    const sync = () => setNativeLines(track.mode === 'showing');
    const enter = () => (track.mode = 'showing');
    const leave = () => (track.mode = 'hidden');
    const toggle = () => (document.fullscreenElement === video ? enter() : leave());
    video.textTracks.addEventListener('change', sync);
    document.addEventListener('fullscreenchange', toggle);
    // iPhone's own full-screen player
    video.addEventListener('webkitbeginfullscreen', enter);
    video.addEventListener('webkitendfullscreen', leave);
    return () => {
      video.textTracks.removeEventListener('change', sync);
      document.removeEventListener('fullscreenchange', toggle);
      video.removeEventListener('webkitbeginfullscreen', enter);
      video.removeEventListener('webkitendfullscreen', leave);
      element.remove();
      URL.revokeObjectURL(url);
    };
  }, []);

  return (
    <div className="hm-film">
      <video ref={videoRef} src={src} poster={poster} controls autoPlay playsInline />
      {!nativeLines && <FilmCaptions videoRef={videoRef} />}
    </div>
  );
}
