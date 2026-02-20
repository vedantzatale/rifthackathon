# PharmaGuard Deployment

## Prerequisites
- Docker Desktop (or Docker Engine + Compose)

## 1) Configure environment
- Backend:
  - Copy `pharma_guard/.env.example` to `pharma_guard/.env`
  - Set `GEMINI_API_KEY`
- Frontend (optional local override):
  - Copy `pharma-ui/.env.example` to `pharma-ui/.env.local`

## 2) Build and run
```bash
docker compose up --build -d
```

## 3) Access
- Frontend: `http://localhost:3000`
- Backend API: `http://localhost:8000`
- Backend docs: `http://localhost:8000/docs`

## Useful commands
```bash
docker compose logs -f backend
docker compose logs -f frontend
docker compose down
```
