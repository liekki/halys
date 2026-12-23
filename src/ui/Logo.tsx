// The header's logo, set like a ship's name on its blueprint: the copper cost disc, with an eclipse where the cost would be, then the
// name, with what it is below. The same drawing as public/icons/icon.svg, cropped to the disc and without its background.
export const Logo = () => (
  <span className="logo">
    <svg viewBox="0 0 100 100" aria-hidden>
      <defs>
        <radialGradient id="logo-copper" cx=".4" cy=".35" r=".7">
          <stop offset="0" stopColor="#b5603c" />
          <stop offset="1" stopColor="#6e2f17" />
        </radialGradient>
        <radialGradient id="logo-flare">
          <stop offset="0" stopColor="#fff" />
          <stop offset=".3" stopColor="#fff3d6" />
          <stop offset="1" stopColor="#ffc061" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="50" cy="50" r="49" fill="#2a1208" />
      <circle cx="50" cy="50" r="42" fill="url(#logo-copper)" stroke="#e9d2c4" strokeWidth="6" />
      <circle cx="50" cy="50" r="22" fill="#07090f" stroke="#fff3d6" strokeWidth="4.5" />
      <circle cx="65.5" cy="34.5" r="15" fill="url(#logo-flare)" />
    </svg>
    <span className="logo-text">
      HALYS
      <small>ECLIPSE PLANNER</small>
    </span>
  </span>
);
