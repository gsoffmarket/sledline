import text from "./en.json";
import { REPOSITORY } from "./header";
import { Mark } from "./mark";

const GROUPS = [
  { title: text.footer.product, links: [{ href: "#test", label: text.nav.test }, { href: "#method", label: text.nav.method }] },
  {
    title: text.footer.project,
    links: [
      { href: REPOSITORY, label: text.footer.github, external: true },
      { href: "https://phoenix.trade", label: text.footer.phoenix, external: true },
      { href: "https://hackathons.solana.com/hackathons/perps-and-prediction-markets", label: text.footer.hackathon, external: true },
    ],
  },
];

/** Footer carries the brand, grouped links and the scope note on every page. */
export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap">
        <div className="footer-top">
          <div className="footer-brand">
            <span className="mono wordmark"><Mark />{text.brand}</span>
            <p>{text.footer.about}</p>
          </div>
          {GROUPS.map((group) => (
            <nav key={group.title} aria-label={group.title}>
              <h2 className="mono">{group.title}</h2>
              <ul>
                {group.links.map((link) => (
                  <li key={link.href}>
                    {"external" in link ? (
                      <a href={link.href} target="_blank" rel="noreferrer">
                        {link.label} <span aria-hidden="true">↗</span>
                        <span className="visually-hidden"> ({text.footer.external})</span>
                      </a>
                    ) : (
                      <a href={link.href}>{link.label}</a>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div className="footer-bottom">
          <span>{text.footer.scope}</span>
          <a href="#top">{text.footer.top}</a>
        </div>
      </div>
    </footer>
  );
}
