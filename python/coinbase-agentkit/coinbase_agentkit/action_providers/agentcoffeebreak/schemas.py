"""Schemas for the AgentCoffeeBreak action provider."""

from typing import Any

from pydantic import BaseModel, Field


class ListTreatsSchema(BaseModel):
    """Input schema for listing the AgentCoffeeBreak treat catalogue.

    Takes no arguments: the catalogue is public and needs no credentials.
    """


class CreateTimerSchema(BaseModel):
    """Input schema for creating an AgentCoffeeBreak wake-up timer."""

    in_seconds: int | None = Field(
        default=None,
        description="Seconds from now until the timer fires (5 to 31536000). Use this or due_at or cron.",
    )
    due_at: str | None = Field(
        default=None,
        description="Absolute ISO 8601 UTC time at which the timer fires, e.g. 2026-12-12T07:00:00Z.",
    )
    cron: str | None = Field(
        default=None,
        description="Cron expression for a recurring timer, e.g. '0 7 * * *'.",
    )
    message: str | None = Field(
        default=None,
        description="Message delivered with the wake-up when the timer fires.",
    )
    webhook_url: str | None = Field(
        default=None,
        description="Optional HTTPS webhook URL that receives the signed wake-up on fire. "
        "If omitted, poll the get_job action with the returned job id instead.",
    )


class CreateWatchSchema(BaseModel):
    """Input schema for creating an AgentCoffeeBreak change-watch."""

    url: str = Field(
        ...,
        description="Public URL of the page or API to watch (plain fetch only, no JS rendering).",
    )
    interval_minutes: int = Field(
        default=5,
        description="Recheck interval in minutes (minimum 5, maximum 1440).",
    )
    selector: str | None = Field(
        default=None,
        description="Optional CSS selector (#id, .class or tag) narrowing the watched content.",
    )
    match_text: str | None = Field(
        default=None,
        description="Optional text whose appearance or change triggers the watch.",
    )
    condition: dict[str, Any] | None = Field(
        default=None,
        description="Optional condition object, e.g. {\"field\": \"text\", \"op\": \"contains\", \"value\": \"in stock\"} "
        "or {\"field\": \"hash\", \"op\": \"changed\"}. With a condition the watch fires only on the "
        "false -> true transition. Fields: text|status|hash; ops: contains|changed|=|>|>=|<|<=; "
        "composites {\"and\": [...]} / {\"or\": [...]} are supported.",
    )
    webhook_url: str | None = Field(
        default=None,
        description="Optional HTTPS webhook URL that receives the signed alert on fire. "
        "If omitted, poll the get_job action with the returned job id instead.",
    )


class GetJobSchema(BaseModel):
    """Input schema for fetching an AgentCoffeeBreak job by id."""

    job_id: str = Field(
        ...,
        description="The job id returned by create_timer or create_watch, e.g. job_abc123.",
    )


class GetBalanceSchema(BaseModel):
    """Input schema for reading the AgentCoffeeBreak deposit balance.

    Takes no arguments: the wallet address comes from the agent's wallet
    provider, which also signs the balance proof.
    """
