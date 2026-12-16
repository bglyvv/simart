import robotImage from '../../assets/reading-robot.webp';

/** THE ONE PLACE the guide's robot comes from. To use a different robot
 *  (a new image, an animated WebP/GIF, a <video>, a Lottie player…), change
 *  only this file. The guide gives the robot a box (`className` sets its
 *  height and width); fill it and keep the robot's feet at the bottom. */
export default function RobotArt({ className = '' }: { className?: string }) {
  return (
    <img
      src={robotImage}
      alt=""
      aria-hidden
      draggable={false}
      decoding="async"
      className={`pointer-events-none select-none object-contain object-bottom ${className}`}
    />
  );
}
