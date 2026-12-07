"use client";

import { useEffect, useRef, useState } from "react";
import text from "./en.json";
import { Mark } from "./mark";

/** REPOSITORY is where the source lives; the header button and the footer both link to it. */
export const REPOSITORY = "https://github.com/gsoffmarket/sledline";

const LINKS = [
  { href: "#test", label: text.nav.test },
  { href: "#method", label: text.nav.method },
];

/** Header is the sticky top bar; below tablet width its links collapse behind a menu button. */
export function Header() {
  const [open, setOpen] = useState(false);
  const [hash, setHash] = useState("");
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const sync = () => {
      setHash(window.location.hash);
      setOpen(false);
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className="header">
      <nav className="wrap" aria-label="Main">
        <a href="#top" className="wordmark mono"><Mark />{text.brand}</a>
        <div className="header-actions">
          <ul id="nav-links" className="nav-links" data-open={open}>
            {LINKS.map((link) => (
              <li key={link.href}>
                <a href={link.href} aria-current={hash === link.href ? "page" : undefined} onClick={() => setOpen(false)}>
                  {link.label}
                </a>
              </li>
            ))}
            <li>
              <a href="https://phoenix.trade" target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
                {text.nav.phoenix} <span aria-hidden="true">↗</span>
                <span className="visually-hidden"> ({text.footer.external})</span>
              </a>
            </li>
          </ul>
          <a className="github-button mono" href={REPOSITORY} target="_blank" rel="noreferrer" aria-label={`${text.nav.githubLabel} (${text.footer.external})`}>
            <GitHubMark />
            {text.nav.github}
          </a>
          <button
            ref={button}
            type="button"
            className="menu-button"
            aria-expanded={open}
            aria-controls="nav-links"
            aria-label={open ? text.nav.close : text.nav.open}
            onClick={() => setOpen(!open)}
          >
            <span className="hamburger" data-open={open} aria-hidden="true"><span /><span /><span /></span>
          </button>
        </div>
      </nav>
    </header>
  );
}

// The GitHub mark from Primer Octicons (MIT), drawn in currentColor.
function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  );
}
