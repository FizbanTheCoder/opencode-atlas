# Gauge Code Guard — Rationale and Extended Examples

This file contains the rationale, extended examples, and pitfall narratives that previously lived in `SKILL.md`. The `SKILL.md` file now contains only the concise rule card plus minimal examples; read this file when a rule seems ambiguous or you need the reasoning behind it.

## Step with inline table

The project uses the **function-based gauge-js API with TypeScript**, which cause that we cannot use variable type `Table` from `gauge-ts` dependency. Instead we should use `getTableRows()` method to parse table to expected format:

```ts
// Correct
step('Create following cart <table>', async (table: any) => {
  const tableWrapper = new TableWrapper(table);
  const cartData = tableWrapper.getTableRows();
  for (const row of cartData) {
      console.log(row.getCell("shop"));
      console.log(row.getCell("variant"));
    }
});
```

```ts
// Wrong
step('Create following cart <table>', async (table: Table) => {
  const cartData = table.getTableRows();
  for (const row of cartData) {
      console.log(row.getCell("shop"));
      console.log(row.getCell("variant"));
    }
});
```

In example, table variable contain two columns: shop and variant. All cells values are `string` type. 
Avoid using `Table` type in steps with inline table; prefer wrapper or any/unknow with runtime checks.

