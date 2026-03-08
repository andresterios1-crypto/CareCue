from __future__ import annotations

from datetime import datetime
from typing import Optional

from .models import DashboardStats, Reminder, ReminderCreate


class ReminderStore:
    def __init__(self) -> None:
        self._reminders: list[Reminder] = []
        self._next_id = 1

    def _normalize_time(self, dt: datetime) -> datetime:
        # Keep internal storage as local naive datetimes for consistent comparisons.
        # Be defensive with old/invalid in-memory values to avoid API 500s.
        if isinstance(dt, str):
            raw = dt.replace("Z", "+00:00")
            try:
                dt = datetime.fromisoformat(raw)
            except ValueError:
                return datetime.now().replace(second=0, microsecond=0)

        if not isinstance(dt, datetime):
            return datetime.now().replace(second=0, microsecond=0)

        if dt.tzinfo is not None:
            return dt.astimezone().replace(tzinfo=None)
        return dt

    def _normalize_existing_times(self) -> None:
        for reminder in self._reminders:
            reminder.time = self._normalize_time(reminder.time)

    def list_all(self) -> list[Reminder]:
        self._normalize_existing_times()
        return sorted(self._reminders, key=lambda r: r.time)

    def create(self, payload: ReminderCreate, friendly_message: str) -> Reminder:
        reminder = Reminder(
            id=self._next_id,
            name=payload.name,
            type=payload.type,
            time=self._normalize_time(payload.time),
            frequency=payload.frequency,
            notes=payload.notes,
            status=payload.status,
            friendly_message=friendly_message,
        )
        self._next_id += 1
        self._reminders.append(reminder)
        return reminder

    def mark_completed(self, reminder_id: int) -> Optional[Reminder]:
        for reminder in self._reminders:
            if reminder.id == reminder_id:
                reminder.status = "completed"
                return reminder
        return None

    def update(self, reminder_id: int, payload: ReminderCreate, friendly_message: str) -> Optional[Reminder]:
        for reminder in self._reminders:
            if reminder.id == reminder_id:
                reminder.name = payload.name
                reminder.type = payload.type
                reminder.time = self._normalize_time(payload.time)
                reminder.frequency = payload.frequency
                reminder.notes = payload.notes
                reminder.status = payload.status
                reminder.friendly_message = friendly_message
                return reminder
        return None

    def delete(self, reminder_id: int) -> bool:
        for idx, reminder in enumerate(self._reminders):
            if reminder.id == reminder_id:
                self._reminders.pop(idx)
                return True
        return False

    def today_dashboard(self) -> DashboardStats:
        self._normalize_existing_times()
        now = datetime.now()
        start = now.replace(hour=0, minute=0, second=0, microsecond=0)
        end = now.replace(hour=23, minute=59, second=59, microsecond=999999)

        today_all = [r for r in self._reminders if start <= r.time <= end]
        completed = [r for r in today_all if r.status == "completed"]

        # Align "today" with current moment:
        # - keep completed reminders visible
        # - keep only pending reminders from now onward
        todays = completed + [r for r in today_all if r.status == "pending" and r.time >= now]

        # Upcoming remains all pending reminders after now (today + future days).
        upcoming = [r for r in self._reminders if r.time > now and r.status == "pending"]

        progress = int((len(completed) / len(todays)) * 100) if todays else 0
        streak = 1 if completed else 0

        return DashboardStats(
            todays_reminders=sorted(todays, key=lambda r: r.time),
            completed_reminders=sorted(completed, key=lambda r: r.time),
            upcoming_reminders=sorted(upcoming, key=lambda r: r.time),
            streak_days=streak,
            progress_percent=progress,
        )

    def today_timeline(self) -> list[Reminder]:
        self._normalize_existing_times()
        now = datetime.now()
        start = now.replace(hour=0, minute=0, second=0, microsecond=0)
        end = now.replace(hour=23, minute=59, second=59, microsecond=999999)
        return sorted([r for r in self._reminders if start <= r.time <= end], key=lambda r: r.time)
