import { type ComponentType, useState } from 'react';
import { ui } from './language';

const markSize = 36;

export function BrandPlay() {
  const [play, setPlay] = useState(0);
  return (
    <button type="button" className="brand-play" aria-label={ui("ロゴを動かす", "Animate logo")}
      onClick={() => { if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setPlay(n => n + 1); }}>
      <img src="/icons/brand-mark.png" width={markSize} height={markSize} alt="" />
      <span key={play} className={play ? "brand-frames playing" : "brand-frames"} aria-hidden="true" onAnimationEnd={() => setPlay(0)} />
    </button>
  );
}

export function DirectoryBrand({ home, name = 'A2aroom', mark: Mark, homeLabel }: {
  home?: () => void;
  name?: string;
  mark?: ComponentType<{ size: number }>;
  homeLabel?: string;
}) {
  // The official mark has its own animation control. A host's static mark
  // shares the home button with its name, keeping a single keyboard stop.
  return <h1 className="directory-brand">
    {!Mark && <BrandPlay />}
    {home ? <button type="button" className={Mark ? 'brand-root independent-brand' : 'brand-root'}
      aria-label={homeLabel} onClick={home}>
      {Mark && <Mark size={markSize} />}
      <bdi>{name}</bdi>
    </button> : name}
  </h1>;
}
