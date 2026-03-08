# CareCue (Hackathon MVP)

CareCue is a lightweight AI-powered health reminder companion.

## Stack
- Frontend: React + Vite + Tailwind
- Backend: FastAPI
- Storage: in-memory list (no database)

## Features
- Create reminders: medications, hydration, exercise, appointments, other
- Daily dashboard: today's reminders, completed, upcoming, progress
- AI reminder generator from natural language
- Daily reminder timeline
- Friendly supportive health messages
- Crisis keyword safety guidance (e.g., overdose, emergency, severe)

## Run backend
```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.app.main:app --reload --port 8000
```

## Run frontend
```bash
cd frontend
npm install
npm run dev
```

Frontend runs on `http://127.0.0.1:5173` and proxies `/api` to backend.

## Environment variables
Copy `.env.example` to `.env` and set:
- `OPENAI_API_KEY` (optional; fallback parser works without it)
- `OPENAI_MODEL` (optional; default `gpt-4o-mini`)

## Notes
- No auth, no DB, no Docker.
- Data resets when backend restarts.
