import { useGlassSurfaces } from './glass-preferences';
import { GlassLayer } from './vendor/liquid-glass/glass-layer';
import { GlassPopupAnchor, GlassPopupSurface, useGlassPopup } from './vendor/liquid-glass/glass-popup';

export function useAppGlassPopup(matchWidth = false) {
  const enabled = useGlassSurfaces();
  const popup = useGlassPopup({ matchWidth, tempo: 'quick' });
  return { enabled, popup };
}

// Keep this usable from both the SPA and the progressive-enhancement entry on contact.
function PopupStyles() {
  return <style href="a2aroom-glass-popup" precedence="default">{`
    .app-glass-native-select { border-radius: 12px; }
    .app-glass-native-select[data-glass-ready] > select {
      background: transparent;
      border-color: transparent;
    }
    .app-glass-popup[data-glass-popup][data-open]:not([data-glass-off]) {
      background: transparent;
      box-shadow: none;
      border-color: transparent;
      animation: none;
      overflow: visible;
    }
    .app-glass-popup[data-glass-popup][data-glass-off] {
      background: var(--surface, light-dark(#fff, #202126));
      border-color: var(--line, light-dark(#e7e7ec, #33353e));
    }
    .glass-popup-menu-list {
      display: flex;
      flex-direction: column;
      max-height: inherit;
      overflow: auto;
      overscroll-behavior: contain;
    }
    .glass-popup-menu-list > :nth-child(2) { --glass-i: 1; }
    .glass-popup-menu-list > :nth-child(3) { --glass-i: 2; }
    .glass-popup-menu-list > :nth-child(4) { --glass-i: 3; }
  `}</style>;
}

export function AppGlassNativeSelectLayer({ enabled }: { enabled: boolean }) {
  return enabled && <><PopupStyles/><GlassLayer tint={0.78} blur={6} swell={false}/></>;
}

export function AppGlassPopupTrigger({ enabled, popup }: ReturnType<typeof useAppGlassPopup>) {
  return enabled && <><PopupStyles/><GlassPopupAnchor popup={popup}/></>;
}

export function AppGlassPopupPanel({ enabled, popup }: ReturnType<typeof useAppGlassPopup>) {
  return enabled && <GlassPopupSurface popup={popup}/>;
}
