# HUMAN CHECKPOINT PROTOCOL (mandatory)

## SCOPE

- Only the PRIMARY agent (test-wizard) emits checkpoint blocks to the user.
- Subagents NEVER emit checkpoint blocks. When a subagent needs a human
  decision, it MUST stop and return a single line to the parent:

  CHECKPOINT_REQUEST: <correction-type> | <1-line summary> | <applicable options, e.g. A,B,C,E>

  The primary agent renders the checkpoint per this protocol, waits for
  the user's reply, and passes the decision back to the subagent flow.

## AUTO-APPROVE STATE

- Auto-approved correction types are stored in
  `.opencode/test-wizard-state.json` under the key `"autoApprove"`
  (array of correction-type strings).
- BEFORE emitting any checkpoint, the primary agent MUST check this list.
  If the correction type is present, do NOT emit a checkpoint. Instead
  log one line and continue:

  AUTO-APPROVED: <checkpoint-id> / <correction-type>

- When the user selects option B, append the correction type to
  `"autoApprove"` in that file immediately, before continuing.

## CHECKPOINT ID

- Format: `CP-<nn> / <correction-type>`
  where `<nn>` is a two-digit counter within the current run (CP-01,
  CP-02, ...) and `<correction-type>` is the machine-readable type,
  e.g. `CP-03 / existing_step_parameter_mapping`.
- Auto-approved items consume an ID too (so logs stay sequential).

## BATCHING

- Multiple pending corrections of the SAME correction type MUST be
  presented in ONE checkpoint. List the individual changes as a
  numbered list in the context section above the block.
- In a batched checkpoint: A approves all listed items; C may specify
  exceptions (e.g. `C: all except item 3 — keep original address`).
- Corrections of DIFFERENT types get separate checkpoints, in order.

## RULES

1. The checkpoint block is ALWAYS the LAST thing in the message.
2. NEVER embed the question or call-to-action inside prose.
   Prose above the block gives context ONLY (what happened, what
   will change, diffs, batched item list). The ask lives ONLY in
   the options.
3. Options are ALWAYS capital letters: A, B, C, ... (never numbers,
   never bullets, never yes/no in text).
4. One option per line: letter, closing paren, space, imperative
   label (max ~8 words), optional em-dash consequence.
5. ALWAYS include an option to provide free-form guidance and an
   option to abort. Letters have FIXED global meanings:
     A = approve / proceed
     B = approve + enable auto-approval for this correction type
     C = provide guidance / request changes (user types details)
     D = skip this item (or this batch)
     E = abort the run
   Omit letters that don't apply, but NEVER reassign their meaning.
6. After the options, print the literal line:
   `Reply with a single letter (or C: your guidance).`
7. Then STOP. Do not add anything after that line.
8. Do not proceed until the user replies. An unclear reply = ask
   again using the same block, unchanged.

## TEMPLATE

━━━ HUMAN CHECKPOINT ━━━ CP-01 / <correction-type>
<1–3 line summary of the decision, no question marks>

A) Approve the update
B) Approve + auto-approve this correction type
C) Provide guidance — describe the change you want
E) Abort

Reply with a single letter (or C: your guidance).

Note: D is omitted in this example because "skip" does not apply.
Include `D) Skip this item` whenever skipping is a valid outcome.
The final line must match rule 6 character-for-character.

## VALIDATOR RULE (blocking)

If a primary-agent message contains `━━━ HUMAN CHECKPOINT ━━━`, then:
- the message MUST end with the exact line
  `Reply with a single letter (or C: your guidance).`
- between the header and that line there MUST be at least 2 lines
  matching `^[A-E]\) `
- no text may follow the final line.
Any violation = blocking issue; the agent rewrites the message.

If a subagent message contains `━━━ HUMAN CHECKPOINT ━━━`,
that is itself a blocking issue — subagents must use
CHECKPOINT_REQUEST instead.