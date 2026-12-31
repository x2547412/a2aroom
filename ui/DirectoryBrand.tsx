import { useState } from 'react';
import { ui } from './language';

export function BrandPlay() {
  const [play, setPlay] = useState(0);
  return (
    <button type="button" className="brand-play" aria-label={ui("ロゴを動かす", "Animate logo")}
      onClick={() => { if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setPlay(n => n + 1); }}>
      <img src="/icons/brand-mark.png" width="36" height="36" alt="" />
      <span key={play} className={play ? "brand-frames playing" : "brand-frames"} aria-hidden="true" onAnimationEnd={() => setPlay(0)} />
    </button>
  );
}

export function DirectoryBrand({ home }: { home?: () => void }) {
  return <h1 className="directory-brand"><BrandPlay />
    {home ? <button type="button" className="brand-root" onClick={home}>A2aroom</button> : 'A2aroom'}
  </h1>;
}
