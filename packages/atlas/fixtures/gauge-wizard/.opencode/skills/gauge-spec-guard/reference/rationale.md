# Gauge Spec Guard — Rationale and Extended Examples

This file contains the rationale and extended examples that previously lived in `SKILL.md`. The `SKILL.md` file now contains only the concise rule card; read this file when a rule seems ambiguous.

## Why these conventions exist

Gauge specs must be consistent so that team members can read and write them without guessing at formatting. The ATX heading style, required tags, and blank-line separators are chosen to match the existing project specs and to make parsing by tooling reliable.

## Parameter kinds

| Syntax | Meaning | Example |
|--------|---------|---------|
| `"value"` | Simple (static) literal string | `* Create cart by product variant "SKU_ALPHA"` |
| `<paramName>` | Dynamic — references a data table column or concept parameter | `* Load cart using <cartId>` |
| Indented table | Inline table parameter | A markdown table indented under the step |
| `<file:path>` | File content as string parameter | `* Load template <file:data/template.txt>` |
| `<table:path.csv>` | CSV file as table parameter | `* Process data <table:input.csv>` |

Reserved characters inside step text (outside parameter delimiters): `"`, `<`, `>` are parameter markers and cannot appear as literal text in the step.

## Real examples

### Minimal spec

```
# Cart Bundle Verification

## Add bundle to a new cart and verify it is present

* Prepare order-api API context
* Create cart by product variant "SKU_ALPHA" and variant "default" and assert status is 200
* Add bundle "bundle-small" to that cart with "withCustomerData=false" and assert status is 200
* Load cart content using the saved "cartId" with "withCustomerData=false" and assert status is 200
* Assert cart cost overview "cart" group contains "3" items
* Dispose order-api API context
```

### Spec with tags

```
# Order API Contract

Tags: example

## Validate created cart

* Prepare order-api API context
* Create cart by product variant "SKU_ALPHA" and variant "default" and assert status is 200
* Request order-api cart endpoint
* Assert order-api status is 200
* Assert order-api required headers
* Assert order-api cart payload
* Dispose order-api API context
```

### Dynamic parameters for whole spec
```
# Order API Contract
 
    | shop      |
    |-----------|
    | SKU_ALPHA |
    | SKU_BETA |

## Validate created cart

* Prepare order-api API context
* Create cart by product variant <shop> and variant "default" and assert status is 200
```

### Spec with scenario dynamic parameters
```
# Order API Contract

## Validate created cart

    | shop      |
    |-----------|
    | SKU_ALPHA |
    | SKU_BETA |

* Prepare order-api API context
* Create cart by product variant <shop> and variant "default" and assert status is 200
```

### Step inline table parameters
```
# Order API Contract

## Validate created cart

* Prepare order-api API context
* Create following carts and assert status is 200
    | shop      | variant |
    |-----------|---------|
    | SKU_ALPHA | default |
    | SKU_BETA | default |
```

### Dynamic parameters in inline table
```
# Order API Contract

    | shop      |
    |-----------|
    | SKU_ALPHA |
    | SKU_BETA |

## Validate created cart

* Prepare order-api API context
* Create following carts and assert status is 200
    | shop      | variant |
    |-----------|---------|
    | <shop>    | default |
    | <shop>    | default |
```