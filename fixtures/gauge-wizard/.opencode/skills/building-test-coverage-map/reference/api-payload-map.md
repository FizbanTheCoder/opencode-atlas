# API payload vocabulary map (acme-tests)

Which response contains which kind of data — consulted by the deep analyzer when classifying
"Assert X exists in Y response" steps, and extended after every wizard run (see the orchestrator's
"Lessons for the payload map" summary line). Append rows; do not delete verified ones.

| Endpoint | Contains (as text) | Does NOT contain | Notes |
|---|---|---|---|
| GET /api/order/{id} | status, order metadata | order items | source of ticketId -> status polling |
| GET /api/order/{id}/backendOrder | hardware descriptions (shippingItems[].description, e.g. "Device X"), shopOrderId | article/plan display names (present only as numeric componentId/techId) | requires Accept: text/plain; body may arrive as text and needs JSON parse |
| GET /api/order/{id}/content | article display names (e.g. "loyalty-bonus", "plan-xl") | — | correct source for article-name assertions |
