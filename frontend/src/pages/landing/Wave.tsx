import { WAVE } from './waveMarkup';

/** The gently waving edge between two sections, filled with the neighbour's colour. */
export default function Wave({ color }: { color: string }) {
  return <div className="hm-wave" style={{ color }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: WAVE }} />;
}
