const yen = (n) => '¥' + n.toLocaleString('ja-JP')
export function StripeAmounts({ payment: p }) {
  if (!Number.isSafeInteger(p.fee)) return null
  return (
    <small>
      支払額 {yen(p.units)} · Stripe手数料 {yen(p.fee)} · 受取額 {yen(p.net)}
      {p.reversed != null && <> · 送金取消 {yen(p.reversed)}（受取残高 ¥0）</>}
    </small>
  )
}
