Before changing a service or lib module, read its `// ───` header: it records the module's responsibility and the reasoning behind its non-obvious decisions.

Requests flow route → service → Drizzle: routes own HTTP, services own data access.
