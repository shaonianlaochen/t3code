import tomllib
from pathlib import Path
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True, hide_input_in_errors=True)


class Persona(StrictModel):
    id: str = Field(pattern=r"^[a-z0-9_-]{1,64}$")
    name: Text
    instructions: Text


class Chat(StrictModel):
    provider: Literal["mock", "openai"]
    model: Text
    effort: Literal["low", "medium", "high"] | None = None
    max_output_tokens: int = Field(default=1024, ge=16, le=32768)
    history_turns: int = Field(default=12, ge=1, le=50)

    @model_validator(mode="after")
    def check_target(self) -> Self:
        if self.provider == "mock":
            if self.model != "echo" or self.effort is not None:
                raise ValueError("mock requires echo without reasoning")
        elif not self.effort or self.model == "echo":
            raise ValueError("openai requires an explicit model and reasoning effort")
        return self


class Settings(StrictModel):
    chat: Chat
    personas: list[Persona] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_personas(self) -> Self:
        if len({p.id for p in self.personas}) != len(self.personas):
            raise ValueError("duplicate persona ID")
        return self


def load_settings(path: Path) -> Settings:
    with path.open("rb") as source:
        return Settings.model_validate(tomllib.load(source))
