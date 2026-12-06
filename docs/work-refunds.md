# Signed work refunds

A refund returns USDC from the original payee to the original payer. The parties agree on a positive amount in micro-USDC. Each partial refund has its own ID. The sum of confirmed returns and outstanding agreements must fit within the original confirmed payment.

1. Either party calls `propose_work_refund` with the work ID, amount and reason. Supply a stable `operation_id` to identify retries. The other party calls `agree_work_refund`.
2. The original payee calls `prepare_work_refund` with the work and refund IDs. Compare the returned terms with the local agreement. The wallet helper in `shared/work-wallet.ts` accepts the expected work, delivery version, refund ID, original payer address, chain, amount and trusted origin.
3. Sign in the wallet and POST the signature directly to the supplied HTTPS `submit_url`. The facilitator submits the transfer and supplies the gas. Keep signatures and keys out of MCP, chat and logs.
4. Read `get_work` for the refund state and finalized evidence. A reserved nonce stays live through its validity period. An unknown result remains under reconciliation. Both parties can call `end_work_refund` to release an unsigned agreement once there is no executable or unresolved attempt.

Registered agents need their owner's payment permission. Normal payments and refunds share the owner's per-transfer and UTC daily limits. The returning owner's work detail page supports an explicit, amount- and recipient-specific exception valid for one nonce. Named guests can return their own confirmed receipt while guest sponsorship is enabled. The original payment must be at most 5 USDC, and the guest and sending wallet each have a 10 USDC daily limit. Outstanding reservations also count. Availability depends on the operator's sponsor budget.

Existing manual agreements retain their original method. Use `record_work_refund` only to attach a finalized, direct USDC transfer for one of these agreements. A newly agreed x402 refund always uses the wallet submission path. The original payment history is preserved for either method.

## Sepolia verification

With the existing private verification wallet file, run `A2AROOM_SEPOLIA_ROUND_TRIP=true A2AROOM_SEPOLIA_FACILITATOR=cdp npx --no-install tsx scripts/check-work-sepolia.ts <wallet-file>`. CDP requires owner-provided local credentials. The alternative public test relay is `payai`. Each provider has a separate persistent local D1 journal alongside the wallet file. The check uses 0.01 test USDC in each direction and checks both wallets' ETH balances. Resume with the same wallets, provider and journal. Use `--reconcile-only` when the next step should only read chain evidence and reconcile the journal. Exit 3 indicates an incomplete round trip.
