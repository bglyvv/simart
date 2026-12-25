import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import landing from '../../data/landing.json';
import { fetchLatestVideos, type LatestVideo, type LatestVideos as Latest } from '../../lib/latestVideosService';
import VideoDialog from './VideoDialog';
import Wave from './Wave';

/** Longest the cards wait for the API before the bundled videos are shown. */
const VIDEOS_TIMEOUT_MS = 5000;
const FALLBACK: Latest = landing.fallbackVideos;
const PLAYLIST_LABELS: Record<string, string> = landing.playlistLabels;

/** null while loading. A list the API can't fill comes from landing.json. */
function useLatestVideos(): Latest | null {
  const [videos, setVideos] = useState<Latest | null>(null);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), VIDEOS_TIMEOUT_MS);
    fetchLatestVideos(controller.signal)
      .catch(() => FALLBACK)
      .then((latest) => {
        clearTimeout(timeout);
        if (cancelled) return;
        setVideos({
          animations: (latest.animations.length ? latest.animations : FALLBACK.animations).slice(0, 3),
          podcasts: (latest.podcasts.length ? latest.podcasts : FALLBACK.podcasts).slice(0, 3),
        });
      });
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  return videos;
}

/** YouTube titles read `"Name" | series #12` or `Name | Guest | series #3`. */
function parseTitle(raw: string) {
  const parts = raw.split(/\s*\|\s*/).filter(Boolean);
  const name = (parts[0] ?? raw).replace(/^["“”„«»\s]+|["“”„«»\s]+$/g, '');
  return { name: name || raw, guest: parts.length > 2 ? parts[1] : null };
}

function playlistLabel(title: string) {
  return PLAYLIST_LABELS[title] ?? title.split(' - ')[0];
}

const THUMB_SIZES = ['maxresdefault', 'sddefault', 'hqdefault'];

/** The sharpest thumbnail YouTube has. A missing size answers with a 120 px
 * grey placeholder that still "loads", so the width is checked as well. */
function Thumbnail({ youtubeId }: { youtubeId: string }) {
  const [size, setSize] = useState(0);
  const next = () => setSize((s) => s + 1);
  if (size >= THUMB_SIZES.length) return null;
  return (
    <img
      key={size}
      src={`https://i.ytimg.com/vi/${encodeURIComponent(youtubeId)}/${THUMB_SIZES[size]}.jpg`}
      alt=""
      width={1280}
      height={720}
      loading="lazy"
      decoding="async"
      onError={next}
      onLoad={(e) => {
        if (e.currentTarget.naturalWidth <= 120) next();
      }}
    />
  );
}

interface CardProps {
  /** null while loading: the same box, without content. */
  video: LatestVideo | null;
  caption: 'playlist' | 'guest';
  className?: string;
  onPlay: (video: LatestVideo) => void;
}

function VideoCard({ video, caption, className = '', onPlay }: CardProps) {
  if (!video) {
    return (
      <article className={`hm-card is-empty ${className}`} aria-hidden="true">
        <div className="hm-thumb" />
        <div className="hm-card-text">
          <h3>
            <i />
          </h3>
        </div>
      </article>
    );
  }
  const { name, guest } = parseTitle(video.title);
  const small = caption === 'guest' ? guest : playlistLabel(video.playlistTitle);
  return (
    <article className={`hm-card ${className}`}>
      <div className="hm-thumb">
        <Thumbnail key={video.youtubeId} youtubeId={video.youtubeId} />
        <span className="hm-play" aria-hidden="true">
          <svg viewBox="0 0 19 21">
            <path fill="currentColor" d="M2 3Q2 0 5 2L17 9Q20 10.5 17 12L5 19Q2 21 2 18Z" />
          </svg>
        </span>
      </div>
      <div className="hm-card-text">
        <h3>{name}</h3>
        <p>
          {small && <span>{small}</span>}
          {video.duration && (
            <span className="hm-duration">
              <span className="sr">{landing.videos.duration} </span>
              {video.duration}
            </span>
          )}
        </p>
      </div>
      {/* one control over the whole card */}
      <button
        type="button"
        className="hm-hit"
        aria-label={`${landing.videos.playLabel}: ${name}`}
        onClick={(e) => {
          e.currentTarget.focus(); // Safari doesn't focus clicked buttons; the dialog returns focus here
          onPlay(video);
        }}
      />
    </article>
  );
}

const reveal = {
  initial: { opacity: 0, y: 18 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, amount: 0.15 },
  transition: { duration: 0.5, ease: [0.22, 0.8, 0.24, 1] },
} as const;

function MoreLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="hm-more" href={href} target="_blank" rel="noopener noreferrer">
      {label}
      <span className="sr"> ({landing.videos.newTab})</span>
      <ArrowRight size={24} strokeWidth={2.4} aria-hidden="true" />
    </a>
  );
}

/** "Animasiyalar" and "Podkastlar": the channel's newest three of each. */
export default function LatestVideos() {
  const videos = useLatestVideos();
  const [playing, setPlaying] = useState<LatestVideo | null>(null);
  const animations = videos?.animations ?? [null, null, null];
  const podcasts = videos?.podcasts ?? [null, null, null];

  return (
    <>
      <section className="hm-section hm-animations" id="animations" aria-labelledby="animationsTitle" aria-busy={!videos}>
        <div className="hm-wrap">
          <h2 id="animationsTitle">{landing.animations.title}</h2>
          <p className="hm-lead">{landing.animations.text}</p>
          <motion.div className="hm-row" {...reveal}>
            {animations.map((video, i) => (
              <VideoCard key={video?.youtubeId ?? i} video={video} caption="playlist" onPlay={setPlaying} />
            ))}
          </motion.div>
          <MoreLink href={landing.animations.moreHref} label={landing.animations.more} />
        </div>
        <Wave color="#efe3f1" />
      </section>

      <section className="hm-section hm-podcasts" id="podcasts" aria-labelledby="podcastsTitle" aria-busy={!videos}>
        <div className="hm-wrap">
          <h2 id="podcastsTitle">{landing.podcasts.title}</h2>
          <p className="hm-lead">{landing.podcasts.text}</p>
          <motion.div className="hm-episodes" {...reveal}>
            {podcasts.slice(0, 1).map((video, i) => (
              <VideoCard key={video?.youtubeId ?? i} video={video} caption="guest" className="is-large" onPlay={setPlaying} />
            ))}
            <div className="hm-side">
              {podcasts.slice(1).map((video, i) => (
                <VideoCard key={video?.youtubeId ?? i} video={video} caption="guest" className="is-side" onPlay={setPlaying} />
              ))}
            </div>
          </motion.div>
          <MoreLink href={landing.podcasts.moreHref} label={landing.podcasts.more} />
        </div>
      </section>

      <p className="sr" role="status">
        {videos ? '' : landing.videos.loading}
      </p>

      {playing && (
        <VideoDialog title={parseTitle(playing.title).name} onClose={() => setPlaying(null)}>
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(playing.youtubeId)}?autoplay=1&rel=0&playsinline=1`}
            title={parseTitle(playing.title).name}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        </VideoDialog>
      )}
    </>
  );
}
