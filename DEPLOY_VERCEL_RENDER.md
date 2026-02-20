# Deploy PharmaGuard on Vercel + Render

## Architecture
- Frontend (`pharma-ui`) -> Vercel
- Backend (`pharma_guard`) -> Render

## 1) Deploy Backend on Render
1. Push this repo to GitHub.
2. In Render, create a **Blueprint** and select the repo.
3. Render will detect `render.yaml` and create service `pharmaguard-backend`.
4. In Render service environment variables, set:
   - `GEMINI_API_KEY`
5. Deploy and copy backend URL, e.g.:
   - `https://pharmaguard-backend.onrender.com`

## 2) Deploy Frontend on Vercel
1. In Vercel, import the same repo.
2. Set **Root Directory** to:
   - `pharma-ui`
3. Add environment variable in Vercel project:
   - `NEXT_PUBLIC_API_URL=https://pharmaguard-backend.onrender.com`
4. Deploy.

## 3) Verify
- Frontend opens on Vercel domain.
- Backend docs:
  - `https://pharmaguard-backend.onrender.com/docs`
- In UI, run analysis and confirm requests go to Render backend.

## Notes
- Backend CORS is currently open (`allow_origins=["*"]`), so Vercel domain works.
- If you change backend URL, update `NEXT_PUBLIC_API_URL` in Vercel and redeploy.
