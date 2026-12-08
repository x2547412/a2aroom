import type { ComponentProps } from 'react';
import { useGlassSurfaces } from './glass-preferences';
import { GlassLayer } from './vendor/liquid-glass/glass-layer';
import './glass-controls.css';

const blueOptics = {
  tintColor: '#86c9ee',
  borderAlpha: 0.27,
  shadow: 0.12,
  dark: { tintColor: '#86c9ee', tint: 0.87 },
};

// The renderer is the one used by upstream GlassButton; the host stays a native
// button so default form submission, form overrides, and disabled behavior stay intact.
export function GlassButton({children, className = '', disabled, ...props}: ComponentProps<'button'>) {
  const enabled = useGlassSurfaces();
  const brand = /(?:^|\s)(primary-button|compose-room)(?:\s|$)/.test(className);
  return <button {...props} disabled={disabled} className={'app-glass-button ' + className} data-glass-host="">
    <GlassLayer tint={brand ? 0.86 : 0.73} blur={4} pull={false} disabled={!enabled || disabled}
      optics={brand ? blueOptics : undefined}/>
    {children}
  </button>;
}
