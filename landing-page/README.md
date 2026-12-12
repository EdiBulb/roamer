# Roamer download site

The public page where people download the Android app: https://roamer-khaki.vercel.app
Next.js 16 (see `AGENTS.md` — read the bundled docs before changing framework code), deployed by
Vercel on every push to `master`.

- `/` — download, features, install guide, FAQ, iPhone sign-up (`/api/waitlist` → Notion)
- `/privacy` — privacy policy (`src/lib/privacy.ts`; keep it in step with what the app sends)
- Text in English and Korean: `src/lib/translations.ts`
- The offered build: `src/lib/release.ts`, written by `mobile-app/scripts/release-apk.mjs`

Settings (`.env.local`, and in Vercel → Settings → Environment Variables): see `.env.local.example`.

```bash
npm run dev     # http://localhost:3000
npm run build
```
