# C4 local development

Requires Node.js, npm and Docker Desktop with Compose. From frontend, run:

```powershell
npm install
npm run db:setup
docker compose --env-file .env.local up -d --wait
npm run db:migrate
npm run test:auth
npm run build
npm run dev
```

Open http://127.0.0.1:5173/ manually. Use unique test passwords. C3 memory accounts are not migrated. Register again. Keep .env.local private; do not delete it or the named database volume. Stop with Ctrl+C and docker compose --env-file .env.local stop. Never use down -v unless intentionally deleting database data. No public hosting, real orders or personal trade imports. Application-level account scoping only; production database roles, HTTPS and security testing pending. Existing reports remain local and shared research only. Authentication unit tests use memory, not PostgreSQL. Commit the updated package-lock.json after install and build.
