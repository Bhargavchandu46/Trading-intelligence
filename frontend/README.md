# Nifty Intelligence UI — C2 local preview

From the repository root, install dependencies and start:
```powershell
cd frontend
npm install
npm run build
npm run dev
```
Open http://127.0.0.1:5173/ manually. Existing report files must be copied locally from the original working project's reports directory. Never commit them. No existing dashboard process is required. The development server reads fixed local reports and refreshes every 15 seconds; no broker calls are made. The build output alone has no report API. Do not expose the dev server to the internet: no authentication or tenant isolation exists yet. Missing reports are reported, not replaced with fabricated values. Historical results are exploratory and not investment recommendations. Individual reports are not cross-reconciled except history/technical cutoff alignment. Personal trade import and account settings are placeholders. Commit the generated frontend/package-lock.json after successful install and build.
