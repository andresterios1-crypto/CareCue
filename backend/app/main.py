import re
from difflib import SequenceMatcher
from datetime import datetime, timedelta
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from backend.ai_reminders import (
    generate_reminders_from_text as generate_openai_reminders,
    interpret_action_from_text as interpret_openai_action,
)
from .ai import generate_reminders_from_text
from .models import AIInput, AIOutput, BulkDeleteInput, Reminder, ReminderCreate, SafetyCheck, SafetyResult
from .safety import SAFETY_MESSAGE, detect_crisis
from .store import ReminderStore

app = FastAPI(title="CareCue API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5174",
        "http://localhost:5175",
        "http://127.0.0.1:5175",
        "http://localhost:5176",
        "http://127.0.0.1:5176",
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

store = ReminderStore()

FRIENDLY_BY_TYPE = {
    "medications": "You\'re taking a strong step for your health.",
    "hydration": "Hydration check. Your body will thank you.",
    "exercise": "A little movement today goes a long way.",
    "appointments": "Nice work staying on top of your care.",
    "other": "You\'re building healthy momentum.",
}


def friendly_message_for(reminder_type: str) -> str:
    return FRIENDLY_BY_TYPE.get(reminder_type, FRIENDLY_BY_TYPE["other"])


DELETE_KEYWORDS = (
    "stop taking",
    "don't take",
    "do not take",
    "no longer take",
    "dont take",
    "discontinue",
    "remove",
    "delete",
)

WEEKDAY_INDEX = {
    "monday": 0,
    "tuesday": 1,
    "wednesday": 2,
    "thursday": 3,
    "friday": 4,
    "saturday": 5,
    "sunday": 6,
}


def parse_horizon_days(text: str) -> Optional[int]:
    lowered = text.lower()
    if "today" in lowered:
        return 1
    if "tomorrow" in lowered:
        return 1
    if "next week" in lowered:
        return 7
    if "next 2 weeks" in lowered or "next two weeks" in lowered:
        return 14
    if "next month" in lowered:
        return 30
    if "next 2 months" in lowered or "next two months" in lowered:
        return 60

    day_match = re.search(r"next\s+(\d+)\s+days?", lowered)
    if day_match:
        return max(1, min(60, int(day_match.group(1))))

    week_match = re.search(r"next\s+(\d+)\s+weeks?", lowered)
    if week_match:
        return max(1, min(60, int(week_match.group(1)) * 7))

    month_match = re.search(r"next\s+(\d+)\s+months?", lowered)
    if month_match:
        return max(1, min(60, int(month_match.group(1)) * 30))

    return None


def is_clear_all_schedule_request(text: str) -> bool:
    lowered = text.lower()
    verbs = ("clear", "delete", "remove")
    if not any(v in lowered for v in verbs):
        return False

    mentions_all = "all" in lowered or "entire" in lowered or "everything" in lowered
    mentions_schedule = "schedule" in lowered or "reminder" in lowered or "task" in lowered
    return mentions_all and mentions_schedule


def parse_delete_targets(text: str) -> list[str]:
    lowered = text.lower().strip()
    if not any(keyword in lowered for keyword in DELETE_KEYWORDS):
        return []

    patterns = [
        r"(?:stop taking|discontinue|no longer take)\s+([a-z0-9][a-z0-9\s\-]+?)(?:\s+anymore|\s+now|[.!?,]|$)",
        r"(?:don't take|do not take|dont take)\s+([a-z0-9][a-z0-9\s\-]+?)(?:\s+anymore|\s+now|[.!?,]|$)",
        r"(?:remove|delete)\s+(?:my\s+)?([a-z0-9][a-z0-9\s\-]+?)(?:\s+reminders?|\s+tasks?)?(?:[.!?,]|$)",
    ]

    targets: list[str] = []
    for pattern in patterns:
        for match in re.finditer(pattern, lowered):
            value = re.sub(r"\s+", " ", match.group(1)).strip(" .,!?\t\n\r")
            if value and value not in targets:
                targets.append(value)
    return targets


def _normalize_text_for_match(value: str) -> str:
    cleaned = re.sub(r"[^a-z0-9\s]", " ", value.lower())
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    cleaned = cleaned.replace("medication", "medications").replace("medicine", "medications")
    cleaned = cleaned.replace("appointment", "appointments")
    return cleaned


def _tokenize(value: str) -> list[str]:
    tokens = _normalize_text_for_match(value).split()
    stop = {
        "my",
        "the",
        "a",
        "an",
        "all",
        "reminder",
        "reminders",
        "task",
        "tasks",
        "schedule",
        "for",
        "next",
    }
    out = []
    for token in tokens:
        if token in stop:
            continue
        if len(token) > 3 and token.endswith("s"):
            token = token[:-1]
        out.append(token)
    return out


def extract_weekdays_from_text(text: str) -> list[str]:
    lowered = text.lower()
    days = []
    for day in WEEKDAY_INDEX:
        if re.search(rf"\b{day}s?\b", lowered):
            days.append(day)
    return days


def extract_dates_from_text(text: str) -> list[str]:
    return re.findall(r"\b\d{4}-\d{2}-\d{2}\b", text)


def find_matching_reminders(targets: list[str]) -> list:
    if not targets:
        return []

    reminders = store.list_all()
    matched = []
    seen_ids: set[int] = set()
    for reminder in reminders:
        haystack = _normalize_text_for_match(f"{reminder.name} {reminder.type} {reminder.notes}")
        haystack_tokens = set(_tokenize(haystack))

        is_match = False
        for target in targets:
            normalized_target = _normalize_text_for_match(target)
            if normalized_target and normalized_target in haystack:
                is_match = True
                break
            target_tokens = set(_tokenize(target))
            if target_tokens and target_tokens.issubset(haystack_tokens):
                is_match = True
                break
            # Fuzzy token match for minor spelling mistakes (e.g., amoxicilin vs amoxicillin).
            fuzzy_hit = False
            for token in target_tokens:
                if len(token) < 5:
                    continue
                for candidate in haystack_tokens:
                    if len(candidate) < 5:
                        continue
                    if SequenceMatcher(None, token, candidate).ratio() >= 0.84:
                        fuzzy_hit = True
                        break
                if fuzzy_hit:
                    break
            if fuzzy_hit:
                is_match = True
                break

        if is_match:
            if reminder.id not in seen_ids:
                seen_ids.add(reminder.id)
                matched.append(reminder)
    return matched


def find_reminders_by_horizon(days: int) -> list:
    now = datetime.now()
    end = now + timedelta(days=days)
    return [r for r in store.list_all() if now <= r.time <= end]


def find_reminders_by_weekdays(weekdays: list[str]) -> list:
    if not weekdays:
        return []
    weekday_set = {WEEKDAY_INDEX[d] for d in weekdays if d in WEEKDAY_INDEX}
    if not weekday_set:
        return []
    return [r for r in store.list_all() if r.time.weekday() in weekday_set]


def find_reminders_by_dates(dates: list[str]) -> list:
    if not dates:
        return []
    date_set = set(dates)
    return [r for r in store.list_all() if r.time.date().isoformat() in date_set]


@app.on_event("startup")
def seed_data() -> None:
    # Keep startup clean so manual/AI reminders are the single source of truth.
    return


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/reminders", response_model=list[Reminder])
def list_reminders() -> list[Reminder]:
    return store.list_all()


@app.post("/reminders", response_model=Reminder)
def create_reminder(payload: ReminderCreate) -> Reminder:
    return store.create(payload, friendly_message_for(payload.type))


@app.post("/reminders/{reminder_id}/complete", response_model=Reminder)
def complete_reminder(reminder_id: int) -> Reminder:
    reminder = store.mark_completed(reminder_id)
    if not reminder:
        raise HTTPException(status_code=404, detail="Reminder not found")
    return reminder


@app.put("/reminders/{reminder_id}", response_model=Reminder)
def update_reminder(reminder_id: int, payload: ReminderCreate) -> Reminder:
    reminder = store.update(reminder_id, payload, friendly_message_for(payload.type))
    if not reminder:
        raise HTTPException(status_code=404, detail="Reminder not found")
    return reminder


@app.delete("/reminders/{reminder_id}")
def delete_reminder(reminder_id: int) -> dict[str, bool]:
    deleted = store.delete(reminder_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Reminder not found")
    return {"deleted": True}


@app.post("/reminders/{reminder_id}/delete")
def delete_reminder_post(reminder_id: int) -> dict[str, bool]:
    deleted = store.delete(reminder_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Reminder not found")
    return {"deleted": True}


@app.post("/reminders/bulk-delete")
def bulk_delete_reminders(payload: BulkDeleteInput) -> dict:
    deleted_ids: list[int] = []
    for reminder_id in payload.ids:
        if store.delete(reminder_id):
            deleted_ids.append(reminder_id)
    return {"deleted_count": len(deleted_ids), "deleted_ids": deleted_ids}


@app.get("/dashboard")
def dashboard() -> dict:
    return store.today_dashboard().model_dump()


@app.get("/timeline", response_model=list[Reminder])
def timeline() -> list[Reminder]:
    return store.today_timeline()


@app.post("/ai/generate", response_model=AIOutput)
def ai_generate(payload: AIInput) -> AIOutput:
    crisis = detect_crisis(payload.text)
    reminders, used_fallback = generate_reminders_from_text(payload.text)
    return AIOutput(
        reminders=reminders,
        used_fallback=used_fallback,
        crisis_detected=crisis,
        safety_message=SAFETY_MESSAGE if crisis else None,
    )


@app.post("/safety/check", response_model=SafetyResult)
def safety_check(payload: SafetyCheck) -> SafetyResult:
    crisis = detect_crisis(payload.text)
    return SafetyResult(crisis_detected=crisis, safety_message=SAFETY_MESSAGE if crisis else None)


@app.post("/generate-reminders")
def generate_reminders(payload: AIInput) -> dict:
    crisis = detect_crisis(payload.text)
    if crisis:
        return {
            "summary": "Safety alert",
            "reminders": [],
            "safety_message": SAFETY_MESSAGE,
        }

    delete_targets: list[str] = []
    ai_action_warning = None

    def serialize_rows(rows: list[Reminder]) -> list[dict]:
        return [
            {
                "id": row.id,
                "name": row.name,
                "type": row.type,
                "time": row.time.isoformat(),
                "frequency": row.frequency,
                "notes": row.notes,
            }
            for row in rows
        ]

    try:
        action_plan = interpret_openai_action(payload.text)
        if action_plan["action"] == "delete":
            explicit_targets = parse_delete_targets(payload.text)
            # Safety guard: specific delete requests must stay scoped, even if the AI parser says "all".
            if explicit_targets:
                matched = find_matching_reminders(explicit_targets)
                range_label = ", ".join(explicit_targets)
            elif action_plan["delete_mode"] == "all":
                if is_clear_all_schedule_request(payload.text):
                    matched = store.list_all()
                    range_label = "entire schedule"
                else:
                    matched = []
                    range_label = "selected reminders"
            elif action_plan["delete_mode"] == "time_window" and action_plan["horizon_days"]:
                horizon_days = int(action_plan["horizon_days"])
                matched = find_reminders_by_horizon(horizon_days)
                range_label = f"next {horizon_days} day{'s' if horizon_days != 1 else ''}"
            elif action_plan["delete_mode"] == "by_name":
                delete_targets = action_plan["targets"] or parse_delete_targets(payload.text)
                matched = find_matching_reminders(delete_targets)
                range_label = ", ".join(delete_targets) if delete_targets else "selected reminders"
            elif action_plan["delete_mode"] == "by_weekday":
                weekdays = action_plan.get("weekdays") or []
                matched = find_reminders_by_weekdays(weekdays)
                range_label = ", ".join(weekdays) if weekdays else "selected weekdays"
            elif action_plan["delete_mode"] == "by_date":
                dates = action_plan.get("dates") or []
                matched = find_reminders_by_dates(dates)
                range_label = ", ".join(dates) if dates else "selected dates"
            else:
                matched = []
                range_label = "selected reminders"

            if len(matched) == 0:
                return {
                    "action": "delete",
                    "summary": f"I understood this as a delete request for {range_label}, but nothing matched.",
                    "candidate_count": 0,
                    "candidates": [],
                    "reminders": [],
                }

            return {
                "action": "delete",
                "summary": f"I found {len(matched)} reminder{'s' if len(matched) != 1 else ''} to delete for {range_label}. Please confirm.",
                "candidate_count": len(matched),
                "candidates": serialize_rows(matched),
                "reminders": [],
            }
    except RuntimeError as exc:
        ai_action_warning = str(exc)

    # Fallback only if AI action interpretation is unavailable.
    if is_clear_all_schedule_request(payload.text):
        horizon_days = parse_horizon_days(payload.text)
        if horizon_days is None:
            matched = store.list_all()
            range_label = "entire schedule"
        else:
            matched = find_reminders_by_horizon(horizon_days)
            range_label = f"next {horizon_days} day{'s' if horizon_days != 1 else ''}"

        if len(matched) == 0:
            return {
                "action": "delete",
                "summary": f"I understood this as clearing your {range_label}, but there was nothing to delete.",
                "candidate_count": 0,
                "candidates": [],
                "reminders": [],
                "warning": ai_action_warning,
            }

        return {
            "action": "delete",
            "summary": f"I found {len(matched)} reminder{'s' if len(matched) != 1 else ''} to clear from your {range_label}. Please confirm.",
            "candidate_count": len(matched),
            "candidates": serialize_rows(matched),
            "reminders": [],
            "warning": ai_action_warning,
        }

    delete_targets = parse_delete_targets(payload.text)
    if delete_targets:
        matched = find_matching_reminders(delete_targets)
        if not matched:
            fallback_days = extract_weekdays_from_text(payload.text)
            if fallback_days:
                matched = find_reminders_by_weekdays(fallback_days)
        if not matched:
            fallback_dates = extract_dates_from_text(payload.text)
            if fallback_dates:
                matched = find_reminders_by_dates(fallback_dates)
        if len(matched) == 0:
            return {
                "action": "delete",
                "summary": "I understood this as a removal request, but I could not find matching reminders.",
                "candidate_count": 0,
                "candidates": [],
                "reminders": [],
            }

        joined_targets = ", ".join(delete_targets)
        return {
            "action": "delete",
            "summary": f"I found {len(matched)} reminder{'s' if len(matched) != 1 else ''} to remove for: {joined_targets}. Please confirm.",
            "candidate_count": len(matched),
            "candidates": serialize_rows(matched),
            "reminders": [],
        }

    try:
        return generate_openai_reminders(payload.text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        detail = str(exc)
        if ai_action_warning:
            detail = f"{detail} | Action parser: {ai_action_warning}"
        raise HTTPException(status_code=502, detail=detail) from exc
