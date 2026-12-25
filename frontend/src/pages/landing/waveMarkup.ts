/*
 * The waving edge between two sections (styles: .hm-wave in home.css), shared
 * by Wave.tsx and the book stage's string markup.
 *
 * The path holds the same 1440-wide wave twice, and starts and ends on a crest
 * with a level tangent. So shifting it by half its width, the whole animation,
 * lands on the same picture and the loop has no seam. The wave stays inside
 * the box: its height is all the room the edge ever takes.
 */
export const WAVE =
  '<svg viewBox="0 0 2880 64" preserveAspectRatio="none"><path fill="currentColor" d="M0 13 C255 13 435 47 690 47 S1185 13 1440 13 S1875 47 2130 47 S2625 13 2880 13 V64 H0Z"/></svg>';
