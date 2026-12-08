import { SKILLS, gamesForSkill } from '../lib/gameStats';

/** The explanation behind the skill radar's "i" button: how a skill's score
 *  is worked out and which games feed each skill (built from `SKILLS`, so it
 *  can't drift from the real mapping). */
export default function SkillRadarInfo() {
  return (
    <span className="flex flex-col gap-2">
      <span className="font-bold">Bal necə hesablanır?</span>
      <span>
        Hər bacarığın balı (0–100) seçilmiş dövrdə oynanan oyunların orta nəticəsidir. Hər nəticə səviyyəyə görə çəkilir:
        Asan ×0.7, Orta ×0.85, Çətin ×1. Yəni Çətin səviyyədə 100% = 100 bal, Asan səviyyədə 100% = 70 bal.
      </span>
      <span className="flex flex-col gap-0.5">
        {SKILLS.map((s) => (
          <span key={s.key}>
            <b>{s.label}:</b> {gamesForSkill(s.key)}
          </span>
        ))}
      </span>
      <span className="text-white/75">Qırıq xətt əvvəlki dövrü göstərir. Oynanmayan bacarıq “—” ilə göstərilir.</span>
    </span>
  );
}
