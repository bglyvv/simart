import { useEffect, useState, type RefObject } from 'react';
import landing from '../../data/landing.json';

const LINES = landing.hero.video.captions;

/**
 * The film's subtitles, drawn by us over (or under) the picture. They follow the
 * video's own clock, so seeking, pausing and looping need nothing extra. All
 * lines are always mounted and only the current one shows, so they can cross-fade.
 */
export default function FilmCaptions({ videoRef }: { videoRef: RefObject<HTMLVideoElement | null> }) {
  const [current, setCurrent] = useState(-1);

  useEffect(() => {
    const video = videoRef.current!;
    let frame = 0;
    const update = () => {
      const t = video.currentTime;
      setCurrent(LINES.findIndex((line) => t >= line.from && t < line.to));
      cancelAnimationFrame(frame);
      if (!video.paused) frame = requestAnimationFrame(update);
    };
    const events = ['play', 'pause', 'seeking', 'seeked', 'timeupdate'];
    events.forEach((name) => video.addEventListener(name, update));
    update();
    return () => {
      cancelAnimationFrame(frame);
      events.forEach((name) => video.removeEventListener(name, update));
    };
  }, [videoRef]);

  return (
    <div className="hm-captions" aria-hidden="true">
      {LINES.map((line, i) => (
        <p key={line.from} className={i === current ? 'is-on' : undefined}>
          <span>{line.text}</span>
        </p>
      ))}
    </div>
  );
}
