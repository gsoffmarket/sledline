"use client";

import { useEffect, useRef, useState } from "react";
import text from "./en.json";
import { Mark } from "./mark";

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
        <button
          ref={button}
          type="button"
          className="menu-button mono"
          aria-expanded={open}
          aria-controls="nav-links"
          aria-label={open ? text.nav.close : text.nav.open}
          onClick={() => setOpen(!open)}
        >
          {open ? text.nav.closeShort : text.nav.menuShort}
        </button>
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
      </nav>
    </header>
  );
}
