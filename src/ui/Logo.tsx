// The header's logo, set like a ship's name on its blueprint: an eclipse where the cost disc would be, its ring in the disc's copper
// with the disc's pale edge, then the name, with what it is below. The same drawing as public/icons/icon.svg, without its background.
export const Logo = () => (
  <span className="logo">
    <svg viewBox="0 0 100 100" aria-hidden>
      <defs>
        <linearGradient id="logo-copper" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff3d6" />
          <stop offset=".45" stopColor="#e08a52" />
          <stop offset="1" stopColor="#8a4024" />
        </linearGradient>
        <radialGradient id="logo-flare">
          <stop offset="0" stopColor="#fff" />
          <stop offset=".3" stopColor="#fff3d6" />
          <stop offset="1" stopColor="#ffc061" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="50" cy="50" r="36" fill="#07090f" stroke="url(#logo-copper)" strokeWidth="10" />
      <circle cx="50" cy="50" r="42.5" fill="none" stroke="#e9d2c4" strokeWidth="4" />
      <circle cx="76" cy="24" r="23" fill="url(#logo-flare)" />
    </svg>
    <span className="logo-text">
      HALYS
      <small>ECLIPSE PLANNER</small>
    </span>
  </span>
);
