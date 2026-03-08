import json
import os
import re
from datetime import datetime

from openai import (
    APIConnectionError,
    AuthenticationError,
    BadRequestError,
    NotFoundError,
    OpenAI,
    RateLimitError,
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


def _extract_excluded_weekdays(user_input: str) -> set[int]:
    lowered = user_input.lower()
    excluded: set[int] = set()
    for day_name, weekday_idx in WEEKDAY_INDEX.items():
        pattern = rf"(except|excluding|but not|skip)\s+{day_name}s?\b"
        if re.search(pattern, lowered):
            excluded.add(weekday_idx)
    return excluded


def _is_excluded_day(iso_datetime: str, excluded_days: set[int]) -> bool:
    if not excluded_days:
        return False
    try:
        raw = str(iso_datetime).strip()
        # Use the literal calendar date from the model output to avoid
        # timezone conversion shifting the weekday unexpectedly.
        date_part = raw[:10]
        day = datetime.strptime(date_part, "%Y-%m-%d").weekday()
        return day in excluded_days
    except Exception:
        try:
            dt = datetime.fromisoformat(str(iso_datetime).replace("Z", "+00:00"))
            return dt.weekday() in excluded_days
        except Exception:
            return False


def generate_reminders_from_text(user_input: str) -> dict:
    if not os.getenv("OPENAI_API_KEY"):
        raise ValueError("OPENAI_API_KEY is missing. Set it in your environment and try again.")

    client = OpenAI(api_key=os.getenv("OPENAI_API_KEY"))

    system_prompt = (
        "You are a healthcare reminder assistant. "
        "Convert natural language health routines into structured JSON reminders with concrete datetimes. "
        "Interpret recurrence instructions from user text (for example: every other day, weekdays, specific weekdays, biweekly, monthly). "
        "Return reminder instances with explicit date+time for each occurrence. "
        "Honor exclusions like 'except Sunday' exactly."
    )

    schema_hint = {
        "summary": "Medication schedule created",
        "reminders": [
            {
                "name": "Amoxicillin",
                "type": "medication",
                "time": "2026-03-08T08:00:00",
                "frequency": "twice daily",
                "notes": "Take for 7 days",
            }
        ],
    }

    request_messages = [
        {"role": "system", "content": system_prompt},
        {
            "role": "user",
            "content": (
                "Return valid JSON only. Use this structure: "
                f"{json.dumps(schema_hint)}\n"
                "Rules:\n"
                "- `time` must include date and time in ISO format (YYYY-MM-DDTHH:MM:SS).\n"
                "- Generate concrete occurrences, not abstract rules.\n"
                "- If duration is missing, choose a reasonable horizon up to 30 days.\n"
                "- Never exceed 60 days of schedule.\n"
                "- Avoid duplicates.\n\n"
                f"Current local date: {datetime.now().date().isoformat()}\n"
                "Start from today when valid; if today is excluded, start on the next valid day.\n\n"
                f"User input: {user_input}"
            ),
        },
    ]

    # Primary model required by spec, with a practical fallback for accounts
    # that do not yet have access to gpt-4.1-mini.
    models_to_try = ["gpt-4.1-mini", "gpt-4o-mini"]
    completion = None
    last_error = None
    for model_name in models_to_try:
        try:
            completion = client.chat.completions.create(
                model=model_name,
                response_format={"type": "json_object"},
                messages=request_messages,
                temperature=0.2,
            )
            break
        except NotFoundError as exc:
            last_error = exc
            continue
        except BadRequestError as exc:
            last_error = exc
            continue
        except AuthenticationError as exc:
            raise RuntimeError("OpenAI authentication failed. Verify OPENAI_API_KEY.") from exc
        except APIConnectionError as exc:
            raise RuntimeError("Could not reach OpenAI API. Check internet/network settings.") from exc
        except RateLimitError as exc:
            raise RuntimeError("OpenAI rate limit reached. Try again in a moment.") from exc
        except Exception as exc:
            raise RuntimeError(f"OpenAI reminder generation failed while calling model: {exc}") from exc

    try:
        if completion is None:
            raise RuntimeError(f"No available model succeeded. Last error: {last_error}")
        content = completion.choices[0].message.content or "{}"
        parsed = json.loads(content)

        summary = parsed.get("summary") or "Reminder schedule created"
        reminders = parsed.get("reminders") or []
        if not isinstance(reminders, list):
            reminders = []

        normalized = []
        excluded_days = _extract_excluded_weekdays(user_input)
        for reminder in reminders:
            if not isinstance(reminder, dict):
                continue
            reminder_time = str(reminder.get("time", "2026-03-08T09:00:00"))
            if _is_excluded_day(reminder_time, excluded_days):
                continue
            normalized.append(
                {
                    "name": str(reminder.get("name", "Health reminder")),
                    "type": str(reminder.get("type", "other")),
                    "time": reminder_time,
                    "frequency": str(reminder.get("frequency", "daily")),
                    "notes": str(reminder.get("notes", "Generated by AI")),
                }
            )

        return {"summary": str(summary), "reminders": normalized}

    except AuthenticationError as exc:
        raise RuntimeError("OpenAI authentication failed. Verify OPENAI_API_KEY.") from exc
    except APIConnectionError as exc:
        raise RuntimeError("Could not reach OpenAI API. Check internet/network settings.") from exc
    except RateLimitError as exc:
        raise RuntimeError("OpenAI rate limit reached. Try again in a moment.") from exc
    except Exception as exc:
        raise RuntimeError(f"OpenAI reminder generation failed: {exc}") from exc


def interpret_action_from_text(user_input: str) -> dict:
    if not os.getenv("OPENAI_API_KEY"):
        raise ValueError("OPENAI_API_KEY is missing. Set it in your environment and try again.")

    client = OpenAI(api_key=os.getenv("OPENAI_API_KEY"))
    system_prompt = (
        "You are a healthcare schedule command interpreter. "
        "Read the user's sentence and return JSON only. "
        "Decide whether they want to create reminders or delete reminders. "
        "Interpret user intent carefully and conservatively for deletion."
    )
    schema_hint = {
        "action": "create",
        "delete_mode": "none",
        "targets": [],
        "horizon_days": None,
        "weekdays": [],
        "dates": [],
        "confidence": 0.0,
        "reason": "short explanation",
    }
    request_messages = [
        {"role": "system", "content": system_prompt},
        {
            "role": "user",
            "content": (
                "Return valid JSON only using this schema: "
                f"{json.dumps(schema_hint)}\n"
                "Rules:\n"
                "- action must be one of: create, delete, none\n"
                "- delete_mode must be one of: none, by_name, time_window, by_weekday, by_date, all\n"
                "- targets: array of medication/task names if by_name\n"
                "- horizon_days: integer only when time_window is requested\n"
                "- weekdays: array of weekday names (monday..sunday) when by_weekday\n"
                "- dates: array of YYYY-MM-DD strings when by_date\n"
                "- Keep horizon_days between 1 and 60 when present.\n\n"
                "Deletion intent guidance:\n"
                "- If the user names a medication/task, use delete_mode='by_name' with targets.\n"
                "- If they mention a time period (next week/month/14 days), use delete_mode='time_window'.\n"
                "- If they mention weekdays or exact dates, use by_weekday or by_date.\n"
                "- Use delete_mode='all' ONLY when user clearly asks to clear entire schedule/reminders/everything.\n"
                "- Do not use delete_mode='all' for medication-specific requests.\n"
                "- Preserve likely medication names in targets even with minor misspellings.\n\n"
                f"Current local date: {datetime.now().date().isoformat()}\n\n"
                f"User input: {user_input}"
            ),
        },
    ]

    models_to_try = ["gpt-4.1-mini", "gpt-4o-mini"]
    completion = None
    last_error = None
    for model_name in models_to_try:
        try:
            completion = client.chat.completions.create(
                model=model_name,
                response_format={"type": "json_object"},
                messages=request_messages,
                temperature=0,
            )
            break
        except NotFoundError as exc:
            last_error = exc
            continue
        except BadRequestError as exc:
            last_error = exc
            continue
        except AuthenticationError as exc:
            raise RuntimeError("OpenAI authentication failed. Verify OPENAI_API_KEY.") from exc
        except APIConnectionError as exc:
            raise RuntimeError("Could not reach OpenAI API. Check internet/network settings.") from exc
        except RateLimitError as exc:
            raise RuntimeError("OpenAI rate limit reached. Try again in a moment.") from exc
        except Exception as exc:
            raise RuntimeError(f"OpenAI action interpretation failed while calling model: {exc}") from exc

    if completion is None:
        raise RuntimeError(f"No available model succeeded for action interpretation. Last error: {last_error}")

    try:
        content = completion.choices[0].message.content or "{}"
        parsed = json.loads(content)
    except Exception as exc:
        raise RuntimeError(f"OpenAI action interpretation returned invalid JSON: {exc}") from exc

    action = str(parsed.get("action", "none")).lower()
    if action not in {"create", "delete", "none"}:
        action = "none"

    delete_mode = str(parsed.get("delete_mode", "none")).lower()
    if delete_mode not in {"none", "by_name", "time_window", "by_weekday", "by_date", "all"}:
        delete_mode = "none"

    raw_targets = parsed.get("targets") or []
    targets = [str(t).strip() for t in raw_targets if str(t).strip()] if isinstance(raw_targets, list) else []

    horizon_days = parsed.get("horizon_days")
    if isinstance(horizon_days, (int, float)):
        horizon_days = max(1, min(60, int(horizon_days)))
    else:
        horizon_days = None

    raw_weekdays = parsed.get("weekdays") or []
    weekdays = []
    if isinstance(raw_weekdays, list):
        for value in raw_weekdays:
            day = str(value).strip().lower()
            if day in WEEKDAY_INDEX and day not in weekdays:
                weekdays.append(day)

    raw_dates = parsed.get("dates") or []
    dates = []
    if isinstance(raw_dates, list):
        for value in raw_dates:
            date_text = str(value).strip()
            if re.match(r"^\d{4}-\d{2}-\d{2}$", date_text) and date_text not in dates:
                dates.append(date_text)

    confidence = parsed.get("confidence", 0.0)
    if isinstance(confidence, (int, float)):
        confidence = float(confidence)
    else:
        confidence = 0.0

    reason = str(parsed.get("reason", "")).strip()

    return {
        "action": action,
        "delete_mode": delete_mode,
        "targets": targets,
        "horizon_days": horizon_days,
        "weekdays": weekdays,
        "dates": dates,
        "confidence": confidence,
        "reason": reason,
    }
