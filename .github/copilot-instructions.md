# ZYGAL Team Operations — Repository Working Rules

## 1. Efficient Repository Inspection
- Do not scan or read the entire repository for every task.
- Start with the exact file, component, route, or module related to the request.
- Inspect only directly related dependencies when necessary.
- Prefer targeted file search over broad repository searches.
- Do not repeatedly inspect files already understood in the current task.
- Do not inspect `legacy-app/` unless explicitly required.
- Do not generate lengthy investigation reports for simple changes.

## 2. Task Scope
- Understand the requested change before editing.
- Identify the minimum files needed.
- Keep changes limited to the requested feature.
- Do not refactor unrelated code.
- Do not modify unrelated UI, business logic, or database objects.
- If the task is clear, proceed without unnecessary questions.
- If a critical dependency or requirement is unclear, ask one focused question.

## 3. Existing Architecture
- Follow the existing React, TypeScript, Vite, and Supabase architecture.
- Reuse existing components, hooks, utilities, and coding patterns.
- Do not create duplicate components, functions, or helpers.
- Do not invent database tables, columns, RPCs, or policies.
- Preserve existing application behavior unless the task explicitly requires a change.

## 4. Validation
Choose validation based on the task:
- Small CSS/UI changes: inspect the affected component and relevant styles.
- Frontend logic changes: run targeted ESLint and relevant checks.
- Feature changes: validate directly related workflows and dependencies.
- Database changes: inspect relevant migrations, schema dependencies, functions, and RLS policies.
- Security changes: perform a thorough security review. Never skip necessary checks just to save time.
- Avoid unnecessary repeated full builds and full repository scans.

## 5. Supabase and Production Safety
The current ZYGAL Supabase project uses the `main` Production branch.
- Treat all remote database changes as production-impacting.
- Never execute SQL against Production without explicit approval.
- Never run `supabase db push`, migration repair, reset, or deployment automatically.
- Never assume local migrations match the remote database schema.
- Clearly distinguish local code changes from remote database changes.
- Preserve Admin, Team Lead, Support, and Limited role workflows.

## 6. Final Report
Keep the final response concise and include:
- What changed.
- Files inspected.
- Files modified.
- Validation performed and actual results.
- Remaining risks or blockers.

Never claim that a database migration was tested unless it was actually executed in an appropriate database environment.

## 7. Priority
Use minimum necessary inspection, not minimum necessary security.
Be fast for simple tasks and thorough for high-risk tasks.
Correctness, data protection, and existing workflows take priority over speed.
