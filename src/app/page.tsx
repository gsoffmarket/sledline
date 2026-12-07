import { CrashTest } from "./crash-test";
import text from "./en.json";

export default function Home() {
  return (
    <>
      <CrashTest>
        <span className="mono eyebrow"><span className="dot" aria-hidden="true" />{text.hero.eyebrow}</span>
        <h1 id="hero-title" className="display">{text.hero.title}</h1>
        <p>{text.hero.body}</p>
      </CrashTest>
      <section className="section" id="method" aria-labelledby="method-title">
        <div className="wrap">
          <h2 id="method-title" className="heading">{text.method.title}</h2>
          <div className="method">
            {text.method.steps.map(([title, body], index) => (
              <div key={title}>
                <span className="mono subtle">{String(index + 1).padStart(2, "0")} {title}</span>
                <p>{body}</p>
              </div>
            ))}
          </div>
          <p className="subtle method-note">{text.method.scenarios}</p>
        </div>
      </section>
    </>
  );
}
