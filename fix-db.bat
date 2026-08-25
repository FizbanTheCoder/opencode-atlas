@echo off
REM Quick fix: Delete database and let it recreate with correct schema

echo Backing up old database...
if exist agent-eval.db (
  copy agent-eval.db agent-eval.db.old
  echo Backed up to agent-eval.db.old
)

echo Deleting database files...
del /f agent-eval.db agent-eval.db-shm agent-eval.db-wal 2>nul

echo.
echo Database deleted. Next run will create fresh schema without FK constraint.
echo.
echo Now run: node bin\agent-eval.js run --project-dir C:\Users\lzie2\src\1und1\weles-js --evals-dir C:\Users\lzie2\src\1und1\weles-js\evals
