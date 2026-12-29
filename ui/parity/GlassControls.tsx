import type { ComponentProps } from 'react';
import { useGlassSurfaces } from './glass-preferences';
import { GlassLayer } from './vendor/liquid-glass/glass-layer';


const buttonOptics = {
  tintColor: '#86c9ee',
  borderAlpha: 0.27,
  shadow: 0.12,
  dark: { tintColor: '#86c9ee', tint: 0.87 },
};

// The renderer is the one used by upstream GlassButton; the host stays a native
// button so default form submission, form overrides, and disabled behavior stay intact.
export function GlassButton({children, className = '', disabled, flat = false, ...props}: ComponentProps<'button'> & {flat?: boolean}) {
  const enabled = useGlassSurfaces();
  const brand = /(?:^|\s)(primary-button|compose-room|send-button)(?:\s|$)/.test(className);
  return <button {...props} disabled={disabled} className={'app-glass-button ' + className} data-glass-host="">
    {!flat && <GlassLayer tint={brand ? 0.86 : 0.73} blur={4} pull={false} disabled={!enabled || disabled}
      optics={brand ? buttonOptics : undefined}/>}
    {children}
  </button>;
}

// Keep a real native input for FormData, label activation, focus, and form reset.
// The optical cap and the visible mark are separate from the accessible input.
export function GlassCheckbox({className, disabled, ...props}: Omit<ComponentProps<'input'>, 'type'>) {
  const enabled = useGlassSurfaces();
  return <span className="app-glass-checkbox" data-disabled={disabled || undefined}>
    <input {...props} type="checkbox" disabled={disabled} className={className}/>
    <span className="app-glass-check-cap" data-glass-host="" aria-hidden="true">
      <GlassLayer tint={0.72} blur={3} pull={false} trigger=".app-glass-checkbox" disabled={!enabled || disabled}/>
      <svg viewBox="0 0 16 16" fill="none"><path d="m3.4 8.1 3 3 6-6"/></svg>
    </span>
  </span>;
}
