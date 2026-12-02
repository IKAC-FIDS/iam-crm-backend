# Inventory reservations

## Deployment

Apply migration `20261203120000_inventory_reservations` before deploying the new backend. It is additive and does not deduct stock for historical opportunity lines. No balances are imported: missing product/organization balances mean zero. Grant the new `inventory:manage` permission to authorized organization users and enter initial available stock before enabling reservations.

Catalog products are global; balances and movements are organization-scoped. Inventory quantities retain the existing two-decimal line quantity convention.

The migration initializes release policy for LOST and ON_HOLD stages, excluding the existing follow-up hold code `HOLD_FOLLOW`. Check configured stages and their `releaseStockReservations` value before rollout. Stage policies cannot be changed while opportunities use that stage; move opportunities through the normal stage endpoint first. Bulk stage replacement across different inventory policies is rejected.

## API

- `GET /product-catalog`: each product includes `availableStock` for the current organization.
- `GET /product-catalog/:id/inventory` (`product:view`): `available`, `reserved`, and the latest 50 movements for inventory managers. Physical stock is available plus reserved; successful sales are excluded.
- `PATCH /product-catalog/:id/inventory` (`inventory:manage`): `{ available, expectedAvailable, reason }`. Absolute available balance; stale balances return 409. This never changes existing reservations.
- Opportunity line create/update: `reserveStock: boolean`. New lines require a catalog product. Create accepts optional UUID `inventoryRequestId`; the client reuses this for retries of the same form submission to avoid duplicate insertion.
- Stage change: `stockReturned?: boolean`, `dropInsufficientReservations?: boolean`.

Errors use the standard `{ success: false, error: { code, message, details } }` envelope.

- `STOCK_RETURN_CONFIRMATION_REQUIRED`: ask returned / delivered / cancel, retry with `stockReturned` only after a choice.
- `INSUFFICIENT_STOCK`: product-specific message and `details.shortages`. Only when `details.canDropReservations` is true may the client offer retry with `dropInsufficientReservations: true`. Successful sales can never bypass shortage checks.

Lost/release stages keep requested reservation selection but release actual deductions. Follow-up hold retains reservations. Reopening reserves again. Delivered goods retain their recorded deduction through later transitions. Successful and delivered lines are read-only until returned. Archive releases active reservations but preserves successful sales; restore fails atomically on shortage (no automatic reservation deletion).

## Validation and rollout caveats

Unit tests cover reconciliation, aggregated shortages, releases, delivered goods, historical rows and deletion refunds. Database concurrency/rollback tests and end-to-end migration/UI verification must run against an isolated staging PostgreSQL database before production deployment. Never use the production database for these tests.
