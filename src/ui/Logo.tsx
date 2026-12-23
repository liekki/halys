// The header's logo: the app icon's eclipse beside the name, with what it is below. The same drawing as public/icons/icon.svg, cropped
// to the glow and without its background; the ring is thicker, to stay crisp at this size.
export const Logo = () => (
  <span className="logo">
    <svg viewBox="51 51 410 410" aria-hidden>
      <defs>
        <radialGradient id="logo-corona" gradientUnits="userSpaceOnUse" cx="256" cy="256" r="205">
          <stop offset=".6" stopColor="#ffd58a" />
          <stop offset=".7" stopColor="#ff9d3c" stopOpacity=".55" />
          <stop offset="1" stopColor="#ff7a1a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="logo-flare" gradientUnits="userSpaceOnUse" cx="346" cy="166" r="66">
          <stop offset="0" stopColor="#fff" />
          <stop offset=".25" stopColor="#fff3d6" />
          <stop offset="1" stopColor="#ffc061" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="256" cy="256" r="205" fill="url(#logo-corona)" />
      <circle cx="256" cy="256" r="127" fill="#07090f" stroke="#fff3d6" strokeWidth="14" />
      <circle cx="346" cy="166" r="66" fill="url(#logo-flare)" />
    </svg>
    <span className="logo-text">
      HALYS
      <small>Eclipse Planner</small>
    </span>
  </span>
);
