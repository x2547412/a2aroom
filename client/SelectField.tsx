import { useCallback, useState, useSyncExternalStore, type CSSProperties } from 'react';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { desktopSelect } from './desktop-select';
import { AppGlassNativeSelectLayer, AppGlassPopupPanel, AppGlassPopupTrigger, useAppGlassPopup } from './GlassPopupParts';

function subscribe(listener: () => void) {
  desktopSelect.addEventListener('change', listener);
  return () => desktopSelect.removeEventListener('change', listener);
}

type Props = {
  id?: string;
  name?: string;
  label: string;
  options: Readonly<Record<string, string>>;
  value?: string;
  defaultValue?: string;
  required?: boolean;
  inlineMenu?: boolean;
  placeholder?: string;
  onChange?: (value: string) => void;
};

export function SelectField({ id, name, label, options, value, defaultValue, required, inlineMenu, placeholder, onChange }: Props) {
  const custom = useSyncExternalStore(subscribe, () => desktopSelect.matches);
  const glass = useAppGlassPopup(true);
  const entries = Object.entries(options);
  const [localValue, setLocalValue] = useState(defaultValue ?? entries[0]?.[0]);
  const current = value ?? localValue;
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const attachTrigger = useCallback((node: HTMLButtonElement | null) => setDialog(node?.closest('dialog') ?? null), []);
  function choose(next: string) {
    if (value === undefined) setLocalValue(next);
    onChange?.(next);
  }

  if (!custom && !inlineMenu) return <span className="room-select-native app-glass-native-select" data-glass-host={glass.enabled ? "" : undefined}>
    <AppGlassNativeSelectLayer enabled={glass.enabled}/>
    <select id={id} name={name} aria-label={label} value={current} required={required} onChange={e => choose(e.currentTarget.value)}>
      {entries.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </span>;

  return <Select.Root name={name} value={current} onValueChange={choose} required={required}>
    <Select.Trigger id={id} ref={attachTrigger} aria-label={label} className="room-select-trigger" data-glass-host={glass.enabled ? "" : undefined}>
      <AppGlassPopupTrigger {...glass}/>
      <Select.Value placeholder={placeholder}/><Select.Icon asChild><ChevronDown size={16} aria-hidden="true"/></Select.Icon>
    </Select.Trigger>
    <Select.Portal container={dialog}>
      <Select.Content className="room-select-popup app-glass-popup" data-glass-popup={glass.enabled ? "" : undefined} data-glass-skip={glass.enabled ? "" : undefined} data-open="" position="popper" align="start" sideOffset={5} collisionPadding={8}>
        <AppGlassPopupPanel {...glass}/>
        <Select.Viewport className="room-select-options" data-glass-list="">
          {entries.map(([key, text], index) => <Select.Item className="room-select-option" key={key} value={key} style={{ "--glass-i": index } as CSSProperties}>
            <Select.ItemText>{text}</Select.ItemText>
            <Select.ItemIndicator><Check size={16} aria-hidden="true"/></Select.ItemIndicator>
          </Select.Item>)}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>;
}
