import { Button, Checkbox } from '@radix-ui/themes';
import type { ComponentProps } from 'react';
import { useGlassSurfaces } from './glass-preferences';
import { GlassLayer } from './vendor/liquid-glass/glass-layer';


const buttonOptics = {
  tintColor: '#4656c2',
  borderAlpha: 0.27,
  shadow: 0.12,
  dark: { tintColor: '#4656c2', tint: 0.87 },
};

// The renderer is the one used by upstream GlassButton; the host stays a native
// button so default form submission, form overrides, and disabled behavior stay intact.
export function GlassButton({children, className = '', disabled, flat = false, ...props}: ComponentProps<'button'> & {flat?: boolean}) {
  const enabled = useGlassSurfaces();
  const brand = className.split(' ').includes('primary-button');
  const wide = /(?:^|\s)(primary-button|outline-button|secondary-button)(?:\s|$)/.test(className);
  if (!wide) return <button {...props} disabled={disabled} className={className}>{children}</button>;
  return <Button asChild size="2" variant={brand ? 'solid' : 'surface'} color={brand ? 'indigo' : 'gray'}>
    <button {...props} disabled={disabled} className={'app-glass-button ' + className} data-glass-host="">
    {!flat && !className.includes('agent-delete-submit') && <GlassLayer tint={brand ? 0.86 : 0.73} blur={4} pull={false} disabled={!enabled || disabled}
      optics={brand ? buttonOptics : undefined}/>}
    {children}
    </button>
  </Button>;
}

// Required and controlled inputs retain native form validation, FormData,
// focus and event semantics. No glass surface is applied to checkboxes.
export function GlassCheckbox({className, ...props}: Omit<ComponentProps<'input'>, 'type'>) {
  if (!props.required && !props.onChange && props.checked == null && props.name && !props.role)
    return <Checkbox size="2" name={props.name} defaultChecked={props.defaultChecked} disabled={props.disabled}/>;
  return <input type="checkbox" className={['app-check',className].filter(Boolean).join(' ')} {...props}/>;
}
