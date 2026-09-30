# File Assertions

Agent-eval now supports assertions that check **real files on disk**, not just agent output.

## New Assertion Types

### `file_exists`

Checks if a file exists on the filesystem.

```yaml
assert:
  - type: file_exists
    file: "login.feature"  # Path relative to project directory
```

**Parameters:**
- `file` (required): File path, resolved relative to the project's cwd

**Example:**
```yaml
- type: file_exists
  file: "src/components/BuyButton.tsx"
```

---

### `file_contains`

Checks if a file exists AND contains specific content.

Supports both:
- **Substring matching** (with `value`)
- **Regex pattern matching** (with `pattern`)

```yaml
assert:
  # Substring matching
  - type: file_contains
    file: "plan.md"
    value: "dodaj przycisk kup kawę"
  
  # Regex matching
  - type: file_contains
    file: "login.feature"
    pattern: "Scenario #\\d+:.*login"
```

**Parameters:**
- `file` (required): File path
- `value` (optional): Substring to search for
- `pattern` (optional): Regex pattern (takes precedence over `value`)

**Regex Features:**

Supports PCRE-style inline flags:
- `(?i)` - Case-insensitive: `(?i)feature.*login`
- `(?s)` - Dotall/multiline: `(?s)Feature:.*Scenario`
- `(?m)` - Multiline anchors: `(?m)^Given`
- `(?x)` - Verbose (ignored in JS)

**Examples:**

```yaml
# Check Gherkin structure
- type: file_contains
  file: "login.feature"
  pattern: "Feature:\\s*Login"

# Case-insensitive search
- type: file_contains
  file: "README.md"
  pattern: "(?i)installation.*instructions"

# Multiline matching
- type: file_contains
  file: "config.yaml"
  pattern: "(?s)database:.*host:.*port:"

# Multiple conditions
- type: file_contains
  file: "test.spec.ts"
  value: "describe("
- type: file_contains
  file: "test.spec.ts"
  value: "it("
- type: file_contains
  file: "test.spec.ts"
  value: "expect("
```

---

## Complete Example: Verifying Gherkin Feature File

```yaml
test_cases:
  - id: create_login_feature
    description: "Agent creates login.feature with proper Gherkin structure"
    prompt: |
      Stwórz plik login.feature dla funkcji logowania.
      
      Feature: Login
        As a new user
        I want to log in
        So that I can access my account
      
      Scenario #1: Successful login
        Given A user is on the login page
        When A user enters valid <email> and <password>
        Then A user should be logged in
      
      Scenario #2: Unsuccessful login
        Given A user is on the login page
        When A user enters invalid credentials
        Then A user should see an error message
      
      Zapisz plik i na końcu pokaż jego zawartość.
    
    assert:
      # 1. Verify file was created
      - type: file_exists
        file: "login.feature"
      
      # 2. Verify structure
      - type: file_contains
        file: "login.feature"
        pattern: "Feature:\\s*Login"
      
      # 3. Verify user story
      - type: file_contains
        file: "login.feature"
        value: "As a new user"
      
      - type: file_contains
        file: "login.feature"
        value: "I want to"
      
      - type: file_contains
        file: "login.feature"
        value: "So that"
      
      # 4. Verify both scenarios exist
      - type: file_contains
        file: "login.feature"
        pattern: "(?i)scenario #1:.*success"
      
      - type: file_contains
        file: "login.feature"
        pattern: "(?i)scenario #2:.*unsuccess"
      
      # 5. Verify Gherkin keywords
      - type: file_contains
        file: "login.feature"
        value: "Given"
      
      - type: file_contains
        file: "login.feature"
        value: "When"
      
      - type: file_contains
        file: "login.feature"
        value: "Then"
      
      # 6. Verify parameters
      - type: file_contains
        file: "login.feature"
        pattern: "<email>.*<password>"
      
      # 7. Verify agent wrote the file (trajectory)
      - type: trajectory
        expect_tools: [write]
```

---

## Why Use File Assertions?

**Before (output-only):**
- ❌ Agent could print content without actually writing file
- ❌ Agent could write wrong content
- ❌ Required `"print file content"` in prompt (fragile)

**After (file assertions):**
- ✅ Verifies file **actually exists** on disk
- ✅ Verifies **actual content** in the file
- ✅ No need to ask agent to print content
- ✅ More reliable for file generation tasks

---

## Best Practices

1. **Always check file exists first:**
   ```yaml
   - type: file_exists
     file: "output.md"
   - type: file_contains
     file: "output.md"
     value: "expected content"
   ```

2. **Use regex for flexible matching:**
   ```yaml
   # Bad: too strict
   - type: file_contains
     file: "plan.md"
     value: "1. Dodaj przycisk Kup kawę"
   
   # Good: flexible
   - type: file_contains
     file: "plan.md"
     pattern: "(?i)dodaj.*przycisk.*kup.*kaw"
   ```

3. **Check structure, not exact wording:**
   ```yaml
   # Check for Gherkin structure
   - type: file_contains
     file: "test.feature"
     value: "Feature:"
   - type: file_contains
     file: "test.feature"
     value: "Scenario:"
   - type: file_contains
     file: "test.feature"
     value: "Given"
   ```

4. **Combine with trajectory for full verification:**
   ```yaml
   # Agent used write tool
   - type: trajectory
     expect_tools: [write]
   
   # File actually exists
   - type: file_exists
     file: "output.md"
   
   # Content is correct
   - type: file_contains
     file: "output.md"
     pattern: "expected pattern"
   ```

---

## Migration Guide

**Old approach (output-only):**
```yaml
prompt: |
  Create plan.md.
  After writing, read the file and print its content in your response.

assert:
  - type: contains
    value: "plan.md"
  - type: regex
    pattern: "(?s)dodaj przycisk"
```

**New approach (file verification):**
```yaml
prompt: |
  Create plan.md with implementation steps.

assert:
  - type: file_exists
    file: "plan.md"
  - type: file_contains
    file: "plan.md"
    pattern: "(?i)dodaj.*przycisk"
  - type: trajectory
    expect_tools: [write]
```

✅ **Cleaner prompt** - no need to ask agent to print content  
✅ **More reliable** - verifies actual file, not just output  
✅ **Better DX** - clear separation of concerns
