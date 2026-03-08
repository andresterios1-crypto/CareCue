from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Optional
from urllib import request

from .models import ReminderCreate

PROMPT_PATH = Path(__file__).resolve().parents[2] / "prompts" / "reminder_generation_prompt.txt"
TIME_RE = re.compile(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b", re.IGNORECASE)


def load_prompt() -> str:
    return PROMPT_PATH.read_text(encoding="utf-8")


def _detect_type(lowered: str) -> str:
    if any(w in lowered for w in ["walk", "run", "exercise", "workout", "yoga", "stretch"]):
        return "exercise"
    if any(w in lowered for w in ["water", "hydrate", "hydration"]):
        return "hydration"
    if any(w in lowered for w in ["appointment", "doctor", "therapy", "checkup", "clinic"]):
        return "appointments"
    if any(w in lowered for w in ["pill", "tablet", "capsule", "med", "medicine", "amoxicillin", "take"]):
        return "medications"
    return "other"


def _extract_name(text: str, reminder_type: str) -> str:
    cleaned = text.strip()
    lowered = cleaned.lower()
    if "take " in lowered:
        part = cleaned[lowered.find("take ") + 5 :]
        part = re.split(r"\b(for|at|every|twice|once|three|\d+\s*(?:times|x))\b", part, maxsplit=1)[0]
        name = part.strip(" .,")
        if name:
            return f"Take {name}"[:60]
    if reminder_type == "exercise":
        if "walk" in lowered:
            return "Walk"
        if "run" in lowered:
            return "Run"
        return "Exercise"
    if reminder_type == "hydration":
        return "Drink water"
    if reminder_type == "appointments":
        return "Health appointment"
    return cleaned[:60] or "Health task"


def _extract_times_per_day(lowered: str) -> int:
    direct = re.search(r"(\d+)\s*(times|x)\s*(a|per)?\s*day", lowered)
    if direct:
        return max(1, min(6, int(direct.group(1))))
    if "once a day" in lowered or "once daily" in lowered:
        return 1
    if "twice a day" in lowered or "twice daily" in lowered or "2x" in lowered:
        return 2
    if "three times a day" in lowered or "thrice" in lowered or "3x" in lowered:
        return 3
    return 1


def _extract_days(lowered: str) -> int:
    day_match = re.search(r"for\s+(\d+)\s*day", lowered)
    week_match = re.search(r"for\s+(\d+)\s*week", lowered)
    if day_match:
        return max(1, min(14, int(day_match.group(1))))
    if week_match:
        return max(1, min(14, int(week_match.group(1)) * 7))
    if "for a week" in lowered or "for one week" in lowered:
        return 7
    return 1


def _parse_explicit_times(text: str) -> list[tuple[int, int]]:
    lowered = text.lower()
    times: list[tuple[int, int]] = []
    at_index = lowered.find(" at ")
    for match in TIME_RE.finditer(lowered):
        start = match.start()
        raw_hour = int(match.group(1))
        raw_minute = int(match.group(2) or 0)
        meridiem = match.group(3).lower() if match.group(3) else None
        has_colon = match.group(2) is not None
        suffix = lowered[match.end() : match.end() + 16]
        prefix = lowered[max(0, start - 12) : start]

        # Ignore count tokens like "3 times a day" that are not actual time values.
        if not meridiem and not has_colon:
            if re.match(r"\s*(times|x|day|days|week|weeks)\b", suffix):
                continue
            if re.search(r"(times|x)\s*$", prefix):
                continue
            if at_index != -1 and start < at_index:
                continue

        if raw_hour > 23 or raw_minute > 59:
            continue

        if meridiem == "am":
            hour = 0 if raw_hour == 12 else raw_hour
        elif meridiem == "pm":
            hour = 12 if raw_hour == 12 else raw_hour + 12
        else:
            hour = raw_hour
            if hour <= 8 and any(tag in lowered for tag in ["morning", "am"]):
                hour = raw_hour
            elif hour <= 8 and any(tag in lowered for tag in ["evening", "night", "pm"]):
                hour = raw_hour + 12
        times.append((hour, raw_minute))

    if "morning" in lowered and (9, 0) not in times:
        times.append((9, 0))
    if "afternoon" in lowered and (14, 0) not in times:
        times.append((14, 0))
    if "evening" in lowered and (19, 0) not in times:
        times.append((19, 0))
    if "bedtime" in lowered and (21, 30) not in times:
        times.append((21, 30))

    deduped: list[tuple[int, int]] = []
    for t in times:
        if t not in deduped:
            deduped.append(t)
    return deduped


def _default_times(count: int) -> list[tuple[int, int]]:
    presets = {
        1: [(9, 0)],
        2: [(9, 0), (21, 0)],
        3: [(8, 0), (13, 0), (20, 0)],
        4: [(8, 0), (12, 0), (16, 0), (20, 0)],
    }
    if count in presets:
        return presets[count]
    step = int(12 / max(1, count - 1))
    return [(8 + i * step, 0) for i in range(count)]


def _fallback_parse(text: str) -> list[ReminderCreate]:
    lowered = text.lower()
    now = datetime.now().replace(second=0, microsecond=0)
    reminder_type = _detect_type(lowered)
    name = _extract_name(text, reminder_type)
    days = _extract_days(lowered)
    times_per_day = _extract_times_per_day(lowered)
    explicit_times = _parse_explicit_times(text)
    schedule_times = explicit_times if explicit_times else _default_times(times_per_day)
    if explicit_times:
        times_per_day = len(explicit_times)

    reminders: list[ReminderCreate] = []
    for day in range(days):
        for hour, minute in schedule_times:
            reminder_time = (now + timedelta(days=day)).replace(hour=hour, minute=minute)
            reminders.append(
                ReminderCreate(
                    name=name,
                    type=reminder_type,
                    time=reminder_time,
                    frequency=f"{times_per_day}x/day",
                    notes="Generated from your routine description. Check times before relying on these reminders.",
                    status="pending",
                )
            )
    return reminders[:28]


def _try_openai(text: str) -> Optional[list[ReminderCreate]]:
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        return None

    model = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
    prompt = load_prompt()
    full_prompt = f"{prompt}\n\nUser input: {text}"

    payload = {
        "model": model,
        "input": full_prompt,
        "text": {"format": {"type": "json_object"}},
    }

    req = request.Request(
        "https://api.openai.com/v1/responses",
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        data=json.dumps(payload).encode("utf-8"),
    )

    try:
        with request.urlopen(req, timeout=12) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            raw_text = body.get("output", [{}])[0].get("content", [{}])[0].get("text", "{}")
            parsed = json.loads(raw_text)
            items: list[ReminderCreate] = []
            for row in parsed.get("reminders", []):
                items.append(ReminderCreate(**row))
            return items or None
    except Exception:
        return None


def generate_reminders_from_text(text: str) -> tuple[list[ReminderCreate], bool]:
    ai_items = _try_openai(text)
    if ai_items:
        return ai_items, False
    return _fallback_parse(text), True
