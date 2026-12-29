import { useEffect, useRef, useState } from 'react';

export function ExploreRoomTitle({ name }: { name: string }) {
  return <span className="room-title-static">{name}</span>;
}

// One native scroll position for swipes, mouse drags and automatic motion.
// A breadcrumb never starts a timer. Screen readers always get the original text.
export function ScrollLabel({name, auto = false}: {name:string; auto?:boolean}) {
  const viewport = useRef<HTMLSpanElement>(null);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = viewport.current!;
    const label = el.firstElementChild!;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let max = 0, direction = 1, position = 0, last = 0, frame = 0, timer = 0;
    let pointer: number | undefined, start = 0, initial = 0, moved = false, visible = false;
    el.scrollLeft = 0;
    function tick(now:number) {
      position += direction * Math.max(1,Math.min(now-last, 60)) * .025;
      last = now;
      el.scrollLeft = position;
      if (position <= 0 || position >= max) {
        direction *= -1;
        schedule(1500);
      } else frame = requestAnimationFrame(tick);
    }
    function schedule(delay=3000) {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if (!auto || !max || reduced.matches || pointer !== undefined || !visible) return;
      timer = window.setTimeout(() => {
        position = el.scrollLeft;
        if (position >= max-1) direction = -1;
        if (position <= 1) direction = 1;
        last = performance.now();
        frame = requestAnimationFrame(tick);
      },delay);
    }
    function measure() {
      max = Math.max(0,el.scrollWidth-el.clientWidth);
      setLong(max>0);
      schedule(1600);
    }
    function down(e:PointerEvent) {
      moved = false;
      if (!max || e.button !== 0 || !e.isPrimary) return;
      pointer = e.pointerId;
      start = e.clientX;
      initial = el.scrollLeft;
      schedule();
    }
    function move(e:PointerEvent) {
      if (e.pointerId!==pointer || Math.abs(e.clientX-start)<4 && !moved) return;
      moved = true;
      if (e.pointerType==='mouse') {
        el.setPointerCapture(e.pointerId);
        el.scrollLeft = initial + start - e.clientX;
      }
    }
    function up(e:PointerEvent) {
      if (pointer!==e.pointerId) return;
      pointer = undefined;
      schedule();
    }
    function click(e:MouseEvent) {
      if (moved && e.detail) { e.preventDefault(); e.stopPropagation(); }
      moved = false;
    }
    const pause = () => schedule();
    const resize = new ResizeObserver(measure);
    resize.observe(el); resize.observe(label);
    const visibility = new IntersectionObserver(([entry])=>{visible=entry.isIntersecting; schedule(1600)});
    visibility.observe(el);
    const controller=new AbortController();
    const options={signal:controller.signal};
    el.addEventListener('pointerdown',down,options);
    window.addEventListener('pointermove',move,options);
    window.addEventListener('pointerup',up,options);
    window.addEventListener('pointercancel',up,options);
    el.addEventListener('wheel',pause,options);
    el.addEventListener('click',click,{...options,capture:true});
    reduced.addEventListener('change',pause,options);
    return () => {
      controller.abort(); resize.disconnect(); visibility.disconnect();
      clearTimeout(timer); cancelAnimationFrame(frame);
    };
  },[name,auto]);
  return <span className="scroll-label" data-long={long||undefined} data-auto={auto||undefined}>
    <span className="label-window" ref={viewport}><span>{name}</span></span>
  </span>;
}

export function OverflowText({ name }: { name: string }) {
  return <ScrollLabel name={name} auto/>;
}
