/**
 * Mark is the Sledline logo mark: Friday's level, a gap where nothing trades, and Sunday's lower
 * level with the accent dot at the reopen. It is decorative; the wordmark beside it names the link.
 * If you change the geometry, regenerate public/brand/*.svg and src/app/icon.svg to match.
 */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" width="20" height="20" aria-hidden="true" focusable="false">
      <rect x="3" y="8" width="13" height="4" fill="currentColor" />
      <g className="mark-sunday">
        <rect x="18" y="20" width="11" height="4" fill="currentColor" />
        <circle cx="18" cy="22" r="4" fill="var(--liquidated)" />
      </g>
    </svg>
  );
}
