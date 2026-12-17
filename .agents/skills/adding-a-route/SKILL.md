---
name: adding-a-route
description: Adding a page or API endpoint — create the route module, register it, guard it. Use when creating a file in `app/routes/`, editing `app/routes.ts`, or adding a loader or action to a route.
---

# Adding a Route

Routing is config-based: a module in `app/routes/` does nothing until `app/routes.ts` registers it. An unregistered route breaks nothing — the page just returns 404.

## Steps

1. **Create the module** in `app/routes/`. Name it with dots for path segments and `$` for params (`courses.$slug.lessons.$lessonId.tsx`). Import its generated types from `./+types/<file-name>` (no extension).

2. **Register it** in `app/routes.ts`. Pages with the app chrome go inside the `layout.app.tsx` layout; pages without it (`login`, `signup`, `api/*`) sit at the top level.

3. **Guard the loader, and guard every action separately.** A loader guard does not protect the action on the same route. Take the guard from `~/lib/access.server`:
   - `requireUserId(request)` — anyone signed in
   - `requireContentAccess(request, courseId)` — a viewer who can read the course's content
   - `requireStaff(request, courseId)` — the owning instructor or an admin
   - `requireInstructorOrAdmin(request)` — pages spanning all of someone's courses

   For an admin-only page no guard exists yet: add `requireAdmin` beside the others in `access.server.ts` and call it from the route.

4. **Validate input** with `parseFormData`, `parseJsonBody`, or `parseParams` from `~/lib/validation`. The first two return field errors for inline rendering; `parseParams` throws a 400.

5. **Reach data through services** in `app/services/`. The route renders and handles HTTP; Drizzle stays in the service.

6. **Export an `ErrorBoundary`** for pages. The guards throw 401/403 responses, and the boundary is what renders them.

7. **Typecheck** — `npm run typecheck`. It runs `react-router typegen` first, which generates the `+types` module the route imports.

Done when the route is registered in `app/routes.ts`, the loader and every action call a guard, and `npm run typecheck` passes.
