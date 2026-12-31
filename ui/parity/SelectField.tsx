import { createContext, useContext, type ReactNode, useCallback, useState, useSyncExternalStore } from 'react';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { desktopSelect } from './desktop-select';

// Some servers forbid the dynamic styles used by Radix's popover. Keep
// the same trigger and keyboard focus, with the OS picker on those servers.
export const NativePickers = createContext(false);

function subscribe(listener: () => void) {
  desktopSelect.addEventListener('change', listener);
  return () => desktopSelect.removeEventListener('change', listener);
}

type Props = {
  id?: string;
  name?: string;
  label: string;
  describedBy?: string;
  options: Readonly<Record<string, string>>;
  value?: string;
  defaultValue?: string;
  required?: boolean;
  inlineMenu?: boolean;
  triggerClassName?: string;
  triggerValue?: ReactNode;
  currentPage?: boolean;
  onReselect?: () => void;
  placeholder?: ReactNode;
  onChange?: (value: string) => void;
};

export function SelectField({ id, name, label, describedBy, options, value, defaultValue, required, inlineMenu, placeholder, onChange, triggerClassName, triggerValue, currentPage, onReselect }: Props) {
  const native = useContext(NativePickers);
  const custom = useSyncExternalStore(subscribe, () => desktopSelect.matches);
  const entries = Object.entries(options);
  const [localValue, setLocalValue] = useState(defaultValue ?? entries[0]?.[0]);
  const current = value ?? localValue;
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const attachTrigger = useCallback((node: HTMLButtonElement | null) => setDialog(node?.closest('dialog') ?? null), []);
  function choose(next: string) {
    if (value === undefined) setLocalValue(next);
    onChange?.(next);
  }

  if (native && inlineMenu) return <span className={['room-select-trigger', 'system-picker', triggerClassName].filter(Boolean).join(' ')}>
    <span aria-hidden="true">{triggerValue ?? options[current]}</span><ChevronDown size={16} aria-hidden="true"/>
    <select id={id} name={name} aria-label={label} aria-describedby={describedBy} aria-current={currentPage ? 'page' : undefined}
      value={current} required={required} onChange={e => choose(e.target.value)}>
      {entries.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </span>;

  if (!custom && !inlineMenu) return <span className="room-select-native">
    <select id={id} name={name} aria-label={label} aria-describedby={describedBy} value={current} required={required} onChange={e => choose(e.currentTarget.value)}>
      {entries.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </span>;

  return <Select.Root name={name} value={current} onValueChange={choose} required={required}>
    <Select.Trigger id={id} ref={attachTrigger} aria-label={label} aria-describedby={describedBy} aria-current={currentPage ? 'page' : undefined}
      className={['room-select-trigger', triggerClassName].filter(Boolean).join(' ')}>
      <Select.Value placeholder={placeholder}>{triggerValue}</Select.Value><Select.Icon asChild><ChevronDown size={16} aria-hidden="true"/></Select.Icon>
    </Select.Trigger>
    <Select.Portal container={dialog}>
      <Select.Content className="room-select-popup" position="popper" align="start" sideOffset={5} collisionPadding={8}>
        <Select.Viewport className="room-select-options">
          {entries.map(([key, text]) => <Select.Item className="room-select-option" key={key} value={key}
            onPointerUp={current === key && onReselect ? e => { if (e.pointerType === 'mouse') onReselect() } : undefined}
            onClick={current === key && onReselect ? e => { if (e.detail !== 0) onReselect() } : undefined}
            onKeyDown={current === key && onReselect ? e => { if (e.key === 'Enter' || e.key === ' ') onReselect() } : undefined}>
            <Select.ItemText>{text}</Select.ItemText>
            <span className="room-select-check"><Select.ItemIndicator><Check size={16} aria-hidden="true"/></Select.ItemIndicator></span>
          </Select.Item>)}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>;
}
