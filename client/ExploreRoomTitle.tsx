import { useEffect, useRef, useState, type CSSProperties } from 'react';

export function ExploreRoomTitle({ name }: { name: string }) {
  const viewport = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);

  useEffect(() => {
    const frame = viewport.current;
    const label = text.current;
    if (!frame || !label) return;
    const measure = () => {
      setOverflow(Math.max(0, label.getBoundingClientRect().width - frame.getBoundingClientRect().width));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(label);
    return () => observer.disconnect();
  }, []);

  const motion = overflow > 0 ? {
    '--title-offset': `-${overflow}px`,
    animationDuration: `${Math.max(5, overflow / 24 + 2)}s`,
  } as CSSProperties : undefined;

  return <span className="explore-title" ref={viewport} title={name}>
    <span className="explore-title-text" data-overflow={overflow > 0 || undefined} ref={text} style={motion}>{name}</span>
  </span>;
}
