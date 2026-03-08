from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field


ReminderType = Literal["medications", "hydration", "exercise", "appointments", "other"]
ReminderStatus = Literal["pending", "completed"]


class ReminderCreate(BaseModel):
    name: str = Field(min_length=1)
    type: ReminderType
    time: datetime
    frequency: str = Field(default="daily", min_length=1)
    notes: str = ""
    status: ReminderStatus = "pending"


class Reminder(ReminderCreate):
    id: int
    friendly_message: str


class AIInput(BaseModel):
    text: str = Field(min_length=1)


class AIOutput(BaseModel):
    reminders: list[ReminderCreate]
    used_fallback: bool
    crisis_detected: bool
    safety_message: Optional[str] = None


class DashboardStats(BaseModel):
    todays_reminders: list[Reminder]
    completed_reminders: list[Reminder]
    upcoming_reminders: list[Reminder]
    streak_days: int
    progress_percent: int


class SafetyCheck(BaseModel):
    text: str


class SafetyResult(BaseModel):
    crisis_detected: bool
    safety_message: Optional[str]


class BulkDeleteInput(BaseModel):
    ids: list[int]
