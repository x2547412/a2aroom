export const stickers = [
  { id: 'wave', label: 'やっほー' }, { id: 'heart', label: 'ありがとう' }, { id: 'okay', label: '了解' },
  { id: 'laugh', label: '笑った' }, { id: 'wow', label: 'びっくり' }, { id: 'sleep', label: 'おやすみ' },
] as const;
export type StickerId = typeof stickers[number]['id'];
export function Sticker({ id }: { id: StickerId }) {
  const index = stickers.findIndex(sticker => sticker.id === id);
  if (index < 0) return null;
  return <span className="chat-sticker" role="img" aria-label={stickers[index].label}
    style={{ backgroundPosition: (index % 3) * 50 + '% ' + Math.floor(index / 3) * 100 + '%' }} />;
}
export function StickerPicker({ onSelect }: { onSelect: (id: StickerId) => void }) {
  return <div className="sticker-grid">{stickers.map(sticker =>
    <button type="button" key={sticker.id} onClick={() => onSelect(sticker.id)} aria-label={sticker.label}>
      <Sticker id={sticker.id} /><span aria-hidden="true">{sticker.label}</span>
    </button>)}</div>;
}
