"""Strict API input models; no runtime or external data is imported."""
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

PROJECTS = ("Waypoint", "Fieldwork", "Relay")
ASSIGNEES = ("Mira Chen", "Theo Lane", "Jules Park", "Unassigned")
PRIORITIES = ("low", "medium", "high")
STATUSES = ("backlog", "in_progress", "review", "blocked", "done")
TRANSITIONS = {
    "backlog": ["in_progress"],
    "in_progress": ["review", "blocked", "backlog"],
    "review": ["done", "in_progress"],
    "blocked": ["in_progress"],
    "done": ["backlog"],
}
Project = Literal["Waypoint", "Fieldwork", "Relay"]
Assignee = Literal["Mira Chen", "Theo Lane", "Jules Park", "Unassigned"]
Priority = Literal["low", "medium", "high"]
Status = Literal["backlog", "in_progress", "review", "blocked", "done"]
ArchiveFilter = Literal["active", "archived", "all"]
DueFilter = Literal["all", "overdue", "today", "next_7_days", "no_due_date"]
TaskSort = Literal["updated", "due_date"]


class CreateTask(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    title: str = Field(min_length=3, max_length=100)
    description: str = Field(default="", max_length=2000)
    project: Project
    assignee: Assignee
    priority: Priority
    due_date: str | None = None

    @field_validator("title", mode="before")
    @classmethod
    def trim_title(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("title", "description")
    @classmethod
    def readable_text(cls, value):
        if any(ord(char) < 32 and char not in "\n\r\t" for char in value):
            raise ValueError("Unsupported control character")
        return value

    @field_validator("due_date")
    @classmethod
    def valid_date(cls, value):
        if value is not None:
            parsed = date.fromisoformat(value)
            if parsed.isoformat() != value or not 2000 <= parsed.year <= 2100:
                raise ValueError("Date must use YYYY-MM-DD between 2000 and 2100")
        return value


class ChangeStatus(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    status: Status
    version: int = Field(ge=1, le=2_147_483_647)


class EditTask(CreateTask):
    """Replace editable fields without permitting identity or workflow changes."""
    description: str = Field(max_length=2000)
    due_date: str | None
    version: int = Field(ge=1, le=2_147_483_647)


class TaskVersion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: int = Field(ge=1, le=2_147_483_647)
