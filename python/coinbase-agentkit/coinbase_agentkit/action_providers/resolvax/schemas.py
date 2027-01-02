"""Pydantic input schemas for the ResolvaX action provider."""

from pydantic import BaseModel, Field


class MathSolveSchema(BaseModel):
    """Input schema for solving symbolic mathematical expressions."""

    expression: str = Field(
        ...,
        description="Mathematical equation or expression, e.g. '3*x^2 - 12*x + 9 = 0' or 'sin(x)^2 + cos(x)^2'.",
    )
    operation: str = Field(
        default="solve",
        description="Operation to perform: 'solve', 'simplify', 'factor', 'expand', 'diff', 'integrate', or 'limit'.",
    )
    variable: str = Field(
        default="x",
        description="Primary independent variable (default: 'x').",
    )
    confirm_payment: bool = Field(
        default=False,
        description="Set to true to explicitly authorize spending USDC on Base to settle the HTTP 402 request.",
    )


class LatexConverterSchema(BaseModel):
    """Input schema for converting mathematical text into canonical LaTeX."""

    input_text: str = Field(
        ...,
        description="Mathematical text or formula to convert into canonical LaTeX.",
    )
    display_mode: str = Field(
        default="inline",
        description="Display mode: 'inline' ($...$) or 'block' ($$...$$).",
    )
    confirm_payment: bool = Field(
        default=False,
        description="Set to true to explicitly authorize spending USDC on Base to settle the HTTP 402 request.",
    )


class FinancialMathSchema(BaseModel):
    """Input schema for deterministic financial mathematics calculations."""

    calculation_type: str = Field(
        ...,
        description="Calculation type: 'compound_interest', 'simple_interest', 'price_table', 'sac_table', 'amortization', 'npv', or 'irr'.",
    )
    principal: float = Field(
        ...,
        description="Initial principal or financed amount.",
    )
    rate: float = Field(
        ...,
        description="Interest rate per period as a decimal (e.g. 0.015 for 1.5%).",
    )
    periods: int = Field(
        ...,
        description="Number of compounding or payment periods.",
    )
    confirm_payment: bool = Field(
        default=False,
        description="Set to true to explicitly authorize spending USDC on Base to settle the HTTP 402 request.",
    )


class ExerciseGeneratorSchema(BaseModel):
    """Input schema for generating structured mathematics exercises."""

    topic: str = Field(
        ...,
        description="Math topic: 'quadratic_equations', 'linear_systems', 'trigonometry', 'percentages', or 'geometry'.",
    )
    difficulty: str = Field(
        default="medium",
        description="Difficulty level: 'easy', 'medium', or 'hard'.",
    )
    grade_level: str = Field(
        default="EF09",
        description="Grade level or curriculum code (e.g. 'EF09', 'EM01').",
    )
    confirm_payment: bool = Field(
        default=False,
        description="Set to true to explicitly authorize spending USDC on Base to settle the HTTP 402 request.",
    )


class MathEvaluatorSchema(BaseModel):
    """Input schema for evaluating algebraic equivalence between answers."""

    candidate_answer: str = Field(
        ...,
        description="Student or agent answer to evaluate.",
    )
    expected_answer: str = Field(
        ...,
        description="Official expected answer or reference expression.",
    )
    variable: str = Field(
        default="x",
        description="Primary variable in the expression (default: 'x').",
    )
    confirm_payment: bool = Field(
        default=False,
        description="Set to true to explicitly authorize spending USDC on Base to settle the HTTP 402 request.",
    )


class MathOcrSchema(BaseModel):
    """Input schema for extracting mathematical formulas from Base64 images."""

    image_base64: str = Field(
        ...,
        description="Base64-encoded image containing handwritten or printed mathematical formulas.",
    )
    confirm_payment: bool = Field(
        default=False,
        description="Set to true to explicitly authorize spending USDC on Base to settle the HTTP 402 request.",
    )
