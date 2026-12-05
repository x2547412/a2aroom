import { useEffect, useRef, useState, type CSSProperties } from 'react';

const gapPixels = 32;
const pixelsPerSecond = 24;

export function ExploreRoomTitle({ name }: { name: string }) {
  const viewport = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [loopWidth, setLoopWidth] = useState(0);

  useEffect(() => {
    const frame = viewport.current;
    const label = text.current;
    if (!frame || !label) return;
    const measure = () => {
      const width = label.getBoundingClientRect().width;
      setLoopWidth(width > frame.getBoundingClientRect().width ? width + gapPixels : 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(label);
    return () => observer.disconnect();
  }, []);

  const motion = loopWidth > 0 ? {
    '--title-gap': `${gapPixels}px`,
    animationDuration: `${loopWidth / pixelsPerSecond}s`,
  } as CSSProperties : undefined;

  return <span className="explore-title" ref={viewport} title={name}>
    <span className="explore-title-track" style={motion} data-overflow={loopWidth > 0 || undefined}>
      <span ref={text}>{name}</span>
      {loopWidth > 0 && <span aria-hidden="true">{name}</span>}
    </span>
  </span>;
}
