# API Test Design Scaffold

Use this template to produce a repository-aligned API test design artifact.

## 1) Scope

- Service or capability:
- Endpoints or operations:
- API type: (rest/graphql/grpc)
- Auth model: (bearer/oauth2/api-key/basic/none)

## 2) Shared Assets

- Existing references in `tests/shared/`:
- New shared assets needed in `tests/shared/`:

## 3) Scenario Matrix

| Scenario | Endpoint | Expected Status | Contract Assertion | Category |
|----------|----------|-----------------|--------------------|----------|
| Happy path | `GET /...` | 200 | Response matches shared Zod schema | happy-path |
| Unauthorized | `GET /...` | 401 | Error payload shape is stable | auth |
| Forbidden | `GET /...` | 403 | Access denied contract is stable | auth |
| Invalid input | `POST /...` | 400/422 | Validation errors are deterministic | validation |
| Dependency failure | `POST /...` | 500 | Error contract remains stable | error |
| Idempotent retry | `POST /...` | 200/201 | Duplicate request returns same result | idempotency |
| Concurrent update | `POST /...` | 2xx/4xx | State consistency is preserved | concurrency |

## 4) Runner Parity Map

| Scenario | Gauge Mapping | Playwright Mapping |
|----------|---------------|--------------------|
| Happy path | Spec + compiled step using shared endpoint | Spec using same shared endpoint helper |
| Unauthorized | Gauge scenario with missing/invalid token | Playwright test with missing/invalid token |
| Validation | Gauge scenario with bad payload from shared data | Playwright test with same payload |

## 5) Verification Commands

```bash
npm run build:gauge
npm run test:gauge
npm run test:playwright
```

## 6) Constraints and Risks

- Runtime constraints (network access, environment data, cert assumptions):
- Potential flaky points and mitigations:
- Coverage gaps requiring follow-up:
